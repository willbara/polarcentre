/*
 * Nerd page — host performance over time plus everything the collector knows:
 * Proxmox guests, Docker containers, processes, disk health and service uptime.
 * Charts are plain SVG drawn at the panel's real width (no libraries).
 */
import { api as P } from "./api.js";
import { dashboardTime } from "./state.js";
import { $, $$, esc, store } from "./util.js";
import { COLORS as C } from "./constants.js";   // live theme colours
const palette = () => [C.rose, C.amber, C.cyan, C.violet, C.mint, C.blue, C.lime, C.white];
const RANGES = [["1h", 3600], ["6h", 21600], ["24h", 86400], ["7d", 604800], ["30d", 2592000]];

let range = store.get("nerd.range", 3600);
let iface = store.get("nerd.iface", "");
let procSort = store.get("nerd.procSort", "cpu");
let timer = null, visible = false, built = false, busy = false;
let data = null, hist = {}, services = [], bucket = 10;

/* ── formatting ── */
const pct = v => (v == null ? "—" : `${(+v).toFixed(v < 10 ? 1 : 0)}%`);
const fmtRate = b => (b == null ? "—" : b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e7 ? 0 : 1)} MB/s` : b >= 1e3 ? `${(b / 1e3).toFixed(b >= 1e4 ? 0 : 1)} KB/s` : `${Math.round(b)} B/s`);
const fmtBytes = b => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
const dur = s => { if (!s) return "—"; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
const niceCeil = v => { if (!(v > 0)) return 1; const m = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map(x => x * m).find(x => x >= v); };
const timeLabel = t => {
  const d = new Date(t * 1000);
  return range > 86400 ? d.toLocaleDateString([], { weekday: "short", day: "numeric" }) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/* ── data ── */
const mainIface = () => {
  const list = data?.ifaces || [];
  return list.find(n => !/^(veth|tap|fw|vmbr|lo$|docker|br-|virbr|wl)/.test(n)) || list.find(n => /^vmbr/.test(n)) || list[0] || "";
};
const tempLabels = () => (data?.sensors || []).map(s => s.label).filter(l => !/^Core \d+$/.test(l));

function historyKeys() {
  const h = data.host || {};
  const keys = ["cpu", "mem", "swap", "iowait", "load:1", "load:5", "load:15"];
  for (let i = 0; i < (h.cores_now?.length || h.cores || 0); i++) keys.push(`core:${i}`);
  const nic = iface && data.ifaces.includes(iface) ? iface : mainIface();
  if (nic) keys.push(`net:${nic}:rx`, `net:${nic}:tx`);
  for (const d of data.disks_io || []) keys.push(`io:${d}:r`, `io:${d}:w`);
  for (const l of tempLabels()) keys.push(`temp:${l}`);
  for (const g of data.guests || []) keys.push(`guest:${g.vmid}:cpu`);
  return keys;
}

async function refresh() {
  if (busy || !visible) return;
  busy = true;
  try {
    data = await P.nerd();
    const [h, sv] = await Promise.all([P.history(historyKeys(), range, 240), P.services(range)]);
    hist = h.series; bucket = h.bucket; services = sv;
    if (!built) build();
    draw();
  } catch (e) {
    const el = $("#nerd .nerr");
    if (el) { el.hidden = false; el.textContent = `Couldn't load data: ${e.message}`; }
    else $("#nerd").innerHTML = `<div class="panel nempty">Couldn't load data: ${esc(e.message)}</div>`;
  } finally { busy = false; }
}

