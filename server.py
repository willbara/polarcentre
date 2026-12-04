#!/usr/bin/env python3
"""
Homelab dashboard server — stdlib only, no installs.

    python3 server.py              # http://0.0.0.0:3000
    PORT=8080 python3 server.py

Serves ./public and a small JSON API. Credentials live in ./widgets.json and
never leave this process (the browser only ever sees formatted stats).

  GET  /api/health                → {"ok": true}
  GET  /api/widget/<id>           → formatted stats for one widget
  GET  /api/uptime                → {"seconds": n}           (Glances)
  GET  /api/ping?url=…            → {"ok", "ms", "status", "history"}  (only hosts in the saved layout)
  GET  /api/favicon?url=…         → best icon for a service/bookmark      (only hosts in the saved layout)
  GET  /api/image?url=…           → a custom icon URL, same-origin so its colours can be read (only icon URLs in the saved layout)
  GET  /api/config                → saved layout (data/dashboard.json) or 404
  PUT  /api/config                → save layout
  GET  /api/widgets/<id>          → widget connection, secrets masked
  PUT  /api/widgets/<id>          → save widget connection (masked secrets are kept)
  GET  /api/icons                 → images in ./icons (header logo picks one at random)
  GET  /icons/<file>              → an image from ./icons (also usable as a service icon)
  GET  /api/history?keys=a,b&range=3600 → averaged time series from data/history.db
  GET  /api/nerd                  → host, guests, containers, disks, processes, services (nerd page)
  GET  /api/services?range=86400  → uptime %, latency and outages per service
  GET  /api/config/versions[/<id>] → the last 10 saved layouts (restore = PUT it back)

A background collector samples Glances every SAMPLE_SEC (10 s), pings every service every
30 s and reads disk health (SMART, via Proxmox) every 15 min. Raw samples are kept 24 h, then
averaged to 5-minute points kept HISTORY_DAYS (default 7).

Environment (all optional): HOST, PORT, SAMPLE_SEC, HISTORY_DAYS,
  DATA_DIR      layout, layout versions, history.db   (default ./data)
  WIDGETS_FILE  widget connections + credentials      (default ./widgets.json)
  ICONS_DIR     header logo images                    (default ./icons)
See deploy/ for a systemd unit.
"""
import base64
import concurrent.futures
import gzip
import hashlib
import hmac
import html as htmllib
import json
import os
import re
import signal
import socket
import sqlite3
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
DATA_DIR = os.path.abspath(os.environ.get("DATA_DIR") or os.path.join(ROOT, "data"))
WIDGETS_FILE = os.path.abspath(os.environ.get("WIDGETS_FILE") or os.path.join(ROOT, "widgets.json"))
LAYOUT_FILE = os.path.join(DATA_DIR, "dashboard.json")
VERSIONS_DIR = os.path.join(DATA_DIR, "versions")
DB_FILE = os.path.join(DATA_DIR, "history.db")
ICON_CACHE = os.path.join(DATA_DIR, "icon-cache")   # service icons + favicons, so they survive internet outages
ICON_FRESH = 7 * 86400                              # refetch after a week; a stale copy is served if that fails
SAMPLE_SEC = max(5, int(os.environ.get("SAMPLE_SEC", "10")))
HISTORY_DAYS = max(1, int(os.environ.get("HISTORY_DAYS", "7")))
KEEP_VERSIONS = 10
PHYS_DISK = re.compile(r"^(sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+|xvd[a-z]+|mmcblk\d+)$")
ICONS_DIR = os.path.abspath(os.environ.get("ICONS_DIR") or os.path.join(ROOT, "icons"))
ICON_TYPES = {".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg",
              ".jpeg": "image/jpeg", ".gif": "image/gif", ".ico": "image/x-icon", ".avif": "image/avif"}
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "3000"))
CACHE_TTL = 4.0
SECRET_KEYS = {"password", "key", "secret", "token"}
MASK = "••••••"

INSECURE = ssl.create_default_context()
INSECURE.check_hostname = False
INSECURE.verify_mode = ssl.CERT_NONE  # homelab services (Proxmox etc.) use self-signed certs

# glibc sends the A and AAAA queries for a lookup together; when many lookups run at
# once some routers drop one and the resolver stalls 5 s before retrying. Ask for IPv4
# first (falling back to the normal lookup for IPv6-only hosts) and cache answers.
_dns_cache: dict = {}
_getaddrinfo = socket.getaddrinfo


def _cached_getaddrinfo(host, port, family=0, *args, **kw):
    key = (host, port, family, args, tuple(sorted(kw.items())))
    hit = _dns_cache.get(key)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    res = None
    if family in (0, socket.AF_UNSPEC):
        try:
            res = _getaddrinfo(host, port, socket.AF_INET, *args, **kw)
        except socket.gaierror:
            pass
    res = res or _getaddrinfo(host, port, family, *args, **kw)
    _dns_cache[key] = (time.time(), res)
    return res


socket.getaddrinfo = _cached_getaddrinfo

_lock = threading.Lock()
_cache: dict = {}
_qbit_sid: dict = {}


# ── files ────────────────────────────────────────────────────────────────────
def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default


def write_json(path, data, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def widgets_doc():
    return read_json(WIDGETS_FILE, {"widgets": {}})


def edit_password():
    """Optional "editPassword" in widgets.json. When set, saving the layout or touching widget
    connections needs it (sent by the browser as X-Edit-Password). Empty/missing = no lock."""
    pw = widgets_doc().get("editPassword")
    return pw.strip() if isinstance(pw, str) and pw.strip() else None


# ── http client ──────────────────────────────────────────────────────────────
def request(url, headers=None, data=None, method=None, timeout=8):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "polarcentre-dashboard", **(headers or {})}, method=method)
    ctx = INSECURE if url.startswith("https") else None
    return urllib.request.urlopen(req, timeout=timeout, context=ctx)


def get_json(url, headers=None, **kw):
    with request(url, {"Accept": "application/json", **(headers or {})}, **kw) as r:
        return json.loads(r.read())


def basic(user, pw):
    return "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()


# ── formatting ───────────────────────────────────────────────────────────────
def stat(label, value):
    return {"label": label, "value": value}


def compact(n):
    n = float(n)
    for div, suf in ((1e9, "B"), (1e6, "M"), (1e3, "k")):
        if abs(n) >= div:
            return f"{n / div:.1f}".rstrip("0").rstrip(".") + suf
    return f"{n:.0f}"


def rate(bps):
    return f"{bps / 1e6:.1f} MB/s" if bps >= 1e6 else f"{bps / 1e3:.0f} KB/s"


def size(b):
    gb = b / 1024**3
    if gb < 1:
        return f"{b / 1024**2:.0f} MB"
    return f"{gb / 1024:.2f} TB" if gb >= 1000 else f"{gb:.0f} GB" if gb >= 10 else f"{gb:.1f} GB"


def parse_time(s):
    s = s.strip().replace("Z", "+00:00").replace(" ", "T", 1)
    dt = datetime.fromisoformat(s)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def ago(seconds):
    seconds = abs(seconds)
    for div, suf in ((86400, "d"), (3600, "h"), (60, "m")):
        if seconds >= div:
            return f"{int(seconds // div)}{suf}"
    return f"{int(seconds)}s"


# ── widget adapters ──────────────────────────────────────────────────────────
def w_proxmox(wid, w):
    auth = {"Authorization": f"PVEAPIToken={w['username']}={w['password']}"}
    data = get_json(f"{w['url'].rstrip('/')}/api2/json/cluster/resources", auth)["data"]
    node = w.get("node")
    mine = [r for r in data if not node or r.get("node") == node]

    def guests(kind):
        g = [r for r in mine if r.get("type") == kind and not r.get("template")]
        return f"{sum(r.get('status') == 'running' for r in g)}/{len(g)}"

    n = next((r for r in mine if r.get("type") == "node"), {})
    cpu = n.get("cpu", 0) * 100
    mem = n.get("mem", 0) / n["maxmem"] * 100 if n.get("maxmem") else 0
    return {"lxc": stat("LXC", guests("lxc")), "vms": stat("VMs", guests("qemu")),
            "resources.cpu": stat("CPU", f"{cpu:.0f}%"), "resources.mem": stat("MEM", f"{mem:.0f}%")}


def w_portainer(wid, w):
    cs = get_json(f"{w['url'].rstrip('/')}/api/endpoints/{w['env']}/docker/containers/json?all=1", {"X-API-Key": w["key"]})
    return {"running": stat("Running", str(sum(c.get("State") == "running" for c in cs))),
            "stopped": stat("Stopped", str(sum(c.get("State") == "exited" for c in cs))),
            "total": stat("Total", str(len(cs)))}


