"""Synthetic data in the formats returned by the dashboard API."""

import math
from datetime import datetime, timezone

GIB = 1024**3
MIB = 1024**2
TIB = 1024**4
DEMO_TIMESTAMP = int(datetime(2026, 11, 17, 15, 42, tzinfo=timezone.utc).timestamp())
UPTIME = 12 * 86400 + 6 * 3600 + 17 * 60 + 24
HISTORY_DAYS = 7
SAMPLE_SEC = 10
CORES = [10, 19, 8, 21, 10, 13, 8, 13, 9, 15, 7, 11]
LOAD = [1.48, 1.19, 0.94]
HOST = dict(hostname="demo-homelab", cpu_name="Ryzen 5 5600G", os="Linux", uptime=UPTIME,
            cores=len(CORES), cores_now=CORES, load=LOAD, cpu=12, mem=39, swap=2,
            mem_used=25 * GIB, mem_total=64 * GIB, procs=286, threads=972)
CPU_SENSOR = "CPU Tctl"
DISKS = [
    dict(dev="/dev/sdc", type="sata ssd", health="PASSED", model="Samsung 870 EVO 1 TB",
         size="931 GB", used="Btrfs system volume", life=94, temp=34, hours=4120,
         written="12.6 TB", errors=0, pe="90 / 1500"),
    dict(dev="/dev/sdd", type="hdd", health="PASSED", model="Seagate IronWolf 8 TB",
         size="7.3 TB", used="XFS media volume", temp=37, hours=7290, errors=0),
]
MOUNTS = [
    dict(mnt="/", dev="/dev/sdc2", fs="btrfs", pct=27, used=246 * GIB, size=912 * GIB),
    dict(mnt="/boot/efi", dev="/dev/sdc1", fs="vfat", pct=3.1, used=32 * MIB, size=GIB),
    dict(mnt="/srv/media", dev="/dev/sdd1", fs="xfs", pct=37, used=round(2.7 * TIB), size=round(7.3 * TIB)),
]


def capacity(size):
    if size >= TIB:
        return f"{size / TIB:.1f} TB"
    if size >= GIB:
        return f"{size / GIB:.1f}".removesuffix(".0") + " GB"
    return f"{size / MIB:.0f} MB"


PROCESSES = [
    dict(name=name, count=count, cpu=cpu, mem=round(rss * MIB / HOST["mem_total"] * 100, 2),
         rss=rss * MIB, rss_h=capacity(rss * MIB), threads=threads, user="demo", cmd=name)
    for name, count, cpu, rss, threads in [
        ("ffmpeg", 2, 3.74, 718, 24),
        ("Jellyfin", 1, 2.58, 3584, 28),
        ("Frigate", 3, 1.86, 4915, 32),
        ("PostgreSQL", 5, 1.34, 6144, 13),
        ("Syncthing", 1, 0.74, 354, 8),
        ("Home Assistant", 1, 0.55, 2048, 18),
        ("Prometheus", 1, 0.35, 1475, 10),
        ("Redis", 1, 0.21, 402, 5),
        ("nginx", 3, 0.12, 114, 3),
    ]
]
GUEST_NAMES = ["media", "dns", "monitoring", "files", "automation", "proxy",
               "backups", "downloads", "documents", "lab"]
GUESTS = [
    dict(vmid=100 + i, name=name, type="lxc", status="running", cpu=round(0.4 + i * 0.25, 2),
         mem=(280 + i * 97) * MIB, maxmem=(2 if i < 6 else 4) * GIB,
         rx=(i + 1) * 2300, tx=(i + 1) * 1500, uptime=UPTIME - i * 8300)
    for i, name in enumerate(GUEST_NAMES)
]
CONTAINERS = [
    dict(name=name, image=image, state="running", status="Up 5 days (healthy)")
    for name, image in [
        ("portainer", "portainer/portainer-ce"),
        ("uptime-kuma", "louislam/uptime-kuma"),
        ("speedtest", "lscr.io/linuxserver/speedtest-tracker"),
        ("paperless", "ghcr.io/paperless-ngx/paperless-ngx"),
    ]
]
SNAPSHOT = {
    "host": HOST,
    "guests": GUESTS, "containers": CONTAINERS, "disks": DISKS, "mounts": MOUNTS,
    "sensors": [{"label": CPU_SENSOR}, {"label": "Media HDD"}],
    "ifaces": ["eno1", "vmbr0"], "disks_io": ["sdc", "sdd"], "procs": PROCESSES,
    "proc_count": HOST["procs"], "proc_window": 30, "sample_sec": SAMPLE_SEC, "history_days": HISTORY_DAYS,
    "errors": {},
}

