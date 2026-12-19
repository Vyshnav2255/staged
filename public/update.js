// Updates: a quiet card in the sidebar when a new release of staged is out. Click it and the update
// takes the whole window: a curtain closes for a short intermission while staged gets the release and
// restarts, then it opens on what changed, sorted into New, Improved and Fixes.
import { esc, modal, toast, reducedMotion } from './ui.js';
import { icon } from './icons.js';
import { mdView } from './md.js';
import { sfxTick, sfxCurtainShut, sfxCurtainOpen } from './sfx.js';

const KEY_DONE = 'staged-updated', KEY_LATER = 'staged-later', KEY_LAST = 'staged-whats-new';
const DAY = 24 * 60 * 60 * 1000;
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The "just updated" mark belongs to the tab that asked for the update, so it lives with the tab. Another
// open tab reloads too when staged restarts, and must not take the reveal (or show a second one).
// A staged from before this kept the mark in localStorage, so that is still read.
const mark = {
  get: () => { try { const s = sessionStorage.getItem(KEY_DONE); if (s) return JSON.parse(s); } catch {} return store.get(KEY_DONE); },
  set: (v) => {
    if (v == null) { try { sessionStorage.removeItem(KEY_DONE); } catch {} return store.set(KEY_DONE, null); }
    try { sessionStorage.setItem(KEY_DONE, JSON.stringify(v)); } catch { store.set(KEY_DONE, v); }
  },
};
// Ask the running staged which version it is and which start this is. Quick, and never left hanging.
const pulse = (ms = 4000) => fetch('/api/update?quick', { cache: 'no-store', signal: AbortSignal.timeout(ms) }).then((r) => r.json());
const MARK = (size) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" aria-hidden="true"><path d="M18 18H6C5.05719 18 4.58579 18 4.29289 17.7071C4 17.4142 4 16.9428 4 16C4 15.0572 4 14.5858 4.29289 14.2929C4.58579 14 5.05719 14 6 14H18C18.9428 14 19.4142 14 19.7071 14.2929C20 14.5858 20 15.0572 20 16C20 16.9428 20 17.4142 19.7071 17.7071C19.4142 18 18.9428 18 18 18Z" fill="var(--logo-box)" fill-opacity=".18" stroke="var(--logo-box)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 10H20" stroke="var(--logo-2)" stroke-width="1.75" stroke-linecap="round"/><path d="M4 6H20" stroke="var(--logo-1)" stroke-width="1.75" stroke-linecap="round"/></svg>`;
let info = null, card = null, chip = null, stage = null, replaying = null;

export function initUpdates(side) {
  card = document.createElement('div');
  card.className = 'upd';
  card.hidden = true;
  side.insertBefore(card, side.querySelector('.side-links'));
  card.addEventListener('click', (e) => {
    if (replaying) { const n = replaying; replaying = null; if (e.target.closest('[data-upd-later]')) return paint(); playReplay(n); return setTimeout(paint, 1300); } // ⌘K replay: nothing is installed
    if (e.target.closest('[data-upd-later]')) return later();
    if (info?.blocked) return openSheet();
    takeover(info?.latest);
  });
  chip = document.createElement('button');
  chip.type = 'button'; chip.className = 'upd-chip mono'; chip.hidden = true; chip.title = "What's new";
  chip.addEventListener('click', () => openNotes());
  side.querySelector('#settingsLink')?.after(chip);
  paintChip();
  arrive();
  check();
  setInterval(check, 60 * 60 * 1000);
  addEventListener('focus', () => { if (Date.now() - (check.at || 0) > 10 * 60 * 1000) check(); });
}

export async function check(now = false) {
  check.at = Date.now();
  try {
    info = await fetch('/api/update' + (now ? '?now' : ''), { cache: 'no-store' }).then((r) => r.json());
  } catch { return null; }
  paint();
  return info;
}

// For ⌘K and Settings: "Check for updates"
export async function checkNow() {
  toast('Looking for updates…', { type: 'info' });
  const i = await check(true);
  if (!i) return toast('Couldn’t check right now', { type: 'error' });
  if (i.latest) return openSheet();
  toast(i.offline ? 'Couldn’t reach the repo. Try again later.' : `You’re on the latest version (${i.current})`, { type: i.offline ? 'warning' : 'info' });
}