def w_tailscale(wid, w):
    d = get_json(f"https://api.tailscale.com/api/v2/device/{w['deviceid']}", {"Authorization": f"Bearer {w['key']}"})
    now = datetime.now(timezone.utc)
    seen = "—"
    if d.get("lastSeen"):
        age = (now - parse_time(d["lastSeen"])).total_seconds()
        seen = "Now" if age < 300 else f"{ago(age)} ago"
    expires = "Never" if d.get("keyExpiryDisabled") else ago((parse_time(d["expires"]) - now).total_seconds()) if d.get("expires") else "—"
    return {"address": stat("Address", (d.get("addresses") or ["—"])[0]),
            "last_seen": stat("Seen", seen),
            "update_available": stat("Update", "Yes" if d.get("updateAvailable") else "No"),
            "expires": stat("Expires", expires)}


def w_adguard(wid, w):
    s = get_json(f"{w['url'].rstrip('/')}/control/stats", {"Authorization": basic(w["username"], w["password"])})
    filtered = sum(s.get(k, 0) for k in ("num_replaced_safebrowsing", "num_replaced_safesearch", "num_replaced_parental"))
    q = s.get("num_dns_queries", 0) or 0
    return {"queries": stat("Queries", compact(q)),
            "blocked_pct": stat("Blocked %", f"{s.get('num_blocked_filtering', 0) / q * 100:.1f}%" if q else "0%"),
            "blocked": stat("Blocked", compact(s.get("num_blocked_filtering", 0))),
            "filtered": stat("Filtered", compact(filtered)),
            "latency": stat("Latency", f"{s.get('avg_processing_time', 0) * 1000:.1f}ms")}


def w_uptimekuma(wid, w):
    base, slug = w["url"].rstrip("/"), w["slug"]
    page = get_json(f"{base}/api/status-page/{slug}")
    hb = get_json(f"{base}/api/status-page/heartbeat/{slug}")
    beats = hb.get("heartbeatList", {})
    up = sum(1 for b in beats.values() if b and b[-1].get("status") == 1)
    ul = list(hb.get("uptimeList", {}).values())
    inc = page.get("incident")
    incident = "None"
    if inc and inc.get("createdDate"):
        incident = f"{ago((datetime.now(timezone.utc) - parse_time(inc['createdDate'])).total_seconds())} ago"
    return {"up": stat("Up", str(up)), "down": stat("Down", str(len(beats) - up)),
            "uptime": stat("Uptime", f"{sum(ul) / len(ul) * 100:.2f}%" if ul else "—"),
            "incident": stat("Incident", incident)}


def w_netdata(wid, w):
    al = get_json(f"{w['url'].rstrip('/')}/api/v1/info").get("alarms", {})
    return {"warnings": stat("Warnings", str(al.get("warning", 0))), "criticals": stat("Critical", str(al.get("critical", 0)))}


def w_speedtest(wid, w):
    base = w["url"].rstrip("/")
    if int(w.get("version", 1)) >= 2:
        r = get_json(f"{base}/api/v1/results/latest", {"Authorization": f"Bearer {w['key']}"})["data"]
        down = (r.get("download_bits") or (r.get("download") or 0) * 8) / 1e6
        upl = (r.get("upload_bits") or (r.get("upload") or 0) * 8) / 1e6
    else:
        r = get_json(f"{base}/api/speedtest/latest")["data"]
        down, upl = float(r.get("download") or 0), float(r.get("upload") or 0)
    return {"download": stat("Down", f"{down:.0f} Mbps"), "upload": stat("Up", f"{upl:.0f} Mbps"),
            "ping": stat("Ping", f"{float(r.get('ping') or 0):.0f}ms")}


def _qbit_login(wid, base, w):
    body = urllib.parse.urlencode({"username": w["username"], "password": w["password"]}).encode()
    with request(f"{base}/api/v2/auth/login", data=body) as r:
        # qBittorrent < 5: 200 "Ok." + SID cookie; >= 5: 204 + QBT_SID_<port> cookie. "Fails." = bad login.
        if r.read().strip() == b"Fails.":
            raise RuntimeError("qBittorrent login rejected")
        cookie = next((c.split(";")[0] for c in r.headers.get_all("Set-Cookie") or [] if "SID" in c.split("=")[0]), None)
    if not cookie:
        raise RuntimeError("qBittorrent gave no session cookie")
    _qbit_sid[wid] = cookie
    return cookie


def w_qbittorrent(wid, w):
    base = w["url"].rstrip("/")
    sid = _qbit_sid.get(wid) or _qbit_login(wid, base, w)
    try:
        ts = get_json(f"{base}/api/v2/torrents/info", {"Cookie": sid})
    except urllib.error.HTTPError as e:
        if e.code != 403:
            raise
        ts = get_json(f"{base}/api/v2/torrents/info", {"Cookie": _qbit_login(wid, base, w)})
    seed = sum(t.get("progress", 0) >= 1 for t in ts)
    leech = len(ts) - seed
    return {"download": stat("Down", rate(sum(t.get("dlspeed", 0) for t in ts))),
            "upload": stat("Up", rate(sum(t.get("upspeed", 0) for t in ts))),
            "torrents": stat("Seed/Leech", f"{seed}/{leech}"),
            "seed": stat("Seed", str(seed)),
            "leech": stat("Leech", str(leech))}


_glances_cache: dict = {}


# ── host metrics: Glances, with Netdata as the fallback ──────────────────────
# Everything that reads host metrics goes through glances_get(). When Glances doesn't answer,
# the same request is answered from Netdata on the same machine, translated into Glances'
# JSON shapes, so tiles, history and the nerd page keep working. Glances is retried every
# GLANCES_RETRY seconds. Netdata can't provide per-core CPU or per-process data (that needs
# Netdata Cloud sign-in), so the core heatmap goes empty and the top lists show Netdata's
# app groups instead of individual programs.
GLANCES_RETRY = 30
_host_source: dict = {}     # glances base → {"source": "glances"|"netdata", "error": str|None, "since": ts}
_glances_down: dict = {}    # glances base → retry-after timestamp
HOST_FACTS = os.path.join(DATA_DIR, "host-facts.json")
# Facts only Glances knows (which disk is behind each mount, sensor thresholds), saved so a
# Netdata fallback still maps the encrypted SSD to sda even right after a restart.
_glances_seen: dict = {"fs_dev": {}, "sensor_limits": {}, **(read_json(HOST_FACTS) or {})}


def glances_get(base, path, ttl=3.0):
    """Short shared cache so several tiles hitting the same endpoint cost one request."""
    key = f"{base}/{path}"
    hit = _glances_cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    data, err = None, None
    if time.time() >= _glances_down.get(base, 0):
        try:
            data = get_json(key, timeout=4)
            _set_source(base, "glances", None)
            _glances_down.pop(base, None)
            _remember_glances(path, data)
        except urllib.error.HTTPError as e:
            if e.code == 404:          # Glances is up, it just has no such endpoint
                raise
            err = f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            err = str(getattr(e, "reason", "") or e) or type(e).__name__
        if err:
            _glances_down[base] = time.time() + GLANCES_RETRY
    if data is None:
        nd = netdata_for(base)
        if not nd:
            raise RuntimeError(f"Glances unreachable ({err or (_host_source.get(base) or {}).get('error')})")
        data = netdata_as_glances(nd, path)
        _set_source(base, "netdata", err or (_host_source.get(base) or {}).get("error"))
    _glances_cache[key] = (time.time(), data)
    return data


def _set_source(base, source, error):
    cur = _host_source.get(base) or {}
    if cur.get("source") != source:
        cur = {"since": time.time()}
        if source == "netdata":
            print(f"Glances unreachable ({error}); using Netdata for host metrics", flush=True)
        elif _host_source.get(base):
            print("Glances is back; using it for host metrics again", flush=True)
    _host_source[base] = {**cur, "source": source, "error": error}


def host_source():
    """{"source", "error", "since"} for the main Glances host (or None before the first read)."""
    u = widgets_doc().get("uptime") or {}
    base = f"{u['url'].rstrip('/')}/api/{u.get('version', 4)}" if u.get("url") else None
    return _host_source.get(base) if base else None


def _remember_glances(path, data):
    if path == "fs":
        new = {f.get("mnt_point"): f.get("device_name") for f in data}
        key = "fs_dev"
    elif path == "sensors":
        new = {x.get("label"): [x.get("warning"), x.get("critical")] for x in data}
        key = "sensor_limits"
    else:
        return
    if any(_glances_seen[key].get(k) != v for k, v in new.items()):
        _glances_seen[key].update(new)
        try:
            write_json(HOST_FACTS, _glances_seen)
        except OSError:
            pass


def netdata_for(base):
    """The configured Netdata widget's URL, if it runs on the same machine as this Glances."""
    nd = next((w for w in widgets_doc().get("widgets", {}).values() if w.get("type") == "netdata" and w.get("url")), None)
    if nd and urllib.parse.urlsplit(nd["url"]).hostname == urllib.parse.urlsplit(base).hostname:
        return nd["url"].rstrip("/")
    return None


ND_FILTER = ("system.cpu system.load system.ram system.uptime system.processes mem.available mem.swap net.* disk.* "
             "disk_space.* sensors.temperature_* app.*_cpu_utilization app.*_mem_usage app.*_processes app.*_threads")
