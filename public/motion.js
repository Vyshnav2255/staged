// Small motion helpers used across the app. All of them step aside for reduced motion.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// One motion language for the whole app, built on our own springs (no library).
//   quick: hovers, presses, small state changes        smooth: panels, menus, layout, lists
//   soft: the celebratory moments (a commit landing in the cart)
// The same springs drive JS animations (animate, below) and CSS: each one is also turned into a
// CSS duration + linear() easing, so a CSS transition and a JS animation side by side move as one.
export const SPRING = Object.freeze({
  // Tuned to the transitions.dev scale (2026-11-26): settle times of about 250 / 250 / 400 / 500ms.
  quick: Object.freeze({ type: 'spring', visualDuration: 0.09, bounce: 0 }),
  snap: Object.freeze({ type: 'spring', visualDuration: 0.115, bounce: 0.06 }),
  smooth: Object.freeze({ type: 'spring', visualDuration: 0.23, bounce: 0.08 }),
  soft: Object.freeze({ type: 'spring', visualDuration: 0.245, bounce: 0.18 }),
});
// A damped spring from 0 to 1, stepped until it settles. visualDuration is roughly when it first
// reaches the target; bounce 0 means no overshoot. Returns the settle time and a CSS linear() easing.
const springCache = new Map();
const springKC = ({ visualDuration = 0.3, bounce = 0 } = {}) => {
  const k = (2 * Math.PI / (visualDuration * 1.2)) ** 2;
  return [k, 2 * Math.min(1, Math.max(0.05, 1 - bounce)) * Math.sqrt(k)];
};
const STEP = 1 / 600, PER = 10; // ten steps a point: one point each 60th of a second
function springCurve({ visualDuration = 0.3, bounce = 0, velocity = 0 } = {}) {
  const key = visualDuration + '|' + bounce + '|' + velocity;
  if (springCache.has(key)) return springCache.get(key);
  const [k, c] = springKC({ visualDuration, bounce });
  const dt = STEP; let x = 0, v = velocity, t = 0, rest = 0;
  const pts = [0];
  while (t < 4) {
    for (let i = 0; i < PER; i++) { const a = -k * (x - 1) - c * v; v += a * dt; x += v * dt; t += dt; }
    pts.push(x);
    if (Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.01) { if (++rest > 3) break; } else rest = 0;
  }
  pts[pts.length - 1] = 1;
  const r = { ms: Math.round(t * 1000), ease: `linear(${pts.map((p) => +p.toFixed(4)).join(', ')})`, pts };
  // curves that carry a velocity are one-offs: keep the cache from growing without end
  if (velocity && springCache.size > 240) for (const key of springCache.keys()) { if (!key.endsWith('|0')) springCache.delete(key); }
  springCache.set(key, r); return r;
}
// How fast the same spring (0 to 1, starting at v0) is moving t seconds in. Used to hand a caught
// animation's speed to the one that takes over.
function springSpeed(opts, v0, t) {
  const [k, c] = springKC(opts);
  let x = 0, v = v0;
  for (let n = Math.min(2400, Math.round(t / STEP)); n > 0; n--) { const a = -k * (x - 1) - c * v; v += a * STEP; x += v * STEP; }
  return v;
}
const CSSV = { quick: springCurve(SPRING.quick), snap: springCurve(SPRING.snap), smooth: springCurve(SPRING.smooth), soft: springCurve(SPRING.soft) };
// For element.animate(): the duration and easing of each spring.
export const MS = Object.freeze({ quick: CSSV.quick.ms, snap: CSSV.snap.ms, smooth: CSSV.smooth.ms, soft: CSSV.soft.ms, exit: 150, close: 350 });
export const EASE = Object.freeze({ quick: CSSV.quick.ease, snap: CSSV.snap.ease, smooth: CSSV.smooth.ease, soft: CSSV.soft.ease, exit: 'cubic-bezier(.4, 0, 1, 1)', close: 'cubic-bezier(.22, 1, .36, 1)' });