SERIES = {
    "cpu": (HOST["cpu"], 5.2), "mem": (HOST["mem"], 1.8), "swap": (HOST["swap"], 0.2), "iowait": (1.0, 0.7),
    "load:1": (LOAD[0], 0.32), "load:5": (LOAD[1], 0.14), "load:15": (LOAD[2], 0.08),
    f"temp:{CPU_SENSOR}": (53, 4.1), "temp:Media HDD": (DISKS[1]["temp"], 1.1), "procs": (HOST["procs"], 6),
    "net:eno1:rx": (2_500_000, 1_800_000), "net:eno1:tx": (700_000, 560_000),
    "net:vmbr0:rx": (900_000, 680_000), "net:vmbr0:tx": (310_000, 240_000),
    "io:sdc:r": (620_000, 460_000), "io:sdc:w": (180_000, 150_000),
    "io:sdd:r": (8_400_000, 5_300_000), "io:sdd:w": (760_000, 530_000),
    **{f"core:{i}": (v + i, 2 + i) for i, v in enumerate(CORES)},
    **{f"guest:{guest['vmid']}:cpu": (guest["cpu"], guest["cpu"] / 2) for guest in GUESTS},
}


def sample(key, index):
    level, spread = SERIES[key]
    phase = sum(map(ord, key)) % 29
    wave = 0.54 * math.sin(index * 0.29 + phase) + 0.32 * math.sin(index * 1.83 + phase)
    spike = 0.9 if (index + phase) % 23 == 0 else 0
    return round(max(0, level + spread * (wave + spike)), 3)


