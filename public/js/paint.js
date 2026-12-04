/* Paints live data into cards (status dots, stats, tiles, lists, disks) and the status strip. */
import { BEATS } from "./constants.js";
import { cfg, hostSource, index, results, server } from "./state.js";
import { $, $$, esc, clamp } from "./util.js";
import { defaultDisplay } from "./render.js";

export function status(item, r) {
  const checks = [];
  if (item.widget?.type) {
    checks.push(r.wState === "ok" ? ["ok", r.data?.via ? `Reading via ${r.data.via} (Glances unreachable)` : "Widget reading"]
      : r.wState === "error" ? ["err", `Widget error — ${r.wErr}`] : ["pending", "Connecting…"]);
  }
  if (cfg.settings.statusCheck === "ping" && item.href) {
    const p = r.ping;
    checks.push(!p ? ["pending", "Checking…"]
      : p.ok ? ["ok", `Reachable · ${p.ms} ms${p.status ? ` · HTTP ${p.status}` : ""}`]
      : ["err", `Unreachable — ${p.err}`]);
  }
  if (!checks.length) return { cls: "none", text: "No status check" };
  const has = c => checks.some(x => x[0] === c);
  const cls = has("err") ? "err" : has("pending") ? "pending" : "ok";
  return { cls, text: checks.map(c => c[1]).join("\n") };
}

export function paint(id) {
  const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  const entry = index.get(id);
  if (!card || !entry) return;
  const { item } = entry;
  const r = results.get(id) || {};
  const st = status(item, r);
  const dot = $("[data-dot]", card);
  dot.className = `dot ${st.cls === "ok" && r.data?.via ? "meh" : st.cls}`;   // amber: reading, but from the fallback source
  dot.title = st.text;
  const via = $("[data-via]", card);
  if (via) via.hidden = !r.data?.via;

  const beats = $("[data-beats]", card);
  if (beats && r.hist) {
    const h = r.hist.slice(-BEATS);
    beats.innerHTML = "<i></i>".repeat(BEATS - h.length) + h.map((v, i) => {
      const cls = v === "down" ? "down" : "up";
      const tip = v === "down" ? "down" : `${v} ms`;
      return `<i class="${cls}${i === h.length - 1 ? " last" : ""}" title="${tip}"></i>`;
    }).join("");
  }
  const ms = $("[data-ms]", card);
  if (ms && r.ping) ms.textContent = r.ping.ok ? `${r.ping.ms} ms` : "down";

  const body = $("[data-body]", card);
  if (!body) return;
  if (!r.data) {
    body.innerHTML = r.wState === "error" ? `<div class="stat-err" title="${esc(r.wErr)}">${esc(r.wErr)}</div>` : '<div class="stat-wait"></div>';
  } else if (r.data.disks) paintDisks(card, body, r.data);
  else if (item.widget.type !== "glances") paintStats(body, item, r.data);
  else if (r.data.list) paintList(card, body, r.data);
  else paintTile(body, item, r.data);
}

// "3.4 MB/s" → 3.4 with a small "MB/s"; leaves "1.2M", "8/8", "Now" alone
function valueHTML(v) {
  const m = String(v).match(/^(-?[\d.,]+)\s*([a-zA-Z%°][a-zA-Z/%°]*)$/);
  return m && !/^[kKMB]$/.test(m[2]) ? `${esc(m[1])}<small>${esc(m[2])}</small>` : esc(v);
}

function paintStats(body, item, data) {
  const keys = (item.widget.fields?.length ? item.widget.fields : Object.keys(data)).filter(k => data[k]).slice(0, 4);
  // long values (an IP address, a date) get two columns and a monospace face instead of being cut off
  body.innerHTML = keys.length
    ? keys.map(k => {
      const long = String(data[k].value).length > 9;
      return `<div class="stat${long ? " wide" : ""}" title="${esc(data[k].label)}: ${esc(data[k].value)}"><div class="v${long ? " long" : ""}">${valueHTML(data[k].value)}</div><div class="l">${esc(data[k].label)}</div></div>`;
    }).join("")
    : '<div class="stat-err">No matching fields</div>';
}

