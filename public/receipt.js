// Push receipts and weekly statements. A receipt is described once as a "spec" (the lines of a
// thermal printout), which is turned into the paper in the side panel (specHtml) and into the share
// image (receipt-image.js), so the two always match. A statement's spec is just its figures.
import qrcode from './vendor/qrcode.js';
import { esc } from './ui.js';

export const MARK = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true"><path d="M18 18H6C5.05719 18 4.58579 18 4.29289 17.7071C4 17.4142 4 16.9428 4 16C4 15.0572 4 14.5858 4.29289 14.2929C4.58579 14 5.05719 14 6 14H18C18.9428 14 19.4142 14 19.7071 14.2929C20 14.5858 20 15.0572 20 16C20 16.9428 20 17.4142 19.7071 17.7071C19.4142 18 18.9428 18 18 18Z" fill="#1f9a6a" fill-opacity=".18" stroke="#1f9a6a" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 10H20" stroke="#4cbb6c" stroke-width="1.75" stroke-linecap="round"/><path d="M4 6H20" stroke="#c4e35a" stroke-width="1.75" stroke-linecap="round"/></svg>`;

const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const time = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : /(s|sh|ch|x)$/.test(w) ? 'es' : 's'}`;
const no4 = (n) => String(n || 1).padStart(4, '0');

// ---------- the log of pushes, for weekly statements ----------
const LOG = 'staged-receipts';
export function logPush(R) {
  try {
    const list = JSON.parse(localStorage.getItem(LOG) || '[]');
    list.push({ at: R.at, repo: R.name, n: R.items.length, files: sum(R.items, 'files'), add: sum(R.items, 'add'), del: sum(R.items, 'del'), no: R.no });
    localStorage.setItem(LOG, JSON.stringify(list.slice(-1000)));
  } catch {}
}
function pushLog() { try { return JSON.parse(localStorage.getItem(LOG) || '[]'); } catch { return []; } }
const sum = (xs, k) => xs.reduce((s, x) => s + (x[k] || 0), 0);

// ISO week: Monday to Sunday.
export function weekOf(t = Date.now()) {
  const d = new Date(t); d.setHours(0, 0, 0, 0);
  const start = new Date(d); start.setDate(d.getDate() - ((d.getDay() + 6) % 7)); start.setHours(0, 0, 0, 0); // again: where clocks change at midnight, d can be 01:00
  const end = new Date(start); end.setDate(start.getDate() + 7); end.setHours(0, 0, 0, 0);
  const th = new Date(start); th.setDate(start.getDate() + 3);
  const jan4 = new Date(th.getFullYear(), 0, 4);
  const week = 1 + Math.round(((th - jan4) / 864e5 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  return { start: +start, end: +end, week };
}

// ---------- specs ----------
// The link a receipt's QR code opens: every change in this push, on the remote's website.
export function compareUrl(remote, provider, base, head) {
  if (!remote || !head) return '';
  if (base && provider === 'github') return `${remote}/compare/${base.slice(0, 12)}...${head.slice(0, 12)}`;
  if (base && provider === 'gitlab') return `${remote}/-/compare/${base.slice(0, 12)}...${head.slice(0, 12)}`;
  return `${remote}${provider === 'gitlab' ? '/-/commit/' : provider === 'bitbucket' ? '/commits/' : '/commit/'}${head}`;
}

// The paper is a thermal printout from a shop counter: a grid of COLS fixed-width characters in
// one ink, on a roll with the staged lockup pre-printed at the top. A spec is the list of lines
// under that lockup, each one of:
//   { k: 't', s, b }   a line of text, up to COLS characters (b: bold)
//   { k: 'total', s }  the total: double height, white on a bar of ink
//   { k: 'side' }      the QR code for spec.qr with spec.scan beside it; blank paper when there is
//                      no link. Either way this is where the rubber stamp (spec.stamp) lands.
//   { k: 'bars' }      the barcode strip, from spec.seed
//   { k: 'gap' }       half a line of blank paper
export const COLS = 42;
const MINUS = '−';
const cut = (s, w) => (s.length <= w ? s : w < 2 ? s.slice(0, w) : s.slice(0, w - 1).trimEnd() + '…');
const ctr = (s, w = COLS) => { s = cut(s, w); return ' '.repeat(Math.floor((w - s.length) / 2)) + s; };
const lr = (l, r, w = COLS) => { r = cut(r, w); l = cut(l, Math.max(0, w - r.length - 1)); return l + ' '.repeat(Math.max(0, w - l.length - r.length)) + r; };
// Label on the left, value on the right, a row of dots leading the eye across.
function dots(l, r, w = COLS) {
  l = cut(l, w - 8); r = cut(r, Math.max(1, w - l.length - 4));
  return `${l} ${'.'.repeat(Math.max(2, w - l.length - r.length - 2))} ${r}`;
}
// A thermal head has no emoji: item names print as plain text.
const plain = (s) => String(s || '').replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}️‍⃣]/gu, '').replace(/^(\s*:[a-z0-9_+-]+:)+/i, '').replace(/\s+/g, ' ').trim();
function wrap(s, w) {
  const out = []; let cur = '';
  for (let word of s.split(' ')) {
    while (word.length > w) { if (cur) { out.push(cur); cur = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
    if (!cur) cur = word; else if (cur.length + 1 + word.length <= w) cur += ' ' + word; else { out.push(cur); cur = word; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
const T = (s, b) => ({ k: 't', s, b: !!b });
const GAP = { k: 'gap' };
const RULE = T('-'.repeat(COLS));
const p2 = (n) => String(n).padStart(2, '0');
const lines = (add, del) => `+${add} ${MINUS}${del}`;
// One item: its number and name in bold, wrapped inside the grid with the rest of the name indented
// under it, then the small print with dots across to the lines.
const item = (i, name, small, right) => [...wrap(plain(name) || '(no message)', COLS - 4).map((t, k) => T((k ? '    ' : p2(i + 1) + '  ') + t, true)), T(dots('    ' + small, right))];
const foot = (note, trace) => [RULE, T(ctr(note)), GAP, { k: 'bars' }, T(ctr(trace))];

export function receiptSpec(R) {
  const at = new Date(R.at), items = R.items.slice().reverse();
  const add = sum(R.items, 'add'), del = sum(R.items, 'del');
  const to = `${R.branch} → ${R.upstream}`, sha = (R.items[0]?.sha || '').slice(0, 7).toUpperCase();
  const rows = [
    T(ctr(R.practice ? 'PRACTICE RECEIPT' : 'PUSH RECEIPT'), true),
    GAP,
    T(dots('Receipt No.', no4(R.no))),
    T(dots('Date', day(R.at))),
    T(dots('Time', time(R.at))),
    T(dots('Repo', R.name)),
    ...(to.length <= COLS - 11 ? [T(dots('Branch', to))] : [T(dots('Branch', R.branch)), T(dots('To', R.upstream))]),
    RULE,
    T(lr('NO. ITEM', 'LINES')),
    RULE,
    ...items.flatMap((c, i) => item(i, c.subject, `${c.sha.slice(0, 7)} · ${plural(c.files || 0, 'file')}`, lines(c.add || 0, c.del || 0))),
    RULE,
    T(dots('Commits', String(R.items.length))),
    T(dots('Files', String(sum(R.items, 'files')))),
    T(dots('Lines added', `+${add}`)),
    T(dots('Lines removed', `${MINUS}${del}`)),
    GAP,
    { k: 'total', s: lr(' TOTAL LINES', lines(add, del) + ' ') },
    GAP,
    { k: 'side' },
    ...foot(R.practice ? 'Practice run. Nothing was pushed.' : 'Thanks for shipping.', `${no4(R.no)} ${p2(at.getDate())}${p2(at.getMonth() + 1)} ${at.getFullYear()} ${p2(at.getHours())}${p2(at.getMinutes())} ${sha.slice(0, 4)} ${sha.slice(4)}`.trim()),
  ];
  return {
    kind: 'receipt', lines: rows,
    stamp: ['Shipped', at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })],
    qr: R.link || (R.practice ? 'staged · practice receipt' : ''),
    scan: R.link ? ['Scan to see', 'what changed'] : R.practice ? ['Your real receipts', 'link to the changes'] : [],
    seed: `${no4(R.no)}${R.at}${R.items[0]?.sha || '0'}`,
    file: `staged-receipt-${R.name}-${at.toISOString().slice(0, 10)}`,
  };
}

// ---------- the weekly statement ----------
// Not paper: a card of pixels (week-card.js) and the picture to share (statement-image.js), both drawn from `share`.
const short = (n) => n < 1000 ? String(n)
  : n < 999500 ? (n < 99950 ? Math.round(n / 100) / 10 : Math.round(n / 1000)) + 'k'
  : (n < 9.95e6 ? Math.round(n / 1e5) / 10 : Math.round(n / 1e6)) + 'M';
const MAX_ROWS = 8;
// "14–20 Dec", "30 Nov – 6 Dec": the year goes without saying.
function dates(wk) {
  const s = new Date(wk.start), e = new Date(wk.end - 1), f = (d, month) => d.toLocaleDateString('en-GB', { day: 'numeric', ...(month && { month: 'short' }) });
  return s.getMonth() === e.getMonth() ? `${f(s)}–${f(e, true)}` : `${f(s, true)} – ${f(e, true)}`;
}
// The most commits pushed in one week, up to and including the week of `at`.
export function bestWeek(fromGit, at = Date.now()) {
  const { end } = weekOf(at), by = new Map();
  for (const p of fromGit || pushLog()) if (p.at < end) { const k = weekOf(p.at).start; by.set(k, (by.get(k) || 0) + p.n); }
  return Math.max(0, ...by.values());
}

// pushes: from the server (git's reflog of every remote branch); falls back to staged's own log.
// `at` is any moment in the week to show; `now` decides whether that week is still running.
export function statementSpec(fromGit, at = Date.now(), now = Date.now()) {
  const wk = weekOf(at), live = wk.start === weekOf(now).start;
  const all = (fromGit || pushLog()).filter((p) => p.at >= wk.start && p.at < wk.end);
  // One line per project: every push to it this week, added up, most lines added first.
  // A push of 0 commits (a branch move) has nothing to count: its commits are already on the remote.
  const byRepo = new Map();
  for (const p of all) {
    if (!(p.n > 0)) continue;
    const r = byRepo.get(p.repo) || { repo: p.repo, n: 0, add: 0, del: 0 };
    r.n += p.n; r.add += p.add || 0; r.del += p.del || 0;
    byRepo.set(p.repo, r);
  }
  const projects = [...byRepo.values()].sort((a, b) => b.add - a.add || b.del - a.del || b.n - a.n || a.repo.localeCompare(b.repo));
  const total = (xs) => ({ n: sum(xs, 'n'), add: sum(xs, 'add'), del: sum(xs, 'del') });
  // Past the cap the tail folds into one line, so the list never outgrows the picture.
  const top = projects.length > MAX_ROWS ? projects.slice(0, MAX_ROWS - 1) : projects, rest = projects.slice(top.length), t = total(projects);
  const row = (name, r) => ({ name, n: r.n, lines: r.add, add: r.add ? '+' + short(r.add) : '0', del: r.del ? MINUS + short(r.del) : '0' });
  const th = new Date(wk.start); th.setDate(th.getDate() + 3); // Thursday decides the ISO year
  return {
    kind: 'statement', file: `staged-statement-week-${wk.week}-${th.getFullYear()}`,
    share: {
      n: t.n, add: '+' + short(t.add), del: MINUS + short(t.del), dates: dates(wk),
      rows: [...top.map((r) => row(plain(r.repo) || r.repo, r)), ...(rest.length ? [row(`+ ${rest.length} more projects`, total(rest))] : [])],
      note: all.length ? `No new commits ${live ? 'this' : 'that'} week.` : live ? 'No pushes yet this week.' : 'No pushes that week.',
    },
  };
}

// ---------- QR ----------
export function qrMatrix(text) {
  const q = qrcode(0, 'M');
  q.addData(unescape(encodeURIComponent(text)));
  q.make();
  const n = q.getModuleCount();
  return { n, dark: (r, c) => q.isDark(r, c) };
}
// Printed in whole dots, 2px a module, so the code stays crisp beside its caption.
function qrSvg(text) {
  const { n, dark } = qrMatrix(text), px = n * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (dark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return `<svg class="rcpt-qr" viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}" fill="currentColor"/></svg>`;
}

