/* Editing: the edit session (Save / Discard), the ⋯ menu, card actions, drag & drop, layout history. */
import { api } from "./api.js";
import { svg } from "./glyphs.js";
import { cfg, dirty, editLocked, editing, index, pendingConn, readOnly, results, server, snapshot, set } from "./state.js";
import { $, $$, esc, clone, clamp, toast } from "./util.js";
import { DEFAULT, normalize, persist } from "./layout.js";
import { render, updateEditbar, defaultDisplay } from "./render.js";
import { refreshItem, startLoops } from "./live.js";
import { rollMotd, showPage } from "./header.js";
import { ensureUnlocked, isUnlocked, lockNow } from "./lock.js";
import { openCategory, openItem, openSettings, exportLayout, importLayout } from "./forms.js";

/* ── edit session: in edit mode changes stay pending until Save (or are thrown away by Discard) ── */
export async function commit() {
  if (editing) { set({ dirty: true }); return updateEditbar(); }
  return persist();
}

export const queueConn = (id, conn) => (editing ? pendingConn.set(id, conn) : api.saveConnection(id, conn));

async function enterEdit() {
  if (editing) return true;
  if (!(await ensureUnlocked())) return false;
  showPage("home");
  set({ snapshot: clone(cfg), dirty: false, editing: true });
  pendingConn.clear();
  render();
  return true;
}

async function saveEdits() {
  for (const [id, conn] of pendingConn) {
    const r = await api.saveConnection(id, conn);
    if (!r.ok) { toast(r.status === 401 ? "Edit password needed — still editing" : "Couldn't save a widget connection — still editing"); return; }
  }
  pendingConn.clear();
  const was = dirty;
  if (!(await persist())) return;                  // still editing, nothing lost
  set({ editing: false, snapshot: null, dirty: false });
  render(); startLoops();
  if (was) toast("Layout saved");
}

function discardEdits() {
  if (dirty && !confirm("Discard every change made since you started editing?")) return;
  if (snapshot) set({ cfg: snapshot });
  set({ snapshot: null, dirty: false, editing: false });
  pendingConn.clear();
  render(); startLoops(); rollMotd();
  toast("Changes discarded");
}

window.addEventListener("beforeunload", e => { if (editing && dirty) { e.preventDefault(); e.returnValue = ""; } });

/* ── layout history ── */
async function openVersions() {
  if (editing) return toast("Save or discard your edits first");
  if (!server) return toast("Layout history lives on the server");
  let list = [];
  try { list = await api.versions(); } catch { return toast("Couldn't load layout history"); }
  const dlg = $("#modal");
  dlg.innerHTML = `<div class="form"><header><h3>Layout history</h3><button type="button" class="icon-btn sm" data-close aria-label="Close">${svg("x")}</button></header>
    <div class="fields">${list.length ? `<div class="vlist">${list.map(v => `<div class="vrow"><div><b>${esc(new Date(v.ts * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}</b>
      <span>${v.categories} categories · ${v.items} cards</span></div><button class="btn" data-restore="${esc(v.id)}">${svg("reset")} Restore</button></div>`).join("")}</div>`
      : '<p class="hint">No earlier layouts yet. Each save keeps the previous layout here (last 10).</p>'}
      <p class="hint">Restoring keeps your current layout in this list too, so it can be undone.</p></div>
    <footer><button type="button" class="btn" data-close>Close</button></footer></div>`;
  $$("[data-close]", dlg).forEach(b => b.addEventListener("click", () => dlg.close()));
  $$("[data-restore]", dlg).forEach(b => b.addEventListener("click", async () => {
    if (!isUnlocked()) { dlg.close(); if (!(await ensureUnlocked())) return; }
    try {
      set({ cfg: normalize(await api.version(b.dataset.restore)) });
      if (!(await persist())) return;
      render(); startLoops(); rollMotd();
      dlg.close(); toast("Layout restored");
    } catch { toast("Couldn't restore that layout"); }
  }));
  dlg.showModal();
}

/* ── ⋯ menu ── */
function openMenu() {
  const themeItem = cfg.settings.style === "classic" ? null
    : ["theme", "moon", `Theme: ${cfg.settings.theme === "dark" ? "Dark" : cfg.settings.theme === "light" ? "Light" : "Auto"}`];
  const styleItem = ["style", "sliders", `Style: ${cfg.settings.style === "classic" ? "Classic" : "Gummy"}`];
  const items = readOnly ? [styleItem, ...(themeItem ? [themeItem] : []), ["export", "download", "Export layout"]] : [
    ...(editing ? [["save-edits", "check", "Save layout"], ["discard-edits", "x", "Discard changes"]] : [["toggle-edit", "layout", "Edit layout"]]),
    ["add-cat", "plus", "Add category"],
    ["settings", "sliders", "Settings"],
    ...(themeItem ? [themeItem] : []),
    null,
    ["export", "download", "Export layout"],
    ["import", "upload", "Import layout"],
    null,
    ["versions", "history", "Layout history"],
    ...(editLocked && isUnlocked() && !editing ? [["lock", "lock", "Lock editing"]] : []),
    null,
    ["reset", "reset", "Reset to defaults", "danger"],
  ];
  const m = $("#menu");
  m.innerHTML = items.map(i => i ? `<button role="menuitem" class="${i[3] || ""}" data-act="${i[0]}">${svg(i[1])}${i[2]}</button>` : "<hr>").join("");
  m.hidden = false;
  $("#menuBtn").setAttribute("aria-expanded", "true");
}
function closeMenu() { $("#menu").hidden = true; $("#menuBtn").setAttribute("aria-expanded", "false"); }