def history(keys, seconds, points, now):
    bucket = max(SAMPLE_SEC, math.ceil(seconds / points / SAMPLE_SEC) * SAMPLE_SEC)
    timestamps = range(now - seconds + bucket // 2, now, bucket)
    return {
        "bucket": bucket,
        "series": {
            key: [[ts, sample(key, ts // bucket)] for ts in timestamps] if key in SERIES else []
            for key in keys
        },
    }


def tile(item_id, name, metric, color, **options):
    return dict(id=item_id, name=name, color=color,
                widget={"type": "glances", "metric": metric}, **options)


def readings(value, unit, sub, meta, series=None, **options):
    return dict(value=value, unit=unit, sub=sub, meta=meta,
                series=[sample(series, i) for i in range(46)] if series else [], **options)


def storage_readings(mount, read, write):
    used, size = mount["used"], mount["size"]
    return readings(str(mount["pct"]), "%", f"{capacity(used)} / {capacity(size)}",
                    [["Free", capacity(size - used)], ["R", read], ["W", write]], pct=mount["pct"])


def top_processes(metric):
    rows = []
    for proc in sorted(PROCESSES, key=lambda p: p[metric], reverse=True)[:5]:
        pct = proc[metric]
        extra = proc["rss_h"] if metric == "mem" else f"{proc['mem']:.1f}% mem"
        rows.append(dict(name=proc["name"], count=proc["count"], pct=pct,
                         value=f"{pct:.2f}%", extra=extra))
    return {"list": rows, "summary": "30s avg · % of CPU" if metric == "cpu" else f"{HOST['procs']} processes"}


def stats(**fields):
    return {key: {"label": label, "value": value} for key, (label, value) in fields.items()}


WIDGETS = {
    "cpu": readings(str(HOST["cpu"]), "%", f"{HOST['cpu_name']} · {HOST['cores']} threads",
                    [["Load", "  ".join(f"{load:.2f}" for load in LOAD)]], "cpu", pct=HOST["cpu"], cores=CORES),
    "mem": readings(str(HOST["mem"]), "%", f"{capacity(HOST['mem_used'])} / {capacity(HOST['mem_total'])}",
                    [["Swap", f"{HOST['swap']}%"], ["Avail", "39 GB"]], "mem", pct=HOST["mem"]),
    "disk": storage_readings(MOUNTS[0], "620 KB/s", "180 KB/s"),
    "media": storage_readings(MOUNTS[2], "8.4 MB/s", "760 KB/s"),
    "temp": readings("53", "°C", CPU_SENSOR, [["Hottest core", "53°C"], ["Crit", "95°C"]],
                     f"temp:{CPU_SENSOR}", pct=53 / 95 * 100),
    "procs": readings(str(HOST["procs"]), "", f"{HOST['threads']} threads",
                      [["Sleeping", "221"], ["Running", "4"]], "procs"),
    "topcpu": top_processes("cpu"),
    "topmem": top_processes("mem"),
    "smart": {"disks": DISKS, "summary": "2/2 healthy"},
    "proxmox": {
        **stats(lxc=("LXC", "10/10")),
        **stats(**{"resources.cpu": ("CPU", f"{HOST['cpu']}%"), "resources.mem": ("MEM", f"{HOST['mem']}%")}),
    },
    "portainer": stats(running=("Running", "4"), stopped=("Stopped", "0"), total=("Total", "4")),
    "tailscale": stats(address=("Address", "192.0.2.19"), last_seen=("Seen", "Now"), update_available=("Update", "Yes")),
    "netdata": stats(warnings=("Warnings", "0"), criticals=("Critical", "0")),
    "adguard": stats(queries=("Queries", "48.2k"), blocked_pct=("Blocked %", "4.6%"), latency=("Latency", "2.1ms")),
    "speedtest": stats(download=("Down", "783 Mbps"), upload=("Up", "889 Mbps"), ping=("Ping", "8.1ms")),
    "uptimekuma": stats(up=("Up", "13"), down=("Down", "0"), uptime=("Uptime", "99.99%")),
    "qbittorrent": stats(download=("Download", "2.4 MB/s"), upload=("Upload", "320 KB/s"), torrents=("Torrents", "8")),
}


def service(item_id, name, description, icon, ms, heartbeat=False):
    card = dict(id=item_id, name=name, description=description, icon=f"/demo-icons/{icon}.webp",
                href=f"/services/{item_id}", heartbeat=heartbeat)
    if item_id in WIDGETS:
        card["widget"] = {"type": item_id, "fields": list(WIDGETS[item_id])}
    return card, ms


SERVICE_GROUPS = [
    ("infra", "Infrastructure", "server", "mint", [
        service("proxmox", "Proxmox", "Hypervisor", "proxmox", 31),
        service("portainer", "Portainer", "Docker management", "portainer", 25),
        service("tailscale", "Tailscale", "VPN / subnet router", "tailscale-light", 67),
        service("netdata", "Netdata", "System monitoring", "netdata", 26),
    ]),
    ("network", "Network", "globe", "blue", [
        service("adguard", "AdGuard Home", "DNS filtering", "adguard-home", 12),
        service("uptimekuma", "Uptime Kuma", "Service monitoring", "uptime-kuma", 23),
        service("speedtest", "Speedtest Tracker", "Internet speed history", "speedtest-tracker", 29),
        service("proxy", "Nginx Proxy Manager", "Reverse proxy", "nginx-proxy-manager", 11, heartbeat=True),
    ]),
    ("apps", "Apps", "box", "violet", [
        service("jellyfin", "Jellyfin", "Media server", "jellyfin", 20, heartbeat=True),
        service("homeassistant", "Home Assistant", "Home automation", "home-assistant", 17, heartbeat=True),
        service("qbittorrent", "qBittorrent", "Download client", "qbittorrent", 22),
        service("vaultwarden", "Vaultwarden", "Password vault", "vaultwarden-light", 14, heartbeat=True),
        service("paperless", "Paperless-ngx", "Document archive", "paperless-ngx", 30, heartbeat=True),
    ]),
]
SERVICES = {card["href"]: (card, ms) for _, _, _, _, entries in SERVICE_GROUPS for card, ms in entries}

LAYOUT = {
    "layoutVersion": 4,
    "title": "polarcentre",
    "icon": "builtin:snowflake",
    "motd": ["An example homelab with demo data."],
    "settings": {"logoMode": "fixed", "clock": "12h", "patternSpeed": 0, "animateGrain": False},
    "categories": [
        {
            "id": "system", "name": "System", "icon": "cpu", "color": "cyan", "span": 12, "columns": 6,
            "items": [
                tile("cpu", "CPU", "cpu", "cyan"),
                tile("mem", "Memory", "memory", "violet", display="graph"),
                tile("disk", "System Disk", "fs:/", "amber"),
                tile("media", "Media Volume", "fs:/srv/media", "mint"),
                tile("temp", "CPU Temp", f"sensor:{CPU_SENSOR}", "rose", display="graph"),
                tile("procs", "Processes", "process", "blue"),
                tile("topcpu", "Top CPU", "top:cpu", "cyan", span=2),
                tile("topmem", "Top Memory", "top:mem", "violet", span=2),
                dict(id="smart", name="Disk Health", span=2, color="mint", widget={"type": "smart"}),
            ],
        },
        *[
            dict(id=group_id, name=name, icon=icon, color=color, span=12, columns=len(entries),
                 items=[card for card, _ in entries])
            for group_id, name, icon, color, entries in SERVICE_GROUPS
        ],
    ],
    "bookmarks": [
        {"name": "Dashboard", "items": [{"name": "Nerd", "abbr": "N", "href": "/#nerd"}]},
    ],
}


def service_report(seconds, now):
    for link, (card, ms) in SERVICES.items():
        downtime = 300 if card["id"] == "jellyfin" and seconds >= 3 * 3600 else 0
        outages = [{"start": now - 3 * 3600, "end": now - 3 * 3600 + downtime,
                    "minutes": downtime / 60}] if downtime else []
        yield dict(name=card["name"], url=link, uptime=round((1 - downtime / seconds) * 100, 2),
                   avg_ms=ms, ms=ms, ok=True, status=200, samples=seconds // 30, outages=outages)
