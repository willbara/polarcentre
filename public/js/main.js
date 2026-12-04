/*
 * polarcentre dashboard — entry point.
 *
 *   main.js        boot (this file)
 *   state.js       shared state           api.js       server API + edit password
 *   layout.js      load / migrate / save  defaults.js  starter layout
 *   render.js      page structure         paint.js     live values + status strip
 *   live.js        polling loops          header.js    logo, clock, MOTD, page switch
 *   editor.js      edit mode, menu, drag  forms.js     dialogs
 *   lock.js        edit password prompt   icons.js     icons, icon cache, glow colour
 *   background.js  grain + pattern        nerd.js      the Nerd page
 *   util.js, constants.js, glyphs.js — helpers
 */
import { api } from "./api.js";
import { cfg, readOnly, server, set } from "./state.js";
import { loadLayout, normalize, persist } from "./layout.js";
import { render } from "./render.js";
import { startLoops } from "./live.js";
import { initHeader, loadLogos, rollMotd, showPage } from "./header.js";
import { isUnlocked } from "./lock.js";
import "./editor.js";   // menu, actions, drag & drop (event listeners)

(async () => {
  initHeader();
  const health = await api.health();
  set({
    server: !!health, editLocked: !!health?.edit_locked, readOnly: !!health?.read_only,
    hostSource: health?.host_source || null, demoTime: health?.demo_time ?? null,
  });
  if (!server) {
    // Opened from another local port while server.py runs on :3000 — go to the live dashboard.
    if (["localhost", "127.0.0.1"].includes(location.hostname) && location.port !== "3000") {
      try { await fetch("http://localhost:3000/api/health", { mode: "no-cors", cache: "no-store" }); location.replace("http://localhost:3000/"); return; }
      catch { /* not running there either */ }
    }
    // Server down: say so (status strip + red dots) and come back by itself once it answers.
    setInterval(async () => { if (await api.health()) location.reload(); }, 15000);
  }
  // The logo list and the saved layout don't depend on each other: fetch both at once.
  const [, { raw, fresh }] = await Promise.all([loadLogos(), loadLayout()]);
  const before = JSON.stringify(raw);
  set({ cfg: normalize(raw) });
  render();
  rollMotd();
  startLoops();
  showPage(location.hash.slice(1));
  // first run, or the layout was migrated: store it (skipped while editing is locked)
  if (server && !readOnly && (fresh || JSON.stringify(cfg) !== before) && isUnlocked()) persist();
})();
