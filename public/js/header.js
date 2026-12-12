/* Header: logo (rotating / picked / custom), clock, message of the day, Home ⇄ Nerd switch. */
import { api } from "./api.js";
import { svg } from "./glyphs.js";
import { cfg, dashboardTime, editing, server } from "./state.js";
import { $, $$, monogram, toast } from "./util.js";
import { iconHTML, imgHTML } from "./icons.js";
import { Nerd } from "./nerd.js";

/* ── logo: settings.logoMode is "random" (rotate through dashboard/icons/, like the MOTD),
 *    "/icons/<file>" (always that image) or "fixed" (the custom logo field) ── */
let logos = [];          // images in dashboard/icons/
let logoPick = null;

export async function loadLogos() {
  if (server) { try { logos = await api.icons(); } catch { /* keep the list we have */ } }
  return logos;
}

export const logoKind = () => {
  const m = cfg.settings.logoMode;
  if (m === "fixed" || !logos.length) return "fixed";
  return logos.includes(m) ? "pick" : "random";       // a removed pick falls back to rotating
};
export const logoRolls = () => logoKind() === "random" && logos.length > 1;

function rollLogo() {
  if (logoKind() !== "random") { logoPick = null; return; }
  const others = logos.filter(l => l !== logoPick);
  logoPick = (others.length ? others : logos)[Math.floor(Math.random() * (others.length || logos.length))];
}

function logoHTML() {
  const kind = logoKind();
  if (kind === "pick") return imgHTML([cfg.settings.logoMode], monogram(cfg.title));
  if (kind === "fixed") return iconHTML(cfg.icon, null, cfg.title);
  if (!logoPick || !logos.includes(logoPick)) rollLogo();
  return imgHTML([logoPick], monogram(cfg.title));
}

export function setLogo() {             // fit/glow classes are re-measured when the new image loads
  const el = $("#logo");
  el.classList.remove("fill", "tinted", "pale"); el.style.removeProperty("--ig");
  el.innerHTML = logoHTML();
}

/* ── clock ── */
export function drawClock() {
  const el = $("#clock"), mode = cfg.settings.clock;
  el.hidden = mode === "off";
  if (mode === "off") return;
  const now = new Date(dashboardTime());
  $(".clock-t", el).textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: mode === "12h" });
  $(".clock-d", el).textContent = now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

/* ── message of the day ── */
export function rollMotd() {
  const el = $("#motd");
  const list = cfg.motd.map(s => s.trim()).filter(Boolean);
  el.hidden = !list.length;
  if (!list.length) return;
  let pick;
  do pick = list[Math.floor(Math.random() * list.length)]; while (list.length > 1 && pick === el.textContent);
  if (!el.textContent) { el.textContent = pick; return; }
  el.classList.add("swap");
  setTimeout(() => { el.textContent = pick; el.classList.remove("swap"); }, 220);
}

/* ── pages: Home ⇄ Nerd (hash routed so reloads stay put) ── */
export function showPage(page) {
  page = page === "nerd" ? "nerd" : "home";
  if ((location.hash.slice(1) || "home") !== page) history.replaceState(null, "", page === "home" ? location.pathname : "#nerd");
  $("#home").hidden = page !== "home";
  $("#nerd").hidden = page !== "nerd";
  $$("#pages [data-page]").forEach(b => (b.dataset.page === page ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  page === "nerd" ? Nerd.show({ server }) : Nerd.hide();
}

export function initHeader() {
  $("#menuBtn").innerHTML = svg("dots");
  $("#menuBtn").dataset.act = "menu";
  $('#pages [data-page="home"]').innerHTML = `${svg("home")}<span>Home</span>`;
  $('#pages [data-page="nerd"]').innerHTML = `${svg("nerd")}<span>Nerd</span>`;
  $$("#pages [data-page]").forEach(b => b.addEventListener("click", () => {
    if (b.dataset.page === "nerd" && editing) return toast("Save or discard your edits first");
    showPage(b.dataset.page);
  }));
  addEventListener("hashchange", () => showPage(location.hash.slice(1)));
  $("#motd").addEventListener("click", rollMotd);
  $("#logo").addEventListener("click", () => {
    if (!logoRolls()) return;
    rollLogo();
    setLogo();
  });
}
