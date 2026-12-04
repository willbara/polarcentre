/*
 * The browser's only link to server.py, which holds the credentials (widgets.json) and talks to
 * the services.
 *
 *   GET /api/health                     → { ok, host_source, edit_locked }
 *   GET /api/widget/{itemId}[?limit=n]  → widget JSON
 *   GET /api/uptime                     → { "seconds": n }
 *   GET /api/ping?url=…                 → { ok, ms, status, history }
 *   GET /api/icons                      → ["/icons/a.png", …]
 *   GET /api/image?url=…                → an icon from the server's icon cache
 *   GET /api/history, /api/nerd, /api/services   → nerd page (see server.py)
 *   GET /api/unlock                     → 200 when the edit password is right (or none is set)
 *
 * Widget JSON shapes:
 *   service widgets: { "<field>": { "label": "CPU", "value": "12%" }, ... }
 *   glances tiles:   { value, unit, sub, pct, series, cores, segments, meta: [[k, v], ...], via }   (all optional)
 *   top lists:       { list: [{ name, count, pct, value, extra, detail }], summary }
 *
 * Writes (PUT) and widget connections need the edit password when one is set; it's sent as
 * X-Edit-Password and kept for this tab (or on this device, if "remember" was ticked).
 */

const PW_KEY = "polarcentre.editPassword";

export const editPassword = {
  get() { try { return sessionStorage.getItem(PW_KEY) || localStorage.getItem(PW_KEY) || ""; } catch { return ""; } },
  set(pw, remember) {
    try {
      sessionStorage.setItem(PW_KEY, pw);
      if (remember) localStorage.setItem(PW_KEY, pw); else localStorage.removeItem(PW_KEY);
    } catch { /* storage blocked: the password lasts until reload */ }
  },
  clear() { try { sessionStorage.removeItem(PW_KEY); localStorage.removeItem(PW_KEY); } catch { /* storage blocked */ } },
};

const headers = (extra = {}) => {
  const pw = editPassword.get();
  return pw ? { ...extra, "X-Edit-Password": pw } : extra;
};

async function get(path) {
  const res = await fetch(`/api${path}`, { cache: "no-store", headers: headers() });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
  return body;
}

// → { ok, status }; never throws
async function put(path, body) {
  try {
    const r = await fetch(`/api${path}`, { method: "PUT", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export const api = {
  types: ["proxmox", "portainer", "tailscale", "adguard", "uptimekuma", "netdata", "speedtest", "qbittorrent", "glances", "smart"],

  /* → the health JSON when server.py is answering, else null */
  async health() {
    if (location.protocol === "file:") return null;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    try {
      const r = await fetch("/api/health", { cache: "no-store", signal: ctl.signal });
      return r.ok ? await r.json() : null;
    } catch { return null; } finally { clearTimeout(t); }
  },

  widget(item) {
    const q = new URLSearchParams();
    for (const k of ["limit", "window", "units"]) if (item.widget[k]) q.set(k, item.widget[k]);
    return get(`/widget/${encodeURIComponent(item.id)}${q.size ? `?${q}` : ""}`);
  },

  history: (keys, range, points = 240) => get(`/history?keys=${encodeURIComponent(keys.join(","))}&range=${range}&points=${points}`),
  nerd: () => get("/nerd"),
  services: range => get(`/services?range=${range}`),
  versions: () => get("/config/versions"),
  version: id => get(`/config/versions/${encodeURIComponent(id)}`),
  uptimeSeconds: async () => (await get("/uptime")).seconds,
  icons: () => get("/icons"),

  /* Up = the service answered with any HTTP status below 500 (checked by the server). */
  async ping(url) {
    try { const r = await get(`/ping?url=${encodeURIComponent(url)}`); return r.ok ? r : { ...r, ok: false, err: r.err || `HTTP ${r.status}` }; }
    catch (e) { return { ok: false, err: e.message }; }
  },

  /* true when `pw` is the edit password */
  async checkPassword(pw) {
    const r = await fetch("/api/unlock", { cache: "no-store", headers: { "X-Edit-Password": pw } }).catch(() => null);
    return !!r?.ok;
  },

  async loadLayout() {          // null = the server has no saved layout yet
    const res = await fetch("/api/config", { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  saveLayout: cfg => put("/config", cfg),
  getConnection: id => get(`/widgets/${encodeURIComponent(id)}`),
  saveConnection: (id, conn) => put(`/widgets/${encodeURIComponent(id)}`, conn),
};