/* ── skeleton ── */
function build() {
  const h = data.host || {};
  const ranges = RANGES.filter(([, s]) => s <= (data.history_days || 7) * 86400);
  const panel = (span, title, body, extra = "", color = "") =>
    `<section class="panel s${span}"${color ? ` style="--accent:${color}"` : ""}><header><h3>${title}</h3>${extra}</header>${body}</section>`;
  $("#nerd").innerHTML = `
    <div class="nhead">
      <div><div class="eyebrow">Observability</div>
        <h2>${esc(h.hostname || "host")} <span>${esc([h.cpu_name, h.cores ? `${h.cores} threads` : "", h.os].filter(Boolean).join(" · "))}</span></h2></div>
      <div class="seg" id="nRange">${ranges.map(([l, s]) => `<button type="button" data-range="${s}"${s === range ? ' aria-pressed="true"' : ""}>${l}</button>`).join("")}</div>
    </div>
    <div class="nerr" hidden></div>
    <div class="kpis" id="nKpis"></div>
    <div class="ngrid">
      ${panel(6, "CPU &amp; memory", '<div class="chart" data-chart="cpu"></div>', '<div class="legend" data-legend="cpu"></div>', C.cyan)}
      ${panel(6, "Per-core load", '<div class="chart" data-chart="cores"></div>', '<span class="pmeta">darker = idle · brighter = busy</span>', C.cyan)}
      ${panel(6, "Network", '<div class="chart" data-chart="net"></div>', '<select id="nIface" aria-label="Interface"></select><div class="legend" data-legend="net"></div>', C.mint)}
      ${panel(6, "Disk I/O", '<div class="chart" data-chart="io"></div>', '<div class="legend" data-legend="io"></div>', C.blue)}
      ${panel(6, "Temperatures", '<div class="chart" data-chart="temp"></div>', '<div class="legend" data-legend="temp"></div>', C.rose)}
      ${panel(6, "Load average", '<div class="chart" data-chart="load"></div>', '<div class="legend" data-legend="load"></div>', C.violet)}
      ${panel(7, "Proxmox guests", '<div class="tablewrap" data-table="guests"></div>', '<span class="pmeta" data-meta="guests"></span>', C.mint)}
      ${panel(5, "Docker containers", '<div class="tablewrap" data-table="containers"></div>', '<span class="pmeta" data-meta="containers"></span>', C.blue)}
      ${panel(7, "Processes", '<div class="tablewrap" data-table="procs"></div>', '<span class="pmeta" data-meta="procs"></span>', C.cyan)}
      ${panel(5, "Services", '<div class="tablewrap" data-table="services"></div>', '<span class="pmeta" data-meta="services"></span>', C.amber)}
      ${panel(12, "Storage", '<div data-table="disks"></div>', '<span class="pmeta" data-meta="disks"></span>', C.mint)}
    </div>`;
  $("#nRange").addEventListener("click", e => {
    const b = e.target.closest("[data-range]");
    if (!b) return;
    range = +b.dataset.range; store.set("nerd.range", range);
    $$("#nRange [data-range]").forEach(x => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
    refresh();
  });
  $("#nIface").addEventListener("change", e => { iface = e.target.value; store.set("nerd.iface", iface); refresh(); });
  $("#nerd").addEventListener("click", e => {
    const th = e.target.closest("[data-sort]");
    if (!th) return;
    procSort = th.dataset.sort; store.set("nerd.procSort", procSort);
    drawProcs();
  });
  built = true;
}

/* ── charts ── */
const S = (key, label, color, extra = {}) => ({ key, label, color, points: hist[key] || [], ...extra });

function lineChart(name, { series, fmt, max, min = 0, height = 190 }) {
  const el = $(`[data-chart="${name}"]`);
  if (!el) return;
  const legend = $(`[data-legend="${name}"]`);
  if (legend) legend.innerHTML = series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)} <b>${s.points.length ? fmt(s.points[s.points.length - 1][1]) : "—"}</b></span>`).join("");
  const all = series.flatMap(s => s.points);
  if (!all.length) { el.innerHTML = `<div class="nempty">Collecting… the first points arrive within ${data?.sample_sec || 10} s.</div>`; return; }

  const W = Math.max(280, el.clientWidth), H = height, L = 52, R = 10, T = 10, B = 22;
  const t1 = dashboardTime() / 1000, t0 = t1 - range;
  const hi = max ?? niceCeil(Math.max(...all.map(p => p[1])) * 1.08);
  const X = t => L + (t - t0) / (t1 - t0) * (W - L - R);
  const Y = v => T + (1 - (Math.min(v, hi) - min) / ((hi - min) || 1)) * (H - T - B);
  const gap = bucket * 2.5;
  const runs = pts => { const out = []; let cur = []; let prev = null;
    for (const p of pts) { if (prev != null && p[0] - prev > gap) { out.push(cur); cur = []; } cur.push(p); prev = p[0]; }
    if (cur.length) out.push(cur); return out; };

  let defs = "", areas = "", lines = "";
  series.forEach((s, i) => {
    const gid = `ng-${name}-${i}`;
    defs += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity="${s.fill ? 0.28 : 0}"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`;
    for (const run of runs(s.points)) {
      const d = run.map((p, j) => `${j ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ");
      if (s.fill) areas += `<path d="${d} L${X(run[run.length - 1][0]).toFixed(1)} ${Y(min)} L${X(run[0][0]).toFixed(1)} ${Y(min)} Z" fill="url(#${gid})"/>`;
      lines += `<path d="${d}" class="ln${s.dash ? " dash" : ""}" stroke="${s.color}" style="--c:${s.color}"/>`;
    }
  });
  const grid = [0, 0.25, 0.5, 0.75, 1].map(f => { const v = min + (hi - min) * f, y = Y(v);
    return `<line x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="g"/><text x="${L - 8}" y="${(y + 3).toFixed(1)}" class="yl">${esc(fmt(v))}</text>`; }).join("");
  const xt = [0, 0.25, 0.5, 0.75, 1].map(f => { const t = t0 + range * f;
    return `<text x="${X(t).toFixed(1)}" y="${H - 6}" class="xl" text-anchor="${f === 0 ? "start" : f === 1 ? "end" : "middle"}">${esc(f === 1 ? "now" : timeLabel(t))}</text>`; }).join("");
  el.innerHTML = `<svg class="lc" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs}</defs>${grid}${areas}${lines}${xt}
    <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/><g class="dots"></g>
    <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/></svg><div class="tip" hidden></div>`;

  const svg = $("svg", el), tip = $(".tip", el), cross = $(".cross", svg), dots = $(".dots", svg);
  const nearest = (pts, t) => { let lo = 0, hi2 = pts.length - 1;
    while (lo < hi2) { const m = (lo + hi2) >> 1; if (pts[m][0] < t) lo = m + 1; else hi2 = m; }
    const c = [pts[lo], pts[lo - 1]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
    return c && Math.abs(c[0] - t) <= gap ? c : null; };
  $(".hit", svg).addEventListener("mousemove", e => {
    const box = svg.getBoundingClientRect();
    const t = t0 + (e.clientX - box.left - L) / (W - L - R) * range;
    const hits = series.map(s => ({ s, p: nearest(s.points, t) })).filter(h => h.p);
    if (!hits.length) { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dots.innerHTML = ""; return; }
    const x = X(hits[0].p[0]);
    cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
    dots.innerHTML = hits.map(h => `<circle cx="${x}" cy="${Y(h.p[1])}" r="3" fill="${h.s.color}"/>`).join("");
    tip.innerHTML = `<div class="tt">${esc(new Date(hits[0].p[0] * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit", second: range <= 3600 ? "2-digit" : undefined }))}</div>` +
      hits.map(h => `<div><i style="background:${h.s.color}"></i>${esc(h.s.label)}<b>${esc(fmt(h.p[1]))}</b></div>`).join("");
    tip.hidden = false;
    tip.style.left = `${Math.min(x + 12, W - tip.offsetWidth - 4)}px`;
    tip.style.top = `${T + 4}px`;
  });
  $(".hit", svg).addEventListener("mouseleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dots.innerHTML = ""; });
}

function heatmap() {
  const el = $('[data-chart="cores"]');
  const n = data.host?.cores_now?.length || data.host?.cores || 0;
  const rows = Array.from({ length: n }, (_, i) => hist[`core:${i}`] || []);
  if (!rows.some(r => r.length)) { el.innerHTML = `<div class="nempty">${data.host_source?.source === "netdata" ? "Per-core data needs Glances (Netdata is standing in)" : "Collecting…"}</div>`; return; }
  const W = Math.max(280, el.clientWidth), L = 52, R = 10, T = 6, B = 22;
  const rowH = Math.max(14, Math.min(26, Math.floor(160 / n))), H = T + rowH * n + B;
  const t1 = dashboardTime() / 1000, t0 = t1 - range;
  const cols = Math.max(1, Math.round(range / bucket)), cw = (W - L - R) / cols;
  const color = v => (v >= 90 ? C.rose : v >= 70 ? C.amber : C.cyan);
  let cells = "";
  rows.forEach((pts, r) => {
    for (const [t, v] of pts) {
      const c = Math.floor((t - t0) / bucket);
      if (c < 0 || c >= cols) continue;
      cells += `<rect x="${(L + c * cw).toFixed(1)}" y="${T + r * rowH + 1}" width="${Math.max(1, cw - 0.6).toFixed(1)}" height="${rowH - 2}" rx="1.5" fill="${color(v)}" fill-opacity="${(0.07 + Math.min(v, 100) / 100 * 0.93).toFixed(2)}"/>`;
    }
  });
  const labels = rows.map((_, r) => `<text x="${L - 8}" y="${T + r * rowH + rowH / 2 + 3}" class="yl">core ${r}</text>`).join("");
  const xt = [0, 0.5, 1].map(f => `<text x="${(L + (W - L - R) * f).toFixed(1)}" y="${H - 6}" class="xl" text-anchor="${f === 0 ? "start" : f === 1 ? "end" : "middle"}">${esc(f === 1 ? "now" : timeLabel(t0 + range * f))}</text>`).join("");
  el.innerHTML = `<svg class="lc" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${labels}${cells}${xt}<rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${rowH * n}"/></svg><div class="tip" hidden></div>`;
  const svg = $("svg", el), tip = $(".tip", el);
  $(".hit", svg).addEventListener("mousemove", e => {
    const box = svg.getBoundingClientRect();
    const r = Math.floor((e.clientY - box.top - T) / rowH), c = Math.floor((e.clientX - box.left - L) / cw);
    const t = t0 + c * bucket, p = (rows[r] || []).find(q => Math.floor((q[0] - t0) / bucket) === c);
    if (!p) { tip.hidden = true; return; }
    tip.innerHTML = `<div class="tt">${esc(new Date(p[0] * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</div><div>core ${r}<b>${pct(p[1])}</b></div>`;
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX - box.left + 12, W - tip.offsetWidth - 4)}px`;
    tip.style.top = `${Math.max(0, e.clientY - box.top - 40)}px`;
  });
  $(".hit", svg).addEventListener("mouseleave", () => { tip.hidden = true; });
}

const miniSpark = pts => {
  if (!pts || pts.length < 2) return "";
  const max = Math.max(1, ...pts.map(p => p[1])), w = 72, h = 18;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${(i / (pts.length - 1) * w).toFixed(1)} ${(h - 1 - p[1] / max * (h - 2)).toFixed(1)}`).join(" ");
  return `<svg class="mini" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}"/></svg>`;
};
// unprivileged LXCs map container uids to 100000+ on the host: 100000 = root inside a container
const user = u => (/^\d+$/.test(u) && +u >= 100000 ? `ct:${+u === 100000 ? "root" : +u - 100000}` : u);
const bar = (v, color = "var(--accent)") => `<div class="nbar"><i style="width:${Math.max(0, Math.min(100, v)).toFixed(1)}%;background:${color}"></i></div>`;

/* ── tables ── */
function drawKpis() {
  const h = data.host || {};
  const g = data.guests || [], c = data.containers || [], d = data.disks || [];
  const up = services.filter(s => s.ok).length;
  const k = [
    ["CPU", pct(h.cpu), `${h.cores || "?"} threads`, C.cyan],
    ["Memory", pct(h.mem), h.mem_total ? `${fmtBytes(h.mem_used)} / ${fmtBytes(h.mem_total)}` : "", C.violet],
    ["Swap", pct(h.swap), "", C.violet],
    ["Load", h.load ? h.load[0].toFixed(2) : "—", h.load ? `5m ${h.load[1].toFixed(2)} · 15m ${h.load[2].toFixed(2)}` : "", C.blue],
    ["Guests", `${g.filter(x => x.status === "running").length}/${g.length}`, "running", C.mint],
    ["Containers", `${c.filter(x => x.state === "running").length}/${c.length}`, "running", C.blue],
    ["Disks", `${d.filter(x => ["PASSED", "OK"].includes(x.health)).length}/${d.length}`, "healthy", C.mint],
    ["Services", `${up}/${services.length}`, "online", up === services.length ? C.mint : C.rose],
  ];
  $("#nKpis").innerHTML = k.map(([l, v, sub, col]) => `<div class="kpi" style="--accent:${col}"><span>${esc(l)}</span><b>${esc(v)}</b><em>${esc(sub)}</em></div>`).join("");
}

function drawGuests() {
  const g = data.guests || [];
  $('[data-meta="guests"]').textContent = `${g.filter(x => x.status === "running").length}/${g.length} running`;
  $('[data-table="guests"]').innerHTML = g.length ? `<table class="ntable"><thead><tr><th>ID</th><th>Guest</th><th class="r">CPU</th><th>Trend</th><th>Memory</th><th class="r">Net ↓ / ↑</th><th class="r">Uptime</th></tr></thead><tbody>${
    g.map(x => `<tr><td class="mono dim">${x.vmid}</td>
      <td><span class="sdot ${x.status === "running" ? "ok" : "off"}"></span>${esc(x.name)} <span class="badge">${x.type === "lxc" ? "LXC" : "VM"}</span></td>
      <td class="r mono">${pct(x.cpu)}</td><td>${miniSpark(hist[`guest:${x.vmid}:cpu`])}</td>
      <td><div class="memcell">${bar(x.maxmem ? x.mem / x.maxmem * 100 : 0)}<span class="mono dim">${fmtBytes(x.mem)} / ${fmtBytes(x.maxmem)}</span></div></td>
      <td class="r mono dim">${fmtRate(x.rx)} / ${fmtRate(x.tx)}</td><td class="r mono dim">${dur(x.uptime)}</td></tr>`).join("")}</tbody></table>`
    : '<div class="nempty">No Proxmox connection (add a proxmox widget).</div>';
}

function drawContainers() {
  const c = data.containers || [];
  $('[data-meta="containers"]').textContent = `${c.filter(x => x.state === "running").length}/${c.length} running`;
  $('[data-table="containers"]').innerHTML = c.length ? `<table class="ntable"><thead><tr><th>Container</th><th>Image</th><th>Status</th></tr></thead><tbody>${
    c.map(x => `<tr><td><span class="sdot ${x.state === "running" ? "ok" : x.state === "exited" ? "err" : "off"}"></span>${esc(x.name)}</td>
      <td class="mono dim trunc" title="${esc(x.image)}">${esc((x.image || "").replace(/^.*\//, ""))}</td>
      <td class="dim">${esc(x.status || x.state).replace(/\((healthy)\)/, '<span class="ok-t">$1</span>').replace(/\((unhealthy)\)/, '<span class="err-t">$1</span>')}</td></tr>`).join("")}</tbody></table>`
    : '<div class="nempty">No Portainer connection (add a portainer widget).</div>';
}

function drawProcs() {
  const rows = [...(data.procs || [])].sort((a, b) => (procSort === "name" ? a.name.localeCompare(b.name) : (b[procSort] || 0) - (a[procSort] || 0))).slice(0, 15);
  const max = Math.max(0.01, ...rows.map(r => r.cpu));
  $('[data-meta="procs"]').textContent = `${data.proc_window || 0}s avg · % of whole CPU · ${data.proc_count || 0} processes`;
  const th = (k, l, cls = "") => `<th class="${cls}${procSort === k ? " on" : ""}" data-sort="${k}">${l}</th>`;
  $('[data-table="procs"]').innerHTML = rows.length ? `<table class="ntable sortable"><thead><tr>${th("name", "Program")}<th>User</th>${th("count", "Procs", "r")}${th("cpu", "CPU", "r")}<th></th>${th("mem", "Mem", "r")}${th("rss", "RSS", "r")}${th("threads", "Threads", "r")}</tr></thead><tbody>${
    rows.map(r => `<tr title="${esc(r.cmd)}"><td>${esc(r.name)}</td><td class="dim" title="${esc(r.user)}">${esc(user(r.user))}</td><td class="r mono dim">${r.count}</td>
      <td class="r mono">${r.cpu < 10 ? r.cpu.toFixed(2) : r.cpu.toFixed(1)}%</td><td class="barcell">${bar(r.cpu / max * 100)}</td>
      <td class="r mono">${r.mem.toFixed(1)}%</td><td class="r mono dim">${esc(r.rss_h)}</td><td class="r mono dim">${r.threads}</td></tr>`).join("")}</tbody></table>`
    : '<div class="nempty">Collecting process data…</div>';
}

function drawServices() {
  const rl = RANGES.find(([, s]) => s === range)?.[0] || "";
  const up = services.filter(s => s.ok).length;
  $('[data-meta="services"]').textContent = `${up}/${services.length} online · uptime over ${rl}`;
  const outages = services.flatMap(s => s.outages.map(o => ({ ...o, name: s.name }))).sort((a, b) => b.start - a.start).slice(0, 6);
  $('[data-table="services"]').innerHTML = services.length ? `<table class="ntable"><thead><tr><th>Service</th><th class="r">Uptime</th><th class="r">Avg</th><th class="r">Now</th></tr></thead><tbody>${
    services.map(s => `<tr title="${esc(s.url)}"><td><span class="sdot ${s.ok ? "ok" : s.ok === false ? "err" : "off"}"></span>${esc(s.name)}</td>
      <td class="r mono${s.uptime != null && s.uptime < 99 ? " err-t" : ""}">${s.uptime == null ? "—" : `${s.uptime.toFixed(s.uptime === 100 ? 0 : 2)}%`}</td>
      <td class="r mono dim">${s.avg_ms == null ? "—" : `${s.avg_ms} ms`}</td><td class="r mono dim">${s.ok ? `${s.ms} ms` : s.ok === false ? "down" : "—"}</td></tr>`).join("")}</tbody></table>
    <div class="outages">${outages.length ? outages.map(o => `<div><span class="sdot err"></span><b>${esc(o.name)}</b> down ${o.minutes < 1 ? "<1" : Math.round(o.minutes)} min · ${esc(new Date(o.start * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</div>`).join("") : '<div class="dim">No outages recorded in this range.</div>'}</div>`
    : '<div class="nempty">No services with links yet.</div>';
}

function drawDisks() {
  const d = data.disks || [], m = data.mounts || [];
  $('[data-meta="disks"]').textContent = `${d.filter(x => ["PASSED", "OK"].includes(x.health)).length}/${d.length} healthy · SMART via Proxmox, refreshed every 15 min`;
  const stat = (l, v) => `<div><span>${l}</span><b>${v}</b></div>`;
  $('[data-table="disks"]').innerHTML = `<div class="dcards">${d.map(x => {
    const ok = ["PASSED", "OK"].includes(x.health);
    return `<div class="dcard${ok ? "" : " bad"}"><div class="dc-top"><span class="dtype">${esc((x.type || "").toUpperCase())}</span><span class="dhealth${ok ? "" : " bad"}">${esc(x.health)}</span></div>
      <div class="dc-name">${esc((x.dev || "").replace("/dev/", ""))}</div><div class="dc-model">${esc([x.model, x.size, x.used].filter(Boolean).join(" · "))}</div>
      <div class="dc-stats">${stat("Life left", x.life != null ? `${x.life}%` : "—")}${stat("Temp", x.temp != null ? `${x.temp}°C` : "—")}${stat("Power-on", x.hours != null ? `${x.hours.toLocaleString()} h` : "—")}${stat("Written", esc(x.written || "—"))}${stat("Errors", x.errors ?? "—")}${x.pe ? stat("P/E cycles", esc(x.pe)) : ""}</div></div>`;
  }).join("") || '<div class="nempty">No disk data (needs the proxmox widget token with Sys.Audit).</div>'}</div>
    <div class="mounts">${m.map(x => `<div class="mrow"><span class="mono">${esc(x.mnt)}</span><span class="dim mono trunc">${esc(x.dev)} · ${esc(x.fs)}</span>
      ${bar(x.pct, x.pct >= 90 ? C.rose : x.pct >= 75 ? C.amber : C.mint)}<span class="mono">${pct(x.pct)}</span><span class="dim mono">${fmtBytes(x.used)} / ${fmtBytes(x.size)}</span></div>`).join("")}</div>`;
}

function draw() {
  if (!data || !built) return;
  const err = $("#nerd .nerr"), errs = Object.entries(data.errors || {}).map(([k, v]) => `${k}: ${v}`);
  if (data.host_source?.source === "netdata") errs.unshift(`Glances unreachable (${data.host_source.error || "no answer"}) — host metrics come from Netdata; processes are Netdata app groups`);
  err.hidden = !errs.length;
  err.textContent = errs.join(" · ");

  const sel = $("#nIface"), nic = iface && data.ifaces.includes(iface) ? iface : mainIface();
  const opts = (data.ifaces || []).filter(n => n !== "lo");
  if (sel.options.length !== opts.length) sel.innerHTML = opts.map(n => `<option>${esc(n)}</option>`).join("");
  sel.value = nic;

  drawKpis();
  lineChart("cpu", { series: [S("cpu", "CPU", C.cyan, { fill: true }), S("mem", "Memory", C.violet), S("swap", "Swap", C.violet, { dash: true }), S("iowait", "I/O wait", C.amber, { dash: true })], fmt: v => `${Math.round(v)}%`, max: 100 });
  heatmap();
  lineChart("net", { series: [S(`net:${nic}:rx`, "Down", C.mint, { fill: true }), S(`net:${nic}:tx`, "Up", C.amber)], fmt: fmtRate });
  lineChart("io", { series: (data.disks_io || []).flatMap((d, i) => [S(`io:${d}:r`, `${d} read`, [C.blue, C.cyan][i % 2], { fill: i === 0 }), S(`io:${d}:w`, `${d} write`, [C.rose, C.amber][i % 2])]), fmt: fmtRate });
  lineChart("temp", { series: tempLabels().map((l, i) => S(`temp:${l}`, l, palette()[i % 8])), fmt: v => `${Math.round(v)}°C`, min: 20 });
  lineChart("load", { series: [S("load:1", "1 min", C.violet, { fill: true }), S("load:5", "5 min", C.blue), S("load:15", "15 min", C.cyan, { dash: true })], fmt: v => v.toFixed(v < 10 ? 2 : 1) });
  drawGuests(); drawContainers(); drawProcs(); drawServices(); drawDisks();
}

let rt;
addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => visible && draw(), 150); });

export const Nerd = {
  show({ server }) {
    visible = true;
    if (!server) { built = false; $("#nerd").innerHTML = '<div class="panel nempty">Dashboard server unreachable — the nerd page needs server.py.</div>'; return; }
    if (!built) $("#nerd").innerHTML = '<div class="panel nempty">Loading…</div>';
    else draw();
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 10000);
  },
  retheme() { built = false; if (visible) refresh(); },   // accent colours changed: rebuild with the new palette
  hide() { visible = false; clearInterval(timer); timer = null; },
};
