// Pixel charge for the hold-to-push button: instead of a solid bar, the charge fills in as small
// square pixels in the brand greens. Its leading edge is a dithered scatter that shimmers as it moves.
// Canvas only, so it never moves layout. Under reduced motion the plain bar is used instead.
const PITCH = 4, DOT = 3;           // 3px pixels on a 4px grid, so the dark gaps show the grain
const EDGE = 26;                    // width of the scattered front, in px
const GREENS = ['#1f9a6a', '#4cbb6c', '#c4e35a']; // deep, mid, lime
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeIn = (t) => t * t * (1.6 - 0.6 * t); // speeds up toward the end, like the old bar

export function pixelCharge(btn, holdMs = 1200) {
  if (calm()) return null;
  btn.querySelector('.px-charge')?.remove();
  const cv = document.createElement('canvas');
  cv.className = 'px-charge'; cv.setAttribute('aria-hidden', 'true');
  btn.insertBefore(cv, btn.querySelector('.ic, .cmp-lbl') || null);
  const r = btn.getBoundingClientRect();
  const dpr = devicePixelRatio || 1, W = Math.round(r.width), H = Math.round(r.height);
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const cols = Math.ceil(W / PITCH), rows = Math.ceil(H / PITCH);
  const noise = new Float32Array(cols * rows).map(() => Math.random());
  // each pixel's shade: deep on the left to mid green on the right, with a little grain
  const shade = (i, n) => (n > 0.93 ? GREENS[2] : i / cols + (n - 0.5) * 0.5 > 0.45 ? GREENS[1] : GREENS[0]);

  let p = 0, from = 0, to = 1, t0 = performance.now(), dur = holdMs, ease = easeIn, raf = 0, alpha = 1, gone = false;
  const draw = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    p = from + (to - from) * ease(k);
    const edge = p * (W + EDGE);
    g.clearRect(0, 0, W, H);
    g.globalAlpha = alpha;
    const tw = Math.floor(now / 70); // the front's scatter re-rolls a few times a second
    for (let i = 0; i < cols; i++) {
      const x = i * PITCH + PITCH / 2;
      const d = edge - x; // > 0: behind the front
      if (d <= 0) break;
      for (let j = 0; j < rows; j++) {
        const n = noise[j * cols + i];
        if (d < EDGE) {
          const m = (n * 7.3 + tw * 0.618 + j * 0.37) % 1; // shimmer at the front only
          if (m > d / EDGE) continue;
          g.fillStyle = m > 0.85 * (d / EDGE) ? GREENS[2] : shade(i, n);
        } else g.fillStyle = shade(i, n);
        g.fillRect(i * PITCH + 0.5, j * PITCH + 0.5, DOT, DOT);
      }
    }
    if (gone) return;
    if (k < 1 || to === 1) raf = requestAnimationFrame(draw);
    else if (to === 0) cv.remove();
  };
  raf = requestAnimationFrame(draw);
  return {
    // let go early: the pixels run back out to the left
    drain(ms) { cancelAnimationFrame(raf); from = p; to = 0; t0 = performance.now(); dur = Math.max(160, ms * p); ease = (t) => 1 - (1 - t) ** 3; raf = requestAnimationFrame(draw); },
    // pushed: the full bar fades as the button turns green
    done() {
      cancelAnimationFrame(raf); gone = true; from = to = p = 1; draw(performance.now());
      cv.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out', fill: 'forwards' }).finished.then(() => cv.remove(), () => cv.remove());
    },
  };
}
