/* Dialogs: the generic form builder, plus category, service and settings forms and import/export. */
import { api } from "./api.js";
import { COLORS, THEMES, SPANS, FIELD_KEYS } from "./constants.js";
import { CAT_ICONS, svg } from "./glyphs.js";
import { cfg, editing, index, pendingConn, results, server, set } from "./state.js";
import { $, $$, esc, uid, clamp, toast } from "./util.js";
import { normalize } from "./layout.js";
import { render, defaultDisplay } from "./render.js";
import { refreshItem, startLoops } from "./live.js";
import { commit, queueConn } from "./editor.js";
import { ensureUnlocked } from "./lock.js";
import { loadLogos, logoKind, rollMotd } from "./header.js";

/* ── form builder ── */
function fieldHTML(f) {
  if (f.row) return `<div class="row2">${f.row.map(fieldHTML).join("")}</div>`;
  if (f.type === "section") return `<div class="fsec">${esc(f.label)}${f.hint ? `<span>${esc(f.hint)}</span>` : ""}</div>`;
  if (f.type === "note") return `<p class="hint">${esc(f.label)}</p>`;
  const id = `f-${f.name}`, v = f.value ?? "", dis = f.disabled ? " disabled" : "";
  const hint = f.hint ? `<div class="hint" data-hint="${f.name}">${esc(f.hint)}</div>` : "";
  let ctl;
  switch (f.type) {
    case "textarea":
      ctl = `<textarea id="${id}" name="${f.name}" placeholder="${esc(f.placeholder || "")}" spellcheck="false"${dis}>${esc(v)}</textarea>`; break;
    case "select":
      ctl = `<select id="${id}" name="${f.name}"${dis}>${f.options.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}"${String(val) === String(v) ? " selected" : ""}>${esc(lab)}</option>`; }).join("")}</select>`; break;
    case "checkbox":
      return `<div class="field check"><label><input type="checkbox" name="${f.name}"${v ? " checked" : ""}> ${esc(f.label)}</label>${hint}</div>`;
    case "range":
      ctl = `<input type="range" id="${id}" name="${f.name}" min="${f.min}" max="${f.max}" step="${f.step}" value="${esc(v)}">`; break;
    case "icons":
      ctl = `<input type="hidden" name="${f.name}" value="${esc(v)}"><div class="picker" data-name="${f.name}">${CAT_ICONS.map(n => `<button type="button" data-pick="${n}" class="${n === v ? "sel" : ""}" title="${n}">${svg(n)}</button>`).join("")}</div>`; break;
    case "colors": {
      const opts = (f.inherit ? [["", "inherit"]] : []).concat(Object.keys(COLORS).map(n => [n, n]));
      ctl = `<input type="hidden" name="${f.name}" value="${esc(v)}"><div class="picker" data-name="${f.name}">${opts.map(([n, t]) =>
        `<button type="button" data-pick="${n}" class="${n === v ? "sel" : ""}" title="${t === "inherit" ? "Category color" : t}"><span class="sw${n ? "" : " inherit"}" style="--c:${COLORS[n] || "transparent"}"></span></button>`).join("")}</div>`;
      break;
    }
    case "accent": {
      const chip = (id, label, colors) => `<button type="button" data-pick="${id}" class="${id === v.accent ? "sel" : ""}"><span class="dots">${Object.values(colors).slice(0, 4).map(c => `<i style="--c:${c}"></i>`).join("")}</span>${label}</button>`;
      ctl = `<input type="hidden" name="${f.name}" value="${esc(v.accent)}"><div class="picker accents" data-name="${f.name}">${
        Object.entries(THEMES).map(([id, t]) => chip(id, t.label, t.colors)).join("")
      }<label class="${v.accent === "custom" ? "sel" : ""}" data-custom title="Pick any colour">Custom<input type="color" name="${f.name}Color" value="${esc(v.color)}"></label></div>`;
      break;
    }
    default:
      ctl = `<input type="${f.type || "text"}" id="${id}" name="${f.name}" value="${esc(v)}" placeholder="${esc(f.placeholder || "")}"${f.required ? " required" : ""}${f.min != null ? ` min="${f.min}"` : ""}${f.max != null ? ` max="${f.max}"` : ""} autocomplete="${f.type === "password" ? "new-password" : "off"}" spellcheck="false"${dis}>`;
  }
  return `<div class="field"><label for="${id}">${esc(f.label)}</label>${ctl}${hint}</div>`;
}

/* onSubmit(values) may return false to keep the dialog open. */
export function openForm({ title, fields, onSubmit, submitLabel = "Save" }) {
  const dlg = $("#modal");
  dlg.innerHTML = `<form class="form" novalidate>
    <header><h3>${esc(title)}</h3><button type="button" class="icon-btn sm" data-close aria-label="Close">${svg("x")}</button></header>
    <div class="fields">${fields.map(fieldHTML).join("")}</div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${esc(submitLabel)}</button></footer>
  </form>`;
  const form = $("form", dlg);
  $$("[data-close]", dlg).forEach(b => b.addEventListener("click", () => dlg.close()));
  $$(".picker", dlg).forEach(pk => pk.addEventListener("click", e => {
    const b = e.target.closest("[data-pick]");
    if (!b) return;
    $$(".sel", pk).forEach(x => x.classList.remove("sel"));
    b.classList.add("sel");
    form.elements[pk.dataset.name].value = b.dataset.pick;
  }));
  form.addEventListener("input", e => e.target.closest(".field")?.classList.remove("bad"));
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const bad = $$("[required]", form).find(el => !el.value.trim());
    if (bad) { bad.focus(); return; }
    const vals = {};
    fields.flatMap(f => f.row || [f]).forEach(f => {
      const el = f.name && form.elements[f.name];
      if (!el) return;
      vals[f.name] = f.type === "checkbox" ? el.checked : (f.type === "number" || f.type === "range") ? Number(el.value) : el.value.trim();
    });
    if ((await onSubmit(vals)) !== false) dlg.close();
  });
  if (!dlg.open) dlg.showModal();
  $("input:not([type=hidden]), select, textarea", form)?.focus();
  return form;
}

/* ── category ── */
export function openCategory(cat) {
  openForm({
    title: cat ? `Edit ${cat.name}` : "New category",
    fields: [
      { name: "name", label: "Name", value: cat?.name, required: true },
      { row: [
        { name: "columns", label: "Columns", type: "number", min: 1, max: 8, value: cat?.columns ?? 3 },
        { name: "span", label: "Section width", type: "select", options: SPANS, value: cat?.span ?? 12 },
      ] },
      { name: "icon", label: "Icon", type: "icons", value: cat?.icon || "box" },
      { name: "color", label: "Accent", type: "colors", value: cat?.color || "mint" },
    ],
    onSubmit: async v => {
      const patch = { name: v.name, columns: clamp(v.columns || 3, 1, 8), span: +v.span, icon: v.icon, color: v.color };
      if (cat) Object.assign(cat, patch);
      else cfg.categories.push({ id: uid(), items: [], ...patch });
      await commit(); render();
    },
  });
}

/* ── service / tile ── */
const parseExtra = (text, into) => {
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([\w.]+)\s*:\s*(.*?)\s*$/);
    if (m && m[2] !== "") into[m[1]] = /^-?\d+(\.\d+)?$/.test(m[2]) ? Number(m[2]) : m[2];
  }
  return into;
};

export async function openItem(item, cat) {
  const isNew = !item;
  item = item || {};
  cat = cat || index.get(item.id)?.cat;
  const w = item.widget || {};
  let conn = {};
  if (pendingConn.has(item.id)) conn = pendingConn.get(item.id) || {};
  else if (server && item.id && w.type) { try { conn = await api.getConnection(item.id); } catch { /* none yet */ } }
  const known = ["type", "url", "username", "password", "key", "metric", "fields"];
  const extras = Object.entries(conn).filter(([k]) => !known.includes(k)).map(([k, v]) => `${k}: ${v}`).join("\n");
  const noSrv = !server;

  const form = openForm({
    title: isNew ? `Add service to ${cat.name}` : `Edit ${item.name}`,
    fields: [
      { name: "name", label: "Name", value: item.name, required: true },
      { name: "description", label: "Description", value: item.description },
      { name: "href", label: "Link", value: item.href, placeholder: "https://service.example.com" },
      { name: "icon", label: "Icon", value: item.icon, placeholder: "proxmox.png",
        hint: "dashboard-icons name (proxmox.png), si-github, mdi-server, builtin:cpu or a URL. Blank uses the service's own icon." },
      { row: [
        { name: "cat", label: "Category", type: "select", options: cfg.categories.map(c => [c.id, c.name]), value: cat.id },
        { name: "span", label: "Card width", type: "select", options: [[1, "1 column"], [2, "2 columns"], [3, "3 columns"]], value: item.span || 1 },
      ] },
      { name: "color", label: "Accent", type: "colors", inherit: true, value: item.color || "" },
      { name: "heartbeat", label: "Show ping timeline (last 30 checks)", type: "checkbox", value: !!item.heartbeat },
      { type: "section", label: "Widget", hint: "Connection details are stored on the server only and never sent back to the browser." },
      { row: [
        { name: "wtype", label: "Type", type: "select", options: [["", "None"], ...api.types.map(t => [t, t])], value: w.type || "" },
        { name: "metric", label: "Metric (glances)", value: w.metric || conn.metric, placeholder: "cpu, memory, top:cpu…" },
      ] },
      { name: "display", label: "Display (system tiles)", type: "select", value: item.display || defaultDisplay(item),
        options: [["bar", "Bar"], ["graph", "Graph (last 30 min)"], ["both", "Bar + graph"]], hint: "Disk tiles graph their read/write speed." },
      { name: "limit", label: "Show top (process lists only)", type: "number", min: 1, max: 50, value: w.limit || 5, hint: "How many programs the top:cpu / top:mem lists show." },
      { row: [
        { name: "window", label: "CPU averaged over (s)", type: "number", min: 10, max: 300, value: w.window || 30 },
        { name: "units", label: "CPU % of", type: "select", value: w.units || "total", options: [["total", "Whole CPU (matches CPU tile)"], ["core", "One core (like top)"]] },
      ] },
      { name: "fields", label: "Fields shown (max 4)", value: (w.fields || []).join(", "), placeholder: "blank = all", hint: w.type ? `Available: ${FIELD_KEYS[w.type]}` : "Pick a type to see available fields" },
      { name: "url", label: "Service API URL", value: conn.url, placeholder: "http://192.168.1.10:8080", disabled: noSrv },
      { row: [
        { name: "username", label: "Username / token ID", value: conn.username, disabled: noSrv },
        { name: "password", label: "Password / secret", type: "password", value: conn.password, disabled: noSrv },
      ] },
      { name: "key", label: "API key", type: "password", value: conn.key, disabled: noSrv },
      { name: "extra", label: "Other options", type: "textarea", value: extras, placeholder: "node: pve\nenv: 3\nslug: my-status-page\nlimit: 10\nversion: 2", disabled: noSrv },
    ],
    onSubmit: async v => {
      const next = {
        ...item, id: item.id || uid(), name: v.name,
        description: v.description || undefined, href: v.href || undefined, icon: v.icon || undefined,
        color: v.color || undefined, span: +v.span > 1 ? +v.span : undefined, heartbeat: v.heartbeat || undefined,
        display: v.wtype === "glances" && !/^top:/.test(v.metric) && v.display !== defaultDisplay({ widget: { metric: v.metric } }) ? v.display : undefined,
      };
      if (v.wtype) {
        next.widget = { type: v.wtype };
        if (v.metric) next.widget.metric = v.metric;
        const fl = v.fields.split(",").map(s => s.trim()).filter(Boolean);
        if (fl.length) next.widget.fields = fl;
        if (/^top:/.test(v.metric)) {
          next.widget.limit = clamp(Math.round(v.limit) || 5, 1, 50);
          if (v.metric === "top:cpu") { next.widget.window = clamp(Math.round(v.window) || 30, 10, 300); next.widget.units = v.units; }
        }
      } else delete next.widget;

      if (server && v.wtype) {
        const c = parseExtra(v.extra, { type: v.wtype, url: v.url, username: v.username, password: v.password, key: v.key, metric: v.metric });
        if (editing) pendingConn.set(next.id, c);
        else if (!(await api.saveConnection(next.id, c)).ok) { toast("Couldn't save widget connection"); return false; }
      } else if (server && w.type) queueConn(next.id, null);

      const target = cfg.categories.find(c => c.id === v.cat) || cat;
      const oldCat = index.get(item.id)?.cat;
      if (oldCat === target) target.items[target.items.indexOf(item)] = next;
      else {
        if (oldCat) oldCat.items.splice(oldCat.items.indexOf(item), 1);
        target.items.push(next);
      }
      results.delete(next.id);
      await commit(); render(); refreshItem(next.id);
    },
  });

  form.elements.wtype.addEventListener("change", e => {
    $('[data-hint="fields"]', form).textContent = e.target.value ? `Available: ${FIELD_KEYS[e.target.value]}` : "Pick a type to see available fields";
  });
}

/* ── settings ── */
const bookmarksToText = bm => bm.map(g => [`# ${g.name}`, ...(g.items || []).map(b => `${b.name} | ${b.href}${b.abbr ? ` | ${b.abbr}` : ""}`)].join("\n")).join("\n\n");
const textToBookmarks = text => {
  const out = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) { out.push({ name: line.replace(/^#+\s*/, ""), items: [] }); continue; }
    const [name, href, abbr] = line.split("|").map(s => s.trim());
    if (!name || !href) continue;
    if (!out.length) out.push({ name: "Links", items: [] });
    out[out.length - 1].items.push({ name, href, ...(abbr ? { abbr } : {}) });
  }
  return out;
};

export async function openSettings() {
  if (!(await ensureUnlocked())) return;
  const s = cfg.settings;
  const logos = await loadLogos();                     // pick up newly added files
  const fileName = u => decodeURIComponent(u.split("/").pop());
  const kind = logoKind();
  const prev = { accent: s.accent, accentColor: s.accentColor, theme: s.theme, style: s.style };
  let saved = false;
  const form = openForm({
    title: "Settings",
    fields: [
      { row: [
        { name: "title", label: "Title", value: cfg.title, required: true },
        { name: "logoMode", label: "Logo", type: "select", value: kind === "pick" ? s.logoMode : kind,
          options: [
            ...(logos.length ? [["random", `Rotate through dashboard/icons/ (${logos.length})`]] : []),
            ...logos.map(u => [u, fileName(u)]),
            ["fixed", "Custom logo (below)"],
          ] },
      ] },
      { name: "icon", label: "Custom logo", value: cfg.icon, placeholder: "builtin:snowflake",
        hint: "Used when Logo is set to Custom, or dashboard/icons/ is empty. Any icon format works (builtin:snowflake, a URL…). When rotating, click the logo to roll another." },
      { name: "motd", label: "Messages of the day (one per line, one is picked at random)", type: "textarea", value: cfg.motd.join("\n") },
      { row: [
        { name: "statusCheck", label: "Status dots", type: "select", value: s.statusCheck, options: [["ping", "Ping each service"], ["off", "Widgets only"]] },
        { name: "refreshSec", label: "Refresh every (seconds)", type: "number", min: 2, max: 600, value: s.refreshSec },
      ] },
      { name: "style", label: "Style", type: "select", value: s.style === "classic" ? "classic" : "gummy", options: [["gummy", "Gummy (new)"], ["classic", "Classic (original dark look)"]] },
      { name: "theme", label: "Appearance", type: "select", value: s.theme || "auto", options: [["auto", "Match system"], ["light", "Light"], ["dark", "Dark"]] },
      { name: "accent", label: "Accent colours", type: "accent", value: { accent: s.accent, color: s.accentColor },
        hint: "Recolours the glow, status dots and coloured text. Custom builds a palette from one colour you pick." },
      { name: "glow", label: "Glow", type: "range", min: 0, max: 2, step: 0.1, value: s.glow },
      { row: [
        { name: "grain", label: "Film grain", type: "range", min: 0, max: 0.3, step: 0.01, value: s.grain },
        { name: "patternSpeed", label: "Pattern speed (0 = still)", type: "range", min: 0, max: 4, step: 0.25, value: s.patternSpeed },
      ] },
      { name: "animateGrain", label: "Animate film grain", type: "checkbox", value: s.animateGrain },
      { name: "pattern", label: "Flowing background pattern", type: "checkbox", value: s.pattern },
      { name: "cardHeights", label: "Card heights", type: "select", value: s.cardHeights,
        options: [["equal", "Equal within each row (aligned)"], ["fit", "Fit content (compact, less empty space)"]] },
      { name: "clock", label: "Clock", type: "select", value: s.clock, options: [["24h", "24-hour"], ["12h", "12-hour"], ["off", "Hidden"]] },
      { name: "showStrip", label: "Show status strip", type: "checkbox", value: s.showStrip },
      { name: "showBookmarks", label: "Show bookmarks", type: "checkbox", value: s.showBookmarks },
      { name: "bookmarks", label: "Bookmarks", type: "textarea", value: bookmarksToText(cfg.bookmarks), hint: "# Group name, then one link per line: Name | https://url | AB (AB shows if the site has no icon)" },
    ],
    onSubmit: async v => {
      cfg.title = v.title;
      cfg.icon = v.icon || "builtin:snowflake";
      cfg.motd = v.motd.split("\n").map(x => x.trim()).filter(Boolean);
      cfg.bookmarks = textToBookmarks(v.bookmarks);
      Object.assign(s, {
        logoMode: v.logoMode, statusCheck: v.statusCheck, refreshSec: clamp(v.refreshSec || 5, 2, 600),
        style: v.style, theme: v.theme, accent: v.accent, accentColor: form.elements.accentColor.value,
        glow: v.glow, grain: v.grain, animateGrain: v.animateGrain, pattern: v.pattern, patternSpeed: v.patternSpeed,
        cardHeights: v.cardHeights, showStrip: v.showStrip, showBookmarks: v.showBookmarks, clock: v.clock,
      });
      saved = true;
      await commit(); render(); startLoops(); rollMotd();
    },
  });
  /* live preview while choosing; Cancel/close puts the saved accent back */
  const pk = $(".accents", form), color = form.elements.accentColor;
  const preview = () => { s.accent = form.elements.accent.value; s.accentColor = color.value; render(); };
  const themeField = form.elements.theme.closest(".field");
  const syncStyle = () => { themeField.hidden = form.elements.style.value === "classic"; };   // Classic is always dark
  syncStyle();
  form.elements.theme.addEventListener("change", e => { s.theme = e.target.value; render(); });
  form.elements.style.addEventListener("change", e => { s.style = e.target.value; syncStyle(); render(); });
  pk.addEventListener("click", e => {
    if (!e.target.closest("[data-pick]")) return;
    $("[data-custom]", pk).classList.remove("sel");
    preview();
  });
  color.addEventListener("input", () => {
    form.elements.accent.value = "custom";
    $$(".sel", pk).forEach(x => x.classList.remove("sel"));
    $("[data-custom]", pk).classList.add("sel");
    preview();
  });
  $("#modal").addEventListener("close", () => { if (!saved) { Object.assign(s, prev); render(); } }, { once: true });
}

/* ── import / export ── */
export function exportLayout() {
  const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${cfg.title || "dashboard"}-layout.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function importLayout() {
  if (await ensureUnlocked()) $("#importFile").click();
}

$("#importFile").addEventListener("change", async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.categories)) throw new Error();
    set({ cfg: normalize(data) }); results.clear();
    await commit(); render(); startLoops(); rollMotd();
    toast("Layout imported");
  } catch { toast("That file isn't a dashboard layout"); }
});
