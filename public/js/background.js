/*
 * Background motion, built to stay cheap:
 *
 *  pattern  A soft turbulence texture drawn into a canvas at ¼ of the viewport's CSS size and
 *           scaled up by the browser. The texture is blurry by nature, so nothing visible is lost,
 *           and each frame touches ~1/64 of the pixels a full-resolution layer would (the old CSS
 *           version animated an element 190% of the viewport). Redrawn ~24×/s while drifting.
 *  grain    Noise frames at one cell per CSS pixel, scaled up nearest-neighbour (pixelated), so
 *           cells stay crisp without the resampling shimmer that made earlier versions flash.
 *           12 frames/s, and a quarter of the pixels of drawing at device resolution on 2× screens.
 *
 * Both run on requestAnimationFrame, so they stop while the tab is hidden, and hold still when the
 * system asks for reduced motion.
 */
import { $ } from "./util.js";

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

/* one rAF loop, throttled per layer */
const layers = [];
let raf = 0;
function loop(now) {
  raf = 0;
  for (const l of layers) {
    if (l.running && now - l.last >= 1000 / l.fps - 2) { l.last = now; l.draw(now); }
  }
  if (layers.some(l => l.running)) raf = requestAnimationFrame(loop);
}
const kick = () => { if (!raf && layers.some(l => l.running)) raf = requestAnimationFrame(loop); };

/* ── film grain ── */
const grain = (() => {
  const cv = $("#grain"), ctx = cv.getContext("2d");
  const CELLS = 128, FRAMES = 6;
  let frames = [], lastFrame = -1;

  function build() {
    cv.width = Math.max(1, Math.round(innerWidth));
    cv.height = Math.max(1, Math.round(innerHeight));
    frames = Array.from({ length: FRAMES }, () => {
      const tile = document.createElement("canvas");
      tile.width = tile.height = CELLS;
      const t = tile.getContext("2d");
      const img = t.createImageData(CELLS, CELLS);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = Math.random() ** 1.6 * 255;      // skewed dark so OLED black stays black
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      t.putImageData(img, 0, 0);
      return ctx.createPattern(tile, "repeat");
    });
    draw();
  }

  function draw() {
    let i;
    do i = Math.floor(Math.random() * FRAMES); while (i === lastFrame);
    lastFrame = i;
    const ox = Math.floor(Math.random() * CELLS), oy = Math.floor(Math.random() * CELLS);   // whole cells only
    ctx.setTransform(1, 0, 0, 1, -ox, -oy);
    ctx.fillStyle = frames[i];
    ctx.fillRect(ox, oy, cv.width, cv.height);
  }

  return { build, draw, fps: 12, last: 0, running: false };
})();

/* ── drifting satin pattern ── */
const pattern = (() => {
  const SCALE = 4;                    // canvas pixels are 4×4 CSS pixels
  const TILE = 1000 / SCALE;          // the texture repeats every 1000 CSS px
  const cv = $("#pattern"), ctx = cv.getContext("2d");
  let fill = null, speed = 1, t0 = performance.now();

  // the same texture the CSS version used: tileable turbulence, white with varying alpha
  const SRC = "data:image/svg+xml;utf8," + encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='1000' height='1000'><filter id='s' x='0' y='0' width='100%' height='100%'>" +
    "<feTurbulence type='turbulence' baseFrequency='.0018 .0042' numOctaves='2' seed='23' stitchTiles='stitch'/>" +
    "<feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 -3 1'/></filter><rect width='100%' height='100%' filter='url(#s)'/></svg>");
  const ready = new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const tile = document.createElement("canvas");
      tile.width = tile.height = TILE;
      tile.getContext("2d").drawImage(img, 0, 0, TILE, TILE);
      fill = ctx.createPattern(tile, "repeat");
      res();
    };
    img.src = SRC;
  });

  // keyframes of the old CSS drift: offset (fraction of the viewport's long side), turn, zoom
  const KEYS = [[0, 0, 0, 0, 1], [0.35, 0.133, -0.095, 14, 1.12], [0.7, -0.095, 0.095, -10, 1.06], [1, 0.057, -0.038, 22, 1.16]];
  function pose(now) {
    const period = 60000 / speed;                                    // one pass, then back (alternate)
    const p = ((now - t0) / period) % 2, u = p < 1 ? p : 2 - p;
    const e = (1 - Math.cos(Math.PI * u)) / 2;                        // ease-in-out
    const j = KEYS.findIndex(k => k[0] >= e) || 1;
    const a = KEYS[j - 1], b = KEYS[j], f = (e - a[0]) / (b[0] - a[0] || 1);
    return a.slice(1).map((v, i) => v + (b[i + 1] - v) * f);
  }

  function build() {
    cv.width = Math.max(1, Math.ceil(innerWidth / SCALE));
    cv.height = Math.max(1, Math.ceil(innerHeight / SCALE));
    draw(performance.now());
  }

  function draw(now) {
    if (!fill) return;
    const w = cv.width, h = cv.height, vmax = Math.max(w, h);
    const [dx, dy, rot, zoom] = speed > 0 && !reduceMotion.matches ? pose(now) : [0, 0, 0, 1];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.translate(w / 2 + dx * vmax, h / 2 + dy * vmax);
    ctx.rotate(rot * Math.PI / 180);
    ctx.scale(zoom, zoom);
    const r = Math.hypot(w, h) / zoom;                                // cover the canvas at any angle
    ctx.fillStyle = fill;
    ctx.fillRect(-r, -r, 2 * r, 2 * r);
  }

  return {
    build, draw, ready, fps: 24, last: 0, running: false,
    setSpeed(s) { if (s !== speed) { const now = performance.now(), keep = (now - t0) * speed; speed = s; t0 = now - (s ? keep / s : 0); } },
  };
})();

layers.push(grain, pattern);

let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { grain.build(); pattern.build(); }, 150);
});
reduceMotion.addEventListener?.("change", () => configure(current));

let current = { grain: true, pattern: true, speed: 1 };

/* { grain: animate grain?, pattern: show pattern?, speed: pattern speed (0 = still) } */
export function configure(opts) {
  current = opts;
  const still = reduceMotion.matches;
  grain.running = !!opts.grain && !still;
  pattern.setSpeed(+opts.speed || 0);
  pattern.running = !!opts.pattern && +opts.speed > 0 && !still;
  $("#pattern").hidden = !opts.pattern;
  if (opts.pattern) pattern.ready.then(() => pattern.draw(performance.now()));
  kick();
}

grain.build();
pattern.ready.then(() => pattern.build());
