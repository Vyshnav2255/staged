// The week as a picture to share, 1080 square: one bar of small pixels from edge to edge, split
// between the projects, each in its own shade, most lines added first. A full bar is the best week so
// far; a quieter one stops short of it. Underneath, the week's totals and each project's lines. The
// same week on screen is week-card.js.
import { MARK } from './receipt.js';

const W = 1080, M = 64, R = W - M, INK = '#fafaf9', MUTED = '#a8a29e';
export const BG = '#0c0a09', UNLIT = '#1c1917';
// A deep green for the biggest project, then the logo's three greens, then white for the last.
const RAMP = ['#1c6548', '#1f9a6a', '#4cbb6c', '#c4e35a', '#fafaf9'];
// The pixels: 68 whole columns across, a row every 16, the bar's top edge at 144.
export const COLS = 68;
const ROW = 16, PX = 13.5, TOP = 144;

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
const css = (c) => `rgb(${c.join(',')})`;

// One shade a project, spread evenly along the ramp.
export function shades(n) {
  return Array.from({ length: n }, (_, i) => {
    const p = n < 2 ? 0 : i / (n - 1) * (RAMP.length - 1), j = Math.min(RAMP.length - 2, Math.floor(p));
    return mix(rgb(RAMP[j]), rgb(RAMP[j + 1]), p - j);
  });
}
// The column each project ends on. The lit part is this week's commits against the best week's. It is
// shared out by lines added, so the widths fall in the same order as the list, but by their square
// root: one huge project would otherwise squeeze every other into a sliver. Each gets a column at least.
export function barEnds(lines, n, best, cols = COLS) {
  const L = lines.length;
  if (!L) return [];
  const lit = Math.max(L, Math.round(cols * Math.min(1, n / (best || n)))), free = lit - L;
  let w = lines.map((v) => Math.sqrt(Math.max(0, v)));
  w = w.map((_, i) => Math.min(...w.slice(0, i + 1))); // the folded tail can add up to more than the row above it
  const all = w.reduce((s, v) => s + v, 0), part = w.map((v) => (all ? free * v / all : free / L));
  const wide = part.map((v) => 1 + Math.floor(v + 1e-9));
  // what rounding down left over goes to the first projects that lost the most, keeping the order
  for (let left = lit - wide.reduce((s, v) => s + v, 0); left > 0; left--) {
    let to = 0;
    for (let k = 1; k < L; k++) if (wide[k] < wide[k - 1] && part[k] - wide[k] > part[to] - wide[to]) to = k;
    wide[to]++;
  }
  let seen = 0;
  return wide.map((v) => (seen += v));
}
// Every pixel of a week's bar, `down` rows of them: the colour each one ends up, and the shades of each project.
export function weekPixels(share, best, down) {
  let seed = 11; const rnd = () => ((seed = seed * 16807 % 2147483647) / 2147483647);
  const { n, rows } = share, L = rows.length;
  const ends = barEnds(rows.map((r) => r.lines), n, Math.max(best || 0, n)), lit = ends.at(-1) || 0, wide = (k) => ends[k] - (k ? ends[k - 1] : 0);
  // Where two projects meet, the border steps a pixel in or out from row to row, as often in as out.
  const steps = ends.map((_, k) => {
    const a = Array.from({ length: down }, (_, j) => [0, 0, 1, -1][j % 4]);
    for (let q = down - 1; q > 0; q--) { const r = Math.floor(rnd() * (q + 1)); [a[q], a[r]] = [a[r], a[q]]; }
    const room = wide(k) > 2 && (k === L - 1 ? lit < COLS - 1 : wide(k + 1) > 2);
    return room ? a : a.map(() => 0);
  });
  // Within a project the pixels vary a little, each a step toward the background; the darkest never touch.
  const bg = rgb(BG), pal = shades(L).map((c) => [0, 0, 0.07, 0.14, 0.22].map((t) => css(mix(c, bg, t)))), tones = [], at = [];
  for (let j = 0; j < down; j++) {
    tones[j] = []; at[j] = [];
    for (let i = 0; i < COLS; i++) {
      let t = Math.floor(rnd() * 5);
      if (t === 4 && (tones[j][i - 1] === 4 || tones[j - 1]?.[i] === 4)) t = 1;
      tones[j][i] = t;
      const k = ends.findIndex((e, q) => i < e + steps[q][j]);
      at[j][i] = k < 0 ? UNLIT : pal[k][t];
    }
  }
  return { at, pal };
}
// A project's shade in the list: a little patch of its pixels, three by three, column by column.
export const PATCH = [0, 4, 0, 2, 0, 3, 1, 2, 0];

