/* Not Where You Think: the page's script, joined from the modules of assets/js by tools/build.py */
(() => {
'use strict';
const __m_util = (() => {
// Small helpers shared by the scenes.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent = null, text = null) {
  const svgTags = /^(svg|g|line|rect|circle|path|text|tspan|polyline|polygon|defs|clipPath|linearGradient|stop|title)$/;
  const e = svgTags.test(tag) ? document.createElementNS(NS, tag) : document.createElement(tag);
  for (const k in attrs) if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
  if (text !== null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

// 34.1 -> "34.1", -0.3 -> "−0.3" (the paper's minus sign)
const fmt = (x, nd = 1) => x.toFixed(nd).replace('-', '−');
const signed = (x, nd = 1) => (x > 0 ? '+' : '') + fmt(x, nd);

// policy names of the paper with their subscripts
function nameHTML(name) {
  return name.replace(/π0\.5/, 'π<sub>0.5</sub>').replace(/π0(?![.\d<])/, 'π<sub>0</sub>');
}

// "0.7 s before" / "at the moment" / "0.3 s after" for a push that starts k control steps from the closure
function whenText(k) {
  if (k === 0) return 'when';
  const s = fmt(Math.abs(k) * 0.05, Math.abs(k) % 2 ? 2 : 1);
  return k < 0 ? `${s} s before` : `${s} s after`;
}

// Robot time: one callback per control step (50 ms), however often the screen refreshes.
function ticker(cb, hz = 20) {
  let raf = 0, last = 0, acc = 0, on = false;
  const dt = 1000 / hz;
  const loop = (t) => {
    if (!on) return;
    if (last) acc += Math.min(250, t - last);
    last = t;
    while (acc >= dt) { acc -= dt; cb(); }
    raf = requestAnimationFrame(loop);
  };
  return {
    start() { if (!on) { on = true; last = 0; acc = 0; raf = requestAnimationFrame(loop); } },
    stop() { on = false; cancelAnimationFrame(raf); },
    get running() { return on; },
  };
}

// Run fn(true/false) when the element enters or leaves the viewport.
function onVisible(node, fn, margin = '0px') {
  if (!('IntersectionObserver' in window)) { fn(true); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => fn(e.isIntersecting)), { rootMargin: margin, threshold: 0.01 });
  io.observe(node);
}

function onResize(node, fn) {
  let w = -1, raf = 0;
  const run = () => { const nw = node.clientWidth; if (nw !== w && nw > 0) { w = nw; fn(nw); } };
  if ('ResizeObserver' in window) new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(run); }).observe(node);
  else addEventListener('resize', run);
  run();
}

// Data files.  Over http they are fetched.  Opened straight from disk (file://) a browser refuses fetch, so the build
// writes the same data once more as a script (assets/data/inline.js) that is loaded only in that case.
let inline = null;
function inlineData() {
  if (location.protocol !== 'file:') return Promise.resolve(null);
  if (!inline) {
    inline = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'assets/data/inline.js';
      s.onload = () => resolve(window.NWYT_INLINE || null);
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
  }
  return inline;
}
async function loadJSON(url) {
  const d = await inlineData();
  if (d && d.json[url] !== undefined) return d.json[url];
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}
async function loadBytes(url) {
  const d = await inlineData();
  if (d && d.bin[url] !== undefined) {
    const raw = atob(d.bin[url]), a = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) a[i] = raw.charCodeAt(i);
    return a.buffer;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}
return {$, $$, clamp, reduced, el, fmt, signed, nameHTML, whenText, ticker, onVisible, onResize, loadJSON, loadBytes};
})();
const __m_film = (() => {
// A film is a folder of frames, one per control step, drawn on a canvas: it can be scrubbed to any step at once.
// The picture floats on the black stage: the page says where (scale and offset), and edges that fall inside the
// canvas fade to black.
const { reduced } = __m_util;

const ease = (u) => 1 - Math.pow(1 - u, 3);

class Film {
  constructor(root, base, manifest) {
    this.root = root;
    this.canvas = root.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.base = base;
    this.man = manifest;
    this.images = new Map();
    this.step = 0;
    this.setName = null;
    this.place = null;                                       // { k, dx, dy } in CSS pixels of the canvas
    this.raf = 0;
    this.onset = () => {};                                   // called when the screen's shape switches the frame set
    this.held = false;                                       // no new frame is asked for while this is set (see hold)
    this.kick = () => {};                                    // goes on with the frames still to load
    this.pick();
    this.fit();
  }

  // The frames load in the background from the moment the page opens.  While something else needs the connection
  // (the film that plays further down the page), the loader waits: frames already asked for arrive, no new ones start.
  hold(on) {
    if (this.held === !!on) return;
    this.held = !!on;
    if (!this.held) this.kick();
  }

  // portrait screens get the tall framing
  pick() {
    const name = innerHeight > innerWidth * 1.08 && this.man.sets.tall ? 'tall' : 'wide';
    if (name === this.setName) return false;
    this.setName = name; this.set = this.man.sets[name]; this.images = new Map();
    return true;
  }

  // call on resize: true when the frame set changed (the caller then loads it)
  resize() {
    const changed = this.pick();
    this.fit();
    if (changed) this.load(this.step);
    return changed;
  }

  fit() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (w && h && (this.canvas.width !== w || this.canvas.height !== h)) { this.canvas.width = w; this.canvas.height = h; }
    this.dpr = dpr;
  }

  url(step) { return `${this.base}/${this.set.dir}/s${String(step).padStart(3, '0')}.webp`; }

  // coarse to fine, so that scrubbing works after a few frames and sharpens as the rest arrives
  load(first = 0) {
    const steps = this.set.steps;
    const seen = new Set(), order = [];
    const push = (s) => { if (!seen.has(s)) { seen.add(s); order.push(s); } };
    push(steps.reduce((a, b) => (Math.abs(b - first) < Math.abs(a - first) ? b : a), steps[0]));
    // a visitor who asked to save data, or whose link is too slow for the whole film (under 1 Mbit/s), gets every 4th frame
    const c = navigator.connection;
    const lean = !!c && (c.saveData === true || /(^|-)2g$/.test(c.effectiveType || '') || (c.downlink > 0 && c.downlink < 1));
    for (let stride = 32; stride >= (lean ? 4 : 1); stride >>= 1) for (let i = 0; i < steps.length; i += stride) push(steps[i]);
    const set = this.setName;
    let i = 0, active = 0;
    const retried = new Set();
    return new Promise((resolve) => {
      let firstDone = false;
      const next = () => {
        if (set !== this.setName) return;
        while (!this.held && active < 6 && i < order.length) {
          const s = order[i++];
          const im = new Image();
          im.decoding = 'async';
          active++;
          let again = !retried.has(s);                     // a frame that fails to load is asked for once more, at the end
          im.onload = im.onerror = () => {
            active--;
            if (im.naturalWidth && set === this.setName) {
              this.images.set(s, im);
              if (!firstDone) { firstDone = true; this.root.classList.add('ready'); this.draw(this.step); resolve(); }
              else if (this.nearest(this.step) === s) this.draw(this.step);
            } else if (!im.naturalWidth && again) { retried.add(s); order.push(s); }
            next();
          };
          im.src = this.url(s);
        }
      };
      this.kick = next;
      next();
    });
  }

  nearest(step) {
    if (this.images.has(step)) return step;
    let best = null, bd = 1e9;
    for (const s of this.images.keys()) {
      const d = Math.abs(s - step) + (s > step ? 0.5 : 0);     // prefer the frame just before
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  // where the picture sits; with ms > 0 it glides there
  setPlacement(p, ms = 0) {
    cancelAnimationFrame(this.raf);
    if (!this.place || !ms || reduced.matches) { this.place = p; this.draw(this.step); return; }
    const from = this.place, t0 = performance.now();
    const tick = (now) => {
      const u = Math.min(1, (now - t0) / ms), e = ease(u);
      this.place = { k: from.k + (p.k - from.k) * e, dx: from.dx + (p.dx - from.dx) * e, dy: from.dy + (p.dy - from.dy) * e };
      this.draw(this.step);
      if (u < 1) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  draw(step) {
    this.step = step;
    const c = this.canvas, g = this.ctx, d = this.dpr || 1;
    g.fillStyle = '#000';
    g.fillRect(0, 0, c.width, c.height);
    const s = this.nearest(step);
    if (s === null) return;
    const im = this.images.get(s), set = this.set;
    const P = this.place || { k: Math.max(c.width / d / set.w, c.height / d / set.h), dx: 0, dy: 0 };
    const x = P.dx * d, y = P.dy * d, w = set.w * P.k * d, h = set.h * P.k * d;
    g.drawImage(im, x, y, w, h);
    // edges of the picture that lie inside the canvas fade into the stage
    const F = 0.16 * Math.min(w, h);
    const fade = (x0, y0, x1, y1, rx, ry, rw, rh) => {
      const gr = g.createLinearGradient(x0, y0, x1, y1);
      gr.addColorStop(0, '#000'); gr.addColorStop(0.25, 'rgba(0,0,0,.82)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(rx, ry, rw, rh);
    };
    if (x > -1) fade(x, 0, x + F, 0, x - 1, y, F + 2, h);
    if (x + w < c.width + 1) fade(x + w, 0, x + w - F, 0, x + w - F - 1, y, F + 2, h);
    if (y > -1) fade(0, y, 0, y + F, x, y - 1, w, F + 2);
    if (y + h < c.height + 1) fade(0, y + h, 0, y + h - F, x, y + h - F - 1, w, F + 2);
  }
}
return {Film};
})();
const __m_model = (() => {
// The closed-loop model of the paper (Sec. 5, Eqs. 1-3; Secs. S5.2, S5.4), as the code repository computes it.
// A port of the repository's nwyt/model/closed_loop.py: the same functions, the same order of operations.  The build
// runs both on the same inputs and stops if they differ (tools/check_model.py).  No DOM in this file.
//
//   d[t+1] = d[t] + a c[t] + b v[t]       d   lateral offset of the pushed hand from the unpushed path (cm)
//   v[t+1] = a' c[t] + b' v[t]            v   the hand's velocity times the control step (cm)
//   c[t]   = -k(tau_q) (1 - p(tau_t)) d_q for the e steps after the query q
//
//   tau     time to the unpushed closure g, in seconds (control steps / 20)
//   k(tau)  commanded gain; p(tau) contact share; both measured in 0.2 s bins of tau

const RATE_HZ = 20;        // control rate of LIBERO
const ACTION_CM = 5;       // one action unit shifts the controller target by 5 cm
const PUSH_STEPS = 4;      // a push lasts four steps
const BIN_STEPS = 4, N_BINS = 22; // k and p are measured in 0.2 s bins of tau, up to 4.4 s before the closure
const round2 = (x) => Math.round(x * 100) / 100;
const TAU_EDGES = Array.from({ length: N_BINS + 1 }, (_, i) => round2((i * BIN_STEPS) / RATE_HZ));
const TAU_MID = Array.from({ length: N_BINS }, (_, i) => (TAU_EDGES[i] + TAU_EDGES[i + 1]) / 2);

// numpy.interp: linear between the points, constant before the first and after the last
function interp(x, xs, ys) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
  const slope = (ys[hi] - ys[lo]) / (xs[hi] - xs[lo]);
  return slope * (x - xs[lo]) + ys[lo];
}

// k(tau) or p(tau) as a function of tau in seconds from its values in the bins
function curve(binValues) {
  return (tau) => interp(tau, TAU_MID, binValues);
}

// (a, b, a', b') of Eq. 1 for an operational-space controller with critical damping (closed form of Sec. S5.4)
function controllerCoefficients(stiffness = 150, rateHz = RATE_HZ) {
  const x = Math.sqrt(stiffness) * (1 / rateHz), ex = Math.exp(-x);
  return [1 - (1 + x) * ex, ex, x * x * ex, (1 - x) * ex];
}

// share of a constant commanded step that the hand covers in the first control step from rest, and per step in
// steady motion (the alpha of Eq. 2)
function controllerShares([a, b, a1, b1]) {
  return [a, a + (b * a1) / (1 - b1)];
}

// Eq. 1: the offset d[0 .. n] over the n = added.length steps before the unpushed closure, starting at rest.
//   added       shift commanded at each step on top of the policy's correction (cm): the push or a residual
//   gain        k(tau), a function of the time to the closure in seconds
//   contact     p(tau); null leaves the contact term out
//   execSteps   e: the policy plans again every e steps, from step firstQuery on (default e)
//   trace       optional object that receives c (the commanded shift per step, without `added`) and the query steps
function simulate(added, gain, contact, execSteps, firstQuery, coefficients, trace = null) {
  const [a, b, a1, b1] = coefficients;
  const n = added.length;
  const first = firstQuery === null || firstQuery === undefined ? execSteps : firstQuery;
  const d = new Float64Array(n + 1);
  let velocity = 0, correction = 0;
  if (trace) { trace.c = new Float64Array(n); trace.queries = []; trace.held = new Float64Array(n); }
  for (let t = 0; t < n; t++) {
    const tau = (n - t) / RATE_HZ;
    let shift = added[t];
    if (t >= first) {
      if ((t - first) % execSteps === 0) { correction = -gain(tau) * d[t]; if (trace) trace.queries.push(t); }
      const applied = contact === null || contact === undefined ? correction : correction * (1 - contact(tau));
      shift += applied;
      if (trace) { trace.c[t] = applied; trace.held[t] = contact ? contact(tau) : 0; }
    }
    d[t + 1] = d[t] + (a * shift + b * velocity);
    velocity = a1 * shift + b1 * velocity;
  }
  return d;
}

// the commanded shift of a push of size m over `steps` steps: 5 m cm in each of its four steps
function push(steps, size = 1) {
  const added = new Float64Array(steps);
  for (let i = 0; i < Math.min(PUSH_STEPS, steps); i++) added[i] = ACTION_CM * size;
  return added;
}

// S = d[g] / d[s+e]: the share of the offset at the first re-observation that is left at the unpushed closure,
// stepsLeft = g - (s + e) steps later (tau_0 = stepsLeft / 20 s)
function shareLeft(stepsLeft, gain, contact, execSteps, size, coefficients) {
  if (stepsLeft < 1) return NaN;
  const d = simulate(push(execSteps + stepsLeft, size), gain, contact, execSteps, null, coefficients);
  return d[d.length - 1] / d[execSteps];
}

// shift of the hand at the closure (cm) caused by a residual of `units` action units per step, held in one direction
// through a window that begins `start` steps before the closure and lasts `steps` steps (Fig. 3d)
function residualShift(units, start, steps, gain, contact, execSteps, coefficients) {
  const added = new Float64Array(start);
  for (let i = 0; i < Math.min(steps, start); i++) added[i] = ACTION_CM * units;
  const d = simulate(added, gain, contact, execSteps, 0, coefficients);
  return d[d.length - 1];
}

// L(d) of Eq. 3 for beta = (b0, b1, b2): the probability that a pushed branch fails when its unpushed branch succeeds,
// at a misalignment of d cm at the closure
function failureCurve([b0, b1, b2], d) {
  return 1 / (1 + Math.exp(-(b1 * d + b2 * (d * d) + b0)));
}
return {RATE_HZ, ACTION_CM, PUSH_STEPS, TAU_MID, interp, curve, controllerCoefficients, controllerShares, simulate, push, shareLeft, residualShift, failureCurve};
})();
const __m_hero = (() => {
// Hero: the visitor picks the moment of the episode where a push would cost the most; the page then shows the
// measured cost per phase (Fig. 1 of the paper, upper bars).
const { $, $$, el, clamp, fmt, reduced, ticker, onResize, onVisible } = __m_util;

const NAMES = { free: 'Free motion', approach: 'Approach', grasp: 'Grasp', carry: 'Carry', release: 'Release' };
const VERDICT = {
  free: 'your pick: free motion',
  approach: 'your pick: the approach',
  grasp: 'your pick: the grasp',
  carry: 'your pick: the carry, where no pushes were made',
  release: 'your pick: the release',
};

function initHero(data, film) {
  const ep = data.episode, N = ep.shown_steps, cost = data.breaking.pooled;
  const hero = $('#top'), ruler = $('#hero-ruler'), svg = ruler.querySelector('svg'), cols = $('#hero-cols');
  const head = ruler.querySelector('.playhead'), time = $('#hero-time'), guess = $('#hero-guess');
  const colour = Object.fromEntries(data.phases.map((p) => [p.id, p.color]));
  const zones = ep.zones.map(([a, b, id]) => ({ a, b, id }));
  const zoneOf = (s) => (zones.find((z) => s >= z.a && s <= z.b) || {}).id || null;      // null: between the bands
  let W = 0, step = 0, revealed = false, picked = null, hold = false, resume = 0, tags = [];
  const x = (s) => (s / (N - 1)) * W;

  function build() {
    W = ruler.clientWidth;
    svg.setAttribute('viewBox', `0 0 ${W} 40`);
    svg.replaceChildren();
    for (const z of zones) {
      el('rect', { class: 'band', x: x(z.a), y: 8, width: x(z.b + 1) - x(z.a), height: 4, fill: colour[z.id] }, svg);        // from its first step to the next band's first
    }
    for (let s = 0; s < N; s += W < 700 ? 2 : 1) {      // every step is a tick; every other one where they would merge
      const major = s % 10 === 0;
      el('line', { class: major ? 'tick major' : 'tick', x1: x(s), x2: x(s), y1: major ? 12 : 19, y2: 26 }, svg);
    }
    place();
    if (revealed) columns(false);
    stage(0);
  }

  function place() {
    head.style.transform = `translateX(${x(step)}px)`;
    head.classList.toggle('flip', x(step) > W - 70);
    if (picked !== null) { guess.style.left = `${x(picked)}px`; guess.classList.toggle('flip', x(picked) > W - 150); }
  }

  function set(s) {
    step = clamp(Math.round(s), 0, N - 1);
    film.draw(step);
    time.textContent = `${(step / ep.hz).toFixed(2)} s`;
    ruler.setAttribute('aria-valuenow', (step / ep.hz).toFixed(2));
    ruler.setAttribute('aria-valuetext', `${(step / ep.hz).toFixed(2)} seconds` + (revealed && zoneOf(step) ? `, ${NAMES[zoneOf(step)]}` : ''));
    place();
  }

  // ---- where the film sits: a soft-edged picture on the black stage, clear of the type ----
  const textRight = (node) => {                       // right edge of the text itself, not of its box
    if (!node || node.hidden) return 0;
    const r = document.createRange(); r.selectNodeContents(node);
    return Math.max(0, ...[...r.getClientRects()].map((b) => b.right));
  };
  function placement() {
    const R = hero.getBoundingClientRect(), HW = R.width, HH = R.height, s = film.set, a = s.action || [0, 0, 1, 1];
    const m = parseFloat(getComputedStyle(hero).paddingLeft) || 20;
    const cover = Math.max(HW / s.w, HH / s.h);
    const rulerTop = ruler.getBoundingClientRect().top - R.top, copyBottom = $('.hero-copy').getBoundingClientRect().bottom - R.top;
    const aw = (a[2] - a[0]) * s.w, ah = (a[3] - a[1]) * s.h;
    const below = () => {                             // the action between the copy and the ruler
      const top = copyBottom + 10, bottom = rulerTop - 16;
      const k = Math.min(cover, HW / aw, Math.max(40, bottom - top) / ah);
      return { k, dx: HW / 2 - ((a[0] + a[2]) / 2) * s.w * k, dy: top + (bottom - top - ah * k) / 2 - a[1] * s.h * k };
    };
    if (film.setName === 'tall') return { ...below(), under: true };       // phones: the columns rise over the film
    // wide screens: the picture is as large as it can be with the arm and the objects right of the type and the lowest
    // object above the ruler; its bottom edge then sits on the ruler (the top of the frame may leave the screen).
    // `a[0]` is the left edge of everything that is not table (the leftmost object), `a[2]` the right edge.
    const right = HW - m;
    const titleR = textRight($('#title')) - R.left, lineR = Math.max(textRight($('#hero-ask')), textRight($('#hero-answer'))) - R.left;
    const fit = (left, bottom) => {
      const k = Math.min(1.25 * cover, (right - left) / ((a[2] - a[0]) * s.w), (bottom - 60) / ((a[3] - a[1]) * s.h));
      return { k, dx: right - a[2] * s.w * k, dy: bottom - a[3] * s.h * k };
    };
    const ask = fit(Math.max(titleR, lineR) + 22, rulerTop - 16);
    if (!revealed) return ask;
    // revealed: right of the leading number, above the labels of the short columns that stand under the picture
    const cr = cols.getBoundingClientRect(), lead = tags.find((t) => t.lead);
    const left = Math.max(lineR + 22, lead ? cr.left - R.left + lead.r + 30 : 0);
    const low = tags.filter((t) => !t.lead && cr.left - R.left + t.r > left).map((t) => cr.bottom - R.top - t.top - 12);
    const p = fit(left, Math.min(rulerTop - 16, ...low));
    // the title is wider than the answer line: keep the picture's top clear of it, or keep it right of the title
    const titleB = $('#title').getBoundingClientRect().bottom - R.top;
    if (p.dx + a[0] * s.w * p.k < titleR + 22 && p.dy + (s.arm_top ?? 0) * s.h * p.k < titleB) {
      const q = fit(Math.max(left, titleR + 22), Math.min(rulerTop - 16, ...low));
      if (q.k > 0.8 * p.k) return q;
    }
    if (!(p.k > 0.55 * ask.k)) return { ...ask, under: true };            // no room beside the columns: stay, and dim
    return p;
  }
  function stage(ms) {
    if (!film.set) return;
    const p = placement();
    hero.classList.toggle('film-under', !!p.under);
    film.setPlacement({ k: p.k, dx: p.dx, dy: p.dy }, ms);
  }

  // the film runs by itself until the visitor takes the ruler
  const play = ticker(() => { if (!hold) set(step >= N - 1 ? 0 : step + 1); }, ep.hz);
  const pause = () => { hold = true; clearTimeout(resume); };
  const later = (ms = 900) => { clearTimeout(resume); resume = setTimeout(() => { hold = false; }, ms); };

  const stepAt = (e) => { const r = ruler.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * (N - 1); };
  ruler.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) { pause(); set(stepAt(e)); } });
  ruler.addEventListener('pointerdown', (e) => { pause(); set(stepAt(e)); if (e.pointerType !== 'mouse') { try { ruler.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ } } });
  ruler.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && (revealed || reduced.matches === false)) later(revealed ? 600 : 1400); });
  ruler.addEventListener('click', (e) => { if (!revealed && e.detail && matchMedia('(hover:hover)').matches) pick(step); });
  ruler.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (d) { pause(); set(step + d * (e.shiftKey ? 10 : 1)); e.preventDefault(); }
    else if (e.key === 'Home') { pause(); set(0); e.preventDefault(); }
    else if (e.key === 'End') { pause(); set(N - 1); e.preventDefault(); }
    else if ((e.key === 'Enter' || e.key === ' ') && !revealed) { pick(step); e.preventDefault(); }
  });
  $('#hero-pick').addEventListener('click', () => pick(step));
  $('#hero-show').addEventListener('click', () => reveal(null));

  function pick(s) {
    if (revealed) return;
    picked = s;
    pause();
    if (reduced.matches) { reveal(zoneOf(s)); return; }
    hero.classList.add('jolt');                       // the push: the picture is shoved sideways for a moment
    setTimeout(() => { hero.classList.remove('jolt'); reveal(zoneOf(s)); }, 430);
  }

  function columns(animate) {
    cols.replaceChildren();
    const H = cols.clientHeight, narrow = matchMedia('(max-width: 860px)').matches;      // the same switch as the style sheet's
    const top = Math.max(...Object.values(cost).filter((v) => v !== null));
    const shown = [zones[0], zones[1], zones[2], zones[3], zones[4]];
    const made = [];
    for (const z of shown) {
      const v = cost[z.id], lead = z.id === 'approach';
      const h = v === null ? 14 : Math.round((v / top) * (H - 6));
      const cx = x((z.a + z.b + 1) / 2);
      const c = el('div', { class: `col z-${z.id}${lead ? ' lead' : ''}${v === null ? ' none' : ''}`, style: `left:${cx}px;--c:${colour[z.id]}` }, cols);
      const stem = el('div', { class: 'stem' }, c);
      const tag = el('div', { class: 'tag' }, c);
      const name = `<span>${NAMES[z.id]}</span>`;
      tag.innerHTML = v === null ? `${name}<em>no pushes made</em>` : `${name}<b>${fmt(v)}<i>pp</i></b>`;       // every label above its number
      if (lead) tag.querySelector('b').style.fontSize = `${Math.round(Math.min(narrow ? Math.max(56, 0.14 * W) : 150, 0.36 * H))}px`;
      if (!narrow && cx + 14 + tag.offsetWidth > W) c.classList.add('flip');
      made.push({ stem, tag, h, lead, cx, above: narrow && z.id !== 'approach' && z.id !== 'grasp' });
    }
    // a number hangs beside the top of its column where the column is tall enough, and sits on top of it otherwise
    tags = made.map(({ tag, h, lead, cx, above }) => {
      const th = tag.offsetHeight, bottom = h >= th + 6 && !above ? h - th : h + 8;
      return { lead, bottom, top: bottom + th, r: cx + tag.offsetLeft + tag.offsetWidth };     // top: its upper edge above the ruler
    });
    const grow = () => made.forEach(({ stem, tag, h }, i) => { stem.style.height = `${h}px`; tag.style.bottom = `${tags[i].bottom}px`; });
    if (animate && !reduced.matches) requestAnimationFrame(() => requestAnimationFrame(grow)); else grow();
  }

  function reveal(phase) {
    if (revealed) return;
    revealed = true;
    hero.classList.add('revealed');
    $('#hero-ask').hidden = true;
    $('#hero-answer').hidden = false;
    guess.firstElementChild.textContent = phase ? VERDICT[phase] : 'your pick';
    $('#hero-unit').hidden = false;
    $('#hero-credit').hidden = true;
    $('#hero-show').hidden = true;
    $('#hero-next').hidden = false;
    if (picked !== null) { guess.hidden = false; }
    columns(true);
    place();
    stage(900);                                       // the picture makes room as the columns rise
    if (!reduced.matches) { set(ep.starts.approach - 8); later(1300); } else set(ep.starts.approach);
  }

  onResize(ruler, build);
  if ('ResizeObserver' in window) new ResizeObserver(() => { if (revealed) { columns(false); stage(0); } }).observe(cols);
  addEventListener('resize', () => { film.resize(); stage(0); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (revealed) columns(false); stage(0); });
  set(reduced.matches ? ep.starts.approach : 0);
  // the film runs only while the hero is on screen and the tab is in front
  let onScreen = true;
  const sync = () => { if (onScreen && !document.hidden && !reduced.matches) play.start(); else play.stop(); };
  onVisible(hero, (v) => { onScreen = v; sync(); });
  document.addEventListener('visibilitychange', sync);
  sync();
  // a visitor who scrolls on without picking has read the question: the answer shows as they start to leave
  const onScroll = () => { if (revealed) { removeEventListener('scroll', onScroll); return; } if (scrollY > 0.14 * innerHeight) { reveal(null); removeEventListener('scroll', onScroll); } };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();                                         // a page opened part-way down (a link to a scene, a reload)
  return { reveal };
}
return {initHero};
})();
const __m_push = (() => {
// "Move the push": the push-timing sweep of the paper (Fig. S2). The visitor drags the start of the push along the
// ruler; the readout, the curve and the four real pushed runs follow.
const { $, $$, el, clamp, fmt, reduced, onResize, onVisible } = __m_util;

const WHEN = (k) => (k === 0 ? 'just as' : `${fmt(Math.abs(k) * 0.05, 1)} s ${k < 0 ? 'before' : 'after'}`);
// where the approach pushes of the breaking measure start, in seconds before the closure (Sec. 3.1)
const BAND = { vla4: 'vla', oft: 'vla', pi0: 'vla', pi05: 'vla', groot: 'vla', rynn: 'rynn', cosmos: 'cosmos' };
const YMAX = 66;

function initPush(data, state, clips) {
  const sw = data.sweep, K = sw.k, curves = sw.curves;
  const box = $('#sweep'), svg = $('#sweep-svg'), range = $('#sweep-range');
  const num = $('#push-num'), when = $('#push-when'), pop = $('#push-pop');
  const POP = (c, id) => `${id === 'vla4' ? 'Four vision-language-action models (VLAs)' : c.label}, ${c.tasks === 3 ? 'three' : 'five'} LIBERO-Long tasks`;
  let key = 'vla4', W = 0, H = 0, g = {}, shownY = null, raf = 0;

  const geom = () => {
    W = box.clientWidth;
    const small = W < 620;
    H = Math.round(clamp(W * (small ? 0.62 : 0.3), 230, 440));
    g = { l: small ? 44 : 46, r: small ? 6 : 16, t: 30, b: 58, small };
    g.x = (k) => g.l + ((k - K[0]) / (K[K.length - 1] - K[0])) * (W - g.l - g.r);
    g.y = (v) => g.t + (1 - v / YMAX) * (H - g.t - g.b);
  };
  const path = (ys) => ys.map((v, i) => `${i ? 'L' : 'M'}${g.x(K[i]).toFixed(1)} ${g.y(v).toFixed(1)}`).join('');
  const area = (lo, hi) => hi.map((v, i) => `${i ? 'L' : 'M'}${g.x(K[i]).toFixed(1)} ${g.y(v).toFixed(1)}`).join('') +
    lo.map((v, i) => [i, v]).reverse().map(([i, v]) => `L${g.x(K[i]).toFixed(1)} ${g.y(v).toFixed(1)}`).join('') + 'Z';

  let parts = {};
  function build() {
    geom();
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('height', H);
    svg.replaceChildren();
    const base = g.y(0);
    // grid and its labels
    const axis = el('g', { class: 'axis' }, svg);
    for (const v of [0, 20, 40, 60]) {
      if (v) el('line', { class: 'grid', x1: g.l, x2: W - g.r, y1: g.y(v), y2: g.y(v) }, svg);
      el('text', { x: g.l - 10, y: g.y(v) + 5, 'text-anchor': 'end' }, axis, v === 60 ? '60 pp' : String(v));
    }
    // the approach of the breaking measure, and the closure
    parts.band = el('rect', { class: 'approach-band', y: g.t - 8, height: base - g.t + 8, fill: 'var(--approach)', opacity: 0.2 }, svg);
    parts.bandBar = el('rect', { y: base + 1, height: 4, fill: 'var(--approach)' }, svg);
    parts.bandName = el('text', { class: 'zone', y: g.t - 14 }, svg, g.small ? 'Approach pushes' : 'Approach pushes start here');
    el('line', { x1: g.x(0), x2: g.x(0), y1: g.t - 8, y2: base + 14, stroke: 'var(--grasp)', 'stroke-width': 2 }, svg);
    el('text', { class: 'zone', x: g.x(0) + 8, y: g.t - 14 }, svg, g.small ? 'Grasp' : 'Grasp pushes'),
    el('text', { class: 'ci-note', x: W - g.r, y: g.y(60) - 8, 'text-anchor': 'end' }, svg, g.small ? '' : 'band: 95% interval');
    // the ruler: one tick per control step
    for (let k = K[0]; k <= K[K.length - 1]; k++) {
      const major = k % 10 === 0;
      el('line', { class: major ? 'tick major' : 'tick', x1: g.x(k), x2: g.x(k), y1: base + 6, y2: base + (major ? 18 : 12) }, svg);
      if (major) el('text', { x: g.x(k), y: base + 44, 'text-anchor': 'middle' }, axis, k === 0 ? 'gripper closes' : `${fmt(k * 0.05, 1)} s`);
    }
    // every policy, faint; the chosen one on top
    parts.ghost = {}; parts.gname = {};
    for (const id in curves) parts.ghost[id] = el('path', { class: 'ghost', d: path(curves[id].loss) }, svg);
    if (!g.small) for (const id in curves) parts.gname[id] = svgName(svg, { class: 'ghost-name' }, curves[id].label);
    parts.ci = el('path', { class: 'band95' }, svg);
    parts.line = el('path', { class: 'curve' }, svg);
    parts.dots = K.map(() => el('circle', { class: 'dot', r: g.small ? 2.5 : 3.5 }, svg));
    parts.hline = el('line', { class: 'handle-line' }, svg);
    parts.hdot = el('circle', { class: 'handle-dot', r: 6 }, svg);
    parts.knob = el('g', { class: 'handle-grip' }, svg);
    el('circle', { class: 'handle-knob', r: 11 }, parts.knob);
    el('path', { class: 'handle-chev', d: 'M-17 -4l-4 4 4 4M17 -4l4 4 -4 4' }, parts.knob);
    draw(curves[key].loss, curves[key].lo, curves[key].hi);
    marks();
    handle();
  }

  function draw(ys, lo, hi) {
    shownY = ys;
    parts.ci.setAttribute('d', area(lo, hi));
    parts.line.setAttribute('d', path(ys));
    parts.dots.forEach((d, i) => { d.setAttribute('cx', g.x(K[i])); d.setAttribute('cy', g.y(ys[i])); });
  }

  function marks() {
    const [a, b] = sw.approach_s[BAND[key]];
    const x0 = g.x(-a * 20), x1 = g.x(-b * 20);
    for (const r of [parts.band, parts.bandBar]) { r.setAttribute('x', x0); r.setAttribute('width', x1 - x0); }
    parts.bandName.setAttribute('x', x0);
    for (const id in parts.ghost) parts.ghost[id].style.display = id === key ? 'none' : '';
    // names of the other curves: at the point where each is farthest from its neighbours, never on top of each other
    const ids = Object.keys(parts.gname).filter((id) => id !== key), placed = [];
    for (const id in parts.gname) parts.gname[id].style.display = 'none';
    for (const id of ids) {
      let best = null;
      for (let i = 1; i < K.length - 5; i++) {
        const v = curves[id].loss[i];
        const gap = Math.min(...Object.keys(curves).filter((o) => o !== id).map((o) => Math.abs(curves[o].loss[i] - v)));
        const px = { x: g.x(K[i]), y: g.y(v) - 7 };
        if (placed.some((q) => Math.abs(q.x - px.x) < 96 && Math.abs(q.y - px.y) < 16)) continue;
        if (!best || gap > best.gap) best = { gap, ...px };
      }
      if (!best || best.gap < 1.2) continue;                    // no clear place: leave it unnamed rather than mislabel
      placed.push(best);
      const t = parts.gname[id];
      t.setAttribute('x', best.x + 4); t.setAttribute('y', best.y); t.style.display = '';
    }
  }

  function handle() {
    const k = K[state.ki], v = (shownY || curves[key].loss)[state.ki];
    const x = g.x(k), base = g.y(0);
    parts.hline.setAttribute('x1', x); parts.hline.setAttribute('x2', x);
    parts.hline.setAttribute('y1', g.y(v)); parts.hline.setAttribute('y2', base + 2);
    parts.hdot.setAttribute('cx', x); parts.hdot.setAttribute('cy', g.y(v));
    parts.knob.setAttribute('transform', `translate(${x} ${base + 11})`);
  }

  function read() {
    const k = K[state.ki], c = curves[key];
    num.textContent = fmt(c.loss[state.ki], 1);
    when.textContent = WHEN(k);
    range.value = state.ki;
    range.setAttribute('aria-valuetext', `${WHEN(k)} the gripper closes: ${fmt(c.loss[state.ki], 1)} percentage points lost, ${c.label}`);
    pop.textContent = POP(c, key);
  }

  // switch policy: the curve moves to the new values
  function choose(id) {
    if (id === key) return;
    const from = { y: shownY.slice(), lo: curves[key].lo.slice(), hi: curves[key].hi.slice() };
    key = id;
    const to = curves[key];
    $$('#push-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.curve === key)));
    marks(); read();
    cancelAnimationFrame(raf);
    if (reduced.matches) { draw(to.loss, to.lo, to.hi); handle(); return; }
    const t0 = performance.now(), D = 420;
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    const step = (now) => {
      const u = clamp((now - t0) / D, 0, 1), t = 1 - Math.pow(1 - u, 3);
      draw(mix(from.y, to.loss, t), mix(from.lo, to.lo, t), mix(from.hi, to.hi, t));
      handle();
      if (u < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  // drag anywhere on the chart
  const pick = (e) => {
    const r = svg.getBoundingClientRect();
    const k = K[0] + ((e.clientX - r.left - g.l) / (W - g.l - g.r)) * (K[K.length - 1] - K[0]);
    state.set(clamp(Math.round((k - K[0]) / 2), 0, K.length - 1), 'sweep');
  };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; try { svg.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ } pick(e); });
  svg.addEventListener('pointermove', (e) => { if (drag) pick(e); });
  svg.addEventListener('pointerup', () => { drag = false; });
  svg.addEventListener('pointercancel', () => { drag = false; });
  range.addEventListener('input', () => state.set(Number(range.value), 'sweep'));
  $$('#push-chips .chip').forEach((c) => c.addEventListener('click', () => choose(c.dataset.curve)));
  state.listeners.push(() => { handle(); read(); });

  onResize(box, build);
  read();
  initClips(data, state, clips);
}

// a policy name as SVG text, with the subscripts of pi0 and pi0.5
function svgName(parent, attrs, text) {
  const t = el('text', attrs, parent), m = text.match(/^π(0\.5|0)$/);
  if (!m) { t.textContent = text; return t; }
  el('tspan', {}, t, 'π'); el('tspan', { dy: 3, 'font-size': '0.72em' }, t, m[1]);
  return t;
}

// Four real runs of one start, pushed in the four directions at the time chosen above: recorded runs of the sweep,
// replayed and drawn from one fixed camera.  One video per push time; under it a ruler of the clip's own time with the
// push and the unpushed closure marked.  The outcome of each run shows once the clip has passed the closure.
function initClips(data, state, man) {
  const fig = $('#push-clips'), grid = $('#clips-grid'), rsvg = $('#clips-ruler');
  if (!man) { fig.hidden = true; return; }
  const K = data.sweep.k, mq = matchMedia('(max-width: 860px)');
  const NF = man.frames, fps = man.fps;
  const video = el('video', { muted: '', playsinline: '', preload: 'metadata', 'aria-label': 'Four runs of the same start, each pushed in one direction at the chosen time' }, grid);
  video.muted = true;
  const cells = man.branches.map((b) => {
    const c = el('div', { class: 'clip-tag' }, grid);
    const dir = el('span', { class: 'dir' }, c);
    const arrow = el('svg', { viewBox: '-9 -9 18 18', width: 18, height: 18, 'aria-hidden': 'true' }, dir);
    el('path', { d: 'M-6 0H5M1 -4L5 0L1 4', transform: `rotate(${Math.round(Math.atan2(b.dir[1], b.dir[0]) * 180 / Math.PI)})` }, arrow);
    el('span', {}, dir, 'pushed');
    const out = el('span', { class: 'out' }, c);
    el('i', {}, out); el('b', {}, out);
    return { c, out, id: b.id };
  });
  let visible = false, cur = null, timer = 0, m = null, raf = 0, head = null, W = 0;
  const fx = (f) => (f / (NF - 1)) * W;

  function ruler() {
    W = rsvg.clientWidth || grid.clientWidth;
    if (!m || !W) return;
    const small = W < 560;
    rsvg.setAttribute('viewBox', `0 0 ${W} 46`);
    rsvg.replaceChildren();
    for (let f = 0; f < NF; f += small ? 2 : 1) {
      const major = (f - man.g_frame) % 10 === 0;
      el('line', { class: major ? 'tick major' : 'tick', x1: fx(f), x2: fx(f), y1: major ? 4 : 9, y2: 16 }, rsvg);
    }
    el('rect', { class: 'push-band', x: fx(m.start_frame), y: 0, width: Math.max(3, fx(m.start_frame + man.push_frames) - fx(m.start_frame)), height: 16 }, rsvg);
    el('line', { class: 'close-mark', x1: fx(m.close_frame), x2: fx(m.close_frame), y1: -4, y2: 20 }, rsvg);
    // the two labels: side by side where there is room, otherwise one on each side of its mark
    const gap = fx(m.close_frame) - fx(m.start_frame), after = m.start_frame > m.close_frame;
    const near = !after && gap < (small ? 60 : 70);
    el('text', { class: 'zone', x: fx(m.start_frame) + (after ? fx(man.push_frames) + 6 : 0), y: 38, 'text-anchor': near ? 'end' : 'start', dx: near ? -6 : 0 }, rsvg, 'push');
    el('text', { class: 'zone', x: fx(m.close_frame), y: 38, 'text-anchor': after ? 'end' : 'start', dx: after ? -6 : 0 }, rsvg, small ? 'unpushed gripper closes' : 'the unpushed gripper closes');
    head = el('line', { class: 'clip-head', y1: -6, y2: 22 }, rsvg);
    tick();
  }
  function tick() {
    if (!head) return;
    const f = Math.min(NF - 1, Math.floor(video.currentTime * fps + 0.001));
    head.setAttribute('x1', fx(f)); head.setAttribute('x2', fx(f));
    if (m && f >= m.close_frame + 24) cells.forEach(({ c }) => c.classList.add('done'));
  }
  const loop = () => { tick(); raf = video.paused || video.ended ? 0 : requestAnimationFrame(loop); };
  const play = () => { if (visible && !reduced.matches && video.getAttribute('src')) video.play().catch(() => {}); };

  const show = () => {
    const k = K[state.ki], name = mq.matches ? 'tall' : 'wide';
    m = man.k[String(k)] || null;
    fig.hidden = !m;                                   // no footage for this start time
    if (!m) { cur = null; video.pause(); return; }
    const key = `${k}/${name}`;
    if (key === cur) return;
    cur = key;
    const L = man.layouts[name];
    grid.style.aspectRatio = `${L.cols} / ${L.rows}`;
    cells.forEach(({ c, out, id }, i) => {
      c.style.left = `${(i % L.cols) * (100 / L.cols)}%`; c.style.top = `${Math.floor(i / L.cols) * (100 / L.rows)}%`;
      c.style.width = `${100 / L.cols}%`; c.style.height = `${100 / L.rows}%`;
      c.classList.toggle('fail', !m.success[id]);
      c.classList.toggle('done', reduced.matches);
      out.lastChild.textContent = m.success[id] ? 'task succeeds' : 'task fails';
    });
    video.poster = `assets/film/sweep/${m[name].replace('.mp4', '.jpg')}`;
    video.src = `assets/film/sweep/${m[name]}`;
    ruler();
    play();
  };
  video.addEventListener('play', () => { if (!raf) raf = requestAnimationFrame(loop); });
  video.addEventListener('seeked', tick);
  video.addEventListener('ended', () => {            // hold the last picture, then start over
    tick(); clearTimeout(timer);
    timer = setTimeout(() => { if (!reduced.matches) { cells.forEach(({ c }) => c.classList.remove('done')); video.currentTime = 0; play(); } }, 1100);
  });
  let wait = 0;
  state.listeners.push(() => { clearTimeout(wait); wait = setTimeout(show, 140); });     // while dragging, load only where it stops
  mq.addEventListener('change', show);
  onResize(rsvg.parentElement, ruler);
  onVisible(fig, (v) => { visible = v; if (v) play(); else video.pause(); }, '200px');
  if (reduced.matches) video.controls = true;
  show();
}
return {initPush};
})();
const __m_why = (() => {
// "Why": real hand paths of the push-timing sweep, drawn as the offset of each pushed hand from the same run without
// the push (a long exposure of the time between the push and the grasp).  The closed-loop model is in loop.js.
const { $, fmt, reduced, ticker, onResize, onVisible, loadJSON, loadBytes } = __m_util;

const SPAN_MM = 72;          // half-width of the picture in millimetres
const HOLD = 56;             // control steps the finished picture stays before it replays

async function initWhy(data, state) {
  const canvas = $('#star'), clock = $('#star-clock'), cap = $('#star-cap'), range = $('#star-range'), whenEl = $('#star-when');
  if (!canvas.getContext) return;
  let meta, bytes;
  try {
    meta = await loadJSON('assets/data/trails.json');
    bytes = new DataView(await loadBytes('assets/data/trails.bin'));
  } catch (e) { canvas.closest('figure').hidden = true; return; }
  const MM = meta.unit_m * 1000;
  const ks = meta.k;                                               // the push times this picture has (the push is over before the closure)
  range.min = 0; range.max = ks.length - 1;
  // The sweep above and this picture share the push time where both have it; for a later push the picture keeps its own.
  const fromState = () => (state.ki <= ks.length - 1 ? state.ki : null);
  let ki = fromState() ?? ks.findIndex((m) => m.k === -14);
  range.value = ki;

  // decode one push time: every path as Float32 millimetres
  const cache = new Map();
  function paths(i) {
    if (cache.has(i)) return cache.get(i);
    const out = [];
    let o = ks[i].offset;
    for (let n = 0; n < ks[i].n; n++) {
      const flags = bytes.getUint8(o), len = bytes.getUint8(o + 1);
      const xy = new Float32Array(2 * len);
      let x = bytes.getInt16(o + 2, true), y = bytes.getInt16(o + 4, true);
      xy[0] = x * MM; xy[1] = y * MM;
      o += 6;
      for (let s = 1; s < len; s++) { x += bytes.getInt8(o); y += bytes.getInt8(o + 1); o += 2; xy[2 * s] = x * MM; xy[2 * s + 1] = y * MM; }
      // a ring marks a pushed run that fails although its unpushed run succeeds
      out.push({ xy, len, lost: !(flags & 1) && !!(flags & 2) });
    }
    const v = { list: out, last: Math.max(...out.map((p) => p.len)) - 1 };
    cache.set(i, v);
    return v;
  }

  const g = canvas.getContext('2d');
  const ink = document.createElement('canvas');                  // the accumulated trails
  const ic = ink.getContext('2d');
  let S = 0, dpr = 1, t = 0, cur = null, visible = false, sized = false;
  const px = (mm) => (mm / SPAN_MM) * (S / 2);
  const X = (mm) => S / 2 + px(mm), Y = (mm) => S / 2 - px(mm);

  const size = () => {
    const css = canvas.clientWidth;
    dpr = Math.min(2, devicePixelRatio || 1);
    S = Math.round(css * dpr);
    canvas.width = canvas.height = ink.width = ink.height = S;
    sized = true;
    restart(); if (reduced.matches || !visible) finish();
  };

  function restart() {
    cur = paths(ki);
    t = 0;
    ic.clearRect(0, 0, S, S);
    paint();
  }

  // one control step: every pushed hand whose unpushed twin has not closed yet draws one more segment
  function grow() {
    ic.globalCompositeOperation = 'lighter';
    ic.lineWidth = Math.max(1, S / 760);
    ic.strokeStyle = 'rgba(242,239,233,0.12)';
    ic.beginPath();
    for (const p of cur.list) {
      if (t >= p.len) continue;
      ic.moveTo(X(p.xy[2 * t - 2]), Y(p.xy[2 * t - 1])); ic.lineTo(X(p.xy[2 * t]), Y(p.xy[2 * t + 1]));
    }
    ic.stroke();
  }

  function paint() {
    const u = S / 900;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
    // scale: rings 2 and 4 cm around the unpushed hand, both labelled; type at 14 CSS pixels whatever the screen
    g.lineWidth = Math.max(1, u);
    g.font = `500 ${Math.round(14 * dpr)}px Archivo, sans-serif`;
    g.textAlign = 'left';
    for (const mm of [20, 40]) {
      g.strokeStyle = mm === 40 ? 'rgba(255,255,255,.42)' : 'rgba(255,255,255,.18)';
      g.setLineDash(mm === 40 ? [] : [3 * u, 5 * u]);
      g.beginPath(); g.arc(S / 2, S / 2, px(mm), 0, 2 * Math.PI); g.stroke();
      const d = px(mm) * Math.SQRT1_2;
      g.fillStyle = '#a39f97';
      g.fillText(`${mm / 10} cm`, S / 2 + d + 7 * dpr, S / 2 + d + 13 * dpr);
    }
    g.setLineDash([]);
    if (g.filter !== undefined) {                                // a soft glow under the trails, where the browser can
      g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.55; g.filter = `blur(${Math.round(7 * u)}px)`;
      g.drawImage(ink, 0, 0); g.restore();
    }
    g.globalCompositeOperation = 'lighter';
    g.drawImage(ink, 0, 0);
    g.globalCompositeOperation = 'source-over';
    // the hands now.  When the unpushed gripper closes, a hand stays where it is.
    const r = Math.max(1.8, S / 480);
    let moving = 0;
    for (const p of cur.list) {
      const done = t >= p.len - 1, s = Math.min(t, p.len - 1);
      const x = X(p.xy[2 * s]), y = Y(p.xy[2 * s + 1]);
      if (!done) moving++;
      if (done && p.lost) {
        g.strokeStyle = 'rgba(242,239,233,.9)'; g.lineWidth = Math.max(1, S / 700);
        g.beginPath(); g.arc(x, y, r * 2.1, 0, 2 * Math.PI); g.stroke();
      } else {
        g.fillStyle = done ? 'rgba(242,239,233,.5)' : '#f2efe9';
        g.beginPath(); g.arc(x, y, done ? r * 0.8 : r, 0, 2 * Math.PI); g.fill();
      }
    }
    // the centre: the hand without the push
    g.strokeStyle = '#000'; g.lineWidth = 5 * u;
    const c = 11 * u;
    for (const pass of [0, 1]) {
      g.beginPath(); g.moveTo(S / 2 - c, S / 2); g.lineTo(S / 2 + c, S / 2); g.moveTo(S / 2, S / 2 - c); g.lineTo(S / 2, S / 2 + c); g.stroke();
      g.strokeStyle = '#f2efe9'; g.lineWidth = 2 * u;
    }
    const left = -ks[ki].k - t;
    clock.textContent = left > 0 ? `${fmt(left * 0.05, 2)} s` : 'closed';
    cap.textContent = left > 0 ? 'until the gripper closes' : moving ? 'the grippers close' : 'where the hands are as the gripper closes';
  }

  const run = ticker(() => {
    t++;
    if (t <= cur.last) grow();
    if (t > cur.last + HOLD) restart(); else paint();
  }, 20);

  function finish() { while (t < cur.last) { t++; grow(); } paint(); }
  const play = () => { if (!sized) return; if (reduced.matches) { restart(); finish(); } else if (visible) run.start(); };
  const label = () => {
    const s = fmt(-ks[ki].k * 0.05, 1);
    whenEl.textContent = `${s} s`;
    range.setAttribute('aria-valuetext', `push starts ${s} seconds before the gripper closes`);
  };

  range.addEventListener('input', () => { ki = Number(range.value); label(); restart(); play(); state.set(ki, 'star'); });
  state.listeners.push((k, from) => {
    const want = fromState();
    if (from === 'star' || want === null || want === ki) return;
    ki = want; range.value = ki; label();
    if (sized) { restart(); if (reduced.matches || !visible) finish(); }
  });
  $('#star-replay').addEventListener('click', () => { restart(); if (reduced.matches) finish(); else run.start(); });
  label();
  onResize(canvas, size);
  onVisible(canvas, (v) => { visible = v; if (v) { if (t > cur.last) restart(); play(); } else run.stop(); }, '100px');
}
return {initWhy};
})();
const __m_loop = (() => {
// The closed-loop model of the paper (Sec. 5): its parts and equations, a run of it against the measured branches,
// and its tests.  What the page computes itself comes from model.js and is drawn, never printed; printed numbers are
// the paper's (assets/data/paper.json).
const { $, $$, el, clamp, fmt, signed, reduced, ticker, onResize, onVisible, loadJSON, nameHTML } = __m_util;
const { RATE_HZ, TAU_MID, curve, simulate, push, shareLeft, failureCurve } = __m_model;

const T_MAX = 3.5;                 // seconds before the closure at the left end of the time axis
const LOOK_MAX = 60;               // the offset is first seen at most 3 s (60 control steps) before the closure

function initLoop(data, state, films) {
  const L = data.loop;
  if (!L || !$('#loop')) return;
  stills(films);
  parts(data);
  score(data, state);
  perPolicy(L);
  tests(L);
  retrain(L);
}

const frame = (svg, W, H) => { svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H); svg.replaceChildren(); };
const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');

// Text with the paper's symbols: '*x' an italic run, '_x' a subscript, '_*x' an italic subscript.
function mtext(parent, x, y, parts, attrs = {}) {
  const t = el('text', { x, y, ...attrs }, parent);
  let sub = false, slanted = false;
  for (const p of parts) {
    const isSub = p[0] === '_', italic = p[isSub ? 1 : 0] === '*';
    el('tspan', { 'font-style': italic ? 'italic' : null, 'font-size': isSub ? '0.7em' : null,
      dx: slanted && !italic && !isSub ? '0.09em' : null,          // a synthesized slant leans into what follows
      dy: isSub ? (sub ? null : '0.32em') : (sub ? '-0.224em' : null) }, t, p.replace(/^_?\*?/, ''));
    sub = isSub; slanted = italic;
  }
  return t;
}

// ------------------------------------------------------------------------------------------------ the two stills
// One pushed run at the policy's next look and at the unpushed closure: the offset d as a dimension line between the
// grip point of the pushed hand and that of the unpushed hand (whose outline is in the picture).
async function stills(films) {
  const fig = $('#loop-seen');
  if (!fig) return;
  let man = null;
  try { man = films.loop ? await loadJSON(`assets/film/${films.loop}`) : null; } catch (e) { man = null; }
  if (!man) return;                                    // the pictures stay, without the dimension lines
  for (const pic of $$('.seen-pic', fig)) {
    const st = man.stills[pic.dataset.still], svg = $('svg', pic);
    const label = pic.dataset.still === 'look' ? ['*d', '_*s', '_+', '_*e'] : ['*d', '_*g'];
    onResize(pic, (W) => {
      const H = (W * man.size[1]) / man.size[0];
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.replaceChildren();
      const [ax, ay] = [st.hand.unpushed[0] * W, st.hand.unpushed[1] * H], [bx, by] = [st.hand.pushed[0] * W, st.hand.pushed[1] * H];
      const len = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / len, uy = (by - ay) / len, k = W < 220 ? 7 : 11;
      const d = `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`
        + `M${(ax - uy * k).toFixed(1)} ${(ay + ux * k).toFixed(1)}L${(ax + uy * k).toFixed(1)} ${(ay - ux * k).toFixed(1)}`
        + `M${(bx - uy * k).toFixed(1)} ${(by + ux * k).toFixed(1)}L${(bx + uy * k).toFixed(1)} ${(by - ux * k).toFixed(1)}`;
      el('path', { class: 'dim-case', d }, svg);
      el('path', { class: 'dim', d }, svg);
      mtext(svg, (ax + bx) / 2, Math.min(ay, by) - k - 6, label, { class: 'dim-name', 'text-anchor': 'middle' });
    });
  }
}

// ------------------------------------------------------------------------------------------------ the parts
function parts(data) {
  const L = data.loop, co = L.coefficients, contact = curve(L.contact);
  const tauBins = TAU_MID.map((t, i) => [t, i]).filter(([t]) => t <= 3);

  // by the time to the closure, closure at the right: k(tau) of the four VLAs, p(tau)
  const byTau = (svg, series, o) => onResize(svg.parentElement, (W) => {
    const H = 132, m = { l: 34, r: 4, t: 10, b: 22 };
    frame(svg, W, H);
    const lowest = o.min || 0;
    const X = (tau) => m.l + ((3 - tau) / 3) * (W - m.l - m.r), Y = (v) => m.t + ((o.max - v) / (o.max - lowest)) * (H - m.t - m.b);
    const ax = el('g', { class: 'axis' }, svg);
    el('line', { class: 'lp-base', x1: m.l, x2: W - m.r, y1: Y(0), y2: Y(0) }, svg);
    for (const [v, name] of o.ticks) {
      el('line', { class: 'grid', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, svg);
      el('text', { x: m.l - 7, y: Y(v) + 5, 'text-anchor': 'end' }, ax, name);
    }
    el('text', { x: m.l - 7, y: Y(0) + 5, 'text-anchor': 'end' }, ax, '0');
    el('text', { x: m.l, y: H - 4 }, ax, '3 s before');
    el('text', { x: W - m.r, y: H - 4, 'text-anchor': 'end' }, ax, 'closure');
    for (const s of series) {
      const pts = tauBins.map(([t, i]) => [X(t), Y(s[i])]);
      if (o.fill) el('path', { class: 'lp-area', d: `${path(pts)}L${X(tauBins[tauBins.length - 1][0]).toFixed(1)} ${Y(0)}L${X(tauBins[0][0]).toFixed(1)} ${Y(0)}Z` }, svg);
      el('path', { class: 'lp-line', d: path(pts) }, svg);
    }
    mtext(svg, m.l + 6, m.t + 8, o.name, { class: 'lp-name' });
  });
  byTau($('#part-policy'), L.vlas.map((v) => v.gain), { max: 0.22, min: -0.035, ticks: [[0.1, '0.1'], [0.2, '0.2']], name: ['*k', '(', '*τ', ')', ', four VLAs'] });
  byTau($('#part-contact'), [L.contact], { max: 0.62, ticks: [[0.5, '50%']], fill: true, name: ['*p', '(', '*τ', ')'] });

  // the hand during a push: the commanded shift of its four steps (hollow) and the offset that follows (solid), up to
  // the policy's next query; Eq. 1 for OpenVLA-OFT, as shares of the offset at that query
  const hand = $('#part-hand'), v0 = L.vlas[0], e0 = v0.exec;
  const added = push(e0 + 1), d0 = simulate(added, curve(v0.gain), contact, e0, null, co);
  onResize(hand.parentElement, (W) => {
    const H = 132, m = { l: 8, r: 8, t: 26, b: 24 };
    frame(hand, W, H);
    const unit = (H - m.t - m.b) / 1.02, base = H - m.b, pitch = (W - m.l - m.r) / (e0 + 1), sw = clamp(pitch * 0.34, 3, 7);
    const X = (j) => m.l + (j + 0.5) * pitch;
    el('line', { class: 'lp-base', x1: m.l, x2: W - m.r, y1: base, y2: base }, hand);
    const gC = el('g', { class: 'lp-cmd' }, hand), gS = el('g', { class: 'lp-stems' }, hand);
    for (let j = 0; j <= e0; j++) {
      if (added[j] > 0) { const h = (added[j] / d0[e0]) * unit; el('rect', { x: X(j) - sw / 2 - 2.5, y: base - h, width: sw + 5, height: h }, gC); }
      const h = (d0[j] / d0[e0]) * unit;
      if (h > 0.5) el('rect', { x: X(j) - sw / 2, y: base - h, width: sw, height: h, rx: 1.5 }, gS);
    }
    const ax = el('g', { class: 'axis' }, hand);
    mtext(ax, X(0), H - 5, ['*s'], { 'text-anchor': 'middle' });
    mtext(ax, X(e0), H - 5, ['*s', '\u00a0+\u00a0', '*e'], { 'text-anchor': 'middle' });
    mtext(hand, X(1.5), m.t - 9, ['5', '*m', '\u00a0cm per step'], { class: 'lp-name', 'text-anchor': 'middle' });
    mtext(hand, X(e0) + sw, m.t - 9, ['*d', '_*s', '_+', '_*e'], { class: 'lp-name', 'text-anchor': 'end' });
  });

  // the controller: of each commanded step (hollow) the hand carries out a part (solid), from rest into steady motion
  const ctl = $('#part-controller'), N = 8;
  const resp = simulate(new Float64Array(N + 1).fill(1), () => 0, null, N + 2, null, co);
  onResize(ctl.parentElement, (W) => {
    const H = 132, m = { l: 8, r: 8, t: 26, b: 24 };
    frame(ctl, W, H);
    const unit = H - m.t - m.b, base = H - m.b, pitch = (W - m.l - m.r) / N, sw = clamp(pitch * 0.34, 3, 7);
    const X = (j) => m.l + (j + 0.5) * pitch;
    el('line', { class: 'lp-base', x1: m.l, x2: W - m.r, y1: base, y2: base }, ctl);
    const gC = el('g', { class: 'lp-cmd' }, ctl), gS = el('g', { class: 'lp-stems' }, ctl);
    for (let j = 0; j < N; j++) {
      el('rect', { x: X(j) - sw / 2 - 2.5, y: base - unit, width: sw + 5, height: unit }, gC);
      const h = (resp[j + 1] - resp[j]) * unit;
      el('rect', { x: X(j) - sw / 2, y: base - h, width: sw, height: h, rx: 1.5 }, gS);
    }
    el('text', { class: 'lp-name', x: X(0) - sw / 2 - 2.5, y: m.t - 9 }, ctl, `${fmt(data.why.ctrl_first)}%`);
    el('text', { class: 'lp-name', x: X(N - 1) + sw / 2 + 2.5, y: m.t - 9, 'text-anchor': 'end' }, ctl, `${fmt(data.why.ctrl_steady)}%`);
    const ax = el('g', { class: 'axis' }, ctl);
    el('text', { x: m.l, y: H - 5 }, ax, 'first step');
    el('text', { x: W - m.r, y: H - 5, 'text-anchor': 'end' }, ax, 'steady motion');
  });

  // the failure curves L(d) of the four VLAs (Eq. 3)
  const clo = $('#part-closure');
  onResize(clo.parentElement, (W) => {
    const H = 132, m = { l: 38, r: 6, t: 10, b: 22 }, DMAX = 6;
    frame(clo, W, H);
    const X = (d) => m.l + (d / DMAX) * (W - m.l - m.r), Y = (p) => m.t + (1 - p) * (H - m.t - m.b);
    const ax = el('g', { class: 'axis' }, clo);
    el('line', { class: 'lp-base', x1: m.l, x2: W - m.r, y1: Y(0), y2: Y(0) }, clo);
    for (const [p, name] of [[0.5, '50%'], [1, '100%']]) {
      el('line', { class: 'grid', x1: m.l, x2: W - m.r, y1: Y(p), y2: Y(p) }, clo);
      el('text', { x: m.l - 7, y: Y(p) + 5, 'text-anchor': 'end' }, ax, name);
    }
    for (const d of [0, 2, 4, 6]) el('text', { x: X(d), y: H - 4, 'text-anchor': d === 6 ? 'end' : d ? 'middle' : 'start' }, ax, d === 6 ? '6 cm' : String(d));
    for (const v of L.vlas) {
      const pts = [];
      for (let i = 0; i <= 60; i++) pts.push([X(i / 10), Y(failureCurve(v.beta, i / 10))]);
      el('path', { class: 'lp-line', d: path(pts) }, clo);
    }
    mtext(clo, m.l + 6, m.t + 8, ['*L', '(', '*d', ')', ', four VLAs'], { class: 'lp-name' });
  });

  link();
}

// The boxes are the blocks of the loop: the line back from the contact part to the hand, and which terms of the
// equations belong to the part in view or under the pointer.
function link() {
  const box = $('#loop-parts'), eqs = $('#loop-eqs');
  const items = $$('.part', box), terms = $$('.t', eqs);
  const svg = el('svg', { class: 'parts-return', 'aria-hidden': 'true' }, box);
  const draw = () => {
    const b = box.getBoundingClientRect(), w = svg.clientWidth || 22, h = b.height;
    const y0 = items[0].getBoundingClientRect().top - b.top + 25, y1 = items[3].getBoundingClientRect().top - b.top + 25;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();
    el('path', { class: 'lp-wire', d: `M${w} ${y1}H1V${y0}H${w - 6}` }, svg);
    el('path', { class: 'lp-head', d: `M${w} ${y0}l-8 -4.5v9z` }, svg);
  };
  onResize(box, draw);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  addEventListener('load', draw, { once: true });

  let hover = null, inView = null;
  const apply = () => {
    const on = hover || inView;
    for (const it of items) it.classList.toggle('on', !!on && on.includes(it.dataset.part));
    for (const t of terms) t.classList.toggle('lit', !!on && t.dataset.part.split(' ').some((p) => on.includes(p)));
  };
  for (const node of [...items, ...terms]) {
    node.addEventListener('pointerenter', () => { hover = node.dataset.part.split(' '); apply(); });
    node.addEventListener('pointerleave', () => { hover = null; apply(); });
  }
  if ('IntersectionObserver' in window) {
    const seen = new Set();
    const io = new IntersectionObserver((es) => {
      for (const e of es) { if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); }
      const last = items.filter((it) => seen.has(it)).pop();
      inView = last ? [last.dataset.part] : null;
      apply();
    }, { rootMargin: '-46% 0px -46% 0px', threshold: 0 });
    items.forEach((it) => io.observe(it));
  }
}

// ------------------------------------------------------------------------------------------------ the run and the runs
// Three rows on one time axis that ends at the closure.  Top: Eq. 1 stepped at 20 Hz for the chosen VLA, from the push
// to the unpushed closure.  Below: the measured branches of the four VLAs and the model, by the moment at which the
// offset is first seen (Fig. 3b, 3c).  The line through the rows is that moment; the visitor drags it.
function score(data, state) {
  const L = data.loop, fig = $('#score'), plot = $('#score-plot');
  const svgs = { run: $('#srow-run svg'), left: $('#srow-left svg'), fail: $('#srow-fail svg') };
  const contact = curve(L.contact), co = L.coefficients;
  const shares = L.vlas.map(() => null);             // S(tau0) of each VLA for every moment of the axis, on demand
  let vi = 0, look = 6, W = 0, g = null, sim = null, shown = Infinity, visible = false, played = false;
  let dEls = [], cEls = [], late = [], marks = {};
  fig.hidden = false;

  const compute = () => {
    const v = L.vlas[vi], gain = curve(v.gain), e = v.exec, n = e + look, trace = {}, added = push(n);
    const d = simulate(added, gain, contact, e, null, co, trace);
    sim = { e, n, d, added, c: trace.c, queries: trace.queries, ref: d[e], free: simulate(added, gain, null, e, null, co) };
    if (!shares[vi]) {
      shares[vi] = [];
      for (let k = 1; k <= LOOK_MAX; k++) shares[vi].push(shareLeft(k, gain, contact, e, 1, co));
    }
  };

  const layout = (w) => {
    const small = w < 620, m = { l: small ? 40 : 48, r: small ? 10 : 66 }, pw = w - m.l - m.r;
    return { small, m, pw, step: pw / (T_MAX * RATE_HZ), X: (tau) => m.l + ((T_MAX - tau) / T_MAX) * pw };
  };

  // ---- row 1: the run
  function drawRun() {
    const svg = svgs.run, { X, small, m } = g, { e, n } = sim;
    const unit = small ? 82 : 104, top = 20, up = 1.1 * unit, down = 0.3 * unit, H = top + up + down + 40, base = top + up;
    frame(svg, W, H);
    const Yv = (v) => base - v * unit, sw = clamp(g.step * 0.44, 1.6, 6.5), xs = (j) => X((n - j) / RATE_HZ);
    const ax = el('g', { class: 'axis' }, svg);
    el('line', { class: 'grid', x1: m.l, x2: X(0), y1: Yv(1), y2: Yv(1) }, svg);
    el('line', { class: 'lp-base', x1: m.l, x2: X(0), y1: base, y2: base }, svg);
    el('text', { x: m.l - 8, y: Yv(1) + 5, 'text-anchor': 'end' }, ax, '100%');
    el('text', { x: m.l - 8, y: base + 5, 'text-anchor': 'end' }, ax, '0');
    // the unpushed closure
    el('line', { class: 'lp-close', x1: X(0), x2: X(0), y1: top - 8, y2: base + down + 24 }, svg);
    if (!small) mtext(svg, X(0) + 7, base + down + 24, ['closure\u00a0', '*g'], { class: 'lp-note' });
    // the policy's queries, from the first look on; the time from it to the closure
    const yq = base + down + 9;
    for (const q of sim.queries) el('path', { class: 'lp-query', d: `M${xs(q).toFixed(1)} ${yq - 4}l4 7h-8z` }, svg);
    if (!small && sim.queries.length > 1) mtext(svg, (xs(sim.queries[0]) + xs(sim.queries[1])) / 2, yq + 4, ['*e'], { class: 'lp-name', 'text-anchor': 'middle' });
    const xl = xs(e), yb = yq + 15;
    el('path', { class: 'lp-brace', d: `M${xl.toFixed(1)} ${yb - 4}v4H${X(0).toFixed(1)}v-4` }, svg);
    const wide = X(0) - xl > 34;
    mtext(svg, wide ? (xl + X(0)) / 2 : xl - 6, wide ? yb + 15 : yb + 4, ['*τ', '_0'], { class: 'lp-name', 'text-anchor': wide ? 'middle' : 'end' });
    // the push: where its four commanded steps stand
    const x0 = xs(0);
    if (x0 - 44 > m.l) el('text', { class: 'lp-note', x: x0 - sw - 6, y: Yv(0.5) + 4, 'text-anchor': 'end' }, svg, 'push');
    else el('text', { class: 'lp-note', x: xs(1.5), y: Yv(5 / sim.ref) - 6, 'text-anchor': 'middle' }, svg, 'push');
    // stems: the commanded shift (hollow) and the offset (solid), per control step
    const gC = el('g', { class: 'lp-cmd' }, svg), gS = el('g', { class: 'lp-stems' }, svg);
    dEls = []; cEls = [];
    for (let j = 0; j <= n; j++) {
      const x = xs(j), h = (sim.d[j] / sim.ref) * unit;
      dEls.push(h > 0.4 ? el('rect', { x: x - sw / 2, y: base - h, width: sw, height: h, rx: Math.min(1.5, sw / 2) }, gS) : null);
      const c = j < n ? ((sim.added[j] + sim.c[j]) / sim.ref) * unit : 0, cw = sw + (small ? 2 : 4);
      cEls.push(Math.abs(c) > 0.6 ? el('rect', { x: x - cw / 2, y: c > 0 ? base - c : base, width: cw, height: Math.abs(c) }, gC) : null);
    }
    // what the offset would do without the contact term; what is left at the closure
    const freePts = [];
    for (let j = e; j <= n; j++) freePts.push([xs(j), Yv(sim.free[j] / sim.ref)]);
    late = [el('path', { class: 'lp-dash', d: path(freePts) }, svg)];
    const yS = Yv(sim.d[n] / sim.ref);
    if (!small) {
      late.push(el('line', { class: 'lp-lead', x1: X(0) + sw / 2 + 2, x2: X(0) + 12, y1: yS, y2: yS }, svg));
      late.push(mtext(svg, X(0) + 16, yS + 5, ['*S', '(', '*τ', '_0', ')'], { class: 'lp-name' }));
    }
    // the moment the offset is first seen: the line the visitor drags
    el('line', { class: 'lp-look', x1: xl, x2: xl, y1: top - 4, y2: yb - 4 }, svg);
    el('circle', { class: 'lp-knob', cx: xl, cy: top - 6, r: 6 }, svg);
    el('path', { class: 'lp-chev', d: `M${xl - 11} ${top - 10}l-4 4l4 4M${xl + 11} ${top - 10}l4 4l-4 4` }, svg);      // it can be dragged
    const right = xl + 96 < X(0) - 4 || small && xl + 84 < W;
    el('text', { class: 'lp-note strong', x: right ? xl + 21 : xl - 21, y: top - 2, 'text-anchor': right ? 'start' : 'end' }, svg, 'first seen');
    reveal();
  }

  // ---- rows 2 and 3: measured and model, by the moment the offset is first seen
  function binned(svg, rows, o) {
    const { X, small, m } = g, hP = small ? o.h[0] : o.h[1], top = 12, H = top + hP + (o.ruler ? 38 : 8);
    frame(svg, W, H);
    const Y = (v) => top + (1 - v / o.max) * hP, mid = (r) => (r.lo + r.hi) / 2;
    const ax = el('g', { class: 'axis' }, svg);
    el('rect', { class: 'lp-zone', x: X(0.5), y: top, width: X(0) - X(0.5), height: hP }, svg);
    el('rect', { x: X(0.5), y: Y(0), width: X(0) - X(0.5), height: 3, fill: 'var(--approach)' }, svg);
    if (o.zone && X(0) - X(0.5) > 56) el('text', { class: 'zone', x: X(0.5), y: top - 5 }, svg, 'approach');
    for (const [v, name] of o.ticks) {
      el('line', { class: v ? 'grid' : 'lp-base', x1: m.l, x2: X(0), y1: Y(v), y2: Y(v) }, svg);
      el('text', { x: m.l - 8, y: Y(v) + 5, 'text-anchor': 'end' }, ax, name);
    }
    el('line', { class: 'lp-close', x1: X(0), x2: X(0), y1: top - 6, y2: Y(0) + (o.ruler ? 12 : 4) }, svg);
    if (o.free) el('path', { class: 'lp-dash', d: path(rows.map((r) => [X(mid(r)), Y(r[o.free])])) }, svg);
    el('path', { class: 'lp-model', d: path(rows.map((r) => [X(mid(r)), Y(r.model)])) }, svg);
    for (const r of rows) {
      el('line', { class: 'lp-whisk', x1: X(mid(r)), x2: X(mid(r)), y1: Y(r[o.lo]), y2: Y(r[o.hi]) }, svg);
      el('circle', { class: 'lp-meas', cx: X(mid(r)), cy: Y(r[o.value]), r: small ? 3.2 : 4.2 }, svg);
    }
    if (o.ruler) {                                   // the step ruler: one tick per control step, to the closure
      const yr = Y(0) + 6;
      for (let s = 0; s <= T_MAX * RATE_HZ; s++) {
        const major = s % 10 === 0;
        el('line', { class: major ? 'tick major' : 'tick', x1: X(s / RATE_HZ), x2: X(s / RATE_HZ), y1: yr, y2: yr + (major ? 9 : 5) }, svg);
      }
      for (const s of [3, 2, 1]) el('text', { x: X(s), y: yr + 26, 'text-anchor': 'middle' }, ax, s === 1 && !small ? '1 s before' : `${s} s`);
      el('text', { x: X(0), y: yr + 26, 'text-anchor': small ? 'end' : 'middle' }, ax, 'closure');
    }
    return { Y, top, hP };
  }

  function drawLeft() {
    const svg = svgs.left, { X, small } = g;
    const { Y, top, hP } = binned(svg, L.offset, { max: 1, h: [108, 132], value: 'mean', lo: 'mean_lo', hi: 'mean_hi', free: 'model_free', zone: true,
      ticks: [[0, '0'], [0.5, '50%'], [1, '100%']] });
    // the model of the chosen VLA at every moment of the axis, and this run on it
    marks.share = el('path', { class: 'lp-own' }, svg);
    marks.lookLeft = el('line', { class: 'lp-look', y1: top - 4, y2: top + hP }, svg);
    marks.ring = el('circle', { class: 'lp-ring', r: small ? 4.5 : 5.5 }, svg);
    marks.Y = Y;
    // the two values the paper prints: first seen 0.25-0.5 s before the closure
    const b = L.offset[1], bx = X((b.lo + b.hi) / 2), tx = X(small ? 1.62 : 1.3), ty = Y(0.94);
    el('line', { class: 'lp-lead', x1: bx - 7, y1: Y(b.mean) + 1, x2: tx + 4, y2: ty - 3 }, svg);
    const t = el('text', { class: 'lp-note plate', x: tx, y: ty, 'text-anchor': 'end' }, svg);
    el('tspan', { class: 'strong' }, t, `${fmt(data.why.left_measured)}% measured`);
    el('tspan', { x: tx, dy: 17 }, t, `${fmt(data.why.left_model)}% from the model`);
  }

  function drawFail() {
    const svg = svgs.fail;
    const { top, hP } = binned(svg, L.fail_time, { max: 0.46, h: [92, 112], value: 'measured', lo: 'measured_lo', hi: 'measured_hi', ruler: true,
      ticks: [[0, '0'], [0.2, '20%'], [0.4, '40%']] });
    marks.lookFail = el('line', { class: 'lp-look', y1: top - 4, y2: top + hP }, svg);
  }

  // the parts that move with the moment of the first look, in the two lower rows
  function place() {
    const x = g.X(look / RATE_HZ), s = shares[vi];
    marks.share.setAttribute('d', path(s.map((v, i) => [g.X((i + 1) / RATE_HZ), marks.Y(v)])));
    for (const l of [marks.lookLeft, marks.lookFail]) { l.setAttribute('x1', x); l.setAttribute('x2', x); }
    marks.ring.setAttribute('cx', x);
    marks.ring.setAttribute('cy', marks.Y(s[look - 1]));
  }

  // what of the run is on screen: the first `shown` control steps
  function reveal() {
    const done = shown > sim.n;
    dEls.forEach((r, j) => { if (r) r.style.visibility = j < shown ? 'visible' : 'hidden'; });
    cEls.forEach((r, j) => { if (r) r.style.visibility = j < shown ? 'visible' : 'hidden'; });
    for (const node of late) node.style.visibility = done ? 'visible' : 'hidden';
    if (marks.ring) marks.ring.style.visibility = done ? 'visible' : 'hidden';
  }

  const run = ticker(() => { shown++; reveal(); if (shown > sim.n) run.stop(); }, RATE_HZ);
  const play = () => { halt(); if (reduced.matches || !g) { shown = Infinity; reveal(); return; } shown = 0; reveal(); run.start(); };
  // the entrance, once: the moment of the first look glides from 2.5 s before the closure to where it stood, and the
  // run is computed anew at every control step on the way
  let goal = null;
  const glide = ticker(() => { if (goal === null || look <= goal) { halt(); return; } set(look - 1); }, RATE_HZ);
  function halt() { goal = null; glide.stop(); }
  const enter = () => { if (reduced.matches || look >= 50) return; goal = look; set(50); glide.start(); };

  const read = () => {
    const tau = look / RATE_HZ;
    $('#run-push').textContent = `${fmt((look + sim.e) / RATE_HZ, 2)} s`;
    $('#run-look').textContent = `${fmt(tau, 2)} s`;
    plot.setAttribute('aria-valuenow', (-tau).toFixed(2));
    plot.setAttribute('aria-valuetext', `first seen ${tau.toFixed(2)} seconds before the closure`);
  };

  function set(steps, how) {
    steps = clamp(Math.round(steps), 1, LOOK_MAX);
    if (steps === look && how !== 'force') return;
    look = steps;
    compute();
    if (!g) return;
    run.stop();
    shown = Infinity;
    drawRun(); place(); read();
    if (how === 'play') play();
  }

  onResize(plot, (w) => {
    W = w; g = layout(w);
    compute();
    drawRun(); drawLeft(); drawFail(); place(); read();
    if (visible && !played) { played = true; enter(); }
  });
  onVisible(plot, (v) => { visible = v; if (v && g && !played) { played = true; enter(); } if (!v) { run.stop(); shown = Infinity; if (g) reveal(); } }, '-80px');

  // drag anywhere on the rows; the arrow keys move by one control step
  const fromX = (clientX) => {
    const r = svgs.run.getBoundingClientRect();
    return (T_MAX - ((clientX - r.left - g.m.l) / g.pw) * T_MAX) * RATE_HZ;
  };
  let drag = false;
  plot.addEventListener('pointerdown', (ev) => { if (ev.button || !g) return; halt(); drag = true; try { plot.setPointerCapture(ev.pointerId); } catch (e) { /* not capturable */ } set(fromX(ev.clientX)); });
  plot.addEventListener('pointermove', (ev) => { if (drag) set(fromX(ev.clientX)); });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) plot.addEventListener(name, () => { drag = false; });
  plot.addEventListener('keydown', (ev) => {
    const by = { ArrowRight: -1, ArrowUp: -1, ArrowLeft: 1, ArrowDown: 1, PageUp: -5, PageDown: 5 }[ev.key];
    if (by) { halt(); set(look + by); } else if (ev.key === 'Home') { halt(); set(LOOK_MAX); } else if (ev.key === 'End') { halt(); set(1); } else return;
    ev.preventDefault();
  });
  $('#run-replay').addEventListener('click', play);
  for (const chip of $$('#run-chips .chip')) {
    chip.addEventListener('click', () => {
      const i = L.vlas.findIndex((v) => v.id === chip.dataset.vla);
      if (i < 0 || i === vi) return;
      vi = i;
      halt();
      $$('#run-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      set(look, 'force');
      play();
    });
  }
  // the push time chosen in the scenes above, where this axis has it
  const follow = (ki) => { const k = data.sweep.k[ki], want = -k - L.vlas[vi].exec; if (want >= 1 && want <= LOOK_MAX) { halt(); set(want); } };
  state.listeners.push((ki) => follow(ki));
  follow(state.ki);
}

// ------------------------------------------------------------------------------------------------ approach, per VLA
function perPolicy(L) {
  const svg = $('#perpol-svg');
  onResize(svg.parentElement, (W) => {
    const rows = L.fail_policy, rh = 34, top = 26, H = top + rows.length * rh + 30, small = W < 380;
    const m = { l: small ? 96 : 112, r: 112 }, MAX = 0.5;
    frame(svg, W, H);
    const X = (v) => m.l + (v / MAX) * (W - m.l - m.r), ax = el('g', { class: 'axis' }, svg);
    for (const v of [0, 0.2, 0.4]) {
      el('line', { class: 'grid', x1: X(v), x2: X(v), y1: top - 4, y2: top + rows.length * rh }, svg);
      el('text', { x: X(v), y: H - 8, 'text-anchor': 'middle' }, ax, v ? `${v * 100}%` : '0');
    }
    el('text', { class: 'lp-head-t', x: W - 58, y: 12, 'text-anchor': 'end' }, svg, 'measured');
    el('text', { class: 'lp-head-t', x: W, y: 12, 'text-anchor': 'end' }, svg, 'model');
    rows.forEach((r, i) => {
      const y = top + i * rh + rh / 2, all = r.id === 'pooled';
      if (all) el('line', { class: 'lp-sep', x1: 0, x2: W, y1: y - rh / 2, y2: y - rh / 2 }, svg);
      const name = el('text', { class: all ? 'lp-pol strong' : 'lp-pol', x: 0, y: y + 5 }, svg);
      name.innerHTML = nameHTML(r.name).replace(/<sub>(.*?)<\/sub>/g, '<tspan dy="0.3em" font-size="0.7em">$1</tspan>');
      el('line', { class: 'lp-whisk', x1: X(r.measured_lo), x2: X(r.measured_hi), y1: y, y2: y }, svg);
      el('circle', { class: 'lp-ring', cx: X(r.model), cy: y, r: 5 }, svg);
      el('circle', { class: 'lp-meas', cx: X(r.measured), cy: y, r: 5 }, svg);
      el('text', { class: 'lp-val strong', x: W - 58, y: y + 5, 'text-anchor': 'end' }, svg, fmt(r.printed.measured));
      el('text', { class: 'lp-val', x: W, y: y + 5, 'text-anchor': 'end' }, svg, fmt(r.printed.model));
    });
  });
}

// ------------------------------------------------------------------------------------------------ tests (Fig. 4a)
function tests(L) {
  const svg = $('#tests-svg'), fig = svg.parentElement;
  const tip = el('div', { class: 'fwall-tip lp-tip', hidden: '' }, fig);
  const POL = { oft: 'OpenVLA-OFT', pi05: 'π0.5' }, WHAT = { correction_x2: 'correction doubled', stiffness_300: 'controller twice as stiff', stiffness_600: 'controller four times as stiff' };
  onResize(fig, (W) => {
    const small = W < 460, m = { l: 46, r: 10, t: 34, b: 44 }, x0 = -15.5, x1 = 7, y0 = -13, y1 = 9.5;
    const H = Math.round(clamp((W - m.l - m.r) * ((y1 - y0) / (x1 - x0)) + m.t + m.b, 300, 560));
    frame(svg, W, H);
    const X = (v) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r), Y = (v) => m.t + ((y1 - v) / (y1 - y0)) * (H - m.t - m.b);
    const id = 'tests-clip';
    const cp = el('clipPath', { id }, el('defs', {}, svg));
    el('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b }, cp);
    const inside = el('g', { 'clip-path': `url(#${id})` }, svg);
    el('path', { class: 'lp-band', d: `M${X(x0)} ${Y(x0 + 5)}L${X(x1)} ${Y(x1 + 5)}L${X(x1)} ${Y(x1 - 5)}L${X(x0)} ${Y(x0 - 5)}Z` }, inside);
    el('line', { class: 'lp-diag', x1: X(x0), y1: Y(x0), x2: X(x1), y2: Y(x1) }, inside);
    const ax = el('g', { class: 'axis' }, svg);
    for (const v of [-10, -5, 0, 5]) {
      el('line', { class: v ? 'grid' : 'lp-base', x1: X(v), x2: X(v), y1: m.t, y2: H - m.b }, svg);
      el('line', { class: v ? 'grid' : 'lp-base', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, svg);
      el('text', { x: X(v), y: H - m.b + 19, 'text-anchor': 'middle' }, ax, signed(v, 0));
      el('text', { x: m.l - 8, y: Y(v) + 5, 'text-anchor': 'end' }, ax, signed(v, 0));
    }
    el('text', { class: 'lp-note', x: W - m.r, y: H - 6, 'text-anchor': 'end' }, svg, 'change of the failure in the model (pp)');
    el('text', { class: 'lp-note', x: m.l, y: 14 }, svg, 'measured change (pp)');
    el('text', { class: 'lp-note', x: X(-13.6), y: Y(-13.6 + 5) - 7, transform: `rotate(${(-Math.atan2(Y(0) - Y(1), X(1) - X(0)) * 180) / Math.PI} ${X(-13.6)} ${Y(-13.6 + 5) - 7})` }, inside, 'within 5 pp');
    // the doubled correction: the two push times of one policy, joined
    for (const pol of ['oft', 'pi05']) {
      const pair = L.tests.filter((t) => t.what === 'correction_x2' && t.policy === pol).sort((a, b) => b.start - a.start);
      el('line', { class: 'lp-join', x1: X(pair[0].model), y1: Y(pair[0].measured), x2: X(pair[1].model), y2: Y(pair[1].measured) }, svg);
      const at = pol === 'oft' ? { x: X(pair[0].model) + 14, y: Y(pair[0].measured) + 5, 'text-anchor': 'start' }
        : { x: (X(pair[0].model) + X(pair[1].model)) / 2, y: Y(pair[0].measured) + 22, 'text-anchor': 'middle' };
      const t = el('text', { class: 'lp-pol name', ...at }, svg);
      t.innerHTML = nameHTML(POL[pol]).replace(/<sub>(.*?)<\/sub>/g, '<tspan dy="0.3em" font-size="0.7em">$1</tspan>');
    }
    const r = small ? 5 : 6;
    for (const t of L.tests) {
      const x = X(t.model), y = Y(t.measured), filled = t.start > 1, round = t.what === 'correction_x2';
      el('line', { class: 'lp-whisk faint', x1: x, x2: x, y1: Y(t.lo), y2: Y(t.hi) }, svg);
      const mark = round ? el('circle', { cx: x, cy: y, r }, svg) : el('rect', { x: x - r + 0.5, y: y - r + 0.5, width: 2 * r - 1, height: 2 * r - 1 }, svg);
      mark.setAttribute('class', filled ? 'lp-pt full' : 'lp-pt');
      const hit = el('circle', { class: 'lp-hit', cx: x, cy: y, r: 15 }, svg);
      const show = () => {
        tip.innerHTML = `${nameHTML(POL[t.policy])}, ${WHAT[t.what]}, push ${fmt(t.start)} s before the closure<br><b>model ${signed(t.model)} pp, measured ${signed(t.measured)} pp</b>`;
        tip.hidden = false;
        const fr = fig.getBoundingClientRect(), sr = svg.getBoundingClientRect(), left = clamp(sr.left - fr.left + x, tip.offsetWidth / 2, fr.width - tip.offsetWidth / 2);
        tip.style.left = `${left}px`; tip.style.top = `${sr.top - fr.top + y - r - 8}px`;
      };
      hit.addEventListener('pointerenter', show);
      hit.addEventListener('pointerdown', show);
      hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    }
  });
}

// ------------------------------------------------------------------------------------------------ retraining (Fig. 4b)
function retrain(L) {
  const svg = $('#retrain-svg');
  const COLS = [['failure_after_approach_push', 'wait'], ['failure_after_approach_push', 'no_wait'], ['success_without_pushes', 'wait'], ['success_without_pushes', 'no_wait']];
  onResize(svg.parentElement, (W) => {
    const m = { l: 44, r: 8, t: 10, b: 66 }, H = 310, LOW = -35;
    frame(svg, W, H);
    const Y = (v) => m.t + (v / LOW) * (H - m.t - m.b), pitch = (W - m.l - m.r) / 4.4, X = (i) => m.l + pitch * (i + 0.55 + (i > 1 ? 0.4 : 0));
    const ax = el('g', { class: 'axis' }, svg);
    for (const v of [0, -10, -20, -30]) {
      el('line', { class: v ? 'grid' : 'lp-base', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, svg);
      el('text', { x: m.l - 8, y: Y(v) + 5, 'text-anchor': 'end' }, ax, signed(v, 0));
    }
    COLS.forEach(([what, seg], i) => {
      const x = X(i), pts = L.retrain.filter((r) => r.what === what && r.segments === seg), fail = what.startsWith('failure');
      const col = fail ? 'var(--approach)' : 'var(--mist)';
      el('line', { x1: x, x2: x, y1: Y(pts[0].change), y2: Y(pts[1].change), stroke: col, 'stroke-width': 2 }, svg);
      for (const p of pts) {
        if (p.seed === 1) el('circle', { cx: x, cy: Y(p.change), r: 6, fill: col }, svg);
        else el('rect', { x: x - 5.5, y: Y(p.change) - 5.5, width: 11, height: 11, fill: col }, svg);
        el('text', { class: 'lp-val', x: x + 12, y: Y(p.change) + 5 }, svg, signed(p.change));
      }
      el('text', { class: 'lp-note', x, y: H - m.b + 20, 'text-anchor': 'middle' }, svg, seg === 'wait' ? 'wait' : 'no wait');
    });
    for (const [i0, i1, name, col] of [[0, 1, 'failure after an approach push', 'var(--approach)'], [2, 3, 'success without pushes', 'var(--mist)']]) {
      el('line', { x1: X(i0) - pitch * 0.34, x2: X(i1) + pitch * 0.34, y1: H - m.b + 30, y2: H - m.b + 30, stroke: col, 'stroke-width': 2 }, svg);
      el('text', { class: 'lp-note', x: (X(i0) + X(i1)) / 2, y: H - m.b + 48, 'text-anchor': 'middle' }, svg, W < 420 ? name.replace('an approach push', 'a push').replace('without pushes', 'no push') : name);
    }
  });
}
return {initLoop};
})();
const __m_charts = (() => {
// The quieter views: per policy (Tab. 2), per task suite (Tab. 1), fixing (Tab. 3), the real robot (Sec. 4.1), and
// the wall of task scenes.  Magnitudes are drawn with the same mark as in the first view: a thin glowing stem.
const { $, $$, el, fmt, signed, nameHTML, onResize, onVisible, reduced } = __m_util;

const COL = { free: 'var(--free)', approach: 'var(--approach)', grasp: 'var(--grasp)', carry: 'var(--carry)', release: 'var(--release)' };
const NAME = { free: 'Free motion', grasp: 'Grasp', carry: 'Carry', release: 'Release', approach: 'Approach' };

function initCharts(data, footage = {}) {
  policies(data);
  suites(data);
  fixing(data);
  real(data, footage.real || null);
  scenes(data, footage.wall || null);
}

// six small charts on one scale: success lost to a push in free motion, the approach, the grasp, the release
function policies(data) {
  const grid = $('#pol-grid'), top = 56, H = 122;
  for (const p of data.breaking.policies) {
    const cell = el('div', { class: 'pol-cell' }, grid);
    const st = el('div', { class: 'stems', style: `height:${H + 26}px`, role: 'img', 'aria-label': `${p.name}: free motion ${p.free}, approach ${p.approach}, grasp ${p.grasp}, release ${p.release} percentage points` }, cell);
    for (const ph of ['free', 'approach', 'grasp', 'release']) {
      const s = el('div', { class: ph === 'approach' ? 's lead' : 's', style: `--c:${COL[ph]}` }, st);
      el('b', {}, s, fmt(p[ph]));
      el('i', { style: `height:${Math.round((p[ph] / top) * H)}px` }, s);
    }
    el('h3', {}, cell).innerHTML = nameHTML(p.name);
  }
}

// policy names in SVG text, with the subscripts of pi0 and pi0.5
function svgNames(parent, attrs, text) {
  const t = el('text', attrs, parent);
  for (const part of text.split(/(π0\.5|π0)/)) {
    if (!part) continue;
    if (part[0] === 'π') {
      el('tspan', {}, t, 'π');
      el('tspan', { dy: 3, 'font-size': '0.72em' }, t, part.slice(1));
      el('tspan', { dy: -3 }, t, '​');
    } else el('tspan', {}, t, part);
  }
  return t;
}

// Approach against grasp on every suite, with who was measured, on how many starts and how often the unpushed runs
// succeed (the three things a reader needs to weigh a row).  A solid link: the approach costs significantly more.
function suites(data) {
  const svg = $('#suites-svg'), box = svg.parentElement, rows = data.benchmarks;
  const build = (W) => {
    const small = W < 580, rowH = small ? 58 : 46, top = small ? 8 : 40;
    const cStarts = 226, cBase = 304, left = small ? 0 : 322, cP = small ? 0 : 58;     // cP: room for the column of p values
    const x = (v) => left + 34 + (v / 36) * (W - left - 78 - cP);
    let y = top;
    const H = top + rows.length * rowH + 3 * 10 + 30;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    svg.replaceChildren();
    const axis = el('g', { class: 'axis' }, svg);
    for (const v of [0, 10, 20, 30]) {
      if (!small) el('line', { class: 'grid', x1: x(v), x2: x(v), y1: top - 6, y2: H - 30 }, svg);      // stacked rows carry their values
      el('text', { x: x(v), y: H - 8, 'text-anchor': 'middle' }, axis, v === 30 ? '30 pp' : String(v));
    }
    if (!small) {
      el('text', { class: 'head', x: cStarts, y: 26, 'text-anchor': 'end' }, svg, 'starts');
      el('text', { class: 'head', x: cBase, y: 11, 'text-anchor': 'end' }, svg, 'success');
      el('text', { class: 'head', x: cBase, y: 26, 'text-anchor': 'end' }, svg, 'without a push');
      el('text', { class: 'head p', x: W, y: 26, 'text-anchor': 'end' }, svg, 'p');
    }
    let prev = null;
    rows.forEach((r) => {
      if (prev && prev !== r.benchmark) { el('line', { class: 'sep', x1: 0, x2: W, y1: y + 1, y2: y + 1 }, svg); y += 10; }   // one group per benchmark
      prev = r.benchmark;
      const cy = y + (small ? 40 : rowH / 2);
      if (small) {
        const n = el('text', { class: 'name', x: 0, y: cy - 20 }, svg, r.suite);
        svgNames(svg, { class: 'who', x: n.getComputedTextLength() + 10, y: cy - 20 }, `${r.policies}, ${r.starts.toLocaleString('en-US')} starts`);
      } else {
        el('text', { class: 'name', x: 0, y: cy - 2 }, svg, r.suite);
        svgNames(svg, { class: 'who', x: 0, y: cy + 14 }, r.policies);
        el('text', { class: 'numc', x: cStarts, y: cy + 5, 'text-anchor': 'end' }, svg, r.starts.toLocaleString('en-US'));
        el('text', { class: 'numc', x: cBase, y: cy + 5, 'text-anchor': 'end' }, svg, `${r.base}%`);
        el('text', { class: r.significant ? 'numc' : 'numc ns', x: W, y: cy + 5, 'text-anchor': 'end' }, svg, r.p.replace('<', '< '));
      }
      el('line', { class: r.significant ? 'link-sig' : 'link-ns', x1: x(r.grasp), x2: x(r.approach), y1: cy, y2: cy }, svg);
      el('circle', { cx: x(r.grasp), cy, r: 6, fill: COL.grasp, stroke: '#000', 'stroke-width': 2 }, svg);
      el('circle', { cx: x(r.approach), cy, r: 7, fill: COL.approach, stroke: '#000', 'stroke-width': 2 }, svg);
      el('text', { class: 'v', x: x(r.approach) + 13, y: cy + 5 }, svg, fmt(r.approach));
      el('text', { class: 'vg', x: x(r.grasp) - 12, y: cy + 5, 'text-anchor': 'end' }, svg, fmt(r.grasp));
      y += rowH;
    });
  };
  onResize(box, build);
}

// What a residual learns to rescue, per window.  The windows are categories in the order they come in an episode with
// two objects, not points on a time axis: no ruler here.
function fixing(data) {
  const fig = $('#fix-svg').parentElement;
  $('#fix-svg').remove();
  const chart = el('div', { class: 'fixchart', role: 'img', 'aria-label': 'Failures a trained residual rescues beyond an untrained one, by the window in which it may act.' });
  fig.insertBefore(chart, fig.firstChild);
  const wins = data.fixing.windows.filter((w) => w.window !== 'ALL'), all = data.fixing.windows.find((w) => w.window === 'ALL');
  const build = (W) => {
    const small = W < 520, H = small ? 250 : 330, top = 25, plot = H - 84, base = H - plot - 22;
    chart.style.height = `${H}px`;
    chart.replaceChildren();
    const y = (v) => Math.round((v / top) * plot);
    el('div', { class: 'base', style: `bottom:${base}px` }, chart);
    const ref = el('div', { class: 'ref', style: `bottom:${base + y(all.learned)}px` }, chart);
    el('span', {}, ref, small ? `at every step: ${signed(all.learned)}` : `a residual at every step: ${signed(all.learned)} pp`);
    const slots = (small ? [0.08, 0.25, 0.42, 0.59, 0.77, 0.92] : [0.08, 0.25, 0.42, 0.59, 0.78, 0.95]).map((f) => f * W);
    wins.forEach((w, i) => {
      const h = Math.max(0, y(w.learned));
      const c = el('div', { class: w.learned > 0.5 ? 'w' : 'w zero', style: `left:${slots[i]}px;bottom:${base}px;--c:${COL[w.phase]}` }, chart);
      el('i', { style: `height:${h}px` }, c);
      // labels are centred on the stem; near an edge of the chart they are pulled inward so that nothing leaves it
      const half = (n) => Math.min(n, slots[i], W - slots[i]);
      el('b', { style: `bottom:${h + 10}px;left:${-half(40)}px;width:${2 * half(40)}px` }, c, signed(w.learned));
      el('em', { style: `left:${-half(60)}px;width:${2 * half(60)}px` }, c, small ? NAME[w.phase].replace(' motion', '') : NAME[w.phase]);
    });
    const brace = (a, b, label) => {
      const pad = small ? 22 : 34, x0 = Math.max(0, slots[a] - pad), x1 = Math.min(W, slots[b] + pad);
      const br = el('div', { class: 'brace', style: `left:${x0}px;width:${x1 - x0}px;top:${plot + 22 + 34}px` }, chart);
      el('span', {}, br, label);
    };
    brace(0, 3, 'first object'); brace(4, 5, 'second object');
  };
  onResize(fig, build);
}

// The real robot: a wall of the recorded rollouts, one tile each, the failed ones framed in the colour of the phase.
// Without the footage: one dot per rollout, a ring for a failure.
function real(data, man) {
  const grid = $('#real-grid'), figs = $$('figure', grid);
  if (!man) {
    for (const fig of figs) {
      const d = fig.querySelector('.dots'), fail = Number(fig.dataset.fail), n = data.real.n;
      d.style.setProperty('--c', COL[fig.dataset.phase]);
      for (let i = 0; i < n; i++) el('i', i < fail ? { class: 'f' } : {}, d);        // failures first; the order of the dots carries no meaning
      d.setAttribute('role', 'img');
      d.setAttribute('aria-label', `${fail} of ${n} rollouts failed`);
    }
    return;
  }
  grid.classList.add('walls');
  $('#real-key').textContent = 'Each tile is one rollout; framed tiles failed.';
  const mq = matchMedia('(max-width: 860px)');
  const walls = figs.map((fig) => {
    const phase = fig.dataset.phase, ph = man.phases[phase];
    fig.querySelector('.dots').remove();
    const wall = el('div', { class: 'wall', style: `--c:${COL[phase]}` });
    fig.insertBefore(wall, fig.firstChild);
    const v = el('video', { muted: '', playsinline: '', loop: '', preload: 'none', 'aria-label': `Recordings of the ${ph.n} rollouts of this phase; ${ph.failed} failed` }, wall);
    v.muted = true;
    const cells = el('div', { class: 'wall-cells', 'aria-hidden': 'true' }, wall);
    for (let i = 0; i < ph.n; i++) el('i', i < ph.failed ? { class: 'f' } : {}, cells);  // the mosaic is ordered failures first
    return { wall, v, cells, ph, name: null, src: null, loaded: false, visible: false };
  });
  const start = (w) => { if (!w.loaded) { w.loaded = true; w.v.src = w.src; } w.v.play().catch(() => {}); };
  const layout = () => {
    const name = mq.matches ? 'tall' : 'wide', L = man.layouts[name];
    for (const w of walls) {
      if (w.name === name) continue;
      const f = w.ph.files[name];
      w.name = name;
      w.src = `assets/film/real/${f.video}`;
      w.wall.style.aspectRatio = `${f.w} / ${f.h}`;
      w.cells.style.setProperty('--cols', L.cols); w.cells.style.setProperty('--rows', L.rows);
      w.v.poster = `assets/film/real/${f.poster}`;
      if (w.loaded) { w.v.src = w.src; if (w.visible && !reduced.matches) w.v.play().catch(() => {}); }
    }
  };
  mq.addEventListener('change', layout);
  layout();
  if (reduced.matches) {                                     // no autoplay: one button plays the three walls
    const b = el('button', { type: 'button', class: 'link real-play' }, grid.parentElement, 'Play the recordings');
    b.addEventListener('click', () => { walls.forEach(start); b.remove(); });
    return;
  }
  for (const w of walls) onVisible(w.wall, (vis) => { w.visible = vis; if (vis) start(w); else w.v.pause(); }, '300px');
}

// The wall of the eight task suites: one block per suite, ten unpushed episodes each (examples from the paper's records),
// as mosaic videos.  Beside each block stand the suite's name, its number of starts and who was measured on it: the
// paper's numbers, the same as in the chart below.  Every suite has the same number of pictures; that number says nothing.
//   wide screens   two films side by side, the four LIBERO suites and the four suites of the other benchmarks; a column
//                  of names beside each film, one row per block
//   narrow ones    one film with the blocks of the two in turn; each block has a strip above its pictures, and the
//                  name stands on that strip
function scenes(data, man) {
  const fig = $('#wall-fig');
  if (!man || !man.bands || !man.files) return;
  const by = new Map(data.benchmarks.map((b) => [b.suite, b]));
  if (!man.bands.every((b) => by.has(b.suite))) return;
  fig.hidden = false;
  const box = $('#scenes'), mq = matchMedia('(max-width: 860px)');
  let name = null, films = [], loaded = false, visible = false;
  const label = (suite, parent) => {
    const r = by.get(suite), l = el('div', { class: 'band-name' }, parent);
    el('b', {}, l, suite);
    const n = el('span', { class: 'band-n' }, l);
    el('i', {}, n, r.starts.toLocaleString('en-US'));
    n.append(' starts');
    el('em', {}, l).innerHTML = nameHTML(r.policies);
    return l;
  };
  const build = () => {
    const n = mq.matches && man.files.tall ? 'tall' : 'wide';
    if (n === name) return;
    name = n;
    box.replaceChildren();
    box.dataset.layout = n;
    films = man.files[n].films.map((f) => {
      const col = el('div', { class: 'scenes-col' }, box);
      const names = el('div', { class: 'scenes-names', style: `grid-template-rows:repeat(${f.bands.length},minmax(0,1fr))` }, col);
      const film = el('div', { class: 'scenes-film', style: `aspect-ratio:${f.w} / ${f.h};--blocks:${f.bands.length}` }, col);
      const v = el('video', { muted: '', playsinline: '', loop: '', preload: 'none', poster: `assets/film/wall/${f.poster}`,
        'aria-label': `${man.label}. Here: ${f.bands.join(', ')}` }, film);
      v.muted = true;
      f.bands.forEach((suite, i) => {
        const l = label(suite, names);
        if (f.strips) { l.style.top = `${(f.strips[i].label_y * 100).toFixed(3)}%`; l.style.height = `${(f.strips[i].label_h * 100).toFixed(3)}%`; }
      });
      if (loaded) { v.src = `assets/film/wall/${f.video}`; if (visible && !reduced.matches) v.play().catch(() => {}); }
      return { f, v };
    });
  };
  mq.addEventListener('change', build);
  build();
  const start = () => {
    for (const { f, v } of films) { if (!v.getAttribute('src')) v.src = `assets/film/wall/${f.video}`; v.play().catch(() => {}); }
    loaded = true;
  };
  if (reduced.matches) {                                     // no autoplay: one button plays the wall
    const b = el('button', { type: 'button', class: 'link real-play wall-play' }, null, 'Play the episodes');
    fig.insertBefore(b, fig.querySelector('figcaption'));
    b.addEventListener('click', () => { visible = true; start(); b.remove(); });
    return;
  }
  onVisible(box, (vis) => { visible = vis; if (vis) start(); else films.forEach(({ v }) => v.pause()); }, '300px');
}
return {initCharts};
})();
const __m_fix = (() => {
// Fixing: one failed episode with and without a correction (footage), the 352 failures of the 2x2 design, the 917
// training runs, and why a learned correction does not reach the grasp.
const { $, el, clamp, reduced, ticker, onResize, onVisible, loadJSON, nameHTML } = __m_util;

const COL = { free: '#6f6d68', approach: '#eb6834', grasp: '#2a78d6', carry: '#a65d9a', release: '#1baf7a' };
const BONE = '#f2efe9';

async function initFix(data, films) {
  bound(data);
  if (films.fix) takes(data, await loadJSON(`assets/film/${films.fix}`).catch(() => null));
  const fix = await loadJSON('assets/data/fixing.json').catch(() => null);
  if (fix) { wall(fix.wall); runs(data, fix.runs); }
}

// ------------------------------------------------------------------------------------------------ the three takes
// One frame per control step holds the three panes side by side; each pane is drawn on its own canvas, with the hand's
// path and, inside the window, the correction as an arrow.  The ruler shows the two windows and scrubs all three.
function takes(data, man) {
  const fig = $('#fix-takes'), grid = $('#takes-grid'), rulerEl = $('#takes-ruler');
  if (!man) return;
  fig.hidden = false;
  const [S0, S1] = man.steps, N = S1 - S0 + 1, [PW, PH] = man.pane, BOUND = data.fixing.bound;
  const TAG = { frozen: 'Frozen policy', free: 'Correction in free motion', grasp: 'Correction at the grasp' };
  const WCOL = { free: COL.free, grasp: COL.grasp };
  const panes = man.panes.map((p, i) => {
    const box = el('div', { class: `take take-${p.id}`, style: p.window ? `--c:${WCOL[p.id]}` : '' }, grid);
    const cv = el('canvas', { width: PW, height: PH, role: 'img', 'aria-label': `${TAG[p.id]}: the task ${p.success ? 'succeeds' : 'fails'}` }, box);
    const tag = el('span', { class: 'take-tag' }, box);
    if (p.window) el('i', {}, tag);
    el('b', {}, tag, TAG[p.id]);
    const out = el('span', { class: p.success ? 'take-out' : 'take-out fail' }, box);
    el('i', {}, out); el('b', {}, out, p.success ? 'task succeeds' : 'task fails');
    return { p, i, box, cv, g: cv.getContext('2d'), out };
  });
  const images = new Map();
  let step = S0, visible = false, hold = false, resume = 0, W = 0, head = null, loaded = false, pauseUntil = 0;
  const url = (s) => `assets/film/fix/s${String(s).padStart(3, '0')}.webp`;

  function load() {                                   // coarse to fine, like the hero film
    if (loaded) return;
    loaded = true;
    const order = [], seen = new Set();
    const c = navigator.connection, lean = !!c && (c.saveData === true || /(^|-)2g$/.test(c.effectiveType || '') || (c.downlink > 0 && c.downlink < 1));
    for (let stride = 32; stride >= (lean ? 4 : 1); stride >>= 1) for (let s = S0; s <= S1; s += stride) if (!seen.has(s)) { seen.add(s); order.push(s); }
    let i = 0, active = 0;
    const retried = new Set();
    const next = () => {
      while (active < 6 && i < order.length) {
        const s = order[i++], im = new Image();
        im.decoding = 'async'; active++;
        im.onload = im.onerror = () => {
          active--;
          if (im.naturalWidth) { images.set(s, im); if (nearest(step) === s) draw(); }
          else if (!retried.has(s)) { retried.add(s); order.push(s); }
          next();
        };
        im.src = url(s);
      }
    };
    next();
  }
  function nearest(s) {
    if (images.has(s)) return s;
    let best = null, bd = 1e9;
    for (const k of images.keys()) { const d = Math.abs(k - s) + (k > s ? 0.5 : 0); if (d < bd) { bd = d; best = k; } }
    return best;
  }

  function stroke(g, pts, a, b) {                     // where the hand went while the residual acted
    if (b <= a) return;
    g.save();
    g.beginPath();
    for (let k = a; k <= b; k++) { const [x, y] = pts[k]; if (k === a) g.moveTo(x, y); else g.lineTo(x, y); }
    g.lineJoin = 'round'; g.lineCap = 'round'; g.lineWidth = 4; g.strokeStyle = BONE; g.shadowColor = 'rgba(242,239,233,.85)'; g.shadowBlur = 9;
    g.stroke();
    g.restore();
  }
  function draw() {
    const s = nearest(step), im = s === null ? null : images.get(s);
    for (const { p, i, g, out, box } of panes) {
      g.clearRect(0, 0, PW, PH);
      if (im) g.drawImage(im, i * PW, 0, PW, PH, 0, 0, PW, PH);
      else { g.fillStyle = '#0f0e0d'; g.fillRect(0, 0, PW, PH); }
      const t = Math.min(step, p.end) - S0;            // a finished episode holds its last state
      if (p.window) {
        const [w0, w1] = p.window;
        if (step >= w0) stroke(g, p.path, w0 - S0, Math.min(t, w1 - S0));
        if (step >= w0 && step < w1) {                  // the correction of this step, enlarged (same factor in every pane)
          const [x, y] = p.path[t], [dx, dy] = p.arrows[step - w0], len = Math.hypot(dx, dy);
          if (len > 2) {
            const ux = dx / len, uy = dy / len;
            g.save();
            g.strokeStyle = BONE; g.fillStyle = BONE; g.lineWidth = 3; g.lineCap = 'round'; g.shadowColor = '#000'; g.shadowBlur = 6;
            g.beginPath(); g.moveTo(x, y); g.lineTo(x + dx, y + dy); g.stroke();
            g.beginPath(); g.moveTo(x + dx + ux * 9, y + dy + uy * 9); g.lineTo(x + dx - uy * 6, y + dy + ux * 6); g.lineTo(x + dx + uy * 6, y + dy - ux * 6); g.closePath(); g.fill();
            g.restore();
          }
        }
        box.classList.toggle('acting', step >= w0 && step < w1);
      }
      out.classList.toggle('on', p.success ? step >= p.end : step >= S1 - 14);
    }
  }

  // ---- the ruler
  const svg = rulerEl.querySelector('svg');
  const x = (s) => ((s - S0) / (N - 1)) * W;
  const RH = 104, BASE = 64, TOP = 8;                  // BASE - TOP = the bound
  function ruler() {
    W = rulerEl.clientWidth;
    if (!W) return;
    const small = W < 620;
    svg.setAttribute('viewBox', `0 0 ${W} ${RH}`); svg.setAttribute('height', RH);
    svg.replaceChildren();
    for (let s = S0; s <= S1; s += small ? 2 : 1) {
      const major = (s - S0) % 20 === 0;                // one major tick a second
      el('line', { class: major ? 'tick major' : 'tick', x1: x(s), x2: x(s), y1: major ? BASE : BASE + 6, y2: BASE + 14 }, svg);
    }
    const first = man.panes[0].closures[0], sw = Math.max(1, Math.min(2.5, (W / (N - 1)) * 0.6));     // stems stay apart on a narrow ruler
    for (const p of man.panes) {
      if (!p.window) continue;
      const [w0, w1] = p.window, x0 = x(w0), x1 = x(w1);
      el('rect', { class: 'win', x: x0, y: TOP, width: x1 - x0, height: BASE - TOP, fill: WCOL[p.id] }, svg);
      el('line', { class: 'bound-line', x1: x0, x2: x1, y1: TOP, y2: TOP }, svg);
      p.residual.forEach((r, k) => {                    // one stem per step of the window: the correction against its bound
        const xs = x(w0 + k + 0.5), h = Math.max(1.5, (r / BOUND) * (BASE - TOP));
        el('line', { class: 'stem', x1: xs, x2: xs, y1: BASE, y2: BASE - h, stroke: BONE, 'stroke-width': sw }, svg);
      });
      el('text', { class: 'zone', x: x0, y: BASE + 34 }, svg, small ? TAG[p.id].replace('Correction ', '') : TAG[p.id].toLowerCase());
      if (p.id === 'free') el('text', { class: 'note', x: x1 + 8, y: TOP + 4 }, svg, small ? 'bound' : `its bound, ${BOUND}`);
      if (p.id === 'grasp' && first !== undefined && first >= w0 && first < w1) {
        el('line', { class: 'close-mark', x1: x(first), x2: x(first), y1: TOP, y2: BASE + 14 }, svg);
        el('text', { class: 'note', x: x1 + 8, y: BASE - 22 }, svg, small ? 'gripper closes' : 'the gripper closes');
      }
    }
    head = el('line', { class: 'clip-head', y1: TOP - 6, y2: BASE + 20 }, svg);
    place();
  }
  function place() {
    if (head) { head.setAttribute('x1', x(step)); head.setAttribute('x2', x(step)); }
    const t = ((step - S0) / man.hz).toFixed(2);
    rulerEl.setAttribute('aria-valuenow', t);
    const w = man.panes.find((p) => p.window && step >= p.window[0] && step < p.window[1]);
    rulerEl.setAttribute('aria-valuetext', `${t} seconds into the clip` + (w ? `, inside the window of the ${w.id === 'free' ? 'free-motion' : 'grasp'} correction` : ''));
  }
  rulerEl.setAttribute('aria-valuemax', ((N - 1) / man.hz).toFixed(2));
  function set(s) { step = clamp(Math.round(s), S0, S1); draw(); place(); }

  const play = ticker(() => {
    if (hold) return;
    if (step >= S1) { if (!pauseUntil) pauseUntil = performance.now() + 1600; if (performance.now() >= pauseUntil) { pauseUntil = 0; set(S0); } return; }
    set(step + 1);
  }, man.hz);
  const pause = () => { hold = true; clearTimeout(resume); };
  const later = (ms = 1200) => { clearTimeout(resume); resume = setTimeout(() => { hold = false; }, ms); };
  const stepAt = (e) => { const r = rulerEl.getBoundingClientRect(); return S0 + ((e.clientX - r.left) / r.width) * (N - 1); };
  rulerEl.addEventListener('pointerdown', (e) => { pause(); set(stepAt(e)); try { rulerEl.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ } });
  rulerEl.addEventListener('pointermove', (e) => { if (e.buttons) { pause(); set(stepAt(e)); } });
  rulerEl.addEventListener('pointerup', () => { if (!reduced.matches) later(); });
  rulerEl.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -20, PageUp: 20 }[e.key];
    if (d) { pause(); set(step + d * (e.shiftKey ? 10 : 1)); e.preventDefault(); }
    else if (e.key === 'Home') { pause(); set(S0); e.preventDefault(); }
    else if (e.key === 'End') { pause(); set(S1); e.preventDefault(); }
    else if (e.key === ' ' || e.key === 'Enter') { if (hold) { hold = false; clearTimeout(resume); } else pause(); e.preventDefault(); }
  });
  onResize(rulerEl, ruler);
  const sync = () => { if (visible && !document.hidden && !reduced.matches) play.start(); else play.stop(); };
  onVisible(fig, (v) => { visible = v; if (v) load(); sync(); }, '400px');
  document.addEventListener('visibilitychange', sync);
  // without motion: the picture after both windows, where the three takes differ
  set(reduced.matches ? Math.min(S1, man.panes[2].window[1] + 30) : S0);
}

// ------------------------------------------------------------------------------------------------ the 352 failures
// Eight fields of the same 352 failures (22 x 16), one per window and kind of residual; a dot's brightness is the share
// of that failure's rollouts that the residual rescues.  Pointing at a dot marks the same failure in every field.
function wall(w) {
  const fig = $('#fix-wall'), box = $('#fwall-fields');
  if (!w || w.n !== 352) return;
  fig.hidden = false;
  const COLS = 22, ROWS = 16;
  const HEAD = { FREE1: ['Free motion', 'first object', 'free'], GRASP1: ['Grasp', 'first object', 'grasp'],
                 FREE2: ['Free motion', 'second object', 'free'], GRASP2: ['Grasp', 'second object', 'grasp'] };
  const fields = [];
  const names = {};
  for (const c of w.cells) names[`${c.policy}/${c.task}`] = c.name;
  const heads = el('div', { class: 'fwall-row heads' }, box);
  w.windows.forEach((win, k) => {
    const h = el('div', { class: `fwall-head h${k + 1}`, style: `--c:${COL[HEAD[win][2]]}` }, heads);
    el('b', {}, h, HEAD[win][0]); el('span', {}, h, HEAD[win][1]);
  });
  ['trained', 'untrained'].forEach((kind) => {
    const row = el('div', { class: `fwall-row ${kind}` }, box);
    el('span', { class: 'fwall-kind' }, row, kind === 'trained' ? 'trained residual' : 'untrained residual');
    w.windows.forEach((win) => {
      const f = el('div', { class: 'fwall-field' }, row);
      const cv = el('canvas', { role: 'img', 'aria-label': `${HEAD[win][0]}, ${HEAD[win][1]}, ${kind} residual: one dot per failure` }, f);
      fields.push({ cv, g: cv.getContext('2d'), v: w.fields[win][kind], win, kind });
    });
  });
  const tip = el('div', { class: 'fwall-tip', hidden: '' }, box);
  let mark = -1, size = 0;
  function draw() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    for (const f of fields) {
      const cw = f.cv.clientWidth;
      if (!cw) continue;
      const cell = cw / COLS, ch = cell * ROWS;
      f.cv.style.height = `${ch}px`;
      const wpx = Math.round(cw * dpr), hpx = Math.round(ch * dpr);
      if (f.cv.width !== wpx || f.cv.height !== hpx) { f.cv.width = wpx; f.cv.height = hpx; }
      const g = f.g, c = cell * dpr, rad = Math.max(1.2 * dpr, c * 0.34);
      g.clearRect(0, 0, wpx, hpx);
      for (let i = 0; i < f.v.length; i++) {
        const cx = (i % COLS + 0.5) * c, cy = (Math.floor(i / COLS) + 0.5) * c, v = Math.max(0, f.v[i]);
        g.beginPath(); g.arc(cx, cy, rad, 0, 2 * Math.PI);
        g.fillStyle = v > 0 ? `rgba(242,239,233,${(0.22 + 0.78 * v).toFixed(3)})` : 'rgba(255,255,255,.085)';
        if (v >= 0.5) { g.shadowColor = 'rgba(242,239,233,.55)'; g.shadowBlur = c * 0.5; } else g.shadowBlur = 0;
        g.fill();
        g.shadowBlur = 0;
        if (i === mark) { g.beginPath(); g.arc(cx, cy, rad + 2.5 * dpr, 0, 2 * Math.PI); g.lineWidth = 1.5 * dpr; g.strokeStyle = BONE; g.stroke(); }
      }
      size = cell;
    }
  }
  const at = (f, e) => {
    const r = f.cv.getBoundingClientRect(), col = Math.floor((e.clientX - r.left) / (r.width / COLS)), row = Math.floor((e.clientY - r.top) / (r.height / ROWS));
    const i = row * COLS + col;
    return col >= 0 && col < COLS && row >= 0 && row < ROWS && i < w.n ? i : -1;
  };
  for (const f of fields) {
    f.cv.addEventListener('pointermove', (e) => {
      const i = at(f, e);
      if (i === mark) return;
      mark = i; draw();
      if (i < 0) { tip.hidden = true; return; }
      tip.innerHTML = `${nameHTML(names[`${w.policy[i]}/${w.task[i]}`] || '')}, LIBERO-Long task ${w.task[i]}`;
      const b = box.getBoundingClientRect(), r = f.cv.getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = `${clamp(r.left - b.left + (i % COLS + 0.5) * size, 80, b.width - 80)}px`;
      tip.style.top = `${r.top - b.top + Math.floor(i / COLS) * size - 8}px`;
    });
    f.cv.addEventListener('pointerleave', () => { mark = -1; tip.hidden = true; draw(); });
  }
  onResize(box, draw);
}

// ------------------------------------------------------------------------------------------------ the 917 training runs
// One stem per training run, in the order of the windows in an episode with two objects; height = the share of the
// run's failures that its residual rescues (below the line: fewer than the frozen policy).
function runs(data, r) {
  const fig = $('#fix-runs'), plot = $('#runs-plot'), cv = $('#runs-canvas'), labels = $('#runs-labels');
  if (!r || r.n !== data.fixing.scale.runs) return;
  fig.hidden = false;
  // windows of the table -> groups of the picture
  const GROUP = {
    FREE1: 'free1', FAR1: 'grasp1', APP1: 'grasp1', GRASP1: 'grasp1', GRASP1F: 'grasp1', LIFT1: 'grasp1', TRANS1: 'grasp1', CARRY1: 'carry1', LATECARRY1: 'carry1',
    PLACE1: 'rel1', REL1: 'rel1', REL1F: 'rel1', LEAVE1: 'rel1', EXIT1: 'rel1',
    FREE2: 'free2', FAR2: 'grasp2', APP2: 'grasp2', GRASP2: 'grasp2', GRASP2F: 'grasp2', LIFT2: 'grasp2', TRANS2: 'grasp2', PLACE2: 'rel2', REL2: 'rel2', LEAVE2: 'rel2',
    RANDOM: 'random', ALL: 'all',
  };
  const INFO = {
    free1: ['free motion', COL.free, 1], grasp1: ['around the grasp', COL.grasp, 1], carry1: ['carry', COL.carry, 1], rel1: ['around the release', COL.release, 1],
    free2: ['free motion', COL.free, 2], grasp2: ['around the grasp', COL.grasp, 2], rel2: ['around the release', COL.release, 2],
    random: ['a random step', '#7d7a74', 0], all: ['every step', BONE, 0],
  };
  const order = r.windows.map((x) => x.window);
  const groups = [];                                   // [{id, from, to}] over the run index
  let i0 = 0;
  for (const wv of r.windows) {
    const id = GROUP[wv.window];
    const last = groups[groups.length - 1];
    if (last && last.id === id) last.to += wv.n; else groups.push({ id, from: i0, to: i0 + wv.n });
    i0 += wv.n;
  }
  const hi = Math.max(...r.rescue), lo = Math.min(0, ...r.rescue);
  let shown = 0, started = false;
  function draw() {
    const W = plot.clientWidth, small = W < 620, H = small ? 250 : 330, padB = 4, dpr = Math.min(2, devicePixelRatio || 1);
    cv.style.height = `${H}px`;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const GAP = small ? 5 : 12, inner = W - GAP * (groups.length - 1), step = inner / r.n;
    const base = H - padB - (-lo / (hi - lo)) * (H - padB - 6), y = (v) => base - (v / hi) * (base - 6);
    const xs = new Float32Array(r.n);
    groups.forEach((gp, k) => { for (let i = gp.from; i < gp.to; i++) xs[i] = k * GAP + (i + 0.5) * step; gp.x0 = k * GAP + gp.from * step; gp.x1 = k * GAP + gp.to * step; });
    g.lineWidth = Math.max(1, Math.min(2, step * 0.62));
    const n = Math.min(r.n, shown);
    for (const gp of groups) {
      const c = INFO[gp.id][1];
      g.strokeStyle = c; g.shadowColor = c; g.shadowBlur = gp.id === 'all' ? 0 : 5;
      g.beginPath();
      for (let i = gp.from; i < Math.min(gp.to, n); i++) { g.moveTo(xs[i], base); g.lineTo(xs[i], y(r.rescue[i])); }
      g.stroke();
    }
    g.shadowBlur = 0;
    g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, Math.round(base) + 0.5); g.lineTo(W, Math.round(base) + 0.5); g.stroke();
    g.setLineDash([2, 5]); g.strokeStyle = 'rgba(255,255,255,.34)';                    // half of the run's failures rescued
    g.beginPath(); g.moveTo(0, Math.round(y(0.5)) + 0.5); g.lineTo(W, Math.round(y(0.5)) + 0.5); g.stroke();
    g.setLineDash([]);
    const rnd = groups.find((gp) => gp.id === 'random');       // the label sits over the lowest stems
    half.style.top = `${y(0.5)}px`; half.style.left = `${rnd ? rnd.x1 : W}px`; half.hidden = false;
    // labels: the groups, and a brace per object
    labels.replaceChildren();
    for (const gp of groups) {
      const [name, c, obj] = INFO[gp.id];
      const wide = gp.x1 - gp.x0;
      const s = el('span', { class: 'runs-g', style: `left:${gp.x0}px;width:${wide}px;--c:${c}` }, labels, small ? '' : name);
      if (!small && s.scrollWidth > wide + 2) {       // a name wider than its group: shorter, or in the second line under the rule
        s.textContent = name.replace('around the ', '');
        if (s.scrollWidth > wide + 2 && obj === 0) { s.textContent = ''; el('span', { class: 'runs-g2', style: `right:${W - gp.x1}px` }, labels, name); }
      }
    }
    for (const [obj, text] of [[1, 'first object'], [2, 'second object']]) {
      const gs = groups.filter((gp) => INFO[gp.id][2] === obj);
      if (!gs.length) continue;
      const b = el('span', { class: 'runs-brace', style: `left:${gs[0].x0}px;width:${gs[gs.length - 1].x1 - gs[0].x0}px` }, labels);
      el('i', {}, b, text);
    }
    plot._geo = { xs, step, W };
  }
  // the stems rise once, left to right, when the picture comes into view
  function grow() {
    if (started) return;
    started = true;
    if (reduced.matches) { shown = r.n; draw(); return; }
    const t0 = performance.now(), dur = 1500;
    const tick = (now) => { shown = Math.round(r.n * Math.min(1, (now - t0) / dur)); draw(); if (shown < r.n) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  const tip = el('div', { class: 'fwall-tip', hidden: '' }, plot);
  const half = el('span', { class: 'runs-half', 'aria-hidden': 'true', hidden: '' }, plot, 'half of its failures');      // shown once it has its place
  const WIN = (wn) => {
    const second = wn.endsWith('2') || wn.endsWith('2F');
    const obj = wn === 'RANDOM' || wn === 'ALL' ? '' : second ? ', second object' : ', first object';
    return INFO[GROUP[wn]][0] + obj;
  };
  cv.addEventListener('pointermove', (e) => {
    const geo = plot._geo;
    if (!geo) return;
    const px = e.clientX - cv.getBoundingClientRect().left;
    let best = -1, bd = 1e9;
    for (let i = 0; i < r.n; i++) { const d = Math.abs(geo.xs[i] - px); if (d < bd) { bd = d; best = i; } }
    if (best < 0 || bd > 6) { tip.hidden = true; return; }
    tip.innerHTML = `${nameHTML(r.policies[r.policy[best]].name)}: ${WIN(order[r.window[best]])}`;
    tip.hidden = false;
    tip.style.left = `${clamp(geo.xs[best], 110, geo.W - 110)}px`;
    tip.style.top = '0px';
  });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; });
  // the picture has its height from the start: it is drawn when it comes into view, and the page must not move then
  const reserve = () => { cv.style.height = `${plot.clientWidth < 620 ? 250 : 330}px`; };
  onResize(plot, () => { if (started) draw(); else reserve(); });
  onVisible(fig, (v) => { if (v) grow(); }, '-12% 0px');
}