// The barcode strip at the foot: bars and gaps one to three units wide, made from the slip's own
// numbers. Returns [x, width] for each bar, in units, with the whole strip `units` wide.
export function barcode(seed, units = 154) {
  const d = [...String(seed).replace(/[^0-9a-z]/gi, '') || '0'].map((ch) => parseInt(ch, 36));
  const out = [];
  for (let x = 0, i = 0; ; i++) {
    const w = 1 + ((d[i % d.length] * 7 + i * 3) % 3), g = 1 + ((d[(i + 3) % d.length] * 5 + i) % 3);
    if (x + w > units) break;
    out.push([x, w]); x += w + g;
  }
  return out;
}

// ---------- paper ----------
// Uneven print: ragged edges, fine grain in the ink and faint bands down the page.
const THERMAL = `<svg class="rcpt-fx" width="0" height="0" aria-hidden="true"><filter id="rcpt-thermal" x="-2%" y="-1%" width="104%" height="102%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="1.3" numOctaves="2" seed="3" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="0.75" xChannelSelector="R" yChannelSelector="G" result="d"/><feTurbulence type="fractalNoise" baseFrequency="0.95" numOctaves="2" seed="11" result="g"/><feColorMatrix in="g" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.5 0 0 0 0.26" result="ga"/><feComposite in="d" in2="ga" operator="in" result="grain"/><feTurbulence type="fractalNoise" baseFrequency="0.004 0.11" numOctaves="2" seed="21" result="band"/><feColorMatrix in="band" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.3 0 0 0 0.4" result="ba"/><feComposite in="grain" in2="ba" operator="in"/></filter></svg>`;