function paintTile(body, item, d) {
  const pct = d.pct != null ? clamp(+d.pct, 0, 100) : null;
  const hot = d.warn ?? 90;
  const barc = pct == null ? "" : pct >= hot ? "var(--err)" : pct >= hot * 0.83 ? "var(--warn)" : "";
  const display = item.display || defaultDisplay(item);
  const hasBar = !!d.segments || pct != null, hasGraph = d.series?.length > 1;
  const showGraph = display !== "bar" && hasGraph;
  const showBar = hasBar && (display !== "graph" || !hasGraph);
  const kind = !showBar ? "" : d.segments ? "stack" : "bar";

  const cores = d.cores?.length
    ? `<div class="cores" title="Per-core load">${d.cores.map((c, i) => `<i style="--h:${clamp(+c, 3, 100).toFixed(0)}%" title="Core ${i}: ${(+c).toFixed(0)}%"></i>`).join("")}</div>`
    : "";
  let viz = "";
  if (kind === "stack") {
    viz = `<div class="bar" title="${esc(d.segments.map(s => `${s.label} ${(+s.pct).toFixed(0)}%`).join(" · "))}">${
      d.segments.map(s => `<i class="${s.tone === "soft" ? "soft" : ""}" style="width:${clamp(+s.pct, 0, 100)}%;${s.tone !== "soft" && barc ? `--barc:${barc}` : ""}"></i>`).join("")}</div>`;
  } else if (kind === "bar") {
    viz = `<div class="bar"><i style="width:${pct}%;${barc ? `--barc:${barc}` : ""}"></i></div>`;
  }
  if (showGraph) viz += `${d.seriesLabel ? `<div class="viz-label">${esc(d.seriesLabel)}</div>` : ""}${spark(d.series, item.id)}`;

  const kv = d.meta?.length ? `<div class="kv">${d.meta.map(([k, v]) => `<span>${esc(k)}<b>${esc(v)}</b></span>`).join("")}</div>` : "";
  body.innerHTML = `<div class="tile-main"><div class="big"><span class="v">${esc(d.value)}</span><span class="u">${esc(d.unit || "")}</span></div>${cores}</div>
    <div class="sub">${esc(d.sub || "")}</div><div class="viz">${viz}</div>${kv}`;
}

function paintDisks(card, body, d) {
  const sum = $("[data-sum]", card);
  if (sum) sum.textContent = d.summary || "";
  const fmtH = h => (h == null ? "—" : h >= 10000 ? `${(h / 1000).toFixed(1)}k h` : `${h.toLocaleString()} h`);
  body.innerHTML = d.disks.length ? `<div class="dlist">${d.disks.map(x => {
    const ok = ["PASSED", "OK"].includes(x.health);
    const tip = [x.model, x.size, x.used, x.pe && `${x.pe} P/E cycles used`].filter(Boolean).join(" · ");
    const meta = [
      x.life != null && `<b>${x.life}%</b> life`,
      x.temp != null && `<b>${x.temp}°C</b>`,
      fmtH(x.hours),
      x.written && `${esc(x.written)} written`,
      x.errors && `<em>${x.errors} errors</em>`,
    ].filter(Boolean).join(" · ");
    return `<div class="drow" title="${esc(tip)}">
      <span class="dtype">${esc((x.type || "").toUpperCase())}</span>
      <span class="dname">${esc((x.dev || "").replace("/dev/", ""))}<i>${esc(x.model)}</i></span>
      <span class="dhealth${ok ? "" : " bad"}">${esc(x.health)}</span>
      <span class="dmeta">${meta}</span>
    </div>`;
  }).join("")}</div>` : '<div class="stat-err">No disks reported</div>';
}

function paintList(card, body, d) {
  const rows = d.list || [];
  const max = Math.max(1, ...rows.map(r => +r.pct || 0));
  const sum = $("[data-sum]", card);
  if (sum) sum.textContent = d.summary || "";
  body.innerHTML = rows.length
    ? `<div class="plist">${rows.map((r, i) => `<div class="prow" style="--w:${((+r.pct || 0) / max * 100).toFixed(1)}%" title="${esc(r.detail || r.name)}">
        <span class="rk">${i + 1}</span><span class="nm">${esc(r.name)}${r.count > 1 ? `<i>×${r.count}</i>` : ""}</span>
        <span class="val">${esc(r.value)}</span><span class="ex">${esc(r.extra || "")}</span></div>`).join("")}</div>`
    : '<div class="stat-err">No processes</div>';
}