// ------------------------------------------------------------------------------------------------ what a residual can shift
// Fig. 3d of the paper: hand shift at the closure against the residual per step, for a window in free motion, at the
// grasp and during the approach; the learned size and the failures' misalignment as bands.
function bound(data) {
  const svg = $('#bound-svg');
  if (!svg) return;
  const bc = data.fixing.why.bound_chart, box = svg.parentElement;
  const build = (W) => {
    const small = W < 460, H = small ? 250 : 300, l = 40, r = small ? 8 : 86, t = 14, b = 44;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    svg.replaceChildren();
    const X = (u) => l + (u / bc.cap_u) * (W - l - r), Y = (cm) => H - b - (cm / 6) * (H - b - t);
    const axis = el('g', { class: 'axis' }, svg);
    for (const v of [0, 2, 4, 6]) {
      el('line', { class: 'grid', x1: l, x2: W - r, y1: Y(v), y2: Y(v) }, svg);
      el('text', { x: l - 8, y: Y(v) + 5, 'text-anchor': 'end' }, axis, v === 6 ? '6 cm' : String(v));
    }
    for (const u of [0, 0.1, 0.2, 0.3]) el('text', { x: X(u), y: H - b + 18, 'text-anchor': u === 0.3 ? 'end' : 'middle' }, axis, String(u));
    el('text', { class: 'axis-title', x: l, y: H - 6 }, svg, small ? 'residual per step (action units)' : 'residual per step (action units); 0.3 is its bound');
    // the failures' misalignment, and the size the residual learns
    el('rect', { class: 'band-fail', x: l, y: Y(bc.misalign_cm[1]), width: W - r - l, height: Y(bc.misalign_cm[0]) - Y(bc.misalign_cm[1]) }, svg);
    el('rect', { class: 'band-learned', x: X(bc.learned_u[0]), y: t, width: Math.max(3, X(bc.learned_u[1]) - X(bc.learned_u[0])), height: H - b - t }, svg);
    for (const ln of bc.lines) {
      el('polyline', { class: 'bline', stroke: ln.phase === 'free' ? '#a39f97' : COL[ln.phase], points: ln.u.map((u, i) => `${X(u).toFixed(1)},${Y(ln.cm[i]).toFixed(1)}`).join(' ') }, svg);
      if (!small) el('text', { class: 'bname', x: W - r + 8, y: Y(ln.cm[ln.cm.length - 1]) + 5, fill: ln.phase === 'free' ? '#a39f97' : COL[ln.phase] }, svg, ln.name);
    }
    el('text', { class: 'bnote in', x: X(bc.learned_u[1]) + 10, y: Y(bc.misalign_cm[1]) - 7 }, svg,
      small ? 'the failures are off by this much' : 'the second-object failures are off by this much');
    el('text', { class: 'bnote', x: X(bc.learned_u[1]) + 8, y: t + 12 }, svg, 'what the residual learns');
  };
  onResize(box, build);
}
return {initFix};
})();
const __m_watch = (() => {
// The film.  Without scripts the <video> plays with the browser's own controls.  With scripts the page adds:
// its own play button (the browser's controls take over once the film has started), the short silent cut that runs
// in the frame until then, the reel of the film's parts, and a captions switch.
// Nothing of the film itself is fetched before the visitor starts it (preload="none" in the page).
const { $, onVisible } = __m_util;

const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

function initWatch(man, base) {
  const video = $('#film-video'), screen = $('#film-screen'), play = $('#film-play'), teaser = $('#film-teaser'),
    reel = $('#film-reel'), cc = $('#film-cc'), fail = $('#film-fail'), still = $('#film-still');
  if (!video || !screen || !man) return;
  const D = man.seconds;
  let started = false, dead = false;                         // dead: the film cannot play here; nothing else starts in the frame
  let warm = () => {};                                       // fetches the captions once the film has started (set where the captions are set up)
  let shifting = null;                                       // the film's place while the smaller file takes over (see downshift)
  let shifted = false;                                       // the smaller file has taken over once; it does not happen again
  let settle = () => {};                                     // ends a change of file that is under way (set by downshift)

  // The visitor has asked the browser to save data.  That switch is the only word about the connection the page
  // listens to: a browser's rating of the connection (effectiveType, downlink) changes from one minute to the next on
  // the same machine, and the same visitor would get the film sharp one time and soft the next.
  const frugal = !!navigator.connection && navigator.connection.saveData === true;

  // ---- the short silent cut: in the frame while the frame is in view, until the film starts.
  // Not with reduced motion, and not for a visitor who saves data: it is a megabyte nobody asked for.
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || frugal;
  const endTeaser = () => {
    if (still) still.hidden = true;
    if (!teaser) return;
    teaser.pause();
    if (teaser.getAttribute('src')) { teaser.removeAttribute('src'); teaser.load(); }       // lets go of what it had fetched
    teaser.hidden = true;
  };

  // ---- the page's play button stands in for the browser's controls until the film first plays
  const begin = () => {
    if (started) return;
    started = true;
    endTeaser();
    if (play) play.hidden = true;
    video.controls = true;
    video.removeAttribute('tabindex');
    warm();
    screen.classList.add('started', 'settling');
    // The second click of a double click would land on the film, whose own controls read it as "pause": for a
    // moment the film takes no clicks, and a press on the frame does not take the focus from it either.
    const keep = (e) => e.preventDefault();
    screen.addEventListener('mousedown', keep);
    setTimeout(() => { screen.classList.remove('settling'); screen.removeEventListener('mousedown', keep); }, 600);
  };
  // The film is H.264 with AAC in an MP4.  A browser that plays neither of its files says so in two ways: no <source>
  // was taken, and it answers "no" when asked.  Only both together count (the first alone is also a passing state).
  const playable = () => video.canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"') !== '';
  const unplayable = () => video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE && !playable();
  const failed = () => {                                     // the film cannot be played here, or its file did not arrive
    dead = true;
    endTeaser();
    if (play) play.hidden = true;
    settle();
    if (fail) {
      fail.textContent = playable() ? 'The film did not load. Reload the page to try again.' : 'This browser cannot play the film.';
      fail.hidden = false;
    }
  };
  const seek = (t) => {
    if (video.readyState >= 1) video.currentTime = t;
    else video.addEventListener('loadedmetadata', () => { video.currentTime = t; }, { once: true });
  };
  // Narrow screens take the smaller file (the media condition of its <source>).  A visitor who saves data gets it on a
  // wide screen too.  That choice is made when the visitor starts the film and not before: choosing again means
  // load(), and after a load() a browser may fetch the start of the file.
  const small = video.querySelector('source[media]');
  const idle = () => video.readyState === 0 && video.networkState !== HTMLMediaElement.NETWORK_LOADING;       // nothing of the film is here or on its way
  const start = (t) => {
    if (unplayable()) { failed(); return; }
    if (!started && idle()) {
      const swap = frugal && small && !matchMedia(small.media).matches;
      if (swap) small.removeAttribute('media');
      // The browser chooses again where the choice changes, and where it took no <source> although it can play such
      // a file: what it reports this time is heard (the listeners below).
      if (swap || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) video.load();
    }
    begin();
    if (t != null) seek(t);
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  };
  video.addEventListener('play', begin);
  video.addEventListener('error', failed);
  // A <source> also reports an error when it is passed over: the smaller file on a wide screen, whose media condition
  // does not hold.  That is no failure.  Nor is the error of a file that did not arrive while another <source> is
  // still to come: the browser goes on to that one, and only the last one's error says that the film cannot load.
  const fits = (s) => !s.media || matchMedia(s.media).matches;
  const sources = [...video.querySelectorAll('source')];
  sources.forEach((s, i) => {
    s.addEventListener('error', () => { if (fits(s) && !sources.slice(i + 1).some(fits)) failed(); });
  });
  video.addEventListener('playing', () => { dead = false; if (fail) fail.hidden = true; });           // it arrived after all

  // ---- a connection too slow for the larger file.  When the film has had to stop and wait twice while it was simply
  // playing, or once for three seconds, the smaller file takes over at the same place.  It does so once; the film
  // does not go back to the larger file.  A wait that the visitor's own seek brings (the scrubber, a part of the
  // reel) is the seek's and does not count: neither while the seek lasts nor in the three seconds after it.
  // A stop is one when the film has really stood still: a quarter of a second after the browser said "waiting" the
  // film is no further.  The browser's word alone is not taken for it (not every "waiting" is a stop), nor is its
  // silence (not every browser says "playing" when the film goes on).
  const onSmall = () => shifted || !small || !man.video_small || video.currentSrc.endsWith(man.video_small);
  let played = !video.paused && video.currentTime > 0, stalls = 0, lastSeek = -1e9, slow = 0;     // played: it has shown a moving picture once
  const downshift = () => {
    clearTimeout(slow);
    if (onSmall() || shifting !== null || video.paused || video.ended) return;
    const t = video.currentTime, rate = video.playbackRate, poster = video.getAttribute('poster');
    shifting = t;
    shifted = true;
    // The picture of this moment stays in the frame while the other file starts.  It is kept twice.  As the film's
    // poster: a browser shows the poster until the new file has a picture of its own, in full screen too.  And under
    // the film, whose own background is clear for that time: there it shows wherever a browser paints neither the
    // poster nor a picture (one that drops the poster as soon as it knows the new file's size).  Where the picture
    // cannot be read out to be a poster (a page opened from disk), it is laid over the film instead.
    let hold = null;
    try {
      hold = document.createElement('canvas');
      hold.width = video.videoWidth;
      hold.height = video.videoHeight;
      hold.getContext('2d').drawImage(video, 0, 0, hold.width, hold.height);
      hold.className = 'screen-hold';
      hold.setAttribute('aria-hidden', 'true');
      let under = true;
      try { video.poster = hold.toDataURL('image/jpeg', 0.86); } catch { video.removeAttribute('poster'); under = false; }
      screen.insertBefore(hold, under ? video : video.nextSibling);
    } catch { hold = null; video.removeAttribute('poster'); }
    screen.classList.add('shifting');
    // The picture stands still for some seconds: the frame says why.
    const note = el('p', 'screen-shift', 'Slow connection: switching to lower quality');
    note.setAttribute('role', 'status');
    screen.append(note);
    // Both go when the other file has a picture of its own at that place.  If the visitor pauses meanwhile, nothing
    // more arrives (a browser fetches when it plays): the kept picture is the right one to show, and the note goes
    // for as long as the film is paused, since it is the pause now that keeps the picture still.
    const there = ['seeked', 'loadeddata', 'canplay', 'playing'];
    let watch = 0;
    const quiet = () => { note.hidden = video.paused; };
    const done = () => {
      if (shifting === null) return;
      if (hold) hold.remove();
      hold = null;
      screen.classList.remove('shifting');
      note.remove();
      shifting = null;
      settle = () => {};
      clearInterval(watch);
      for (const ev of there) video.removeEventListener(ev, arrived);
      for (const ev of ['pause', 'play']) video.removeEventListener(ev, quiet);
      // the page's own poster again: it shows should the film ever stand without a picture (it did not load after all)
      if (poster !== null) video.setAttribute('poster', poster); else video.removeAttribute('poster');
    };
    for (const ev of ['pause', 'play']) video.addEventListener(ev, quiet);
    settle = done;                                           // also when the film turns out not to load
    const arrived = () => { if (video.error || (!video.seeking && video.readyState >= 2)) done(); };
    for (const ev of there) video.addEventListener(ev, arrived);
    watch = setInterval(arrived, 1000);                      // should one of those events be missed
    small.removeAttribute('media');                          // the smaller file now is the first that fits
    video.load();
    if (video.playbackRate !== rate) video.playbackRate = rate;       // load() puts the speed back to normal; the visitor's choice stays
    seek(t);
    // Should the browser not let the film play on by itself, it stands paused on the kept picture, and the note
    // must not say that something is under way: the visitor's own press on play goes on with it.
    const p = video.play();
    if (p && p.catch) p.catch(quiet);
  };
  for (const ev of ['seeking', 'seeked']) video.addEventListener(ev, () => {
    lastSeek = performance.now();
    clearTimeout(slow);
    if (shifting !== null && video.readyState >= 1) shifting = video.currentTime;       // the visitor seeks while the files change: that place now
  });
  video.addEventListener('playing', () => { played = true; clearTimeout(slow); });
  for (const ev of ['pause', 'ended', 'emptied']) video.addEventListener(ev, () => clearTimeout(slow));
  const stuck = (at) => !video.paused && !video.ended && !video.seeking && video.currentTime - at < 0.05;
  video.addEventListener('waiting', () => {
    if (!played || onSmall() || shifting !== null || video.seeking || performance.now() - lastSeek < 3000) return;
    const at = video.currentTime;
    clearTimeout(slow);
    slow = setTimeout(() => {
      if (!stuck(at)) return;
      stalls += 1;
      if (stalls >= 2) downshift();
      else slow = setTimeout(() => { if (stuck(at)) downshift(); }, 2750);
    }, 250);
  });

  // The visitor may have started the film with the browser's own controls before this script ran (a slow
  // connection): then it is theirs already, and neither the button nor the silent cut goes over it.
  if (!video.paused || video.played.length > 0 || video.currentTime > 0) begin();
  else if (unplayable()) failed();
  else if (play) {
    video.controls = false;
    video.tabIndex = -1;                                     // without controls the film is not a stop of the Tab key
    play.hidden = false;
    let held = false;                                        // Enter or the space bar is down on the button (Enter clicks before it is let go)
    play.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') held = true; });
    play.addEventListener('keyup', () => { held = false; });
    play.addEventListener('blur', () => { held = false; });
    play.addEventListener('click', () => {
      const wait = held;
      held = false;
      start();
      // The button is gone now, so the film takes the focus: at once, or, while the key that pressed the button is
      // still down, when it is let go.  The film's own controls would read that key as "pause".
      const take = () => { if (started) video.focus({ preventScroll: true }); };
      if (wait) addEventListener('keyup', take, { once: true, capture: true }); else take();
    });
  }

  if (teaser && man.teaser && !calm && !started && !dead) {
    // It moves by itself for longer than five seconds, so the visitor can stop it: the note in the frame's corner.
    let stilled = false;
    const run = () => { const p = teaser.play(); if (p && p.catch) p.catch(() => {}); };
    teaser.addEventListener('playing', () => { teaser.classList.add('on'); if (still && !started) still.hidden = false; }, { once: true });
    if (still) still.addEventListener('click', () => {
      stilled = !stilled;
      still.textContent = stilled ? 'Play the preview' : 'Pause the preview';      // the label says what a press does
      if (stilled) teaser.pause(); else run();
    });
    onVisible(screen, (vis) => {
      if (started || dead) return;
      if (!vis) { teaser.pause(); return; }
      if (!teaser.getAttribute('src')) { teaser.src = `${base}/${man.teaser}`; teaser.hidden = false; }
      if (!stilled) run();
    });
  }

  // ---- the reel: the parts of the film in proportion to their length; a part plays from its start
  if (reel && man.parts && man.parts.length) {
    const parts = man.parts.map((p, i) => ({ t: p.t, name: p.name, end: i + 1 < man.parts.length ? man.parts[i + 1].t : D }));
    const list = el('ol', 'reel-parts');
    const buttons = parts.map((p) => {
      const li = el('li');
      li.style.flexGrow = String(p.end - p.t);
      const b = el('button');
      b.type = 'button';
      b.setAttribute('aria-label', `Play the film from ${clock(p.t)}: ${p.name}`);
      b.append(el('span', 'reel-t', clock(p.t)), el('span', 'reel-n', p.name));
      // A hair after the part's first frame: the caption of the part before ends exactly there, and a browser
      // that lands on that instant keeps it on screen until the next one.
      b.addEventListener('click', () => start(p.t + 0.001));
      li.append(b);
      list.append(li);
      return b;
    });
    const now = el('i', 'reel-now');
    now.setAttribute('aria-hidden', 'true');
    reel.prepend(list, now);
    const place = () => {
      const t = shifting !== null ? shifting : (video.currentTime || 0);          // while the files change, the place it had
      reel.style.setProperty('--at', String(Math.max(0, Math.min(1, t / D))));
      const k = started ? parts.findIndex((p) => t >= p.t && t < p.end) : -1;
      buttons.forEach((b, i) => { if (i === k) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    };
    let raf = 0;
    const run = () => { place(); raf = requestAnimationFrame(run); };
    video.addEventListener('playing', () => { cancelAnimationFrame(raf); run(); });
    for (const ev of ['pause', 'ended', 'waiting', 'emptied']) video.addEventListener(ev, () => { cancelAnimationFrame(raf); place(); });
    for (const ev of ['seeking', 'seeked', 'timeupdate', 'loadedmetadata']) video.addEventListener(ev, place);
    if (!video.paused) run(); else place();
    reel.hidden = false;
  }

  // ---- captions: off at first, the film's sentences are in its picture
  if (cc) {
    let track = video.textTracks[0] || null;
    if (location.protocol === 'file:' && man.cues && window.VTTCue) {
      // opened from disk a browser does not read the caption file: the same cues, from the film's data
      const t = video.querySelector('track');
      if (t) t.remove();
      track = video.addTextTrack('captions', 'English', 'en');
      for (const [a, b, text] of man.cues) track.addCue(new VTTCue(a, b, text));
      track.mode = 'disabled';
    }
    if (track) {
      const state = cc.querySelector('span');
      const sync = () => {
        const on = track.mode === 'showing';
        cc.setAttribute('aria-pressed', on ? 'true' : 'false');
        if (state) state.textContent = on ? 'on' : 'off';
      };
      // off is "hidden", not "disabled": the captions stay loaded, so the switch answers at once
      cc.addEventListener('click', () => { track.mode = track.mode === 'showing' ? 'hidden' : 'showing'; sync(); });
      video.textTracks.addEventListener('change', sync);
      sync();
      cc.hidden = false;
      // The caption file is a few kilobytes.  It is fetched when the visitor starts the film, not when the captions
      // are first switched on: on a slow connection it would then wait behind the film's own download.
      warm = () => { if (track.mode === 'disabled') track.mode = 'hidden'; };
      if (started) warm();
    }
  }
}
return {initWatch};
})();
const __m_main = (() => {
// Boot: data, links from the one config file, then each scene.
const { $, $$, loadJSON, onVisible } = __m_util;
const { Film } = __m_film;
const { initHero } = __m_hero;
const { initPush } = __m_push;
const { initWhy } = __m_why;
const { initLoop } = __m_loop;
const { initCharts } = __m_charts;
const { initFix } = __m_fix;
const { initWatch } = __m_watch;

const isSet = (v) => typeof v === 'string' && v !== '' && !/^[A-Z_]+$/.test(v);

function links(cfg) {
  const url = {
    paper: isSet(cfg.ARXIV_ID) ? `https://arxiv.org/abs/${cfg.ARXIV_ID}` : null,
    code: isSet(cfg.CODE_URL) ? cfg.CODE_URL : null,
  };
  for (const a of $$('[data-link]')) {
    const u = url[a.dataset.link];
    if (u) { a.href = u; a.rel = 'noopener'; a.removeAttribute('aria-disabled'); }
    else if (a.closest('.links')) a.setAttribute('aria-disabled', 'true');        // not public yet
  }
  for (const s of $$('[data-fill]')) if (isSet(cfg[s.dataset.fill])) s.textContent = cfg[s.dataset.fill];
  if (isSet(cfg.ARXIV_ID)) { const t = $('[data-link-text="paper"]'); if (t) t.textContent = `arXiv:${cfg.ARXIV_ID}`; }
}

async function boot() {
  const [data, cfg, films] = await Promise.all([
    loadJSON('assets/data/paper.json'),
    loadJSON('site.config.json').catch(() => ({})),
    loadJSON('assets/film/index.json'),            // which footage this build ships
  ]);
  const heroMan = await loadJSON(`assets/film/${films.hero}`);
  links(cfg);
  const film = new Film($('#hero-film'), 'assets/film/hero', heroMan);
  film.load(0);
  initHero(data, film);
  const watch = films.feature           // the film: its reel takes room, so a link to a scene below waits for it too
    ? loadJSON(`assets/film/${films.feature}`).then((man) => initWatch(man, 'assets/film/feature')).catch((e) => { console.error(e); })
    : null;
  // The hero's frames load in the background, six at a time, for some megabytes.  While the film further down plays
  // they would take part of the connection from it: on a slow one the film starts late and stops to wait.  So they
  // wait for the film, unless the hero itself is on screen.  On screen means below the page's bar: opened at the
  // film's address, the last few pixels of the hero can lie under the bar in a window that is not tall, and that is
  // not the hero being looked at.  Nor is the hero on screen while the film fills the screen: the page under it is
  // laid out for the whole screen then, the hero is as tall as the screen and reaches into the window's box, but
  // nobody sees it.
  const feature = $('#film-video'), heroBox = $('#top');
  if (feature && heroBox) {
    let heroSeen = true;
    const full = () => (document.fullscreenElement || document.webkitFullscreenElement) === feature;
    const share = () => film.hold(!feature.paused && !feature.ended && (!heroSeen || full()));
    // "The hero has come into view" is believed a moment later: when the film goes to full screen or leaves it, the
    // window's size changes a moment before or after the browser says so, and in between the hero seems to be in view.
    onVisible(heroBox, (vis) => { heroSeen = vis; if (vis) setTimeout(share, 250); else share(); }, '-96px 0px 0px 0px');
    for (const ev of ['play', 'pause', 'ended', 'emptied']) feature.addEventListener(ev, share);
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, () => { if (full()) share(); else setTimeout(share, 250); });
  }
  const state = { ki: 8, listeners: [] };          // the push time is shared by the two scenes that move it (index into sweep.k)
  state.set = (ki, from) => { if (ki === state.ki) return; state.ki = ki; state.listeners.forEach((f) => f(ki, from)); };
  const opt = (name) => (films[name] ? loadJSON(`assets/film/${films[name]}`) : null);
  initPush(data, state, await opt('sweep'));
  const why = initWhy(data, state);                // resolves when its picture has its size
  try { initLoop(data, state, films); } catch (e) { console.error(e); }      // the model scenes: built at once
  initCharts(data, { real: await opt('real'), wall: await opt('wall') });      // the wall of the eight suites reads its numbers from data
  const fix = initFix(data, films).catch((e) => { console.error(e); });      // resolves when its pictures have their size
  const go = toHash();
  Promise.all([why, fix, watch]).then(go, go).then(() => document.documentElement.classList.add('glide'));
}

// A link to one scene (.../#why): the scenes above it get their height only when they are built, so the page goes to
// the scene once more when they are, unless the visitor has already started to move.
function toHash() {
  const none = () => {};
  if (location.hash.length < 2) return none;
  let id = '';
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { return none; }
  const target = document.getElementById(id);
  if (!target) return none;
  let moved = false;
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(ev, () => { moved = true; }, { once: true, passive: true });
  const go = () => {
    if (moved) return;
    const root = document.documentElement, was = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';                    // at once, not as a glide
    target.scrollIntoView();
    root.style.scrollBehavior = was;
  };
  go();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(go);
  addEventListener('load', go, { once: true });
  return go;
}

const copy = $('#copy-bib');
if (copy) copy.addEventListener('click', async () => {
  const text = $('#bibtex').textContent;
  try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; }
  catch { const r = document.createRange(); r.selectNodeContents($('#bibtex')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); copy.textContent = 'Selected: press Ctrl+C'; }
  setTimeout(() => { copy.textContent = 'Copy BibTeX'; }, 2400);
});

// over the film the bar is bare; over the scenes below it gets a black backing, so headings scroll under it cleanly
const bar = $('.top'), heroEl = $('#top');
if (bar && heroEl && 'IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => bar.classList.toggle('over-film', e.isIntersecting), { rootMargin: '-90px 0px 0px 0px', threshold: 0 }).observe(heroEl);
  // at the three large links the small ones would only repeat them
  const linksEl = $('.links');
  if (linksEl) new IntersectionObserver(([e]) => bar.classList.toggle('at-links', e.isIntersecting), { rootMargin: '0px 0px -40% 0px', threshold: 0 }).observe(linksEl);
} else if (bar) bar.classList.add('over-film');

boot().catch((e) => { console.error(e); document.documentElement.classList.add('no-data'); });
return {};
})();
})();
