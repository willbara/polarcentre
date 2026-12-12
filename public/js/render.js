/* Builds the page from the layout: theme, sections, cards, bookmarks and the edit bar. */
import { BEATS, COLORS, SPANS, applyAccent } from "./constants.js";
import { Nerd } from "./nerd.js";
import { svg } from "./glyphs.js";
import { cfg, dirty, editing, index } from "./state.js";
import { $, esc, clamp, hostOf, monogram } from "./util.js";
import { configure as configureBackground } from "./background.js";
import { iconHTML, imgHTML, faviconURL } from "./icons.js";
import { paint, renderStrip } from "./paint.js";
import { setLogo, logoRolls } from "./header.js";

export const isTileType = item => ["glances", "smart"].includes(item.widget?.type);
export const defaultDisplay = item => (["cpu", "process"].includes(item.widget?.metric) ? "graph" : "bar");
export const canDisplay = item => item.widget?.type === "glances" && !/^top:/.test(item.widget.metric || "");

const tileIcon = m => !m || m === "cpu" || m === "top:cpu" ? "cpu" : m === "memory" || m === "top:mem" ? "memory"
  : m.startsWith("fs:") ? "disk" : m.startsWith("sensor:") ? "thermo" : "activity";

const systemDark = matchMedia("(prefers-color-scheme: dark)");
let isDark = false;
export const isClassic = s => s.style === "classic";
function applyMode(s) {
  const classic = isClassic(s);
  const dark = classic || s.theme === "dark" || (s.theme !== "light" && systemDark.matches);   // classic is always dark
  isDark = dark;
  const root = document.documentElement;
  root.dataset.style = classic ? "classic" : "gummy";
  root.dataset.theme = dark ? "dark" : "light";
  $("#css-gummy").disabled = classic;
  $("#css-classic").disabled = !classic;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#000000" : "#eee7dc");
}
systemDark.addEventListener?.("change", () => cfg.settings && render());

let lastAccent = "";
function applyTheme() {
  const s = cfg.settings, root = document.documentElement.style;
  root.setProperty("--grain", clamp(+s.grain || 0, 0, 0.4));
  applyMode(s);
  const accent = `${s.accent}|${s.accentColor}|${isDark}`;
  applyAccent(s, isDark, isClassic(s));
  if (accent !== lastAccent) { if (lastAccent) Nerd.retheme(); lastAccent = accent; }
  root.setProperty("--glow", clamp(Number.isFinite(+s.glow) ? +s.glow : 1, 0, 2));
  $("#sections").classList.toggle("fit", s.cardHeights === "fit");
  configureBackground({ grain: !!s.animateGrain, pattern: !!s.pattern, speed: clamp(+s.patternSpeed || 0, 0, 4) });
  document.title = cfg.title || "Home";
}

export function render() {
  applyTheme();
  index.clear();
  cfg.categories.forEach(cat => cat.items.forEach(item => index.set(item.id, { item, cat })));

  $("#title").textContent = cfg.title;
  setLogo();
  $("#logo").classList.toggle("rolls", logoRolls());
  $("#sections").innerHTML = cfg.categories.map(sectionHTML).join("") +
    (editing ? `<button class="add-section" data-act="add-cat">${svg("plus")} Add category</button>` : "");
  renderBookmarks();

  document.body.classList.toggle("editing", editing);
  updateEditbar();

  index.forEach((_, id) => paint(id));
  renderStrip();
}

export function updateEditbar() {
  const bar = $("#editbar");
  bar.hidden = !editing;
  bar.classList.toggle("dirty", dirty);
  bar.innerHTML = `<span class="dot"></span><span class="hint-text">${dirty ? "Unsaved changes" : "Drag cards to reorder or move them between categories"}</span>
    <button class="btn" data-act="add-cat">${svg("plus")} Category</button>
    <button class="btn ghost" data-act="discard-edits">${svg("x")} Discard</button>
    <button class="btn primary" data-act="save-edits">${svg("check")} Save</button>`;
}