ND_SKIP_MOUNTS = ("/run", "/tmp", "/dev", "/sys", "/proc", "/etc/pve", "/var/lib/lxcfs")
MiB, GiB = 1024**2, 1024**3
_nd_cache: dict = {}
_nd_apps: dict = {"t": None, "cpu_s": {}}   # integrated CPU seconds per app group (for averaged top lists)


def _nd(nd, path, ttl):
    hit = _nd_cache.get((nd, path))
    if hit and time.time() - hit[0] < (ttl if not isinstance(hit[1], Exception) else 10):
        if isinstance(hit[1], Exception):   # Netdata failed recently: don't make every request wait it out again
            raise hit[1]
        return hit[1]
    try:
        data = get_json(f"{nd}{path}", timeout=6)
    except Exception as e:
        _nd_cache[(nd, path)] = (time.time(), e)
        raise
    _nd_cache[(nd, path)] = (time.time(), data)
    return data


def nd_metrics(nd):
    return _nd(nd, f"/api/v1/allmetrics?format=json&filter={urllib.parse.quote(ND_FILTER)}", 2)


def nd_info(nd):
    return _nd(nd, "/api/v1/info", 3600)


def netdata_cores(nd):
    try:
        return int(nd_info(nd).get("cores_total") or 0) or None
    except Exception:  # noqa: BLE001
        return None


def netdata_as_glances(nd, path):
    """Answer one Glances v4 endpoint from Netdata's latest values (one bulk request, cached 2 s)."""
    m = nd_metrics(nd)

    def dims(chart):
        return {k: (v.get("value") or 0) for k, v in (m.get(chart) or {}).get("dimensions", {}).items()}

    def apps(suffix):
        out = {}
        for k in m:
            if k.startswith("app.") and k.endswith(suffix):
                out[k[4:-len(suffix)]] = sum(abs(x) for x in dims(k).values())
        return out

    if path == "cpu":
        d = dims("system.cpu")
        if not d:
            raise RuntimeError("Netdata has no system.cpu")
        return {"total": max(0.0, 100 - d.get("idle", 0)) if "idle" in d else sum(v for k, v in d.items() if k != "idle"),
                "iowait": d.get("iowait"), "user": d.get("user"), "system": d.get("system")}
    if path == "percpu":
        return []
    if path == "load":
        d = dims("system.load")
        return {"min1": d.get("load1", 0), "min5": d.get("load5", 0), "min15": d.get("load15", 0)}
    if path == "mem":
        ram = dims("system.ram")
        total = sum(ram.values()) * MiB
        avail = dims("mem.available").get("avail")
        avail = avail * MiB if avail is not None else (ram.get("free", 0) + ram.get("cached", 0) + ram.get("buffers", 0)) * MiB
        used = max(0.0, total - avail)
        return {"total": total, "available": avail, "used": used, "free": ram.get("free", 0) * MiB,
                "cached": ram.get("cached", 0) * MiB, "buffers": ram.get("buffers", 0) * MiB,
                "percent": round(used / total * 100, 1) if total else 0}
    if path == "memswap":
        d = dims("mem.swap")
        tot = (d.get("used", 0) + d.get("free", 0)) * MiB
        return {"total": tot, "used": d.get("used", 0) * MiB, "free": d.get("free", 0) * MiB,
                "percent": round(d.get("used", 0) * MiB / tot * 100, 1) if tot else 0}
    if path == "network":       # kilobits/s → bytes/s
        return [{"interface_name": k[4:], "bytes_recv_rate_per_sec": abs(dims(k).get("received", 0)) * 125,
                 "bytes_sent_rate_per_sec": abs(dims(k).get("sent", 0)) * 125} for k in m if k.startswith("net.")]
    if path == "diskio":        # KiB/s → bytes/s
        return [{"disk_name": k[5:], "read_bytes_rate_per_sec": abs(dims(k).get("reads", 0)) * 1024,
                 "write_bytes_rate_per_sec": abs(dims(k).get("writes", 0)) * 1024} for k in m if k.startswith("disk.")]
    if path == "sensors":
        out = []
        for k in m:
            x = re.match(r"^sensors\.temperature_(.+?)_temp(\d+)(?:_(.*?))?_input$", k)
            if not x:
                continue
            chip, n, rest = x.groups()
            label = (rest or "").replace("_", " ") or f"{chip.split('-')[0]} {int(n) - 1}"
            warn, crit = _glances_seen["sensor_limits"].get(label, (None, 100 if chip.startswith("coretemp") else None))
            out.append({"label": label, "value": dims(k).get("input", 0), "unit": "C", "type": "temperature_core",
                        "warning": warn, "critical": crit})
        return out
    if path == "fs":
        out = []
        for k in m:
            if not k.startswith("disk_space."):
                continue
            mnt = k[len("disk_space."):]
            if mnt.startswith(ND_SKIP_MOUNTS) and mnt not in _glances_seen["fs_dev"]:
                continue
            d = dims(k)
            used, free = d.get("used", 0) * GiB, d.get("avail", 0) * GiB
            out.append({"mnt_point": mnt, "device_name": _glances_seen["fs_dev"].get(mnt, ""), "fs_type": "",
                        "size": used + free + d.get("reserved_for_root", 0) * GiB, "used": used, "free": free,
                        "percent": round(used / (used + free) * 100, 1) if used + free else 0})
        return out
    if path == "processcount":
        procs, threads = apps("_processes"), apps("_threads")
        total = int(sum(procs.values()))
        running = int(dims("system.processes").get("running", 0))
        return {"total": total, "running": running, "sleeping": max(0, total - running), "thread": int(sum(threads.values()))}
    if path == "processlist":   # app groups stand in for processes
        now, cpu, mem = time.time(), apps("_cpu_utilization"), apps("_mem_usage")
        procs, threads = apps("_processes"), apps("_threads")
        dt = min(60.0, now - _nd_apps["t"]) if _nd_apps["t"] else 0.0
        _nd_apps["t"] = now
        total = sum(dims("system.ram").values()) * MiB or 1
        out = []
        for name, pct in cpu.items():
            if not procs.get(name):
                continue
            acc = _nd_apps["cpu_s"][name] = _nd_apps["cpu_s"].get(name, 0.0) + pct / 100 * dt
            rss = mem.get(name, 0) * MiB
            out.append({"pid": f"app:{name}", "name": name, "cpu_times": {"user": acc, "system": 0},
                        "memory_percent": rss / total * 100, "memory_info": {"rss": rss}, "num_threads": int(threads.get(name, 0)),
                        "username": "", "cmdline": [f"Netdata app group · {int(procs[name])} process{'es' if procs[name] != 1 else ''}"]})
        return out
    if path == "uptime":
        return dims("system.uptime").get("uptime", 0)
    if path == "system":
        info = nd_info(nd)
        return {"hostname": (info.get("mirrored_hosts") or [""])[0],
                "hr_name": " ".join(x for x in (info.get("os_name"), info.get("os_version")) if x)}
    if path == "quicklook":
        return {"cpu_name": (nd_info(nd).get("host_labels") or {}).get("_system_cpu_model", "")}
    raise RuntimeError(f"Netdata has no equivalent of Glances /{path}")


def _proc_name(p):
    if str(p.get("pid", "")).startswith("app:"):     # a Netdata app group: its name is already final
        return p.get("name") or "?"
    name = p.get("name") or ""
    cmd = p.get("cmdline") or []
    if (not name or name == "MainThread") and cmd:
        name = os.path.basename(cmd[0])
    if len(name) >= 15 and cmd:  # kernel truncates comm to 15 chars; recover it from the cmdline
        full = " ".join(cmd)
        if full.startswith(name):
            name = re.split(r"\s+-", full)[0][:32]
    return name or f"pid {p.get('pid')}"


def _pct(v):
    return f"{v:.2f}%" if v < 10 else f"{v:.1f}%"


def top_programs(by="cpu", limit=5, window=30, units="total"):
    """Programs (processes grouped by name). CPU is averaged over `window` seconds from each
    process's cumulative CPU time, so short bursts don't flash and idle work isn't hidden.
    units: "total" = % of the whole CPU (matches the CPU tile) · "core" = % of one core (like top)."""
    snaps = list(COLLECTOR.snaps)
    if not snaps:
        raise RuntimeError("collecting process data…")
    t1, s1 = snaps[-1]
    older = [(t, sn) for t, sn in snaps[:-1] if t1 - t <= window + SAMPLE_SEC / 2]
    base_t, base_s = older[0] if older else (snaps[-2] if len(snaps) > 1 else (None, None))
    groups: dict = {}
    for pid, (name, cpu_s, mem, rss, thr, user, cmd) in s1.items():
        g = groups.setdefault(name, {"name": name, "cpu": 0.0, "mem": 0.0, "rss": 0, "count": 0, "threads": 0, "user": user, "cmd": cmd})
        if base_s is not None and pid in base_s:
            g["cpu"] += max(0.0, cpu_s - base_s[pid][1])
        g["mem"] += mem
        g["rss"] += rss
        g["count"] += 1
        g["threads"] += thr
    dt = (t1 - base_t) if base_t else 0
    div = COLLECTOR.cores if units == "total" else 1
    for g in groups.values():
        g["cpu"] = g["cpu"] / dt * 100 / div if dt else 0.0
    key = "cpu" if by == "cpu" else "mem"
    return sorted(groups.values(), key=lambda g: -g[key])[:limit], dt, len(s1)