/* ── actions (every [data-act] button) ── */
async function act(name, btn) {
  const catEl = btn.closest("[data-cat]");
  const cat = catEl && cfg.categories.find(c => c.id === catEl.dataset.cat);
  const id = btn.closest(".card")?.dataset.id;
  const d = +btn.dataset.d || 0;

  switch (name) {
    case "menu": return $("#menu").hidden ? openMenu() : closeMenu();
    case "toggle-edit": return editing ? saveEdits() : enterEdit();
    case "save-edits": return saveEdits();
    case "discard-edits": return discardEdits();
    case "add-cat": return (await enterEdit()) && openCategory();
    case "versions": return openVersions();
    case "lock": return lockNow();
    case "cycle-display": {
      const { item } = index.get(id);
      const order = ["bar", "graph", "both"];
      item.display = order[(order.indexOf(item.display || defaultDisplay(item)) + 1) % order.length];
      await commit(); render(); toast(`${item.name}: ${item.display}`);
      return refreshItem(id);
    }
    case "toggle-beat": {
      const { item } = index.get(id);
      item.heartbeat = !item.heartbeat || undefined;
      await commit(); render(); return refreshItem(id);
    }
    case "theme": {
      if (!readOnly && !(await ensureUnlocked())) return;
      const order = ["auto", "light", "dark"], prev = cfg.settings.theme;
      cfg.settings.theme = order[(order.indexOf(prev || "auto") + 1) % 3];
      if (readOnly) return render();     // demo: session-only
      if ((await commit()) === false) cfg.settings.theme = prev;   // saved password was stale and the prompt got dismissed
      return render();
    }
    case "style":    // demo only (Settings is where this lives otherwise)
      cfg.settings.style = cfg.settings.style === "classic" ? "gummy" : "classic";
      return render();
    case "settings": return openSettings();
    case "export": return exportLayout();
    case "import": return importLayout();
    case "reset":
      if (!(await ensureUnlocked())) return;
      if (!confirm("Reset the layout to defaults? Your edits will be lost (widget connections on the server are kept).")) return;
      set({ cfg: normalize(clone(DEFAULT)) }); results.clear();
      await commit(); render(); startLoops(); rollMotd();
      return toast("Layout reset");
    case "cols": cat.columns = clamp((+cat.columns || 3) + d, 1, 8); await commit(); return render();
    case "cat-move": {
      const i = cfg.categories.indexOf(cat), j = i + d;
      if (j < 0 || j >= cfg.categories.length) return;
      [cfg.categories[i], cfg.categories[j]] = [cfg.categories[j], cfg.categories[i]];
      await commit(); return render();
    }
    case "edit-cat": return openCategory(cat);
    case "del-cat":
      if (!confirm(`Delete "${cat.name}"${cat.items.length ? ` and its ${cat.items.length} service(s)` : ""}?`)) return;
      cfg.categories.splice(cfg.categories.indexOf(cat), 1);
      await commit(); return render();
    case "add-item": return openItem(null, cat);
    case "edit-item": return openItem(index.get(id).item);
    case "del-item": {
      const { item, cat: c } = index.get(id);
      if (!confirm(`Delete "${item.name}"?`)) return;
      c.items.splice(c.items.indexOf(item), 1);
      if (server && item.widget?.type) queueConn(item.id, null);
      results.delete(id);
      await commit(); return render();
    }
  }
}

document.addEventListener("click", e => {
  const btn = e.target.closest("[data-act]");
  if (!e.target.closest(".menu-wrap")) closeMenu();
  if (!btn) return;
  e.preventDefault();
  if (btn.closest("#menu")) closeMenu();
  act(btn.dataset.act, btn);
});

document.addEventListener("change", async e => {
  const el = e.target;
  if (el.dataset.change === "span") {
    const cat = cfg.categories.find(c => c.id === el.closest("[data-cat]").dataset.cat);
    cat.span = +el.value;
    await commit(); render();
  }
});

document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });

/* ── drag & drop (edit mode) ── */
let dragId = null;
const sections = $("#sections");
const clearDrop = () => $$(".drop-before, .drop-after, .drop-empty").forEach(x => x.classList.remove("drop-before", "drop-after", "drop-empty"));
const dropTarget = e => {
  const grid = e.target.closest(".section")?.querySelector("[data-drop]");
  const card = e.target.closest(".card");
  const after = card ? e.clientX > card.getBoundingClientRect().left + card.getBoundingClientRect().width / 2 : false;
  return { grid, card: card && card.dataset.id !== dragId ? card : null, after };
};

sections.addEventListener("dragstart", e => {
  const c = e.target.closest?.(".card");
  if (!editing || !c) return;
  dragId = c.dataset.id;
  c.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragId);
});
sections.addEventListener("dragend", () => { dragId = null; clearDrop(); $$(".dragging").forEach(x => x.classList.remove("dragging")); });
sections.addEventListener("dragover", e => {
  if (!dragId) return;
  const t = dropTarget(e);
  if (!t.grid) return;
  e.preventDefault();
  clearDrop();
  if (t.card) t.card.classList.add(t.after ? "drop-after" : "drop-before");
  else if (!e.target.closest(".card")) t.grid.classList.add("drop-empty");
});
sections.addEventListener("drop", async e => {
  if (!dragId) return;
  const t = dropTarget(e);
  if (!t.grid) return;
  e.preventDefault();
  const { item, cat: from } = index.get(dragId);
  const to = cfg.categories.find(c => c.id === t.grid.dataset.drop);
  from.items.splice(from.items.indexOf(item), 1);
  let i = t.card ? to.items.findIndex(x => x.id === t.card.dataset.id) : to.items.length;
  if (i < 0) i = to.items.length;
  else if (t.card && t.after) i++;
  to.items.splice(i, 0, item);
  dragId = null;
  await commit(); render();
});