export function specHtml(s) {
  const U = 1.5, bars = () => `<svg class="rcpt-bars" width="${154 * U}" height="34" viewBox="0 0 154 34" preserveAspectRatio="none" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">${barcode(s.seed).map(([x, w]) => `<rect x="${x}" width="${w}" height="34"/>`).join('')}</svg>`;
  const line = (ln) => {
    if (ln.k === 'gap') return `<div class="rcpt-ln is-gap"></div>`;
    if (ln.k === 'bars') return `<div class="rcpt-gfx">${bars()}</div>`;
    if (ln.k === 'side') return s.qr ? `<div class="rcpt-side">${qrSvg(s.qr)}<div>${s.scan.map((t) => `<div class="rcpt-ln">${esc(t)}</div>`).join('')}</div></div>` : `<div class="rcpt-side is-blank"></div>`;
    return `<div class="rcpt-ln${ln.k === 'total' ? ' is-total' : ln.b ? ' is-b' : ''}">${esc(ln.s) || ' '}</div>`;
  };
  return `<div class="rcpt is-${s.kind}${s.qr ? '' : ' no-qr'}" style="--cols:${COLS}">${THERMAL}
    <div class="rcpt-brand">${MARK.replace('<svg ', '<svg class="rcpt-mark" ').replace('width="22" height="22"', 'width="24" height="24"')}<span>staged</span></div>
    <div class="rcpt-ink">${s.lines.map(line).join('')}</div>
    ${s.stamp ? `<div class="rcpt-stamp" aria-hidden="true"><span>${esc(s.stamp[0])}</span><small>${esc(s.stamp[1])}</small></div>` : ''}
  </div>`;
}