def recent_series(keys, minutes=30, points=45):
    """Last `minutes` of one metric (or the sum of several) from the history store."""
    keys = [keys] if isinstance(keys, str) else keys
    _, data = HIST.series(keys, time.time() - minutes * 60, points)
    merged: dict = {}
    for k in keys:
        for b, v in data[k]:
            merged[b] = merged.get(b, 0) + v
    out = [round(merged[b], 2) for b in sorted(merged)]
    return out if len(out) > 1 else None


def guess_disk(fs, fslist, phys):
    """Physical disk behind a mount: named in the device (encrypted-sda → sda); otherwise, for
    LVM roots like /dev/mapper/pve-root, the disk that holds /boot/efi."""
    dev = fs.get("device_name", "")
    direct = [n for n in phys if n in dev]
    if direct:
        return direct[0]
    boot = next((f for f in fslist if f.get("mnt_point") in ("/boot/efi", "/boot")), None)
    return next((n for n in phys if boot and n in boot.get("device_name", "")), phys[0] if phys else None)


def w_glances(wid, w):
    base = f"{w['url'].rstrip('/')}/api/{w.get('version', 4)}"
    out = _w_glances(base, w)
    if (_host_source.get(base) or {}).get("source") == "netdata":
        out["via"] = "Netdata"
    return out


def _w_glances(base, w):
    m = w.get("metric", "cpu")
    if m in ("top:cpu", "top:mem"):
        by, units = m[4:], w.get("units", "total")
        top, dt, n = top_programs(by, int(w.get("limit", 5)), int(w.get("window", 30)), units)
        rows = [{"name": g["name"], "count": g["count"], "detail": g["cmd"], "pct": round(g[by], 3), "value": _pct(g[by]),
                 "extra": size(g["rss"]) if by == "mem" else f"{g['mem']:.1f}% mem"} for g in top]
        netdata = (_host_source.get(base) or {}).get("source") == "netdata"
        summary = f"{dt:.0f}s avg · % of {'CPU' if units == 'total' else 'one core'}" if by == "cpu" else f"{n} {'app groups' if netdata else 'processes'}"
        return {"list": rows, "summary": summary}
    if m == "cpu":
        v = glances_get(base, "cpu")["total"]
        cores = [c.get("total", 0) for c in glances_get(base, "percpu")]
        load = glances_get(base, "load")
        name = ""
        try:
            name = glances_get(base, "quicklook", ttl=600).get("cpu_name", "")
            name = re.sub(r"\(R\)|\(TM\)|CPU|@.*|Intel|AMD|Core|Processor", "", name).strip()
            name = re.sub(r"\s+", " ", name)
        except Exception:
            pass
        sub = " · ".join(x for x in (name, f"{len(cores) or COLLECTOR.cores} threads") if x)
        return {"value": f"{v:.0f}", "unit": "%", "sub": sub, "pct": v, "series": recent_series("cpu"), "cores": cores,
                "meta": [["Load", f"{load['min1']:.2f}  {load['min5']:.2f}  {load['min15']:.2f}"]]}
    if m == "memory":
        mem = glances_get(base, "mem")
        t = mem["total"] or 1
        cache = max(0, mem.get("available", 0) - mem.get("free", 0)) / t * 100
        meta = [["Avail", size(mem.get("available", 0))]]
        try:
            meta.insert(0, ["Swap", f"{glances_get(base, 'memswap')['percent']:.0f}%"])
        except Exception:
            pass
        return {"value": f"{mem['percent']:.0f}", "unit": "%", "sub": f"{size(mem['used'])} / {size(t)}", "pct": mem["percent"],
                "segments": [{"pct": mem["percent"], "tone": "main", "label": "Used"},
                             {"pct": min(cache, 100 - mem["percent"]), "tone": "soft", "label": "Cache"}],
                "series": recent_series("mem"), "meta": meta}
    if m.startswith("fs:"):
        mnt = m[3:]
        fslist = glances_get(base, "fs")
        fs = next((f for f in fslist if f.get("mnt_point") == mnt), None)
        if not fs:
            raise RuntimeError(f"mount {mnt} not found")
        io = {d.get("disk_name"): d for d in glances_get(base, "diskio")}
        disk = w.get("disk") or guess_disk(fs, fslist, [n for n in io if PHYS_DISK.match(n or "")])
        d = io.get(disk) or {}
        meta = [["Free", size(fs.get("free", 0))]]
        if d:
            meta += [["R", rate(d.get("read_bytes_rate_per_sec") or 0)], ["W", rate(d.get("write_bytes_rate_per_sec") or 0)]]
        return {"value": f"{fs['percent']:.0f}", "unit": "%", "sub": f"{size(fs['used'])} / {size(fs['size'])}", "pct": fs["percent"],
                "series": recent_series([f"io:{disk}:r", f"io:{disk}:w"]) if disk else None, "seriesLabel": f"{disk} I/O",
                "meta": meta}
    if m.startswith("sensor:"):
        label = m[7:]
        sensors = glances_get(base, "sensors")
        s = next((x for x in sensors if x.get("label") == label), None)
        if not s:
            raise RuntimeError(f"sensor {label} not found")
        unit = "°C" if s.get("unit") in ("C", "°C") else s.get("unit", "")
        crit = s.get("critical") if 0 < (s.get("critical") or 0) < 200 else 100
        warn = s.get("warning") if 0 < (s.get("warning") or 0) < 200 else None
        cores = [x["value"] for x in sensors if str(x.get("label", "")).startswith("Core ")]
        meta = [["Hottest core", f"{max(cores):.0f}{unit}"]] if cores else []
        meta.append(["Crit", f"{crit:.0f}{unit}"])
        return {"value": f"{s['value']:.0f}", "unit": unit, "sub": label, "pct": s["value"] / (crit or 100) * 100,
                "warn": (warn or crit * 0.85) / (crit or 100) * 100, "series": recent_series(f"temp:{label}"), "meta": meta}
    if m == "process":
        p = glances_get(base, "processcount")
        return {"value": str(p["total"]), "unit": "", "sub": f"{p.get('thread', 0)} threads", "series": recent_series("procs"),
                "meta": [["Sleeping", str(p.get("sleeping", 0))], ["Running", str(p.get("running", 0))]]}
    raise RuntimeError(f"unknown glances metric {m}")


def w_smart(wid, w):
    if COLLECTOR.state.get("disks") is None:
        COLLECTOR.smart()
    disks = COLLECTOR.state.get("disks") or []
    ok = sum(d.get("health") in ("PASSED", "OK") for d in disks)
    return {"disks": disks, "summary": f"{ok}/{len(disks)} healthy"}


ADAPTERS = {"smart": w_smart, "proxmox": w_proxmox, "portainer": w_portainer, "tailscale": w_tailscale, "adguard": w_adguard,
            "uptimekuma": w_uptimekuma, "netdata": w_netdata, "speedtest": w_speedtest,
            "qbittorrent": w_qbittorrent, "glances": w_glances}


OVERRIDES = {"limit": lambda v: max(1, min(50, int(v))), "window": lambda v: max(10, min(300, int(v))),
             "units": lambda v: v if v in ("total", "core") else "total"}


def widget_data(wid, query=None):
    """query: per-card display options sent by the browser (limit / window / units)."""
    opts = {}
    for k, conv in OVERRIDES.items():
        try:
            if (query or {}).get(k):
                opts[k] = conv(query[k])
        except ValueError:
            pass
    key = f"{wid}:{json.dumps(opts, sort_keys=True)}"
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < CACHE_TTL:
            return hit[1]
    w = widgets_doc().get("widgets", {}).get(wid)
    if not w:
        raise LookupError(f"no widget '{wid}' in widgets.json")
    fn = ADAPTERS.get(w.get("type"))
    if not fn:
        raise LookupError(f"unsupported widget type '{w.get('type')}'")
    data = fn(wid, {**w, **opts})
    with _lock:
        _cache[key] = (time.time(), data)
    return data


def uptime_seconds():
    u = widgets_doc().get("uptime")
    if not u:
        raise LookupError("no uptime source in widgets.json")
    base = f"{u['url'].rstrip('/')}/api/{u.get('version', 4)}"
    # Netdata reads /proc/uptime directly; Glances derives uptime from local wall-clock time, which
    # comes out an hour off after a daylight-saving change. Prefer Netdata when it's on the same host.
    nd = netdata_for(base)
    if nd:
        try:
            up = netdata_as_glances(nd, "uptime")
            if up:
                return float(up)
        except Exception:  # noqa: BLE001
            pass
    raw = glances_get(base, "uptime", ttl=5)
    if isinstance(raw, (int, float)):
        return float(raw)
    m = re.search(r"(?:(\d+) days?, )?(\d+):(\d+):(\d+)", str(raw))
    if not m:
        raise RuntimeError(f"can't parse uptime {raw!r}")
    d, h, mi, s = (int(x or 0) for x in m.groups())
    return d * 86400 + h * 3600 + mi * 60 + s