// animate(el, { opacity, x, y, scale, width, height }, opts): each value is a target or [from, to].
// opts is a SPRING tier or { duration (seconds), ease: 'easeIn' | 'easeOut' | css easing }.
// The end values are written to the element, a new call takes over from wherever the last one is
// (a spring caught mid-way also keeps its speed, so it bends toward the new target instead of
// stopping dead and starting again), and it resolves when done. Under reduced motion it jumps to the end.
const NAMED = { easeIn: 'cubic-bezier(.4, 0, 1, 1)', easeOut: 'cubic-bezier(0, 0, .2, 1)', easeInOut: 'cubic-bezier(.4, 0, .2, 1)', linear: 'linear' };
const PX = new Set(['width', 'height']);
const TF = ['x', 'y', 'scale'];
const NEAR = { x: 0.5, y: 0.5, width: 0.5, height: 0.5, scale: 0.005, opacity: 0.005 }; // closer than this is "already there"
const V_MAX = 30; // spring units a second; keeps a hard catch from flinging a short move far past its target
const live = new WeakMap(); // el -> { anim, opts, tracks: { key: { from, to, v0 } } } while a spring runs
function nowOf(el) {
  const cs = getComputedStyle(el); const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
  return { x: m.e, y: m.f, scale: Math.hypot(m.a, m.b) || 1, opacity: +cs.opacity, width: parseFloat(cs.width), height: parseFloat(cs.height) };
}
const tf = (v) => `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
export function animate(el, values, opts = SPRING.smooth) {
  if (!el) return Promise.resolve();
  const now = nowOf(el);
  // the speed of the spring being caught, in real units a second (px, or plain numbers for scale and opacity)
  const was = live.get(el); let speed = null;
  if (was && was.anim.playState === 'running' && opts.type === 'spring') {
    const t = (Number(was.anim.currentTime) || 0) / 1000; speed = {};
    for (const [k, tr] of Object.entries(was.tracks)) if (tr.to !== tr.from) speed[k] = springSpeed(was.opts, tr.v0, t) * (tr.to - tr.from);
  }
  live.delete(el);
  for (const a of el.getAnimations()) if (a.id === 'staged-motion') a.cancel();
  const from = { ...now }, to = { ...now };
  for (const [k, v] of Object.entries(values)) {
    const [a, b] = Array.isArray(v) ? v : [now[k], v];
    from[k] = parseFloat(a); to[k] = parseFloat(b);
  }
  const keys = Object.keys(values), hasTf = keys.some((k) => TF.includes(k));
  const frame = (v) => {
    const f = {};
    if (hasTf) f.transform = tf(v);
    for (const k of keys) if (!TF.includes(k)) f[k] = PX.has(k) ? v[k] + 'px' : v[k];
    return f;
  };
  // the end state lives on the element; identity transforms are removed so CSS keeps control of hover lifts
  const end = frame(to);
  for (const [k, v] of Object.entries(end)) el.style[k] = String(v);
  if (hasTf && !to.x && !to.y && to.scale === 1) el.style.removeProperty('transform');
  const instant = calm() || opts.duration === 0;
  if (instant) return Promise.resolve();
  let anim;
  if (opts.type === 'spring') {
    // each value starts at the speed it was caught with, measured against its own new distance
    const tracks = {}; let carried = false;
    for (const k of keys) {
      const d = to[k] - from[k]; let v0 = 0;
      if (speed && speed[k] && Math.abs(d) > (NEAR[k] || 0)) v0 = Math.round(Math.max(-V_MAX, Math.min(V_MAX, speed[k] / d)) * 10) / 10;
      tracks[k] = { from: from[k], to: to[k], v0 }; if (v0) carried = true;
    }
    if (!carried) {
      const timing = springCurve(opts);
      anim = el.animate([frame(from), end], { duration: timing.ms, easing: timing.ease, id: 'staged-motion' });
    } else {
      // values now move on different curves, so the spring is written out as frames, a 60th of a second apart
      const curves = {}; let n = 0;
      for (const k of keys) { curves[k] = springCurve({ ...opts, velocity: tracks[k].v0 }).pts; n = Math.max(n, curves[k].length); }
      const frames = [];
      for (let i = 0; i < n; i++) {
        const v = { ...to };
        for (const k of keys) { const p = curves[k]; v[k] = from[k] + (to[k] - from[k]) * p[Math.min(i, p.length - 1)]; }
        frames.push(frame(v));
      }
      anim = el.animate(frames, { duration: (n - 1) * STEP * PER * 1000, easing: 'linear', id: 'staged-motion' });
    }
    const rec = { anim, opts, tracks }; live.set(el, rec);
    const done = () => { if (live.get(el) === rec) live.delete(el); };
    return anim.finished.then(done, done);
  }
  anim = el.animate([frame(from), end], { duration: (opts.duration ?? 0.3) * 1000, easing: NAMED[opts.ease] || opts.ease || NAMED.easeOut, id: 'staged-motion' });
  return anim.finished.then(() => {}, () => {});
}

// A popup (menu, popover) leaves the same way everywhere: a quick fade and a small shrink, then it's gone.
// It leaves from however it looks right now (a menu closed while it is still opening doesn't flash to
// full first), and asking twice doesn't start the exit over.
const leaving = new WeakSet();
export function leave(el) {
  if (!el || !el.isConnected) return;
  el.style.pointerEvents = 'none';
  if (calm()) { el.remove(); return; }
  if (leaving.has(el)) return;
  leaving.add(el);
  const cs = getComputedStyle(el), opacity = cs.opacity, transform = cs.transform;
  el.animate([{ opacity, transform }, { opacity: 0, transform: 'translateY(-2px) scale(.99)' }], { duration: MS.exit, easing: EASE.exit, fill: 'forwards' })
    .finished.then(() => el.remove(), () => el.remove());
}

// Older tier names, still used for exit timings.
export const spring = Object.freeze({
  fast: Object.freeze({ type: 'spring', duration: MS.quick / 1000, bounce: 0, exit: Object.freeze({ duration: 0.1 }) }),
  moderate: Object.freeze({ type: 'spring', duration: MS.smooth / 1000, bounce: 0, exit: Object.freeze({ duration: 0.14 }) }),
  slow: Object.freeze({ type: 'spring', duration: MS.smooth / 1000, bounce: 0.08, exit: Object.freeze({ duration: 0.18 }) }),
});

export function exitFallbackMs(tier) {
  const token = spring[tier];
  if (!token) throw new RangeError(`Unknown motion tier: ${tier}`);
  return Math.ceil(token.exit.duration * 1000 + 100);
}

export function initMotionSystem() {
  const style = document.documentElement.style;
  for (const [k, v] of Object.entries(CSSV)) { style.setProperty(`--dur-${k}`, `${v.ms}ms`); style.setProperty(`--ease-${k}`, v.ease); }
  style.setProperty('--dur-exit', `${MS.exit}ms`); style.setProperty('--ease-exit', EASE.exit);
  style.setProperty('--dur-close', `${MS.close}ms`); style.setProperty('--ease-close', EASE.close);
  // The older tokens follow the same springs, so every existing transition joins in.
  const map = { fast: 'quick', moderate: 'smooth', slow: 'smooth' };
  for (const [old, now] of Object.entries(map)) {
    style.setProperty(`--motion-${old}-duration`, `${CSSV[now].ms}ms`);
    style.setProperty(`--motion-${old}-exit-duration`, `${spring[old].exit.duration * 1000}ms`);
    style.setProperty(`--ease-spring-${old}`, CSSV[now].ease);
  }
  style.setProperty('--ease-out', CSSV.smooth.ease);
  style.setProperty('--ease-drawer', CSSV.smooth.ease);
}

// Segmented controls get a sliding thumb behind the selected button.
function placeThumb(seg, move) {
  const on = seg.querySelector('button[aria-selected="true"]');
  let th = seg.querySelector(':scope > .seg-thumb');
  if (!on) { if (th) { th.style.opacity = '0'; th.__at = null; } return; }
  if (!th) { th = document.createElement('i'); th.className = 'seg-thumb'; th.setAttribute('aria-hidden', 'true'); seg.prepend(th); move = false; }
  const to = { x: on.offsetLeft, y: on.offsetTop, width: on.offsetWidth, height: on.offsetHeight };
  // Already there, or already on its way there: leave it be. (Placing it again would cut a slide short.)
  const at = th.__at;
  if (at && at.x === to.x && at.y === to.y && at.width === to.width && at.height === to.height) return;
  th.__at = to;
  th.style.opacity = '1';
  // A spring that can be caught mid-way: click two tabs fast and the thumb bends toward the second.
  animate(th, { x: to.x, y: to.y, width: to.width, height: to.height }, move ? SPRING.smooth : { duration: 0 });
  seg.classList.add('has-thumb');
}
export function initSegs() {
  // Only the controls that changed are measured, once a frame: a new selection slides, anything else
  // (new markup, a resize, a label that changed width) just places. The rest of the page can redraw
  // as often as it likes without the thumbs being touched.
  const todo = new Map(), known = new Set(), segs = document.getElementsByClassName('seg');
  let raf = 0;
  const flush = () => {
    raf = 0;
    const list = [...todo]; todo.clear();
    for (const [seg, move] of list) if (seg.isConnected) placeThumb(seg, move);
  };
  const mark = (seg, move) => { todo.set(seg, todo.get(seg) || move); raf ||= requestAnimationFrame(flush); };
  const sizes = new ResizeObserver((entries) => { for (const e of entries) mark(e.target, false); });
  const adopt = () => {
    for (const seg of segs) if (!known.has(seg)) { known.add(seg); sizes.observe(seg); mark(seg, false); }
    if (known.size > segs.length) for (const seg of known) if (!seg.isConnected) { known.delete(seg); sizes.unobserve(seg); todo.delete(seg); }
  };
  new MutationObserver((list) => {
    let built = false;
    for (const m of list) {
      const seg = m.target.nodeType === 1 ? m.target.closest('.seg') : m.target.parentElement?.closest('.seg');
      if (m.type === 'attributes') { if (seg) mark(seg, true); } // aria-selected changes slide
      else { built = true; if (seg) mark(seg, false); }             // new markup just places
    }
    if (built) adopt();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-selected'], childList: true });
  const all = () => { for (const seg of segs) mark(seg, false); };
  addEventListener('resize', all);
  document.fonts?.ready.then(all);
  adopt();
}

// One shared highlight glides between repository rows. The list is rendered
// repeatedly, so events are delegated from the stable #repos host.
export function initFluidHover(root) {
  if (!root || root.dataset.fluidHoverBound) return;
  root.dataset.fluidHoverBound = 'true';

  let active = null;
  let focused = null;
  const getItem = (node) => node instanceof Element ? node.closest('.repo-list .repo[data-repo], .repo-list .repo[data-home]') : null;
  const setActive = (item) => {
    const list = item?.closest('.repo-list') || root.querySelector('.repo-list');
    const highlight = list?.querySelector('.repo-hover');
    if (!list || !highlight) return;
    if (!item || item.hidden || !list.contains(item)) {
      active?.removeAttribute('data-fluid-hover-active');
      active = null;
      list.classList.remove('has-fluid-hover');
      delete list.dataset.fluidHoverActiveIndex;
      return;
    }
    if (active !== item) {
      active?.removeAttribute('data-fluid-hover-active');
      active = item;
      active.setAttribute('data-fluid-hover-active', '');
    }
    const box = item.getBoundingClientRect();
    const frame = list.getBoundingClientRect();
    const x = box.left - frame.left + list.scrollLeft;
    const y = box.top - frame.top + list.scrollTop;
    // A highlight that was just drawn (the list re-renders on every click) or was hidden lands in place
    // instead of gliding in from the top corner; it only glides between rows once it's showing.
    const jump = !highlight.dataset.placed || !list.classList.contains('has-fluid-hover');
    if (jump) highlight.style.transition = 'opacity var(--motion-fast-duration) ease';
    highlight.style.width = `${box.width}px`;
    highlight.style.height = `${box.height}px`;
    highlight.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (jump) { highlight.dataset.placed = '1'; void highlight.offsetWidth; highlight.style.transition = ''; }
    list.dataset.fluidHoverActiveIndex = String([...list.querySelectorAll('.repo[data-repo]:not([hidden]), .repo[data-home]')].indexOf(item));
    list.classList.add('has-fluid-hover');
  };

  root.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const item = getItem(event.target);
    if (item && item !== getItem(event.relatedTarget)) setActive(item);
  });
  root.addEventListener('pointerout', (event) => {
    if (event.pointerType !== 'mouse') return;
    const from = getItem(event.target);
    if (!from || getItem(event.relatedTarget)) return;
    setActive(focused && root.contains(focused) ? focused : null);
  });
  root.addEventListener('focusin', (event) => {
    const item = getItem(event.target);
    if (item) { focused = item; setActive(item); }
  });
  root.addEventListener('focusout', (event) => {
    const item = getItem(event.target);
    if (!item || getItem(event.relatedTarget)) return;
    focused = null;
    if (!root.querySelector('.repo-list:hover')) setActive(null);
  });
  addEventListener('resize', () => { if (active && root.contains(active)) setActive(active); });
  // No scroll listener: the highlight lives inside the scrolling list, so it travels with its row.
  new MutationObserver(() => {
    if (active && (!root.contains(active) || active.hidden)) setActive(null);
    else if (active) setActive(active);
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
}

// A section that just changed fades up into place.
export function enter(el) {
  if (!el || calm()) return;
  el.classList.remove('is-entering');
  void el.offsetWidth;
  el.classList.add('is-entering');
  // its own animation, not one that bubbled up from something inside it
  const done = (e) => { if (e.target !== el) return; el.classList.remove('is-entering'); el.removeEventListener('animationend', done); };
  el.addEventListener('animationend', done);
}
