/* Polling: widget data, service pings, host uptime and server health. */
import { api } from "./api.js";
import { BEATS } from "./constants.js";
import { cfg, index, results, server, set } from "./state.js";
import { $, pad } from "./util.js";
import { paint, queueStrip } from "./paint.js";
import { drawClock } from "./header.js";

const timers = {};
let uptimeBase = null;

const setResult = (id, patch) => { results.set(id, { ...results.get(id), ...patch }); paint(id); queueStrip(); };

function fetchWidget(id, item) {
  (server ? api.widget(item) : Promise.reject(new Error("dashboard server unreachable"))).then(
    data => setResult(id, { data, wState: "ok", wErr: null }),
    e => setResult(id, { wState: "error", wErr: e.message || "failed" }));
}

function pingItem(id, item) {
  (server ? api.ping(item.href) : Promise.resolve({ ok: false, err: "dashboard server unreachable" })).then(p => {
    const prev = results.get(id)?.hist || [];
    const hist = p.history
      ? p.history.map(v => (v == null ? "down" : v))
      : [...prev, p.ok ? p.ms : "down"].slice(-BEATS);
    setResult(id, { ping: p, hist });
  });
}

export function refreshItem(id) {
  const { item } = index.get(id) || {};
  if (!item) return;
  if (item.widget?.type) fetchWidget(id, item);
  if (item.href && cfg.settings.statusCheck === "ping") pingItem(id, item);
}

function refreshWidgets() {
  if (document.hidden) return;
  index.forEach(({ item }, id) => item.widget?.type && fetchWidget(id, item));
}

function pingAll() {
  if (document.hidden || cfg.settings.statusCheck !== "ping") return;
  index.forEach(({ item }, id) => item.href && pingItem(id, item));
}

/* host metrics source (Glances, or Netdata while Glances is down) + whether editing is locked */
async function syncHealth() {
  if (!server || document.hidden) return;
  const h = await api.health();
  if (!h) return;
  set({ hostSource: h.host_source || null, editLocked: !!h.edit_locked });
  queueStrip();
  const dot = $("#uptimeDot");
  if (uptimeBase && h.host_source?.source === "netdata") { dot.className = "dot meh"; dot.title = "Uptime from Netdata (Glances unreachable)"; }
}

async function syncUptime() {
  const dot = $("#uptimeDot");
  try {
    if (!server) throw new Error("dashboard server unreachable");
    uptimeBase = { s: await api.uptimeSeconds(), at: performance.now() };
    dot.className = "dot ok"; dot.title = "Reading";
  } catch (e) {
    dot.className = "dot err"; dot.title = e.message;
  }
  drawUptime();
  syncHealth();
}

function drawUptime() {
  if (!uptimeBase) return;
  const t = uptimeBase.s + (performance.now() - uptimeBase.at) / 1000;
  $("#uptime").textContent = `${Math.floor(t / 86400)}d ${pad(t % 86400 / 3600)}:${pad(t % 3600 / 60)}:${pad(t % 60)}`;
}

export function startLoops() {
  Object.values(timers).forEach(clearInterval);
  const sec = Math.max(2, +cfg.settings.refreshSec || 5);
  refreshWidgets(); timers.w = setInterval(refreshWidgets, sec * 1000);
  pingAll(); timers.p = setInterval(pingAll, 30000);
  syncUptime(); timers.us = setInterval(syncUptime, 30000);
  timers.ut = setInterval(() => { drawUptime(); drawClock(); }, 1000);
  drawClock();
}

document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshWidgets(); pingAll(); syncUptime(); } });