def layout_hosts():
    """Hosts the server may contact on the browser's behalf: services + bookmarks in the saved layout."""
    layout = read_json(LAYOUT_FILE) or {}
    hrefs = [it.get("href") for cat in layout.get("categories", []) for it in cat.get("items", [])]
    hrefs += [b.get("href") for g in layout.get("bookmarks", []) for b in g.get("items", [])]
    return {urllib.parse.urlsplit(h).netloc for h in hrefs if h}


def check(url):
    """Up = the service answered with any HTTP status below 500 (redirects are followed;
    401/403/404 still mean the host is alive)."""
    t0 = time.perf_counter()
    code, err = None, None
    try:
        with request(url, timeout=6) as r:
            code = r.status
    except urllib.error.HTTPError as e:
        code = e.code
    except urllib.error.URLError as e:
        err = str(e.reason)
    except Exception as e:  # noqa: BLE001
        err = type(e).__name__
    ok = code is not None and code < 500
    out = {"ok": ok, "ms": round((time.perf_counter() - t0) * 1000), "status": code}
    if not ok:
        out["err"] = err or f"HTTP {code}"
    return out


def ping_history(url, n=30):
    up = HIST.recent(f"up:{url}", n)
    ms = dict(HIST.recent(f"ping:{url}", n))
    return [ms.get(ts) if v else None for ts, v in up]


def ping(url):
    if urllib.parse.urlsplit(url).netloc not in layout_hosts():
        raise PermissionError("url is not a service in the saved layout")
    cached = COLLECTOR.pings.get(url)
    res = cached if cached and time.time() - cached["at"] < 45 else check(url)
    hist = ping_history(url) or [res["ms"] if res["ok"] else None]
    return {**{k: v for k, v in res.items() if k != "at"}, "history": hist}


_favicons: dict = {}


def _icon_links(page, base):
    found = []
    for tag in re.findall(r"<link\b[^>]*>", page, re.I):
        rel = re.search(r"""rel\s*=\s*["']?([^"'>]+)""", tag, re.I)
        href = re.search(r"""href\s*=\s*["']([^"']+)""", tag, re.I)
        if not (rel and href) or "icon" not in rel.group(1).lower() or href.group(1).startswith("data:"):
            continue
        url = urllib.parse.urljoin(base, htmllib.unescape(href.group(1)))
        sizes = re.search(r"""sizes\s*=\s*["']?(\d+)""", tag, re.I)
        score = 1000 if url.lower().split("?")[0].endswith(".svg") else min(int(sizes.group(1)), 256) if sizes else \
            (180 if "apple" in rel.group(1).lower() else 32)
        found.append((score, url))
    return [u for _, u in sorted(found, reverse=True)]


# ── icon disk cache ──────────────────────────────────────────────────────────
def _cache_paths(key):
    h = hashlib.sha1(key.encode()).hexdigest()
    return os.path.join(ICON_CACHE, h), os.path.join(ICON_CACHE, h + ".json")


def cache_get(key):
    """(data, ctype, age_seconds) from the icon cache, or None."""
    data_p, meta_p = _cache_paths(key)
    meta = read_json(meta_p)
    if not meta or not os.path.isfile(data_p):
        return None
    with open(data_p, "rb") as fh:
        return fh.read(), meta["ctype"], time.time() - meta["fetched"]


def cache_put(key, data, ctype):
    data_p, meta_p = _cache_paths(key)
    os.makedirs(ICON_CACHE, exist_ok=True)
    with open(data_p + ".tmp", "wb") as fh:
        fh.write(data)
    os.replace(data_p + ".tmp", data_p)
    write_json(meta_p, {"key": key, "ctype": ctype, "fetched": time.time()})


def cached(key, fetch):
    """Fresh cached copy, else fetch() and store it; if fetching fails, fall back to a stale copy."""
    hit = cache_get(key)
    if hit and hit[2] < ICON_FRESH:
        return hit[0], hit[1]
    try:
        data, ctype = fetch()
    except Exception:
        if hit:
            return hit[0], hit[1]
        raise
    cache_put(key, data, ctype)
    return data, ctype


def favicon(url):
    """Find a site's best icon (from its HTML <link rel=icon>, else /favicon.ico).
    Kept in the icon cache on disk; misses are remembered for 24 h."""
    parts = urllib.parse.urlsplit(url)
    if parts.netloc not in layout_hosts():
        raise PermissionError("url is not in the saved layout")
    hit = _favicons.get(parts.netloc)
    if hit and hit[1] is None and time.time() - hit[0] < 86400:
        raise LookupError("no favicon")
    try:
        return cached(f"favicon:{parts.netloc}", lambda: _find_favicon(url))
    except LookupError:
        _favicons[parts.netloc] = (time.time(), None, None)
        raise


def _find_favicon(url):
    parts = urllib.parse.urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    candidates = []
    for page_url in dict.fromkeys((url, origin + "/")):
        try:
            with request(page_url, timeout=6) as r:
                if "html" in (r.headers.get_content_type() or ""):
                    candidates += _icon_links(r.read(500_000).decode("utf-8", "ignore"), r.geturl())
            if candidates:
                break
        except Exception:  # noqa: BLE001
            continue
    for icon_url in candidates + [origin + "/favicon.ico"]:
        try:
            with request(icon_url, timeout=6) as r:
                data, ctype = r.read(1_000_000), r.headers.get_content_type()
            if data and (ctype.startswith("image/") or icon_url.lower().endswith(".ico")) and not data.lstrip()[:15].lower().startswith(b"<!doctype"):
                return data, ctype if ctype.startswith("image/") else "image/x-icon"
        except Exception:  # noqa: BLE001
            continue
    raise LookupError("no favicon")


# Icon packs the front end uses (dashboard-icons, Material Design Icons, Simple Icons).
ICON_CDN = re.compile(r"^https://cdn\.jsdelivr\.net/(gh/homarr-labs/dashboard-icons/(?:png|svg|webp)/|npm/@mdi/svg@[\w.]+/svg/|npm/simple-icons@[\w.]+/icons/)[\w.@-]+\.(png|svg|webp)$")


def layout_icon_urls():
    """Absolute icon URLs set in the saved layout (header logo + every card)."""
    layout = read_json(LAYOUT_FILE) or {}
    icons = [layout.get("icon")] + [it.get("icon") for cat in layout.get("categories", []) for it in cat.get("items", [])]
    return {i for i in icons if isinstance(i, str) and i.startswith(("http://", "https://"))}


def proxied_image(url):
    """An icon image served same-origin from the disk cache: icon-pack files on jsDelivr, or a
    custom icon URL saved in the layout. Same-origin lets the browser read its colours (for the
    glow), and the cache keeps icons working when the internet is down."""
    if not ICON_CDN.match(url) and url not in layout_icon_urls():
        raise PermissionError("not an icon-pack URL or an icon in the saved layout")

    def fetch():
        try:
            with request(url, timeout=8) as r:
                data, ctype = r.read(2_000_000), r.headers.get_content_type()
        except urllib.error.HTTPError as e:
            raise LookupError(f"icon HTTP {e.code}") from e
        if not ctype.startswith("image/"):
            ext = os.path.splitext(urllib.parse.urlsplit(url).path)[1].lower()
            ctype = ICON_TYPES.get(ext, "")
        if not data or not ctype or data.lstrip()[:15].lower().startswith(b"<!doctype"):
            raise LookupError("not an image")
        return data, ctype

    return cached(f"image:{url}", fetch)


def list_icons():
    try:
        names = sorted(os.listdir(ICONS_DIR))
    except FileNotFoundError:
        return []
    return [f"/icons/{urllib.parse.quote(n)}" for n in names
            if os.path.splitext(n)[1].lower() in ICON_TYPES and not n.startswith(".")]


def mask(w):
    return {k: (MASK if k in SECRET_KEYS and v else v) for k, v in w.items()}


# ── layout versions ──────────────────────────────────────────────────────────
def save_layout(cfg):
    """Write the layout, keeping the previous one in data/versions/ (last KEEP_VERSIONS)."""
    old = read_json(LAYOUT_FILE)
    if old and old != cfg:
        write_json(os.path.join(VERSIONS_DIR, f"{int(time.time() * 1000)}.json"), old)
        for f in sorted(os.listdir(VERSIONS_DIR))[:-KEEP_VERSIONS]:
            os.remove(os.path.join(VERSIONS_DIR, f))
    write_json(LAYOUT_FILE, cfg)