// ---------- release notes, sorted into New / Improved / Fixes ----------
// The release note's own headings decide ("### New", "### Better", "### Fixes"...). With no headings,
// the commits since your version are used instead.
const KINDS = [['new', 'New', 'var(--logo-1)'], ['better', 'Improved', 'var(--logo-2)'], ['fix', 'Fixes', 'var(--logo-box)']];
const kindOf = (h) => (/^(other|chore|internal|housekeeping|ci)\b/i.test(h) ? '' : /\bfix|bug/i.test(h) ? 'fix' : /\bnew\b|added|feature/i.test(h) ? 'new' : 'better');
const plain = (s) => String(s).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim();
function item(s) {
  const m = s.match(/^\*\*(.+?)\*\*\s*(.*)$/);
  return m ? { t: plain(m[1]), d: plain(m[2]) } : { t: plain(s), d: '' };
}
export function sections(l) {
  const by = { new: [], better: [], fix: [] }, intro = [];
  let cur = null;
  for (const raw of String(l?.note || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim(); let m;
    if (!line || /^#\s/.test(line)) continue;
    if ((m = line.match(/^#{2,6}\s+(.*)$/))) cur = kindOf(plain(m[1]));
    else if ((m = line.match(/^[-*+]\s+(.*)$/))) { if (cur !== '') by[cur || 'better'].push(item(m[1])); }
    else if (cur === null) intro.push(plain(line));
  }
  if (!by.new.length && !by.better.length && !by.fix.length) {
    const map = { feature: 'new', fix: 'fix', design: 'better', perf: 'better' };
    for (const g of l?.groups || []) if (map[g.key]) by[map[g.key]].push(...g.items.map((t) => ({ t, d: '' })));
    if (!by.new.length && !by.better.length && !by.fix.length) for (const g of l?.groups || []) by.better.push(...g.items.map((t) => ({ t, d: '' })));
  }
  const groups = KINDS.map(([key, label, color]) => ({ key, label, color, items: by[key] })).filter((g) => g.items.length);
  return { intro: intro.slice(0, 2).join(' '), groups, count: groups.reduce((s, g) => s + g.items.length, 0) };
}

// ---------- sidebar ----------
function paint() {
  if (replaying) return showCard(replaying.to, replaying.sec.count, 'click to update', 'Not now');
  const l = info?.latest;
  const snoozed = l && store.get(KEY_LATER)?.version === l.version && Date.now() < store.get(KEY_LATER).until;
  if (!l || snoozed) return hideCard();
  showCard(l.version, sections(l).count, info.blocked ? 'see how to update' : 'click to update', 'Remind me tomorrow');
}
function showCard(version, n, sub, x) {
  const html = `<span class="upd-dot" aria-hidden="true"></span>
    <span class="upd-text"><span><b>staged ${esc(version)}</b> is ready</span><span class="upd-sub mono">${n ? `${n} change${n > 1 ? 's' : ''} · ` : ''}${sub}</span></span>
    <button class="upd-x" data-upd-later title="${x}" aria-label="${x}">${icon('Cancel01', 13)}</button>`;
  if (card.__html !== html) card.innerHTML = card.__html = html; // every hourly or on-focus check lands here: leave the same card (and a pointer on its ×) alone
  clearTimeout(card.__hide);
  // shown and given its end state in one frame it would have no start to move from, so the start is read first
  if (card.hidden) { card.hidden = false; card.classList.remove('is-in'); void card.offsetWidth; }
  card.classList.add('is-in');
}

function later() {
  store.set(KEY_LATER, { version: info.latest.version, until: Date.now() + DAY });
  hideCard();
}
// The card always leaves the same way: a quick fade, then out of the layout.
function hideCard() {
  if (card.hidden) return;
  card.classList.remove('is-in');
  clearTimeout(card.__hide); card.__hide = setTimeout(() => (card.hidden = true), 200);
}

// The version you just moved to, in lime, for a day. Click it to read the notes again.
export const lastNotes = () => store.get(KEY_LAST);
function paintChip() {
  const last = lastNotes();
  chip.hidden = !(last && Date.now() - last.at < DAY);
  if (!chip.hidden) chip.textContent = `v${last.to}`;
}

// The sheet is for when staged can't update itself (it says why), and for "Check for updates".
function openSheet() {
  const l = info?.latest;
  if (!l) return;
  const when = l.date ? new Date(l.date).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
  const m = modal({
    title: "What's new",
    body: `<div class="upd-hero">
        <div class="upd-ver"><span class="mono muted">${esc(info.current)}</span>${icon('ArrowRight01', 14)}<b>${esc(l.version)}</b></div>
        ${when ? `<span class="mono muted">${esc(when)}</span>` : ''}
      </div>
      ${l.note ? `<div class="upd-note">${mdView(l.note)}</div>` : ''}
      ${l.note ? '' : l.groups.map((g) => `<section class="upd-group"><h4 class="mono">${esc(g.label)}</h4><ul>${g.items.slice(0, 12).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>`).join('')}
      ${!l.note && !l.groups.length ? '<p class="muted">Small fixes and polish.</p>' : ''}
      ${info.blocked ? `<div class="cm-alert upd-block">${icon('Alert02', 14)}<span>${esc(info.blocked)}</span></div>` : ''}`,
    actions: `<span class="upd-foot muted">${info.blocked ? '' : "Takes a few seconds. You'll stay right where you are."}</span>
      <button class="text-btn bordered" data-upd-close>Later</button>
      <button class="btn-primary" data-upd-go ${info.blocked ? 'disabled' : ''} autofocus>Update now</button>`,
  });
  m.el.querySelector('[data-upd-close]').addEventListener('click', () => { later(); m.close(); });
  m.el.querySelector('[data-upd-go]').addEventListener('click', () => { m.close(); setTimeout(() => takeover(l), 160); });
}

// ---------- the whole-window stage ----------
// staged gets a stage. A velvet curtain closes over your work for a short intermission while the
// release installs, and opens on the programme: what changed, in up to three acts.
const APRON = 64;  // the front lip of the stage, in px: the controls sit on it
const BUNCH = .12; // how much of its width a curtain keeps when it's drawn back
// Tied back, a curtain drapes: wide at the rail, swept in to the tie-back, a little fuller again at the hem.
// [width at the rail, at the tie, at the hem] as multiples of BUNCH, then how far down the tie sits.
const DRAPE = [2.5, .7, .96, .6];
const drape = (v) => (v < DRAPE[3] ? DRAPE[1] + (DRAPE[0] - DRAPE[1]) * Math.cos(Math.PI / 2 * v / DRAPE[3]) ** .8 : DRAPE[1] + (DRAPE[2] - DRAPE[1]) * (1 - (1 - (v - DRAPE[3]) / (1 - DRAPE[3])) ** 2));
const PELMET = 92; // the drop of the pelmet across the top, in px
// Velvet, from deep shadow to the lit ridge of a fold (the brand greens, darkest first).
const RAMP = [[4, 26, 17], [20, 114, 77], [31, 154, 106], [76, 187, 108]], STOPS = [0, .46, .78, 1];
function velvet(d, o, b) {
  b = b < 0 ? 0 : b > 1 ? 1 : b;
  const i = b < STOPS[1] ? 0 : b < STOPS[2] ? 1 : 2, t = (b - STOPS[i]) / (STOPS[i + 1] - STOPS[i]), a = RAMP[i], c = RAMP[i + 1];
  d[o] = a[0] + (c[0] - a[0]) * t; d[o + 1] = a[1] + (c[1] - a[1]) * t; d[o + 2] = a[2] + (c[2] - a[2]) * t; d[o + 3] = 255;
}
// The same ramp as a table of ready pixels, for the cloth: one write per pixel instead of four.
const VN = 16384, VEL = new Uint32Array(VN + 1);
{ const b = new Uint8ClampedArray(VEL.buffer); for (let i = 0; i <= VN; i++) velvet(b, i * 4, i / VN); }
// Sines for the folds, read from a table (a turn in 16384 steps, far finer than a pixel of cloth can show).
const SN = 16384, SK = SN / (2 * Math.PI), SIN = new Float32Array(SN + 1);
for (let i = 0; i <= SN; i++) SIN[i] = Math.sin(i / SK);
// How lit a point of cloth is: light from the front left, darker down in the creases, and the soft
// sheen velvet gets where a fold turns away from you.
// Tables for the powers in here: they run for every pixel of cloth, every frame, and Math.pow is slow.
const LUT = 1024, AO = new Float32Array(LUT + 2), SHEEN = new Float32Array(LUT + 2), ZPOW = new Float32Array(LUT + 2);
for (let i = 0; i <= LUT + 1; i++) { AO[i] = .34 + .66 * (i / LUT) ** .8; SHEEN[i] = (i / LUT) ** 1.3; ZPOW[i] = (i / LUT * 1.1) ** .72; }
function lit(slope, z) {
  const inv = 1 / Math.sqrt(slope * slope + 1), ao = AO[(z > 1 ? 1 : z < 0 ? 0 : z) * LUT | 0], face = (.26 * slope + .965) * inv;
  return (face > 0 ? face : 0) * .84 * ao + .3 * SHEEN[(1 - inv) * LUT | 0] * ao;
}

// The two curtains, drawn fold by fold on a canvas. Each is one drop of cloth: pinned in even pleats
// at the rail, looser toward the hem, gathering toward its side as it opens so the folds deepen and
// crowd together. The hem lags behind the rail and swings, and follows the folds along the floor.
function curtain(cv, pel, onMeet) {
  const g = cv.getContext('2d'), tex = document.createElement('canvas'), tx = tex.getContext('2d'), lay = document.createElement('canvas'), lx = lay.getContext('2d');
  const PIPE = 12.5, PHASE = [[.3, 1.7, 4.1], [2.2, .6, 5.3]];
  const BRAID = Array.from({ length: 17 }, (_, i) => { const t = .3 + .78 * i / 16; return `rgb(${Math.min(255, 196 * t) | 0} ${Math.min(255, 227 * t) | 0} ${Math.min(255, 90 * t) | 0})`; });
  const grainC = document.createElement('canvas'); grainC.width = grainC.height = 96;
  { const x = grainC.getContext('2d'), im = x.createImageData(96, 96); for (let i = 0; i < 96; i++) { const v = Math.random(); for (let j = 0; j < 96; j++) { const o = (j * 96 + i) * 4, n = v * .55 + Math.random() * .45; im.data[o] = im.data[o + 1] = im.data[o + 2] = n > .5 ? 255 : 0; im.data[o + 3] = Math.abs(n - .5) * 40; } } x.putImageData(im, 0, 0); }
  const grain = g.createPattern(grainC, 'repeat');
  let W = 0, H = 0, F = 0, dpr = 1, raf = 0, last = 0, alive = true, hemZ = new Float32Array(0), hemB = new Float32Array(0);
  let im = null, d32 = null, TW = 0, pelW = 0; // the cloth's pixels, kept between frames: a fresh buffer for each curtain, each frame, is megabytes of garbage a second
  const MAXR = 240, rowW = new Float32Array(MAXR); let ROWS = MAXR, skip = 0;
  let colN = 0, colW = -1, colSeen = -1, colU = new Float32Array(0), colL = colU, colD = colU, colK = colU, colA = colU, colB = colU, colC = colU, colC2 = colU, colE = colU, colE2 = colU; // per-column terms, shared by rows of the same width
  let top = 0, vt = 0, bot = 0, vb = 0, target = 0; // spread of the cloth: 0 off stage, BUNCH drawn back, 1 shut
  let px = -1e4, py = 0, handX = -1e4, handY = 0, rawV = 0, flow = 0, push = 0, vpush = 0, lastPoke = 0; // a hand brushing the cloth
  let tie = 0, vtie = 0, tied = 0, met = false;                  // how far the tie-backs have swept each curtain into a drape

  // The pelmet across the top: pleated, cut in scallops, with a lime braid and fringe.
  function pelmet() {
    const x = pel.getContext('2d'), n = pel.width = Math.round(W * dpr); pel.height = Math.round(PELMET * dpr);
    const swag = W / Math.max(3, Math.round(W / 190)), col = new Uint8ClampedArray(4);
    for (let i = 0; i < n; i++) {
      const px = i / dpr, sw = Math.abs(Math.sin(Math.PI * px / swag)) ** .7, edge = Math.round((42 + 26 * sw) * dpr);
      const a = px / 5.6, a2 = px / 2.5 + 1, z = (Math.sin(a) + .35 * Math.sin(a2) + 1.35) / 2.7;
      velvet(col, 0, lit(4.6 * (Math.cos(a) / 5.6 + .35 * Math.cos(a2) / 2.5), z) * (.5 + .5 * sw));
      x.fillStyle = `rgb(${col[0]} ${col[1]} ${col[2]})`; x.fillRect(i, 0, 1, edge);
      const t = .55 + .5 * z, strand = (px | 0) % 3;
      if (strand !== 2) { // fringe, a strand at a time
        const len = (8 + ((px * 7.3 | 0) % 3)) * dpr;
        x.fillStyle = `rgb(${196 * t | 0} ${227 * t | 0} ${90 * t | 0})`; x.fillRect(i, edge, 1, len * .6);
        x.fillStyle = `rgb(${156 * t | 0} ${203 * t | 0} ${63 * t | 0})`; x.fillRect(i, edge + len * .6, 1, len * .4);
      }
      x.fillStyle = `rgb(${Math.min(255, 196 * (t + .1)) | 0} ${Math.min(255, 227 * (t + .1)) | 0} ${90 * (t + .1) | 0})`; x.fillRect(i, edge - 4 * dpr, 1, 4 * dpr); // braid
      x.fillStyle = 'rgb(0 0 0 / .34)'; x.fillRect(i, edge - 5.5 * dpr, 1, 1.5 * dpr);
      x.fillStyle = 'rgb(0 0 0 / .22)'; x.fillRect(i, edge - 1 * dpr, 1, 1 * dpr);
    }
    x.globalCompositeOperation = 'source-atop';
    const sh = x.createLinearGradient(0, 0, 0, 44 * dpr); sh.addColorStop(0, 'rgb(0 0 0 / .72)'); sh.addColorStop(.3, 'rgb(0 0 0 / .4)'); sh.addColorStop(1, 'rgb(0 0 0 / 0)');
    x.fillStyle = sh; x.fillRect(0, 0, n, 44 * dpr);
    x.fillStyle = x.createPattern(grainC, 'repeat'); x.globalAlpha = .5; x.fillRect(0, 0, n, pel.height); x.globalAlpha = 1;
    x.fillStyle = '#0c0a09'; x.fillRect(0, 0, n, 5 * dpr); // the track it hangs from
    x.globalCompositeOperation = 'source-over';
  }
  function size() {
    dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = Math.max(120, innerHeight - APRON); F = W / 2 + 26;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const tw = Math.ceil((F + 4) * dpr); colW = -1;
    lay.width = tw; lay.height = cv.height;
    if (tw !== TW) { // a taller or shorter window keeps its tables; only a new width needs new ones
      tex.width = TW = tw; tex.height = MAXR; im = tx.createImageData(tw, MAXR); d32 = new Uint32Array(im.data.buffer);
      hemZ = new Float32Array(tw); hemB = new Float32Array(tw);
      colU = new Float32Array(tw); colL = new Float32Array(tw); colD = new Float32Array(tw); colK = new Float32Array(tw);
      colA = new Float32Array(tw); colB = new Float32Array(tw); colC = new Float32Array(tw); colC2 = new Float32Array(tw); colE = new Float32Array(tw); colE2 = new Float32Array(tw);
    }
    if (cv.width !== pelW) { pelW = cv.width; pelmet(); } // the pelmet only depends on the width
    kick();
  }
  // One curtain into `lay`, hanging from the left. The cloth is worked out at one sample per pixel
  // across and ROWS down, then stretched: velvet is soft, and the nap goes on afterwards at full size.
  function cloth(s, sT, sB, now) {
    // one sample per device pixel across, so the creases stay sharp on a retina screen
    const n = Math.min(Math.ceil(F) + 4, Math.ceil(Math.max(sT, sB) * F * (1 + (DRAPE[0] - 1) * tie)) + 5), nd = Math.min(tex.width, Math.ceil(n * dpr));
    const [p1, p2, p3] = PHASE[s], dir = s ? -1 : 1, air = target === 1 ? .3 * Math.sin(now / 2100 + s * 1.3) : 0;
    let hemN = 0, hemW = 1;
    for (let r = 0; r < ROWS; r++) {
      const v = (r + .5) / ROWS, sp = Math.max(0, sT + (sB - sT) * v ** 1.5) * (1 + (drape(v) - 1) * tie), w = rowW[r] = sp * F;
      if (w < 1) { d32.fill(0, r * TW, r * TW + nd); continue; }
      // gathered, the cloth stacks up toward the wing, so fewer of its folds are left facing you
      const gather = Math.min(1, Math.max(0, (1 - sp) / (1 - BUNCH))), seen = 1 - .5 * gather, A = (15 + 9 * gather) * Math.min(seen / Math.max(sp, .05), 5);
      const m2 = (.08 + .22 * v) * (1 - .7 * gather), m3 = .14 + .36 * v, norm = 1 + m2 + m3; // the loose folds grow down the drop
      const loose = (.35 + .65 * v) * (1 - .5 * gather), drift = air * v, end = Math.min(nd, Math.ceil((w + 3) * dpr)), hem = r === ROWS - 1;
      const dy = v * H - handY, touch = Math.abs(push) > .002 ? push * Math.exp(-dy * dy / 64800) : 0; // within reach of the hand, the cloth gives
      if (w !== colW || seen !== colSeen || s !== colN) { // the terms that depend only on where across the cloth
        colW = w; colSeen = seen; colN = s;
        // u runs evenly across the row, so each wave is stepped from the last column by a fixed turn
        // (sin(a + t) = sin a cos t + cos a sin t) instead of asking for ten sines and cosines per column.
        const u0 = F - F * seen, du = F * seen / (dpr * w);
        let s1 = Math.sin(u0 / 67 + p2), k1 = Math.cos(u0 / 67 + p2), s2 = Math.sin(u0 / 27 + p3), k2 = Math.cos(u0 / 27 + p3), s3 = Math.sin(u0 / 53 + p3), k3 = Math.cos(u0 / 53 + p3);
        let s4 = Math.sin(u0 / 33 + p3), k4 = Math.cos(u0 / 33 + p3), s5 = Math.sin(u0 / 9.1 + p1), k5 = Math.cos(u0 / 9.1 + p1), s6 = Math.sin(u0 / 5.3 + p3), k6 = Math.cos(u0 / 5.3 + p3);
        const x1 = Math.sin(du / 67), y1 = Math.cos(du / 67), x2 = Math.sin(du / 27), y2 = Math.cos(du / 27), x3 = Math.sin(du / 53), y3 = Math.cos(du / 53);
        const x4 = Math.sin(du / 33), y4 = Math.cos(du / 33), x5 = Math.sin(du / 9.1), y5 = Math.cos(du / 9.1), x6 = Math.sin(du / 5.3), y6 = Math.cos(du / 5.3);
        for (let c = 0; c < end; c++) {
          colU[c] = F - ((w - c / dpr) / w) * F * seen; colL[c] = .85 * s1 + .3 * s2; colD[c] = .85 * k1 / 67 + .3 * k2 / 27; colK[c] = s3;
          colA[c] = s4; colB[c] = k4; colC[c] = s5; colC2[c] = k5; colE[c] = s6; colE2[c] = k6;
          let t = s1 * y1 + k1 * x1; k1 = k1 * y1 - s1 * x1; s1 = t; t = s2 * y2 + k2 * x2; k2 = k2 * y2 - s2 * x2; s2 = t; t = s3 * y3 + k3 * x3; k3 = k3 * y3 - s3 * x3; s3 = t;
          t = s4 * y4 + k4 * x4; k4 = k4 * y4 - s4 * x4; s4 = t; t = s5 * y5 + k5 * x5; k5 = k5 * y5 - s5 * x5; s5 = t; t = s6 * y6 + k6 * x6; k6 = k6 * y6 - s6 * x6; s6 = t;
        }
      }
      const sd = Math.sin(drift), cd = Math.cos(drift), sv1 = Math.sin(v * 23), cv1 = Math.cos(v * 23), sv2 = Math.sin(-v * 17), cv2 = Math.cos(-v * 17); // per row; the column terms do the rest
      for (let c = 0; c < end; c++) {
        const i = c / dpr;
        // pleated evenly at the rail, each fold finding its own width further down
        const u = colU[c], a2 = u / 6.3 + p2 + .9 * v * colK[c], sa3 = colA[c] * cd + colB[c] * sd, ca3 = colB[c] * cd - colA[c] * sd;
        let give = 0; if (touch) { const dx = (s ? W - i : i) - handX; give = touch * Math.exp(-dx * dx / 26000); }
        const a1 = u / (2 * PIPE) + p1 + drift * .5 + loose * colL[c] + give * dir * 1.6, da1 = 1 / (2 * PIPE) + loose * colD[c];
        // organ-pipe folds: round toward you, pinched to a crease between
        // the fold's own sine sets where its crease falls, so that one is read between two entries
        const f1 = a1 * SK, j1 = Math.floor(f1), e1 = j1 & 16383, i1 = f1 + .5 | 0, i2 = a2 * SK + .5 | 0;
        const s1 = SIN[e1] + (SIN[e1 + 1] - SIN[e1]) * (f1 - j1), zr = Math.abs(s1) + .02, z1 = ZPOW[zr / 1.1 * LUT | 0], d1 = .72 * (z1 / zr) * SIN[(i1 + 4096) & 16383] * (s1 < 0 ? -1 : 1) * da1;
        const z = (z1 + m2 * (.5 + .5 * SIN[i2 & 16383]) + m3 * (.5 + .5 * sa3)) / norm;
        let b = lit(A * dir * (d1 + m2 * SIN[(i2 + 4096) & 16383] / 12.6 + m3 * ca3 / 66), z) * (1 - .3 * Math.abs(give)); // pressed in, it falls into shade
        if (zr < .11) { const k = 1 - ((zr - .02) / .09) ** 2; b *= 1 - .3 * k * k; } // a fine dark line deep in each crease
        b *= 1 + .07 * (colC[c] * cv1 + colC2[c] * sv1) * (colE[c] * cv2 + colE2[c] * sv2); // crushed pile, catching the light unevenly
        const e = w - i; if (e < 14) b *= e < 0 ? .36 : .36 + .046 * e; // the leading edge turns away from the light
        d32[r * TW + c] = VEL[(b < 0 ? 0 : b > 1 ? 1 : b) * VN + .5 | 0];
        if (hem) { hemZ[c] = z; hemB[c] = b > 1 ? 1 : b; }
      }
      if (end < nd) d32.fill(0, r * TW + end, r * TW + nd); // nothing left over from the last frame past the cloth's edge
      if (hem) { hemN = Math.min(Math.ceil(end / dpr), Math.ceil(w)); hemW = w; }
    }
    tx.putImageData(im, 0, 0, 0, 0, nd, ROWS);
    const h = lay.height;
    lx.setTransform(1, 0, 0, 1, 0, 0); lx.globalCompositeOperation = 'source-over'; lx.globalAlpha = 1; lx.clearRect(0, 0, lay.width, h);
    lx.drawImage(tex, 0, 0, nd, ROWS, 0, 0, nd, h);
    lx.globalCompositeOperation = 'destination-in'; lx.fillStyle = '#000'; // cut the leading edge clean, row to row
    lx.beginPath(); lx.moveTo(0, 0); lx.lineTo(rowW[0] * dpr, 0);
    for (let r = 0; r < ROWS; r++) lx.lineTo(rowW[r] * dpr, (r + .5) / ROWS * h);
    lx.lineTo(rowW[ROWS - 1] * dpr, h); lx.lineTo(0, h); lx.closePath(); lx.fill();
    if (hemN < 2) return;
    // the hem follows the folds (the creases sit further back, so a little higher) and lifts where the tie-back pulls it
    const hz = (i) => hemZ[Math.min(hemZ.length - 1, Math.round(i * dpr))], hy = (i) => h - (1 + 9 * (1 - hz(i)) + 26 * tie * (i / hemW) ** 2) * dpr;
    lx.globalCompositeOperation = 'destination-out'; lx.fillStyle = '#000';
    lx.beginPath(); lx.moveTo(0, h + 1);
    for (let i = 0; i < hemN; i += 2) lx.lineTo(i * dpr, hy(i));
    lx.lineTo(hemN * dpr, hy(hemN - 1)); lx.lineTo(hemN * dpr, h + 1); lx.closePath(); lx.fill();
    lx.globalCompositeOperation = 'source-atop'; // the braid sewn above it
    lx.fillStyle = 'rgb(0 0 0 / .32)';
    for (let i = 0; i < hemN; i += 2) lx.fillRect(i * dpr, hy(i) - 20.5 * dpr, 2 * dpr, 2 * dpr);
    for (let i = 0; i < hemN; i += 2) {
      const y = hy(i);
      lx.fillStyle = BRAID[(hemB[Math.min(hemB.length - 1, Math.round(i * dpr))] * 16) | 0];
      lx.fillRect(i * dpr, y - 26 * dpr, 2 * dpr, 5.5 * dpr); lx.fillRect(i * dpr, y - 16 * dpr, 2 * dpr, 1.5 * dpr);
    }
    if (tie < .05) return;
    // the tie-back: a lime cord round the gathered cloth, and its tassel
    const ty = DRAPE[3] * h, cw = Math.max(sT + (sB - sT) * DRAPE[3] ** 1.5, 0) * (1 + (drape(DRAPE[3]) - 1) * tie) * F * dpr;
    lx.globalAlpha = Math.min(1, tie * 1.15) ** 3; lx.lineCap = 'round';
    const cord = (dy, wd, col) => { lx.beginPath(); lx.moveTo(-4, ty - 13 * dpr + dy); lx.quadraticCurveTo(cw * .55, ty + 13 * dpr + dy, cw + 2 * dpr, ty - 2 * dpr + dy); lx.lineWidth = wd * dpr; lx.strokeStyle = col; lx.stroke(); };
    cord(5 * dpr, 9, 'rgb(0 0 0 / .42)'); cord(0, 6.5, '#7da62f'); cord(-.5 * dpr, 4.5, '#9ccb3f'); cord(-1.5 * dpr, 2, '#c4e35a');
    const kx = cw * .52, ky = ty + 6.5 * dpr;
    lx.fillStyle = 'rgb(0 0 0 / .35)'; lx.fillRect(kx - 3 * dpr, ky + 3 * dpr, 9.5 * dpr, 27 * dpr);
    lx.fillStyle = '#9ccb3f'; lx.beginPath(); lx.arc(kx, ky + 2 * dpr, 5 * dpr, 0, 7); lx.fill();
    lx.fillStyle = '#c4e35a'; lx.beginPath(); lx.arc(kx - .8 * dpr, ky + 1.2 * dpr, 3.2 * dpr, 0, 7); lx.fill();
    for (let k = 0; k < 5; k++) { lx.fillStyle = k % 2 ? '#9ccb3f' : '#c4e35a'; lx.fillRect(kx + (k * 2 - 5) * dpr, ky + 6 * dpr, 2 * dpr, (19 + (k * 7) % 4) * dpr); }
    lx.fillStyle = '#7da62f'; lx.fillRect(kx - 5 * dpr, ky + 8.5 * dpr, 10 * dpr, 1.5 * dpr);
    lx.globalAlpha = 1;
  }
  function paint(now) {
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, cv.width, cv.height);
    const sT = Math.max(0, top), sB = Math.max(0, bot), cw = cv.width, ch = cv.height;
    if (Math.max(sT, sB) * F < 1) return;
    // hanging straight and shut it needs few rows; swept into a drape the folds run on the slant, and it needs many
    const flat = met && target === 1 && Math.abs(top - bot) < .01 && tie < .01;
    ROWS = flat ? 32 : Math.max(48, Math.min(MAXR, Math.round(52000 / (Math.max(sT, sB) * F * (1 + (DRAPE[0] - 1) * tie)))));
    // each curtain throws a soft shadow: on the wall behind it, and on the other curtain where they lap
    if (!flat) { g.shadowColor = 'rgb(0 0 0 / .62)'; g.shadowBlur = 30 * dpr; g.shadowOffsetX = 12 * dpr; }
    cloth(0, sT, sB, now); g.drawImage(lay, 0, 0);
    if (flat) {
      const wm = rowW[ROWS >> 1] * dpr, sh = g.createLinearGradient(cw - wm - 30 * dpr, 0, cw - wm, 0); sh.addColorStop(0, 'rgb(0 0 0 / 0)'); sh.addColorStop(1, 'rgb(0 0 0 / .55)');
      g.globalCompositeOperation = 'source-atop'; g.fillStyle = sh; g.fillRect(cw - wm - 30 * dpr, 0, 30 * dpr, ch); g.globalCompositeOperation = 'source-over';
    }
    g.shadowOffsetX = -12 * dpr;
    cloth(1, sT, sB, now); g.setTransform(-1, 0, 0, 1, cw, 0); g.drawImage(lay, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetX = 0;
    g.globalCompositeOperation = 'source-atop'; // nap and shade on the cloth only, never the gap between
    g.fillStyle = grain; g.globalAlpha = .55; g.fillRect(0, 0, cw, ch); g.globalAlpha = 1;
    let sh = g.createLinearGradient(0, 0, 0, 240 * dpr); sh.addColorStop(0, 'rgb(0 0 0 / .82)'); sh.addColorStop(.36, 'rgb(0 0 0 / .46)'); sh.addColorStop(1, 'rgb(0 0 0 / 0)');
    g.fillStyle = sh; g.fillRect(0, 0, cw, 240 * dpr);
    sh = g.createLinearGradient(0, ch - 60 * dpr, 0, ch); sh.addColorStop(0, 'rgb(0 0 0 / 0)'); sh.addColorStop(1, 'rgb(0 0 0 / .3)');
    g.fillStyle = sh; g.fillRect(0, ch - 60 * dpr, cw, 60 * dpr);
  }
  function frame(now) {
    const dt = Math.max(0, Math.min(.3, (now - last) / 1000 || .016)), steps = Math.ceil(dt / .006); last = now;
    for (let i = 0; i < steps; i++) { // the rail eases to its mark; the hem is a looser spring chasing the rail
      const h = dt / steps;
      vt += (21 * (target - top) - 9.2 * vt) * h; top += vt * h;
      vb += (44 * (top - bot) - 5.6 * vb) * h; bot += vb * h;
      vtie += (16 * ((top > .5 ? 0 : tied) - tie) - 6.6 * vtie) * h; tie = Math.max(0, tie + vtie * h); // it travels first, then the tie-backs take it
      vpush += (26 * (Math.max(-1, Math.min(1, flow / 1500)) - push) - 7.5 * vpush) * h; push += vpush * h; // and settles softly after the hand has gone
    }
    rawV *= Math.exp(-dt * 7); flow += (rawV - flow) * Math.min(1, dt * 9); // the hand's speed, smoothed: pointer events are uneven
    handX += (px - handX) * Math.min(1, dt * 8); handY += (py - handY) * Math.min(1, dt * 8);
    paint(now);
    if (!met && target === 1 && top > .975 && bot > .975) { met = true; onMeet(); }
    const still = Math.abs(target - top) + Math.abs(vt) + Math.abs(top - bot) + Math.abs(vb) + Math.abs((top > .5 ? 0 : tied) - tie) + Math.abs(vtie) < .0012;
    raf = alive && !(still && target !== 1) ? requestAnimationFrame(frame) : 0; // shut, the air keeps moving it
  }
  function kick() {
    if (!alive || raf) return;
    if (reducedMotion()) return paint(0); // still cloth: one picture, no loop (a resize used to start the sway)
    last = performance.now(); raf = requestAnimationFrame(frame);
  }
  function go(to, now) {
    target = to; tied = to === BUNCH ? 1 : to === 1 ? 0 : tied;
    if (now || reducedMotion()) { top = bot = to; tie = tied; vt = vb = vtie = 0; if (to === 1 && !met) { met = true; onMeet(); } if (reducedMotion()) { cancelAnimationFrame(raf); raf = 0; return paint(0); } }
    kick();
  }
  addEventListener('resize', size); size();
  return {
    shut: (now) => go(1, now),
    open: (now) => go(BUNCH, now),
    off: () => go(-.02),
    // the pointer moving over the closed curtain: how fast, and which way
    poke(x, y) {
      if (target !== 1 || reducedMotion()) return;
      const t = performance.now(), dt = Math.max(8, t - lastPoke), vx = (x - px) / dt * 1000;
      if (lastPoke && t - lastPoke < 120) rawV += (vx - rawV) * .35;
      if (handX < -1e3) { handX = x; handY = y; }
      px = x; py = y; lastPoke = t;
    },
    stop() { alive = false; cancelAnimationFrame(raf); removeEventListener('resize', size); },
  };
}

function marquee(el) {
  const plate = el.querySelector('.upv-plate'), box = document.createElement('div');
  box.className = 'upv-marquee'; box.setAttribute('aria-hidden', 'true');
  plate.prepend(box); el.classList.add('is-marquee');
  let list = [], at = 0, failed = false;
  const lay = () => {
    if (!box.isConnected) return removeEventListener('resize', lay); // the stage has gone
    const w = box.offsetWidth - 18, h = box.offsetHeight - 18, gap = 22, nx = Math.max(2, Math.round(w / gap)), ny = Math.max(2, Math.round(h / gap)), pts = [];
    for (let i = 0; i < nx; i++) pts.push([i / nx * w, 0]);
    for (let i = 0; i < ny; i++) pts.push([w, i / ny * h]);
    for (let i = 0; i < nx; i++) pts.push([w - i / nx * w, h]);
    for (let i = 0; i < ny; i++) pts.push([0, h - i / ny * h]);
    box.innerHTML = pts.map(([x, y], k) => `<i style="left:${(x + 9).toFixed(1)}px;top:${(y + 9).toFixed(1)}px;--k:${k % 4}"></i>`).join('');
    list = [...box.children]; paint();
  };
  const paint = () => list.forEach((b, k) => { b.classList.toggle('on', !failed && k < Math.round(list.length * at / 3)); b.classList.toggle('off', failed); });
  requestAnimationFrame(lay); addEventListener('resize', lay);
  return { step(n, fail = false) { at = n || 0; failed = fail; paint(); } };
}

function openStage({ shut = false, instant = false, bare = false, held = null } = {}) {
  stage?.close(true);
  const el = document.createElement('div');
  el.className = 'upv' + (shut ? ' is-shut' : '') + (instant ? ' is-in is-instant' : '') + (bare ? ' is-bare' : '');
  el.tabIndex = -1;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Updating staged');
  el.innerHTML = `<div class="upv-back" aria-hidden="true"><div class="upv-boards"></div></div>
    <div class="upv-lip" aria-hidden="true"></div><canvas class="upv-cur" aria-hidden="true"></canvas>
    <div class="upv-foots" aria-hidden="true"></div><div class="upv-dim" aria-hidden="true"></div><div class="upv-spot" aria-hidden="true"></div>
    <canvas class="upv-pelmet" aria-hidden="true"></canvas>
    <div class="upv-plate" role="status"><b class="upv-word">Intermission</b><span class="upv-say"></span><span class="upv-bulbs" aria-hidden="true"><i></i><i></i><i></i></span></div>
    <div class="upv-apron"><span class="upv-safe">Your changes are untouched. Back in a few seconds.</span></div>`;
  document.body.appendChild(el);
  const cur = curtain(el.querySelector('.upv-cur'), el.querySelector('.upv-pelmet'), () => el.classList.add('is-met')); // met: nothing of the app shows any more
  if (shut) cur.shut(true);
  requestAnimationFrame(() => { el.classList.remove('is-instant'); el.classList.add('is-in'); });
  el.addEventListener('pointermove', (e) => cur.poke(e.clientX, e.clientY));
  const lean = followSpot(el, held?.querySelector('.upv-spot'));
  // Mockup: a marquee of bulbs round "Intermission" that chases while it works and lights up a third per step.
  const bulbs = document.documentElement.hasAttribute('data-upv-marquee') ? marquee(el) : null;
  // While the stage is up it owns the keyboard, so nothing underneath reacts.
  let onKey = null;
  // Browser shortcuts (reload, close tab) still work; the app's own ⌘K does not, so nothing opens over the curtain.
  const keys = (e) => {
    if (e.metaKey || e.ctrlKey) { if (e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); } return; }
    e.stopPropagation();
    // long notes scroll from the keyboard too
    const body = el.querySelector('.upv-body'), by = { ArrowDown: 60, ArrowUp: -60, PageDown: 400, PageUp: -400, ' ': 400 }[e.key];
    if (body && by && body.scrollHeight > body.clientHeight) { e.preventDefault(); return body.scrollBy({ top: by, behavior: reducedMotion() ? 'auto' : 'smooth' }); }
    onKey?.(e);
  };
  addEventListener('keydown', keys, true);
  const prev = document.activeElement;
  el.focus({ preventScroll: true });
  const api = {
    el,
    busy(on) { el.classList.toggle('is-busy', on); },
    // the curtains sweep in from the sides and meet
    shut() { void el.offsetWidth; el.classList.add('is-shut'); cur.shut(); lean?.(); sfxCurtainShut(); setTimeout(() => el.classList.add('is-met'), 1600); }, // in case frames were held back
    note(text) { const n = el.querySelector('.upv-safe'); if (n && n.textContent !== text) n.textContent = text; },
    say(text, n) { el.querySelector('.upv-say').textContent = text; if (n) { el.dataset.step = n; sfxTick(n - 1); } bulbs?.step(n); },
    fail(msg) {
      api.busy(false);
      el.querySelector('.upv-word').textContent = 'Couldn’t update';
      el.querySelector('.upv-say').textContent = msg;
      delete el.dataset.step; bulbs?.step(0, true);
      el.querySelector('.upv-apron').innerHTML = '<span class="upv-safe">Nothing was changed.</span><button class="upv-go" data-upv-close>Close <kbd aria-hidden="true">' + icon('ArrowMoveDownLeft', 13) + '</kbd></button>';
      el.querySelector('[data-upv-close]').focus();
      onKey = (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); api.close(); } };
    },
    // the curtains draw back on the programme
    reveal(done) {
      el.setAttribute('aria-label', `What changed in staged ${done.to}`);
      el.querySelector('.upv-lip').insertAdjacentHTML('beforebegin', programme(done));
      // the way out is a quiet key hint on the stage lip, not a button in a corner
      el.querySelector('.upv-apron').innerHTML = `<button class="upv-hint mono" data-upv-close><kbd aria-hidden="true">${icon('ArrowMoveDownLeft', 12)}</kbd>to continue</button>`;
      void el.offsetWidth;
      el.classList.remove('is-shut'); el.classList.add('is-open', 'is-met'); // the programme always has its wall behind it
      cur.open(); lean?.();
      sfxCurtainOpen();
      (el.querySelector('[data-upv-close]') || el).focus({ preventScroll: true });
      onKey = (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && !e.target.closest('a'))) { e.preventDefault(); api.close(); } };
    },
    close(now = false) {
      if (stage !== api) return;
      stage = null;
      removeEventListener('keydown', keys, true);
      paintChip();
      const gone = () => { cur.stop(); el.remove(); };
      if (now) gone(); else { el.classList.add('is-out'); cur.off(); setTimeout(gone, 620); }
      prev?.focus?.({ preventScroll: true });
    },
  };
  el.addEventListener('click', (e) => { if (e.target.closest('[data-upv-close]')) api.close(); });
  return (stage = api);
}

// While the curtain is shut, the spotlight leans toward the pointer, lagging a little like someone working the light.
function followSpot(el, from) {
  if (reducedMotion()) return;
  const spot = el.querySelector('.upv-spot');
  // after the reload it carries on from where it was (a staged from before this kept the lean in the margins)
  let ox = parseFloat(from?.style.getPropertyValue('--sx')) || parseFloat(from?.style.marginLeft) || 0, oy = parseFloat(from?.style.getPropertyValue('--sy')) || parseFloat(from?.style.marginTop) || 0;
  let mx = innerWidth / 2 + ox / .22, my = innerHeight * .44 + oy / .16, last = 0, raf = 0;
  // The lean rides on `translate`, so the light slides as a layer; margins would lay it out and repaint it every frame.
  const put = () => { spot.style.setProperty('--sx', ox.toFixed(1) + 'px'); spot.style.setProperty('--sy', oy.toFixed(1) + 'px'); };
  const tick = (now) => {
    raf = 0;
    if (!el.isConnected) return;
    const dt = Math.max(0, Math.min(.05, (now - last) / 1000)), on = el.classList.contains('is-shut') && !el.classList.contains('is-open'); last = now;
    const tx = on ? (mx - innerWidth / 2) * .22 : 0, ty = on ? (my - innerHeight * .44) * .16 : 0;
    ox += (tx - ox) * Math.min(1, dt * 2.4); oy += (ty - oy) * Math.min(1, dt * 2.4);
    if (Math.abs(tx - ox) + Math.abs(ty - oy) < .06) { ox = tx; oy = ty; put(); return; } // there: rest until the pointer or the curtain moves again
    put(); raf = requestAnimationFrame(tick);
  };
  const wake = () => { if (!raf && el.isConnected) { last = performance.now(); raf = requestAnimationFrame(tick); } };
  el.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; wake(); });
  put(); wake();
  return wake;
}

