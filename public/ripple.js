// Pixel charge for the hold-to-push button: the whole button fills with square pixels in the brand
// greens, deep where it started and lime at the front, which dithers. Same look as the site's nav charge.
// Canvas only, so it never moves layout. Under reduced motion the plain bar is used instead.
const CELL = 3;                      // square pixels, no gaps, like the site's nav charge
const EDGE = 6;                      // dithered columns at the leading edge
const GREENS = ['#14724d', '#1f9a6a', '#4cbb6c', '#9ccb3f', '#c4e35a']; // deep to lime, start to front
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeIn = (t) => t * t * (1.6 - 0.6 * t); // speeds up toward the end, like the old bar

export function pixelCharge(btn, holdMs = 1200) {
  if (calm()) return null;
  btn.querySelector('.px-charge')?.remove();
  const cv = document.createElement('canvas');
  cv.className = 'px-charge'; cv.setAttribute('aria-hidden', 'true');
  btn.insertBefore(cv, btn.querySelector('.ic, .cmp-lbl') || null);
  const r = btn.getBoundingClientRect();
  const dpr = Math.max(1, Math.round(devicePixelRatio || 1)), W = Math.round(r.width), H = Math.round(r.height);
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL);
  const noise = new Float32Array(cols * rows).map(() => Math.random());

  let p = 0, from = 0, to = 1, t0 = performance.now(), dur = holdMs, ease = easeIn, raf = 0, flash = 0, gone = false;
  const draw = (now) => {
    if (!cv.isConnected) return; // the button was redrawn or removed: stop, don't keep painting a canvas nobody sees
    const k = Math.min(1, (now - t0) / dur);
    p = from + (to - from) * ease(k);
    const f = p * (cols + EDGE); // the front, in columns
    g.clearRect(0, 0, W, H);
    const fl = flash ? Math.max(0, 1 - (now - flash) / 260) : 0;
    for (let i = 0; i < cols && i <= f; i++) {
      const t = Math.min(1, i / Math.max(1, f)); // 0 at the start, 1 at the front
      for (let j = 0; j < rows; j++) {
        const n = noise[j * cols + i];
        if (i > f - EDGE && n > (f - i) / EDGE) continue; // dithered leading edge
        const c = fl > 0 && n < fl ? 4 : Math.min(4, Math.max(0, Math.floor(t * 4.2 + (n - 0.5) * 1.2)));
        g.fillStyle = GREENS[c];
        g.fillRect(i * CELL, j * CELL, CELL, CELL);
      }
    }
    if (gone) { if (fl > 0) raf = requestAnimationFrame(draw); return; }
    // full and still held: the picture no longer changes, so the loop rests until drain() or done() starts it again
    if (k < 1) raf = requestAnimationFrame(draw);
    else if (to === 0) cv.remove();
  };
  raf = requestAnimationFrame(draw);
  return {
    // let go early: the pixels run back out to the left
    drain(ms) { cancelAnimationFrame(raf); from = p; to = 0; t0 = performance.now(); dur = Math.max(160, ms * p); ease = (t) => 1 - (1 - t) ** 3; raf = requestAnimationFrame(draw); },
    // pushed: the full bar flashes lime once, then fades as the button turns green
    done() {
      cancelAnimationFrame(raf); gone = true; from = to = p = 1; t0 = -1e9; flash = performance.now(); raf = requestAnimationFrame(draw);
      cv.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: 420, easing: 'ease-out', fill: 'forwards' }).finished.then(() => { cancelAnimationFrame(raf); cv.remove(); }, () => cv.remove());
    },
  };
}