def list_versions():
    try:
        names = sorted((f for f in os.listdir(VERSIONS_DIR) if f.endswith(".json")), reverse=True)
    except FileNotFoundError:
        return []
    out = []
    for f in names:
        d = read_json(os.path.join(VERSIONS_DIR, f)) or {}
        cats = d.get("categories", [])
        out.append({"id": f[:-5], "ts": int(f[:-5]) / 1000, "title": d.get("title", ""),
                    "categories": len(cats), "items": sum(len(c.get("items", [])) for c in cats)})
    return out


# ── history store ────────────────────────────────────────────────────────────
class History:
    """SAMPLE_SEC samples for 24 h (table raw), then 5-minute averages for HISTORY_DAYS (table agg)."""

    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=10)
        self.lock = threading.Lock()
        with self.lock:
            self.db.executescript("""
                PRAGMA journal_mode=WAL;
                PRAGMA synchronous=NORMAL;
                CREATE TABLE IF NOT EXISTS raw (ts INTEGER NOT NULL, key TEXT NOT NULL, v REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS raw_key_ts ON raw (key, ts);
                CREATE TABLE IF NOT EXISTS agg (ts INTEGER NOT NULL, key TEXT NOT NULL, v REAL NOT NULL,
                                                n INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (key, ts)) WITHOUT ROWID;
            """)
            # n = how many raw samples a 5-minute row stands for, so averages over mixed ranges weigh
            # each period by time, not by row count (databases from before this column get n = 1)
            if "n" not in [c[1] for c in self.db.execute("PRAGMA table_info(agg)")]:
                self.db.execute("ALTER TABLE agg ADD COLUMN n INTEGER NOT NULL DEFAULT 1")
                self.db.commit()

    def add(self, ts, values):
        rows = [(ts, k, float(v)) for k, v in values.items() if isinstance(v, (int, float))]
        with self.lock:
            self.db.executemany("INSERT INTO raw VALUES (?, ?, ?)", rows)
            self.db.commit()

    def compact(self):
        cutoff = (int(time.time()) - 86400) // 300 * 300
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO agg (ts, key, v, n) SELECT ts / 300 * 300 AS b, key, AVG(v), COUNT(*) FROM raw "
                            "WHERE ts < ? GROUP BY key, b", (cutoff,))
            self.db.execute("DELETE FROM raw WHERE ts < ?", (cutoff,))
            self.db.execute("DELETE FROM agg WHERE ts < ?", (int(time.time()) - HISTORY_DAYS * 86400,))
            self.db.commit()

    def _union(self):
        return "(SELECT ts, v, n FROM agg WHERE key = ? AND ts >= ? UNION ALL SELECT ts, v, 1 AS n FROM raw WHERE key = ? AND ts >= ?)"

    def series(self, keys, since, points=300):
        since = int(since)
        bucket = max(SAMPLE_SEC, int((time.time() - since) / max(1, points)) // SAMPLE_SEC * SAMPLE_SEC)
        out = {}
        with self.lock:
            for k in keys:
                out[k] = [[b, round(v, 3)] for b, v in self.db.execute(
                    f"SELECT ts / ? * ? AS b, SUM(v * n) / SUM(n) FROM {self._union()} GROUP BY b ORDER BY b",
                    (bucket, bucket, k, since, k, since))]
        return bucket, out

    def stats(self, key, since):
        with self.lock:
            return self.db.execute(f"SELECT SUM(v * n) / SUM(n), SUM(n) FROM {self._union()}", (key, int(since), key, int(since))).fetchone()

    def recent(self, key, n):
        with self.lock:
            rows = self.db.execute("SELECT ts, v FROM raw WHERE key = ? ORDER BY ts DESC LIMIT ?", (key, n)).fetchall()
        return rows[::-1]

    def timeline(self, key, since):
        """[(ts, v)] from `since`: 5-minute rows for the part older than the raw window, then raw samples."""
        with self.lock:
            first_raw = self.db.execute("SELECT MIN(ts) FROM raw WHERE key = ?", (key,)).fetchone()[0] or time.time()
            older = self.db.execute("SELECT ts, v FROM agg WHERE key = ? AND ts >= ? AND ts < ? ORDER BY ts",
                                    (key, int(since), int(first_raw))).fetchall()
            return older + self.db.execute("SELECT ts, v FROM raw WHERE key = ? AND ts >= ? ORDER BY ts", (key, int(since))).fetchall()


# ── disk health (SMART via Proxmox) ──────────────────────────────────────────
def parse_smart(info, smart):
    d = {"dev": info.get("devpath"), "type": info.get("type"), "model": (info.get("model") or "").strip(),
         "size": size(info.get("size") or 0), "used": info.get("used"),
         "health": info.get("health") or smart.get("health") or "UNKNOWN",
         "life": info.get("wearout") if isinstance(info.get("wearout"), (int, float)) else None,
         "temp": None, "hours": None, "written": None, "errors": 0}
    if smart.get("type") == "text":  # NVMe: smartctl text block
        t = smart.get("text", "")

        def grab(label):
            m = re.search(re.escape(label) + r":\s*([\d,]+)", t)
            return int(m.group(1).replace(",", "")) if m else None

        d["temp"], d["hours"], d["errors"] = grab("Temperature"), grab("Power On Hours"), grab("Media and Data Integrity Errors") or 0
        w = re.search(r"Data Units Written:\s*[\d,]+\s*\[([^\]]+)\]", t)
        d["written"] = w.group(1).strip() if w else None
        used = grab("Percentage Used")
        if d["life"] is None and used is not None:
            d["life"] = max(0, 100 - used)
    else:  # SATA: attribute table
        attrs = {int(a["id"]): a for a in smart.get("attributes") or [] if str(a.get("id", "")).strip().isdigit()}

        def raw(i):
            m = re.match(r"\d+", str((attrs.get(i) or {}).get("raw", "")).strip())
            return int(m.group()) if m else None

        d["temp"] = raw(194) or raw(190)
        d["hours"] = raw(9)
        d["errors"] = sum(raw(i) or 0 for i in (5, 187, 197, 198))
        # Silicon Motion controllers report wear as average erase count (167) against the rated
        # P/E cycles (168); that's more precise than the rounded "remaining life" attribute.
        avg_pe, spec_pe = raw(167), raw(168)
        if avg_pe is not None and spec_pe and 100 <= spec_pe <= 100_000:
            d["life"] = round(max(0.0, 100 - avg_pe / spec_pe * 100), 1)
            d["pe"] = f"{avg_pe} / {spec_pe}"
        lw, name = raw(241), (attrs.get(241) or {}).get("name", "")
        if lw is not None:
            unit = 1024**3 if "GiB" in name else 32 * 1024**2 if "32MiB" in name else 512
            # Host writes can't meaningfully exceed what the flash has physically absorbed
            # (average erase count × capacity). smartctl's generic name for 241 says GiB, but many
            # Silicon Motion drives count 32 MiB units; when GiB is physically impossible, use that.
            nand = (avg_pe or 0) * (info.get("size") or 0)
            if unit == 1024**3 and nand and lw * unit > 2 * nand and lw * 32 * 1024**2 <= 2 * nand:
                unit = 32 * 1024**2
            d["written"] = size(lw * unit)
        if d["life"] is None:
            for i in (231, 233, 169, 202):
                if i in attrs and str(attrs[i].get("normalized", "")).isdigit():
                    d["life"] = int(attrs[i]["normalized"])
                    break
    return d


# ── background collector ─────────────────────────────────────────────────────
class Collector(threading.Thread):
    def __init__(self, hist):
        super().__init__(daemon=True, name="collector")
        self.h = hist
        self.snaps = deque()   # (time, {pid: (name, cpu_seconds, mem%, rss, threads, user, cmd)}), ~5 min
        self.state = {}
        self.pings = {}
        self.errors = {}
        self.cores = 1

    @staticmethod
    def widget_of(kind):
        return next((w for w in widgets_doc().get("widgets", {}).values() if w.get("type") == kind), None)

    @staticmethod
    def glances_base():
        u = widgets_doc().get("uptime") or {}
        return f"{u['url'].rstrip('/')}/api/{u.get('version', 4)}" if u.get("url") else None

    @staticmethod
    def pve(pm):
        return pm["url"].rstrip("/") + "/api2/json", {"Authorization": f"PVEAPIToken={pm['username']}={pm['password']}"}

    def run(self):
        jobs = (("sample", SAMPLE_SEC, self.sample), ("ping", 30, self.ping_all), ("slow", 30, self.slow),
                ("smart", 900, self.smart), ("compact", 3600, self.h.compact))
        last: dict = {}
        while True:
            t0 = time.time()
            for name, every, fn in jobs:
                if t0 - last.get(name, 0) < every - 0.5:
                    continue
                last[name] = t0
                try:
                    fn()
                    self.errors.pop(name, None)
                except Exception as e:  # noqa: BLE001 — keep collecting whatever else works
                    self.errors[name] = f"{type(e).__name__}: {e}"
            time.sleep(max(1.0, SAMPLE_SEC - (time.time() - t0)))

    def sample(self):
        """One history row per SAMPLE_SEC. Host metrics and Proxmox guests are collected
        independently, so one source being down doesn't stop the other being recorded."""
        ts, v, failed = int(time.time()), {}, []
        for name, part in (("host", self._sample_host), ("guests", self._sample_guests)):
            try:
                part(v)
            except Exception as e:  # noqa: BLE001
                failed.append(f"{name}: {type(e).__name__}: {e}")
        self.h.add(ts, v)
        if failed:
            raise RuntimeError("; ".join(failed))

    def _sample_host(self, v):
        base = self.glances_base()
        if not base:
            return
        cpu = glances_get(base, "cpu", ttl=1)
        v["cpu"], v["iowait"] = cpu.get("total"), cpu.get("iowait")
        per = glances_get(base, "percpu", ttl=1)
        nd = None if per else netdata_for(base)
        self.cores = len(per) or (nd and netdata_cores(nd)) or self.cores
        for c in per:
            v[f"core:{c['cpu_number']}"] = c.get("total")
        load = glances_get(base, "load", ttl=1)
        v["load:1"], v["load:5"], v["load:15"] = load.get("min1"), load.get("min5"), load.get("min15")
        mem = glances_get(base, "mem", ttl=1)
        v["mem"] = mem.get("percent")
        try:
            v["swap"] = glances_get(base, "memswap", ttl=1).get("percent")
        except Exception:  # noqa: BLE001
            pass
        net = [n for n in glances_get(base, "network", ttl=1) if n.get("interface_name") not in (None, "lo")]
        for n in net:
            v[f"net:{n['interface_name']}:rx"] = n.get("bytes_recv_rate_per_sec")
            v[f"net:{n['interface_name']}:tx"] = n.get("bytes_sent_rate_per_sec")
        disks = [d for d in glances_get(base, "diskio", ttl=1) if PHYS_DISK.match(d.get("disk_name") or "")]
        for d in disks:
            v[f"io:{d['disk_name']}:r"] = d.get("read_bytes_rate_per_sec")
            v[f"io:{d['disk_name']}:w"] = d.get("write_bytes_rate_per_sec")
        sensors = [x for x in glances_get(base, "sensors", ttl=1)
                   if x.get("type") == "temperature_core" and isinstance(x.get("value"), (int, float)) and x["value"] > 0]
        for x in sensors:
            v[f"temp:{x['label']}"] = x["value"]
        fs = glances_get(base, "fs", ttl=1)
        for f in fs:
            v[f"fs:{f['mnt_point']}"] = f.get("percent")
        pc = glances_get(base, "processcount", ttl=1)
        v["procs"], v["threads"] = pc.get("total"), pc.get("thread")

        snap = {}
        for p in glances_get(base, "processlist", ttl=1):
            ct = p.get("cpu_times") or {}
            mi = p.get("memory_info") or {}
            snap[p["pid"]] = (_proc_name(p),
                              (ct.get("user", 0) + ct.get("system", 0)) if isinstance(ct, dict) else sum(ct[:2]),
                              p.get("memory_percent") or 0, (mi.get("rss", 0) if isinstance(mi, dict) else (mi[0] if mi else 0)) or 0,
                              p.get("num_threads") or 0, p.get("username") or "", " ".join(p.get("cmdline") or [])[:200])
        now = time.time()
        self.snaps.append((now, snap))
        while self.snaps and now - self.snaps[0][0] > 330:
            self.snaps.popleft()

        self.state.update(sampled=now, cpu=cpu.get("total"), mem=mem.get("percent"), swap=v.get("swap"),
                          mem_used=mem.get("used"), mem_total=mem.get("total"), load=[v["load:1"], v["load:5"], v["load:15"]],
                          cores_now=[c.get("total") for c in per], procs=v["procs"], threads=v["threads"],
                          ifaces=[n["interface_name"] for n in net], disks_io=[d["disk_name"] for d in disks],
                          sensors=[{"label": x["label"], "value": x["value"], "warn": x.get("warning"), "crit": x.get("critical")} for x in sensors],
                          mounts=[{"mnt": f["mnt_point"], "pct": f.get("percent"), "used": f.get("used"), "size": f.get("size"),
                                   "fs": f.get("fs_type"), "dev": f.get("device_name")} for f in fs])

    def _sample_guests(self, v):
        pm = self.widget_of("proxmox")
        if pm:
            url, auth = self.pve(pm)
            res = get_json(f"{url}/cluster/resources", auth)["data"]
            guests = []
            for r in res:
                if r.get("type") not in ("lxc", "qemu") or r.get("template"):
                    continue
                vid = r.get("vmid")
                nic = f"veth{vid}i0" if r["type"] == "lxc" else f"tap{vid}i0"
                g = {"vmid": vid, "name": r.get("name"), "type": r["type"], "status": r.get("status"), "node": r.get("node"),
                     "cpu": (r.get("cpu") or 0) * 100, "maxcpu": r.get("maxcpu"), "mem": r.get("mem") or 0,
                     "maxmem": r.get("maxmem") or 0, "disk": r.get("disk") or 0, "maxdisk": r.get("maxdisk") or 0,
                     "uptime": r.get("uptime") or 0, "rx": v.get(f"net:{nic}:tx"), "tx": v.get(f"net:{nic}:rx")}
                guests.append(g)
                v[f"guest:{vid}:cpu"] = g["cpu"]
                v[f"guest:{vid}:mem"] = g["mem"] / g["maxmem"] * 100 if g["maxmem"] else None
            self.state["guests"] = sorted(guests, key=lambda g: g["vmid"])

    def slow(self):
        base = self.glances_base()
        if base and "system" not in self.state:
            sysinfo = glances_get(base, "system", ttl=60)
            ql = glances_get(base, "quicklook", ttl=60)
            self.state["system"] = {"hostname": sysinfo.get("hostname"), "os": sysinfo.get("hr_name") or sysinfo.get("os_name"),
                                    "cpu_name": re.sub(r"\s+", " ", re.sub(r"\(R\)|\(TM\)|CPU|@.*", "", ql.get("cpu_name", ""))).strip()}
        pt = self.widget_of("portainer")
        if pt:
            cs = get_json(f"{pt['url'].rstrip('/')}/api/endpoints/{pt['env']}/docker/containers/json?all=1", {"X-API-Key": pt["key"]})
            self.state["containers"] = sorted(({"name": (c.get("Names") or ["?"])[0].lstrip("/"), "image": c.get("Image"),
                                                "state": c.get("State"), "status": c.get("Status")} for c in cs), key=lambda c: c["name"])

    def ping_all(self):
        layout = read_json(LAYOUT_FILE) or {}
        services = [(it.get("name"), it["href"]) for cat in layout.get("categories", []) for it in cat.get("items", []) if it.get("href")]
        self.state["services"] = services
        if not services:
            return
        with concurrent.futures.ThreadPoolExecutor(8) as ex:
            results = list(ex.map(lambda sv: check(sv[1]), services))
        ts, v = int(time.time()), {}
        for (_, url), r in zip(services, results):
            self.pings[url] = {**r, "at": time.time()}
            v[f"up:{url}"] = 1 if r["ok"] else 0
            if r["ok"]:
                v[f"ping:{url}"] = r["ms"]
        self.h.add(ts, v)

    def smart(self):
        pm = self.widget_of("proxmox")
        if not pm:
            self.state["disks"] = []
            return
        url, auth = self.pve(pm)
        node = pm.get("node") or get_json(f"{url}/nodes", auth)["data"][0]["node"]
        out = []
        for info in get_json(f"{url}/nodes/{node}/disks/list", auth)["data"]:
            try:
                sm = get_json(f"{url}/nodes/{node}/disks/smart?disk={urllib.parse.quote(info['devpath'])}", auth)["data"]
            except Exception:  # noqa: BLE001
                sm = {}
            out.append(parse_smart(info, sm))
        self.state["disks"] = out


def service_report(rng):
    since = time.time() - rng
    out = []
    for name, url in COLLECTOR.state.get("services", []):
        up, n = HIST.stats(f"up:{url}", since)
        ms, _ = HIST.stats(f"ping:{url}", since)
        outages, start = [], None
        # older periods are 5-minute averages: a bucket that was down more than half the time counts as down
        for ts, v in HIST.timeline(f"up:{url}", since) + [(time.time(), 1)]:
            if v < 0.5 and start is None:
                start = ts
            elif v >= 0.5 and start is not None:
                outages.append({"start": start, "end": ts, "minutes": round((ts - start) / 60, 1)})
                start = None
        last = COLLECTOR.pings.get(url) or {}
        out.append({"name": name, "url": url, "host": urllib.parse.urlsplit(url).netloc, "uptime": None if up is None else round(up * 100, 2),
                    "samples": n, "avg_ms": None if ms is None else round(ms), "ok": last.get("ok"), "ms": last.get("ms"),
                    "status": last.get("status"), "outages": outages[-10:]})
    return out


def nerd_snapshot():
    st = COLLECTOR.state
    top, dt, n = top_programs("cpu", 25, 30, "total") if COLLECTOR.snaps else ([], 0, 0)
    try:
        up = uptime_seconds()
    except Exception:  # noqa: BLE001
        up = None
    return {
        "host": {**st.get("system", {}), "cores": COLLECTOR.cores, "uptime": up, "load": st.get("load"), "cpu": st.get("cpu"),
                 "mem": st.get("mem"), "swap": st.get("swap"), "mem_used": st.get("mem_used"), "mem_total": st.get("mem_total"),
                 "cores_now": st.get("cores_now"), "procs": st.get("procs"), "threads": st.get("threads")},
        "guests": st.get("guests", []), "containers": st.get("containers", []), "disks": st.get("disks") or [],
        "sensors": st.get("sensors", []), "mounts": st.get("mounts", []),
        "ifaces": st.get("ifaces", []), "disks_io": st.get("disks_io", []),
        "procs": [{"name": g["name"], "count": g["count"], "cpu": round(g["cpu"], 3), "mem": round(g["mem"], 2), "rss": g["rss"],
                   "rss_h": size(g["rss"]), "threads": g["threads"], "user": g["user"], "cmd": g["cmd"]} for g in top],
        "proc_window": round(dt), "proc_count": n,
        "sample_sec": SAMPLE_SEC, "history_days": HISTORY_DAYS, "errors": COLLECTOR.errors, "host_source": host_source(),
    }


HIST = History(DB_FILE)
COLLECTOR = Collector(HIST)


# ── HTTP handler ─────────────────────────────────────────────────────────────
GZIP_EXTS = (".js", ".css", ".html", ".json", ".svg", ".webmanifest")
GZ_CACHE = {}                      # file path → (mtime_ns, gzipped bytes)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def end_headers(self):
        # Page files: browsers must revalidate (cheap 304 via Last-Modified), so updates show on reload.
        if not self.path.startswith(("/api/", "/icons/")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/"):
            super().log_message(fmt, *args)

    def send_image(self, data, ctype, max_age):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", f"public, max-age={max_age}")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")  # SVGs can't run script
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 2_000_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"null")

    def edit_ok(self):
        pw = edit_password()
        return pw is None or hmac.compare_digest(pw.encode(), (self.headers.get("X-Edit-Password") or "").encode())

    def route(self, method):
        url = urllib.parse.urlsplit(self.path)
        p = url.path
        try:
            if (method == "PUT" or p.startswith("/api/widgets/") or p == "/api/unlock") and not self.edit_ok():
                time.sleep(0.4)        # slows guessing a little; this is a convenience lock, not real auth
                return self.send_json(401, {"error": "edit password required" if not self.headers.get("X-Edit-Password") else "wrong edit password"})
            if method == "GET" and p == "/api/unlock":
                return self.send_json(200, {"ok": True})
            if method == "GET" and p == "/api/health":
                return self.send_json(200, {"ok": True, "host_source": host_source(), "edit_locked": bool(edit_password())})
            if method == "GET" and p.startswith("/api/widget/"):
                q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
                return self.send_json(200, widget_data(urllib.parse.unquote(p[12:]), q))
            if method == "GET" and p == "/api/uptime":
                return self.send_json(200, {"seconds": uptime_seconds()})
            if method == "GET" and p == "/api/favicon":
                data, ctype = favicon(urllib.parse.parse_qs(url.query).get("url", [""])[0])
                return self.send_image(data, ctype, 86400)
            if method == "GET" and p == "/api/image":
                data, ctype = proxied_image(urllib.parse.parse_qs(url.query).get("url", [""])[0])
                return self.send_image(data, ctype, 86400)
            if method == "GET" and p == "/api/icons":
                return self.send_json(200, list_icons())
            if method == "GET" and p == "/api/ping":
                return self.send_json(200, ping(urllib.parse.parse_qs(url.query).get("url", [""])[0]))
            if p == "/api/config":
                if method == "GET":
                    cfg = read_json(LAYOUT_FILE)
                    return self.send_json(200, cfg) if cfg else self.send_json(404, {"error": "no saved layout"})
                cfg = self.read_body()
                if not isinstance(cfg, dict) or not isinstance(cfg.get("categories"), list):
                    return self.send_json(400, {"error": "layout needs a categories list"})
                save_layout(cfg)
                return self.send_json(200, {"ok": True})
            if method == "GET" and p == "/api/config/versions":
                return self.send_json(200, list_versions())
            if method == "GET" and p.startswith("/api/config/versions/"):
                vid = os.path.basename(p)
                data = read_json(os.path.join(VERSIONS_DIR, f"{vid}.json")) if vid.isdigit() else None
                return self.send_json(200, data) if data else self.send_json(404, {"error": "no such version"})
            if method == "GET" and p == "/api/history":
                qs = urllib.parse.parse_qs(url.query)
                keys = [k for k in qs.get("keys", [""])[0].split(",") if k][:80]
                rng = max(60, min(HISTORY_DAYS * 86400, int(qs.get("range", ["3600"])[0] or 3600)))
                bucket, series = HIST.series(keys, time.time() - rng, int(qs.get("points", ["300"])[0] or 300))
                return self.send_json(200, {"bucket": bucket, "series": series})
            if method == "GET" and p == "/api/nerd":
                return self.send_json(200, nerd_snapshot())
            if method == "GET" and p == "/api/services":
                rng = int(urllib.parse.parse_qs(url.query).get("range", ["86400"])[0] or 86400)
                return self.send_json(200, service_report(max(60, min(HISTORY_DAYS * 86400, rng))))
            if p.startswith("/api/widgets/"):
                wid = urllib.parse.unquote(p[13:])
                doc = widgets_doc()
                cur = doc.setdefault("widgets", {}).get(wid, {})
                if method == "GET":
                    return self.send_json(200, mask(cur))
                new = self.read_body()
                if new is None:
                    doc["widgets"].pop(wid, None)
                else:
                    doc["widgets"][wid] = {k: (cur.get(k) if v == MASK else v) for k, v in new.items() if v not in ("", None)}
                write_json(WIDGETS_FILE, doc, mode=0o600)
                with _lock:
                    for k in [k for k in _cache if k.split(":")[0] == wid]:
                        _cache.pop(k, None)
                _qbit_sid.pop(wid, None)
                return self.send_json(200, {"ok": True})
            return self.send_json(404, {"error": "not found"})
        except (LookupError, PermissionError) as e:
            return self.send_json(404 if isinstance(e, LookupError) else 403, {"error": str(e).strip("'\"")})
        except urllib.error.HTTPError as e:
            return self.send_json(502, {"error": f"upstream HTTP {e.code}"})
        except urllib.error.URLError as e:
            return self.send_json(502, {"error": f"unreachable: {e.reason}"})
        except Exception as e:  # noqa: BLE001 — surface any adapter failure to the dot tooltip
            return self.send_json(502, {"error": f"{type(e).__name__}: {e}"})

    def serve_gzipped(self):
        """Text page files (JS, CSS, HTML, JSON, SVG) gzipped once per change. → False = not handled here."""
        if "gzip" not in self.headers.get("Accept-Encoding", ""):
            return False
        path = self.translate_path(urllib.parse.urlsplit(self.path).path)
        if os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if os.path.splitext(path)[1].lower() not in GZIP_EXTS or not os.path.isfile(path):
            return False
        st = os.stat(path)
        stamp = self.date_time_string(st.st_mtime)
        if self.headers.get("If-Modified-Since") == stamp:
            self.send_response(304)
            self.send_header("Last-Modified", stamp)
            self.end_headers()
            return True
        hit = GZ_CACHE.get(path)
        if not hit or hit[0] != st.st_mtime_ns:
            with open(path, "rb") as fh:
                hit = (st.st_mtime_ns, gzip.compress(fh.read(), 6))
            GZ_CACHE[path] = hit
        body = hit[1]
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Last-Modified", stamp)
        self.end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.route("GET")
        if self.path.startswith("/icons/"):
            name = os.path.basename(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path))
            ctype = ICON_TYPES.get(os.path.splitext(name)[1].lower())
            path = os.path.join(ICONS_DIR, name)
            if not ctype or name.startswith(".") or not os.path.isfile(path):
                return self.send_json(404, {"error": "no such icon"})
            with open(path, "rb") as fh:
                return self.send_image(fh.read(), ctype, 300)
        if self.serve_gzipped():
            return
        return super().do_GET()

    def do_PUT(self):
        return self.route("PUT")


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # a browser closing a tab or aborting a fetch mid-response isn't worth a traceback in the journal
        if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))   # systemd stop → clean exit
    COLLECTOR.start()
    print(f"homelab dashboard → http://{HOST}:{PORT}  (data: {DATA_DIR}, sampling every {SAMPLE_SEC}s, "
          f"keeping {HISTORY_DAYS} days)", flush=True)
    try:
        Server((HOST, PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        with HIST.lock:
            HIST.db.close()