// One line per change: the lead of a note, or its first clause, without the full stop.
const short = (t) => { const c = t.indexOf(': '); if (c > 0 && c < 40 && t.slice(0, c).includes(' ')) t = t.slice(0, c); return t.split(/,\s+(?:and|so|but|which)\s|;\s|\s[—–]\s/)[0].replace(/[\s.,;:]+$/, ''); };
// The programme: now showing, then New, Improved and Fixes, one line each.
function programme(done) {
  const sec = done.sec || { intro: '', groups: [], count: 0 }, n = sec.count;
  const when = done.date ? new Date(done.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const sub = [n ? `${n} change${n > 1 ? 's' : ''}${done.from ? ` since ${esc(done.from)}` : ''}` : 'Small fixes and polish', esc(when)].filter(Boolean).join(' · ');
  return `<div class="upv-card"><div class="upv-body">
    <header class="upv-bill">${MARK(26)}<span class="upv-now mono">Now showing</span><h2>staged <span class="upv-ver">${esc(done.to)}</span></h2><p class="upv-sub">${sub}${done.url ? ` · <a href="${esc(done.url)}" target="_blank" rel="noopener">Release notes</a>` : ''}</p></header>
    <div class="upv-cols" style="--n:${sec.groups.length || 1}">${sec.groups.map((g) => `<section>
      <h4 class="mono"><i style="background:${g.color}"></i>${g.label}<span>${g.items.length}</span></h4>
      <ul>${g.items.map((x) => `<li>${esc(short(x.t))}</li>`).join('')}</ul>
    </section>`).join('')}</div>
  </div></div>`;
}

// The notes for the version you're on: kept from the last update, or read from its GitHub release.
const RELEASE_API = 'https://api.github.com/repos/Vyshnav2255/staged/releases/tags/v';
async function currentNotes(version) {
  const cur = version || info?.current || (await check())?.current || '';
  const last = lastNotes();
  if (last && (!cur || last.to === cur)) return last;
  let note = '', url = '', date = '';
  try {
    const j = await fetch(RELEASE_API + encodeURIComponent(cur), { headers: { accept: 'application/vnd.github+json' } }).then((r) => (r.ok ? r.json() : null));
    if (j) { note = [j.name && j.name !== j.tag_name ? j.name : '', j.body || ''].filter(Boolean).join('\n\n'); url = j.html_url || ''; date = j.published_at || ''; }
  } catch {}
  return { from: '', to: cur, sec: sections({ note }), date, url };
}
// Read them again: the lime version in the sidebar, Settings, or ⌘K.
export async function openNotes() {
  if (stage) return;
  const n = await currentNotes();
  if (stage) return;
  const s = openStage({ shut: true, bare: true });
  await sleep(420);
  if (stage === s) s.reveal(n);
}
// ⌘K "Replay the last update": the notice for the last feature release (1.3.1 replays 1.3.0) shows
// in the sidebar; click it for the same screen as a real update, with nothing actually installed.
export async function replayUpdate() {
  if (stage) return;
  const cur = info?.current || (await check())?.current || '';
  const feature = cur.replace(/^(\d+\.\d+)\.\d+.*$/, '$1.0');
  let n = await currentNotes(feature);
  if (!n.sec.count && feature !== cur) n = await currentNotes(cur);
  if (stage) return;
  replaying = n;
  paint();
  card.focus?.();
}
async function playReplay(n) {
  if (stage) return;
  const s = openStage();
  s.shut();
  s.say(`Getting ${n.to}`, 1); await sleep(2600);
  s.say('Restarting staged', 2); await sleep(2200);
  s.say(`Opening ${n.to}`, 3); await sleep(1500);
  if (stage === s) s.reveal(n);
}

// Click in the sidebar: get the release, restart, come back. Three real steps.
const SAFE = 'Your changes are untouched. Back in a few seconds.';
async function takeover(l) {
  if (!l || stage) return;
  const s = openStage(), from = info.current;
  s.busy(true);
  s.shut();
  s.say(`Getting ${l.version}`, 1);
  // Written before asking, because staged may restart (and this page reload) before the answer lands.
  const done = { from, to: l.version, sec: sections(l), date: l.date || new Date().toISOString(), url: l.url || '', at: Date.now() };
  mark.set(done);
  // A big download (npm on a slow line) can take a while: say so instead of sitting silent.
  const slow = setTimeout(() => { if (stage === s) s.note('Still getting it. This can take a minute on a slow connection.'); }, 9000);
  try {
    // The staged that is running now. The one that comes back after the restart has a different mark.
    const boot = await pulse().then((v) => v.boot, () => info.boot);
    // If the answer itself is lost (staged restarted before it could reply), that is not a failure yet:
    // whichever staged answers next says whether the update landed.
    let out = null, said = null;
    try {
      const [res] = await Promise.all([fetch('/api/update', { method: 'POST', headers: { 'x-changes': '1' } }), sleep(1900)]);
      out = await res.json();
      if (!res.ok) said = out.error || 'Update failed';
    } catch { out = { lost: true }; }
    clearTimeout(slow);
    if (said) throw new Error(said);
    const to = out.to || l.version;
    mark.set({ ...done, from: out.from || from, to, at: Date.now() });
    store.set(KEY_LATER, null);
    s.note(SAFE);
    s.say('Restarting staged', 2);
    await sleep(1300);
    // Wait for the new staged itself, not the old one on its way out: the old one already answers
    // with the new version number, and a reload while nothing is listening would show a browser error.
    const began = Date.now();
    for (;;) {
      try {
        const v = await pulse();
        if (v.current === to && (out.restarts === false || !v.boot || v.boot !== boot)) break;
        if (out.lost && v.current === to && Date.now() - began > 6000) break; // landed, and this staged is staying
        if (out.lost && v.current !== to && Date.now() - began > 8000) throw new Error(`staged is still on ${v.current}. Try again in a moment.`);
      } catch (e) { if (/still on/.test(e.message)) throw e; }
      if (stage !== s) return;
      // Never an error here: the update is already in place, so keep the curtain down and keep listening.
      if (Date.now() - began > 20000) { s.say('Still restarting', 2); s.note('The update is in place. If staged doesn’t come back, start it again and this page will carry on.'); }
      mark.set({ ...mark.get(), at: Date.now() });
      await sleep(600);
    }
    s.note(SAFE);
    s.say(`Opening ${to}`, 3);
    await sleep(900);
    mark.set({ ...mark.get(), at: Date.now() });
    hold(s.el);
    location.reload();
  } catch (e) {
    clearTimeout(slow);
    mark.set(null);
    s.fail(e.message);
  }
}

// The reload would blink: the canvas curtain is gone until the new page has loaded its code and drawn again.
// So a still picture of this exact screen goes with it. index.html puts it up before the first paint and
// arrive() takes it down once the real curtain is drawn underneath, which makes the reload invisible.
function hold(el) {
  try {
    const c = el.cloneNode(true);
    c.id = 'upv-hold'; c.className = 'upv is-in is-shut is-met is-instant is-held';
    for (const a of ['tabindex', 'role', 'aria-modal', 'aria-label']) c.removeAttribute(a);
    c.setAttribute('aria-hidden', 'true');
    const live = el.querySelectorAll('canvas'), still = c.querySelectorAll('canvas');
    live.forEach((cv, i) => {
      const img = document.createElement('img');
      img.className = cv.className; img.alt = ''; img.decoding = 'sync'; img.src = cv.toDataURL('image/webp', .9);
      still[i].replaceWith(img);
    });
    sessionStorage.setItem('staged-upd-hold', c.outerHTML);
  } catch { try { sessionStorage.removeItem('staged-upd-hold'); } catch {} }
}

// After the reload: the curtain is still down, then it opens on what changed. Once.
async function arrive() {
  const done = mark.get(), held = document.getElementById('upv-hold');
  const lift = () => document.documentElement.classList.remove('upd-on');
  if (!done || Date.now() - done.at > 10 * 60 * 1000) { mark.set(null); held?.remove(); return lift(); }
  const s = openStage({ shut: true, instant: true, held });
  // exactly as it was left: third step lit, same words, spotlight in the same place
  s.el.classList.add('is-arrived'); s.el.dataset.step = 3;
  s.say(`Opening ${done.to}`, 0);
  lift();
  if (held) { let n = 0; const drop = () => (++n < 4 ? requestAnimationFrame(drop) : held.remove()); requestAnimationFrame(drop); setTimeout(() => held.remove(), 1200); }
  // An update started by an older staged left no sorted notes: sort its commit groups, or read the release note.
  const notes = async () => {
    if (done.sec?.count) return done.sec;
    const own = sections({ groups: done.groups || [] });
    if (own.count) return own;
    const n = await Promise.race([currentNotes(done.to), sleep(2500)]);
    if (n?.sec?.count) { done.url ||= n.url; done.date ||= n.date; return n.sec; }
    return own;
  };
  const [cur, sec] = await Promise.all([pulse(3000).then((v) => v.current, () => ''), notes(), sleep(900)]);
  mark.set(null);
  if (cur && cur !== done.to) return s.close(); // the page reloaded for another reason and the update never landed
  const fin = { ...done, sec, date: done.date || new Date(done.at).toISOString() };
  store.set(KEY_LAST, { ...fin, at: Date.now() });
  s.reveal(fin);
}
