// The weekly statement on screen: a black card with the week as a bar of small pixels, then its figures.
// The picture to share is drawn in statement-image.js.
import { esc } from './ui.js';
import { COLS, BG, UNLIT, PATCH, weekPixels } from './statement-image.js';

const ROWS = 29;

export const cardHtml = () => `<div class="wk"><div class="wk-head"><span class="wk-dates"></span></div><canvas aria-hidden="true"></canvas><div class="wk-words" aria-live="polite"></div></div>`;

const patch = (pal) => `<svg width="10" height="10" viewBox="0 0 22.5 22.5" aria-hidden="true">${PATCH.map((t, p) => `<rect x="${Math.floor(p / 3) * 8}" y="${p % 3 * 8}" width="6.5" height="6.5" fill="${pal[t]}"/>`).join('')}</svg>`;
function words({ n, add, del, rows, note }, pal) {
  const total = `<p class="wk-total"><span>${n.toLocaleString('en')} ${n === 1 ? 'commit' : 'commits'}</span>${rows.length ? `<span>${add}<span class="wk-m">${del}</span></span>` : ''}</p>`;
  return total + (rows.length ? rows.map((r, i) => `<div class="wk-row">${patch(pal[i])}<b title="${esc(r.name)}">${esc(r.name)}</b><span>${r.add}</span><span class="wk-m">${r.del}</span></div>`).join('') : `<div class="wk-m">${esc(note)}</div>`);
}

// el: the card. week: { spec, best }, or nothing while it's being read: the pixels are there, unlit.
export function drawCard(el, week) {
  const cv = el.querySelector('canvas'), c = cv.getContext('2d'), px = week && weekPixels(week.spec.share, week.best, ROWS);
  // whole device pixels, so every square is crisp
  const w = cv.width = Math.round((cv.clientWidth || 336) * (globalThis.devicePixelRatio || 1)), pitch = w / COLS, gap = Math.max(1, Math.round(pitch * 0.16));
  cv.height = Math.round(ROWS * pitch) - gap;
  const at = (k) => Math.round(k * pitch);
  c.fillStyle = BG; c.fillRect(0, 0, cv.width, cv.height);
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) { c.fillStyle = px ? px.at[j][i] : UNLIT; c.fillRect(at(i), at(j), at(i + 1) - at(i) - gap, at(j + 1) - at(j) - gap); }
  el.querySelector('.wk-dates').textContent = week ? week.spec.share.dates : '';
  el.querySelector('.wk-words').innerHTML = week ? words(week.spec.share, px.pal) : '';
}