function spark(s, id) {
  const min = Math.min(...s), max = Math.max(...s);
  const range = Math.max(max - min, (max || 1) * 0.15);
  const lo = min - (range - (max - min)) / 2;
  const pts = s.map((v, i) => `${(i / (s.length - 1) * 100).toFixed(1)} ${(27 - ((v - lo) / range) * 23).toFixed(1)}`);
  const line = "M" + pts.join(" L");
  const gid = `sg-${String(id).replace(/[^\w-]/g, "")}`;
  return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--accent);stop-opacity:.3"/><stop offset="1" style="stop-color:var(--accent);stop-opacity:0"/></linearGradient></defs><path d="${line} L100 30 L0 30 Z" fill="url(#${gid})"/><path class="line" d="${line}"/></svg>`;
}

/* ── status strip + section meta ── */
function findData(pred) {
  for (const [id, { item }] of index) if (pred(item)) { const d = results.get(id)?.data; if (d) return d; }
  return null;
}

export function renderStrip() {
  const el = $("#strip");
  if (!cfg.settings.showStrip) { el.hidden = true; return; }
  let total = 0, up = 0, errs = 0, pending = 0;
  index.forEach(({ item }, id) => {
    const cls = status(item, results.get(id) || {}).cls;
    if (cls === "none") return;
    total++;
    if (cls === "ok") up++;
    if (cls === "err") errs++;
    if (cls === "pending") pending++;
  });
  const parts = [["Services", `${up}/${total} online`]];
  const pve = findData(i => i.widget?.type === "proxmox");
  if (pve) {
    if (pve["resources.cpu"]) parts.push(["PVE CPU", pve["resources.cpu"].value]);
    if (pve["resources.mem"]) parts.push(["PVE RAM", pve["resources.mem"].value]);
    if (pve.lxc) parts.push(["LXC", pve.lxc.value]);
  } else {
    const c = findData(i => i.widget?.type === "glances" && i.widget.metric === "cpu");
    const m = findData(i => i.widget?.type === "glances" && i.widget.metric === "memory");
    if (c) parts.push(["CPU", `${c.value}%`]);
    if (m) parts.push(["RAM", `${m.value}%`]);
  }
  const t = findData(i => i.widget?.type === "glances" && i.widget.metric?.startsWith("sensor:"));
  if (t) parts.push(["Temp", `${t.value}${t.unit || ""}`]);
  const port = findData(i => i.widget?.type === "portainer");
  if (port?.running && port?.total) parts.push(["Docker", `${port.running.value}/${port.total.value}`]);
  const ag = findData(i => i.widget?.type === "adguard");
  if (ag?.blocked_pct) parts.push(["DNS blocked", ag.blocked_pct.value]);
  const sp = findData(i => i.widget?.type === "speedtest");
  const mb = v => String(v ?? "—").replace(/\s*Mbps$/i, "");
  if (sp?.download) parts.push(["WAN", `↓${mb(sp.download.value)} ↑${mb(sp.upload?.value)} Mbps`]);

  const fallback = hostSource?.source === "netdata";
  const state = !server ? ["bad", "Server unreachable"]
    : errs ? [errs > 2 ? "bad" : "meh", `${errs} issue${errs > 1 ? "s" : ""}`]
    : pending ? ["meh", "Checking…"]
    : fallback ? ["meh", "Glances down · using Netdata"] : ["", "Operational"];
  const tip = fallback ? ` title="Glances: ${esc(hostSource.error || "unreachable")}. Host metrics come from Netdata until it's back (no per-core or per-process data)."` : "";
  el.innerHTML = parts.map(([l, v]) => `<span>${esc(l)}<b>${esc(v)}</b></span>`).join("") +
    `<span class="state ${state[0]}"${tip}><span class="dot"></span>${esc(state[1])}</span>`;
  el.hidden = false;

  $$(".section").forEach(sec => {
    const cat = cfg.categories.find(c => c.id === sec.dataset.cat);
    const meta = $("[data-secmeta]", sec);
    if (!cat || !meta) return;
    let n = 0, ok = 0, bad = 0;
    cat.items.forEach(it => {
      const cls = status(it, results.get(it.id) || {}).cls;
      if (cls === "none") return;
      n++;
      if (cls === "ok") ok++;
      if (cls === "err") bad++;
    });
    const hasLinks = cat.items.some(i => i.href);
    meta.textContent = !n ? `${cat.items.length}` : hasLinks ? `${ok}/${n} online` : bad ? `${bad} not reading` : `${n} live`;
    meta.classList.toggle("bad", bad > 0);
  });
}

let stripQueued = false;
export const queueStrip = () => {
  if (stripQueued) return;
  stripQueued = true;
  requestAnimationFrame(() => { stripQueued = false; renderStrip(); });
};