function sectionHTML(cat) {
  const accent = COLORS[cat.color] || cat.color || COLORS.mint;
  const cols = clamp(+cat.columns || 3, 1, 8);
  const allTiles = cat.items.length && cat.items.every(i => isTileType(i));
  const spanOpts = SPANS.some(([v]) => v === +cat.span) ? SPANS : [[+cat.span, `${cat.span}/12 width`], ...SPANS];
  return `<section class="section" data-cat="${esc(cat.id)}" style="--accent:${esc(accent)};--span:${clamp(+cat.span || 12, 1, 12)};--cols:${cols};--cols-md:${Math.min(cols, 3)};--cols-sm:${allTiles ? Math.min(cols, 2) : 1}">
    <header class="sec-head">
      <span class="sec-ico">${svg(cat.icon)}</span>
      <h2>${esc(cat.name)}</h2>
      <span class="sec-meta" data-secmeta></span>
      <div class="sec-tools edit-only">
        <button class="icon-btn sm add" data-act="add-item" title="Add service">${svg("plus")}</button>
        <div class="stepper" title="Columns">
          <button data-act="cols" data-d="-1" aria-label="Fewer columns">−</button><span>${cols} col</span><button data-act="cols" data-d="1" aria-label="More columns">+</button>
        </div>
        <select data-change="span" title="Section width" aria-label="Section width">${spanOpts.map(([v, l]) => `<option value="${v}"${v === +cat.span ? " selected" : ""}>${l}</option>`).join("")}</select>
        <button class="icon-btn sm" data-act="cat-move" data-d="-1" title="Move up">${svg("up")}</button>
        <button class="icon-btn sm" data-act="cat-move" data-d="1" title="Move down">${svg("down")}</button>
        <button class="icon-btn sm" data-act="edit-cat" title="Edit category">${svg("edit")}</button>
        <button class="icon-btn sm" data-act="del-cat" title="Delete category">${svg("trash")}</button>
      </div>
    </header>
    <div class="grid" data-drop="${esc(cat.id)}">${cat.items.map(cardHTML).join("")}</div>
  </section>`;
}

function cardHTML(item) {
  const isTile = isTileType(item);
  const isList = isTile && (item.widget.type === "smart" || /^top:/.test(item.widget.metric || ""));
  const link = !editing && item.href;
  const tag = link ? "a" : "div";
  const attrs = link ? ` href="${esc(item.href)}" target="_blank" rel="noopener noreferrer"` : "";
  const color = item.color ? COLORS[item.color] || item.color : "";
  const style = `--ispan:${clamp(+item.span || 1, 1, 3)};${color ? `--accent:${esc(color)};` : ""}`;
  const tools = `<div class="card-tools edit-only">
      ${!isTile && item.href ? `<button class="icon-btn sm${item.heartbeat ? " on" : ""}" data-act="toggle-beat" title="Ping timeline: ${item.heartbeat ? "on" : "off"}">${svg("activity")}</button>` : ""}
      ${canDisplay(item) ? `<button class="icon-btn sm" data-act="cycle-display" title="Display: ${item.display || defaultDisplay(item)} (click to change)">${svg("chart")}</button>` : ""}
      <button class="icon-btn sm" data-act="edit-item" title="Edit">${svg("edit")}</button>
      <button class="icon-btn sm" data-act="del-item" title="Delete">${svg("trash")}</button>
    </div>`;

  if (isTile) {
    const icon = iconHTML(item.icon || `builtin:${item.widget.type === "smart" ? "disk" : tileIcon(item.widget.metric)}`, null, item.name);
    return `<${tag} class="card tile${isList ? " list" : ""}" data-id="${esc(item.id)}"${attrs}${editing ? ' draggable="true"' : ""} style="${style}">
      <span class="dot pending" data-dot></span>
      <div class="card-top"><div class="ico">${icon}</div><div class="name">${esc(item.name)}</div>${isList
        ? '<span class="via" data-via hidden title="Glances isn\'t answering, so this list comes from Netdata">Netdata</span><span class="list-sum" data-sum></span>' : ""}</div>
      <div class="tile-body" data-body></div>
      ${tools}
    </${tag}>`;
  }

  const beat = item.href
    ? `<div class="beat">${item.heartbeat ? `<div class="beats" data-beats>${"<i></i>".repeat(BEATS)}</div>` : ""}
        <div class="beat-meta"><span class="host">${esc(hostOf(item.href) || item.href)}</span><span class="ms" data-ms>—</span></div></div>`
    : "";
  return `<${tag} class="card svc${item.widget?.type ? " glow" : " bare"}" data-id="${esc(item.id)}"${attrs}${editing ? ' draggable="true"' : ""} style="${style}">
    <span class="dot pending" data-dot></span>
    <div class="card-top">
      <div class="ico">${iconHTML(item.icon, item.href, item.name)}</div>
      <div class="meta"><div class="name">${esc(item.name)}</div>${item.description ? `<div class="desc">${esc(item.description)}</div>` : ""}</div>
    </div>
    ${item.widget?.type ? '<div class="stats" data-body></div>' : ""}
    ${beat}
    ${tools}
  </${tag}>`;
}

function renderBookmarks() {
  const el = $("#bookmarks");
  const show = cfg.settings.showBookmarks && cfg.bookmarks.length;
  el.hidden = !show;
  if (!show) return;
  el.innerHTML = cfg.bookmarks.map(g => `<div class="bm-group"><h3>${esc(g.name)}</h3><div class="bm-row">${
    (g.items || []).map(b => {
      const abbr = b.abbr || monogram(b.name);
      const fav = faviconURL(b.href);
      return `<a class="bm" href="${esc(b.href)}" target="_blank" rel="noopener noreferrer"><span class="fav">${fav ? imgHTML([fav], abbr) : esc(abbr)}</span>${esc(b.name)}</a>`;
    }).join("")
  }</div></div>`).join("");
}
