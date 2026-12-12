/* Fixed values used across the UI. */

export const STORE_KEY = "polarcentre.dashboard.v1";   // local copy of the layout (fallback when the server is down)
export const BEATS = 30;                                 // ping timeline length

/* Colour names used by categories/cards/charts → hex. Mutated in place by applyAccent(), so every importer sees the active theme. */
const DEFAULT_COLORS = { mint: "#4aaa7d", cyan: "#39a2cf", violet: "#9a75d6", amber: "#dc962e", rose: "#d96880", blue: "#668bd5", lime: "#8caf52", white: "#a5a2a5" };
const DARK_COLORS = { mint: "#5ee6a0", cyan: "#5cc8ff", violet: "#a78bfa", amber: "#f5b84b", rose: "#fb7185", blue: "#7aa2ff", lime: "#c4ec6a", white: "#e4e4ec" };
export const COLORS = { ...DEFAULT_COLORS };

/* Accent themes: `brand` drives the chrome; `colors` re-colours every named colour. Health indicators stay semantic. */
export const THEMES = {
  default: { label: "Default", brand: "#e99536", colors: DEFAULT_COLORS, dark: { brand: "#3ddc84", colors: DARK_COLORS } },
  coffee: { label: "Coffee", brand: "#e0b04f",
    colors: { mint: "#e0b04f", cyan: "#d2b48c", violet: "#b98a62", amber: "#ecd5a0", rose: "#c8956a", blue: "#c3c3cb", lime: "#e8c97e", white: "#f4efe6" } },
  arctic: { label: "Arctic", brand: "#6cc1ff",
    colors: { mint: "#6cc1ff", cyan: "#8fdcff", violet: "#9db4ff", amber: "#d3e4f5", rose: "#a9c7e8", blue: "#5f93ff", lime: "#b9f0f2", white: "#f2f8ff" } },
};

const hexToHsl = hex => {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
};
const hslToHex = (h, s, l) => {
  const a = s * Math.min(l, 1 - l), f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return "#" + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
};

/* One picked colour → a full palette: small hue/lightness shifts keep the cards distinguishable. */
function customTheme(hex) {
  const [h, s, l0] = hexToHsl(hex), l = Math.min(0.82, Math.max(0.5, l0));
  const mk = (dh, dl, ds = 1) => hslToHex((h + dh + 360) % 360, Math.min(1, s * ds), Math.min(0.92, Math.max(0.4, l + dl)));
  return { brand: hslToHex(h, s, l), colors: {
    mint: mk(0, 0), cyan: mk(-14, 0.04), violet: mk(14, -0.05), amber: mk(-28, 0.08), rose: mk(28, -0.04),
    blue: mk(-8, -0.1), lime: mk(8, 0.1), white: hslToHex(h, Math.min(s, 0.25), 0.92),
  } };
}

/* settings.accent is "default" | "coffee" | "arctic" | "custom" (settings.accentColor is the custom hex). */
export function accentTheme(s, dark = false) {
  if (s.accent === "custom" && /^#[0-9a-f]{6}$/i.test(s.accentColor || "")) return customTheme(s.accentColor);
  const t = THEMES[s.accent] || THEMES.default;
  return dark && t.dark ? t.dark : t;
}
export function applyAccent(s, dark = false, classic = false) {
  const t = accentTheme(s, dark);
  Object.assign(COLORS, t.colors);
  const root = document.documentElement.style;
  root.setProperty("--brand", t.brand);
  if (classic) {   // classic.css is driven by --ok and --brand-rgb
    const n = parseInt(t.brand.slice(1), 16);
    root.setProperty("--ok", t.brand);
    root.setProperty("--brand-rgb", `${n >> 16},${(n >> 8) & 255},${n & 255}`);
  } else { root.removeProperty("--ok"); root.removeProperty("--brand-rgb"); }
  root.setProperty("--accent", t.colors.mint);
  return t;
}

export const SPANS = [[12, "Full width"], [9, "¾ width"], [8, "⅔ width"], [6, "½ width"], [4, "⅓ width"], [3, "¼ width"]];

export const FIELD_KEYS = {
  proxmox: "lxc, vms, resources.cpu, resources.mem", portainer: "running, stopped, total",
  tailscale: "address, last_seen, update_available, expires", adguard: "queries, blocked, blocked_pct, filtered, latency",
  uptimekuma: "up, down, uptime, incident", netdata: "warnings, criticals", speedtest: "download, upload, ping",
  qbittorrent: "download, upload, torrents, seed, leech", glances: "— set Metric instead (cpu, memory, fs:/path, sensor:Label, process, top:cpu, top:mem)",
};

/* Icon packs (served through the server's icon cache when it's running) */
export const CDN = {
  dashboardIcons: (ext, name) => `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/${ext}/${name}.${ext}`,
  mdi: name => `https://cdn.jsdelivr.net/npm/@mdi/svg@7.4.47/svg/${name}.svg`,
  simpleIcons: name => `https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/${name}.svg`,
};
