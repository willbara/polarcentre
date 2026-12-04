/* Layout: load from the server (or the local fallback copy), migrate old versions, save. */
import DEFAULT from "./defaults.js";
import { api } from "./api.js";
import { STORE_KEY } from "./constants.js";
import { cfg, server } from "./state.js";
import { clone, uid, toast } from "./util.js";
import { unlock } from "./lock.js";

export { DEFAULT };

export const tileColor = m => !m || m === "cpu" || m === "top:cpu" ? "cyan" : m === "memory" || m === "top:mem" ? "violet"
  : m === "fs:/" ? "amber" : m.startsWith("fs:") ? "mint" : m.startsWith("sensor:") ? "rose" : "blue";

/* Each step upgrades layouts saved by an older version of the dashboard. */
function migrate(c) {
  const v = c.layoutVersion || 1;
  if (v >= 4) return c;
  const all = () => c.categories.flatMap(x => x.items);
  const systemCat = () => c.categories.find(cat => cat.items.some(i => i.widget?.type === "glances"));
  if (v < 2) {
    all().forEach(it => { if (it.widget?.type === "glances" && !it.color) it.color = tileColor(it.widget.metric); });
    const sys = systemCat();
    if (sys) {
      DEFAULT.categories.flatMap(x => x.items)
        .filter(i => i.widget?.metric?.startsWith("top:") && !all().some(a => a.id === i.id))
        .forEach(i => sys.items.push(clone(i)));
    }
    all().forEach(it => { if (it.icon === "vaultwarden.png" || it.icon === "tailscale.png") it.icon = it.icon.replace(".png", "-light.png"); });
    const ag = all().find(i => i.widget?.type === "adguard");
    if (ag?.widget.fields?.includes("filtered") && !ag.widget.fields.includes("blocked_pct")) {
      ag.widget.fields = ag.widget.fields.map(f => (f === "filtered" ? "blocked_pct" : f));
    }
  }
  if (v < 3) {
    // swap Nginx Proxy Manager (Infrastructure) ↔ Netdata (Network), if both are still where they started
    const at = id => { for (const cat of c.categories) { const i = cat.items.findIndex(x => x.id === id); if (i >= 0) return [cat, i]; } return null; };
    const a = at("npm"), b = at("netdata");
    if (a && b && a[0].id === "infra" && b[0].id === "network") {
      [a[0].items[a[1]], b[0].items[b[1]]] = [b[0].items[b[1]], a[0].items[a[1]]];
    }
    const qb = all().find(i => i.widget?.type === "qbittorrent");
    if (qb && JSON.stringify(qb.widget.fields) === JSON.stringify(["download", "upload", "seed", "leech"])) qb.widget.fields = ["download", "upload", "torrents"];
  }
  if (v < 4) {
    // top lists default to 5 rows and sit beside the Disk Health card
    for (const id of ["topcpu", "topmem"]) {
      const it = all().find(i => i.id === id);
      if (!it) continue;
      if (!it.widget.limit || it.widget.limit === 10) it.widget.limit = 5;
      if (it.span === 3) it.span = 2;
    }
    const sys = systemCat();
    const smart = DEFAULT.categories.flatMap(x => x.items).find(i => i.widget?.type === "smart");
    if (sys && smart && !all().some(i => i.widget?.type === "smart")) sys.items.push(clone(smart));
  }
  c.layoutVersion = 4;
  return c;
}

export function normalize(c) {
  c = c && typeof c === "object" ? c : clone(DEFAULT);
  c.title ??= DEFAULT.title;
  c.icon ??= DEFAULT.icon;
  c.motd = Array.isArray(c.motd) ? c.motd : clone(DEFAULT.motd);
  const { animateBg, dataSource, ...saved } = c.settings || {};
  c.settings = { ...DEFAULT.settings, ...saved };
  if (animateBg === false && saved.patternSpeed == null) c.settings.patternSpeed = 0;
  c.categories = (Array.isArray(c.categories) ? c.categories : []).map(cat => ({
    color: "mint", icon: "box", span: 12, columns: 3, ...cat,
    id: cat.id || uid(),
    items: (cat.items || []).map(it => ({ ...it, id: it.id || uid() })),
  }));
  c.bookmarks = Array.isArray(c.bookmarks) ? c.bookmarks : [];
  return migrate(c);
}

function localCopy() {
  try { const s = localStorage.getItem(STORE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}

/* → { raw, fresh } — fresh = the server has no layout yet, so this one should be saved to it */
export async function loadLayout() {
  if (server) {
    try {
      const saved = await api.loadLayout();
      if (saved) return { raw: saved, fresh: false };
      return { raw: localCopy() || clone(DEFAULT), fresh: true };
    } catch { toast("Couldn't load layout from server — using local copy"); }
  }
  return { raw: localCopy() || clone(DEFAULT), fresh: false };
}

/* Save the current layout (local copy + server). Asks for the edit password if the server wants it. */
export async function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch { /* storage blocked */ }
  if (!server) return true;
  let r = await api.saveLayout(cfg);
  if (r.status === 401 && await unlock("The edit password changed or wasn't entered.")) r = await api.saveLayout(cfg);
  if (!r.ok) toast(r.status === 401 ? "Not saved — edit password needed" : "Couldn't save to server");
  return r.ok;
}