// The logo is drawn as an SVG with Akt inside it: canvas text can't turn on the app's font features,
// and without them "staged" gets the wrong g.
let akt;
const aktUrl = () => (akt ??= fetch('fonts/Akt-Variable.woff2').then((r) => { if (!r.ok) throw new Error('no font'); return r.blob(); }).then((b) => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(b); })).catch((e) => { akt = null; throw e; }));
export const word = (x, y, size, ink) => `<text x="${x}" y="${y}" font-size="${size}" letter-spacing="${-0.035 * size}" fill="${ink}">staged</text>`;
export async function logoImage(w, h, body) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w * 2}" height="${h * 2}" viewBox="0 0 ${w} ${h}"><style>@font-face{font-family:A;src:url(${await aktUrl()});font-weight:100 900}text{font-family:A;font-weight:600;font-feature-settings:"ss02","cv02","cv03","calt","kern"}</style>${body}</svg>`);
  await img.decode();
  await new Promise((ok) => setTimeout(ok, 400)); // some browsers say it's ready before the font inside is
  return img;
}

// s: a statement spec (receipt.js), drawn from its `share` figures. best: the commits of the best week so far.
export async function statementImage(s, best) {
  const { n, rows, add, del, dates, note } = s.share, L = rows.length;
  try { await Promise.all([400, 500].map((w) => document.fonts.load(`${w} 25px "Geist Mono"`))); } catch {}
  const canvas = document.createElement('canvas'), scale = 2;
  canvas.width = canvas.height = W * scale;
  const c = canvas.getContext('2d');
  c.scale(scale, scale); c.fillStyle = BG; c.fillRect(0, 0, W, W);
  const font = (w, size) => `${w} ${size}px "Geist Mono", ui-monospace, monospace`;
  const text = (t, x, y, w, f, align = 'left') => { c.font = font(w, 25); c.textAlign = align; c.fillStyle = f; c.fillText(t, x, y); };

  // The lockup at the sidebar's proportions (.brand in style.css), and the dates across from it.
  const K = 42 / 18, BASE = 83, side = 22 * K;
  const mark = MARK.replace('<svg ', `<svg x="${M - 2.9 * K}" y="${BASE - side + 5.65 * K}" `).replace('width="22" height="22"', `width="${side}" height="${side}"`);
  c.drawImage(await logoImage(W, TOP, mark + word(M + 20.7 * K, BASE, 42, INK)), 0, 0, W, TOP);
  text(dates, R, BASE, 400, MUTED, 'right');

  // The list stands on the bottom margin and the bar takes the height that's left.
  const lh = L > 6 ? 250 / (L - 1) : 50, y0 = R - lh * (Math.max(1, L) - 1), y1 = y0 - 68, down = Math.floor((y1 - 80 - TOP + 2.5) / ROW);
  // Whole device pixels edge to edge: 57 columns of 27 and 11 of 26, with gaps of 5.
  const xs = [], ws = [];
  for (let i = 0, x = 0; i < COLS; i++) { const w = 26 + Math.floor((i + 1) * 57 / COLS) - Math.floor(i * 57 / COLS); xs.push(x / 2); ws.push(w / 2); x += w + 5; }
  const { at, pal } = weekPixels(s.share, best, down);
  at.forEach((line, j) => line.forEach((f, i) => { c.fillStyle = f; c.fillRect(xs[i], TOP + j * ROW, ws[i], PX); }));

  // The two totals, one on each margin.
  const big = (t, x, f, right) => {
    c.font = font(500, 48); c.letterSpacing = '-2.2px'; c.textAlign = 'left'; c.fillStyle = f;
    const w = c.measureText(t).width + 2.2;
    c.fillText(t, right ? x - w : x, y1); c.letterSpacing = '0px';
    return w;
  };
  big(`${n.toLocaleString('en')} ${n === 1 ? 'commit' : 'commits'}`, M - 3, INK);
  if (!L) text(note, M, y0, 400, MUTED);
  else { const w = big(del, R + 2, MUTED, true); big(add, R - 18 - w, INK, true); }

  rows.forEach((r, i) => {
    const y = y0 + i * lh;
    // the project's shade, as a little patch of its pixels
    for (let p = 0; p < 9; p++) { c.fillStyle = pal[i][PATCH[p]]; c.fillRect(M + Math.floor(p / 3) * 8, y - 20 + p % 3 * 8, 6.5, 6.5); }
    c.font = font(400, 25);
    let name = r.name;
    while (name.length > 1 && c.measureText(name).width > 584) name = name.replace(/.…?$/u, '…');
    text(name, M + 42, y, 400, INK);
    text(r.add, 858, y, 400, INK, 'right'); text(r.del, R, y, 400, MUTED, 'right');
  });
  return new Promise((ok) => canvas.toBlob(ok, 'image/png'));
}
