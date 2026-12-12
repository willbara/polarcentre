/*
 * Service and bookmark icons.
 *   proxmox.png / .svg / .webp  → homarr-labs dashboard-icons
 *   si-github / mdi-server      → Simple Icons / Material Design Icons (tinted to the accent)
 *   https://…                   → that image
 *   builtin:cpu                 → built-in glyph
 *   (empty)                     → the service's own favicon, then a monogram
 * With server.py running, every remote image goes through its icon cache (/api/image, /api/favicon),
 * so icons keep working when the internet is down and their colours can be read for the glow.
 */
import { CDN } from "./constants.js";
import { ICONS, svg } from "./glyphs.js";
import { server } from "./state.js";
import { esc, monogram } from "./util.js";

const cachedURL = url => (server ? `/api/image?url=${encodeURIComponent(url)}` : url);

export function faviconURL(href) {
  if (!href) return "";
  if (server) return `/api/favicon?url=${encodeURIComponent(href)}`;
  try { return new URL("/favicon.ico", href).href; } catch { return ""; }
}

export function iconHTML(icon, href, name) {
  const mono = `<span class="mono">${esc(monogram(name))}</span>`;
  icon = String(icon || "").trim();
  const bare = icon.replace(/^builtin:/, "");
  if (icon.startsWith("builtin:") || (ICONS[icon] && !icon.includes("."))) return ICONS[bare] ? svg(bare) : mono;

  const lib = icon.match(/^(mdi|si)-(.+?)(?:-#[0-9a-f]{3,8})?$/i);
  if (lib) {
    const url = cachedURL(lib[1] === "mdi" ? CDN.mdi(lib[2]) : CDN.simpleIcons(lib[2]));
    return `<span class="mask" style="--src:url('${esc(url)}')"></span>`;
  }

  const srcs = [];
  if (icon) {
    if (/^https?:/.test(icon)) srcs.push(...(server ? [cachedURL(icon), icon] : [icon]));
    else if (/^(data:|\/|\.\/)/.test(icon)) srcs.push(icon);
    else {
      const m = icon.match(/^(.+)\.(png|svg|webp)$/i);
      const [n, ext] = m ? [m[1], m[2].toLowerCase()] : [icon, "png"];
      srcs.push(cachedURL(CDN.dashboardIcons(ext, n)));
    }
  }
  const fav = faviconURL(href);
  if (fav) srcs.push(fav);
  if (!srcs.length) return mono;
  return imgHTML(srcs, monogram(name));
}

// Same-origin and jsDelivr images can be read back on a canvas (for fit + glow colour);
// other hosts may not send CORS headers, so they load normally and keep the default glow.
const readable = src => { try { const u = new URL(src, location.href); return u.origin === location.origin || u.host === "cdn.jsdelivr.net"; } catch { return false; } };

export const imgHTML = (srcs, mono) =>
  `<img src="${esc(srcs[0])}" data-next="${esc(srcs.slice(1).join(" "))}" data-mono="${esc(mono)}" alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer"${readable(srcs[0]) ? ' crossorigin="anonymous"' : ""}>`;

// walk the fallback chain: explicit icon → favicon → monogram
document.addEventListener("error", e => {
  const img = e.target;
  if (img.tagName !== "IMG" || !img.closest(".ico, .logo, .fav")) return;
  const [next, ...rest] = (img.dataset.next || "").split(" ").filter(Boolean);
  if (next) {
    img.dataset.next = rest.join(" ");
    if (readable(next)) img.crossOrigin = "anonymous"; else img.removeAttribute("crossorigin");
    img.src = next;
  } else img.outerHTML = `<span class="mono">${esc(img.dataset.mono || "?")}</span>`;
}, true);

/* Measure each loaded icon once:
 *  - opaque images (photos, square app icons) fill their box edge to edge instead of floating in it
 *  - the box glow takes the icon's colour: a saturation-weighted average, so a photo's vivid
 *    parts set the hue rather than averaging to mud; greyscale icons get a soft neutral glow
 *  - near-white transparent logos get a darker well so they stay visible on the light surface */
const looks = new Map();      // src → { fill, color, pale }
function measure(img) {
  if (looks.has(img.src)) return looks.get(img.src);
  const N = 32, c = document.createElement("canvas");
  c.width = c.height = N;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(img, 0, 0, N, N);
  const d = x.getImageData(0, 0, N, N).data;      // throws for unreadable (tainted) images
  let opaque = 0, seen = 0, lum = 0, r = 0, g = 0, b = 0, w = 0, sat = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (a > 0.94) opaque++;
    if (a < 0.4) continue;
    seen++;
    lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    const s = mx ? (mx - mn) / mx : 0, k = a * (0.05 + s * s);
    r += d[i] * k; g += d[i + 1] * k; b += d[i + 2] * k; w += k; sat += s;
  }
  const fill = opaque / (N * N) > 0.9;
  const look = { fill, color: null, lift: seen > 0 && lum / seen < 60, pale: !fill && seen > 0 && lum / seen > 210 && sat / seen < 0.16 };
  if (w) {
    const [h, s] = rgbToHsl(r / w, g / w, b / w);
    look.color = sat / seen < 0.12 ? "hsl(0 0% 78%)" : `hsl(${Math.round(h)} ${Math.round(Math.max(s, 0.55) * 100)}% 62%)`;
  }
  looks.set(img.src, look);
  return look;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, dd = mx - mn;
  if (!dd) return [0, 0, l];
  const s = dd / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  return [(h * 60 + 360) % 360, s, l];
}

document.addEventListener("load", e => {
  const img = e.target;
  if (img.tagName !== "IMG") return;
  const box = img.closest(".logo, .ico, .fav");
  if (!box) return;
  box.classList.remove("pale");
  let look;
  try { look = measure(img); } catch { return; }   // cross-origin without CORS: keep defaults
  if (img.src.includes("/api/favicon")) img.classList.toggle("lift", look.lift);
  box.classList.toggle("pale", look.pale);
  if (box.matches(".fav") || box.closest(".tile")) return;
  box.classList.toggle("fill", look.fill);
  box.classList.toggle("tinted", !!look.color);
  if (look.color) box.style.setProperty("--ig", look.color);
}, true);
