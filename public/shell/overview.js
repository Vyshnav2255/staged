// The cards above a repo's Overview: stats, the commits chart with its legend and tooltip, and Codebase.
import { bar } from '../bar.js';
import { api, esc, compact, dShort } from '../ui.js';
import { TYPES, TYPE_LABEL, RANGES, WEEK, $, fmt, dMonth, weekStart, monthStart, weekLabel, state, allCommits, range, rangeStart, matches, setHTML } from './core.js';
import { renderHeader } from './header.js';

// ---------- render: stats ----------
// The stats card: commits and lines changed in the range, each against the previous range.
let statList = [];
export function renderStats(list) {
  statList = list;
  paintStats();
}
function paintStats() {
  const el = $('#stats'), repo = state.repo;
  if (repo === 'all') { setHTML(el, ''); return; } // Home has its own cards; these belong to a repo's Overview
  const list = statList, n = RANGES[range()];
  let prev = null;
  if (n !== Infinity) {
    const end = rangeStart(), start = end - n * WEEK;
    prev = allCommits().filter((c) => c.t >= start && c.t < end && matches(c));
  }
  const sum = (l) => ({ commits: l.length, add: l.reduce((s, c) => s + c.add, 0), del: l.reduce((s, c) => s + c.del, 0) });
  const a = sum(list), b = prev && sum(prev);
  // The comparison is named once, on the first tile; the others just show the change.
  const delta = (k, first) => {
    if (!b) return first ? '<div class="stat-delta">all time</div>' : '';
    const d = k === 'lines' ? (a.add + a.del) - (b.add + b.del) : a[k] - b[k];
    const cls = d === 0 ? '' : d > 0 ? 'up' : 'down';
    return `<div class="stat-delta mono ${cls}">${d === 0 ? 'same' : `${d > 0 ? '+' : '−'}${compact(Math.abs(d))}`}${first ? ` vs previous ${range()}` : ''}</div>`;
  };
  setHTML(el, [
    ['Commits', fmt.format(a.commits), delta('commits', true)],
    ['Lines changed', `${compact(a.add + a.del)} <small><span style="color:var(--add)">+${compact(a.add)}</span> <span style="color:var(--del)">−${compact(a.del)}</span></small>`, delta('lines')],
  ].map(([l, v, d]) => `<div class="stat"><div class="stat-label">${l}</div><div class="stat-value">${v}</div>${d}</div>`).join(''));
}
// the week under the pointer is banded through every lane and read out in words
export function statsHover(e) {
  const host = $('#stats'), plot = e.type === 'mouseleave' ? null : e.target.closest?.('.tl-plot'), read = host.querySelector('.tl-read');
  if (!plot || !read) { host.classList.remove('is-hover'); return; }
  const cols = plot.querySelectorAll('.tl-col'), r = plot.querySelector('.tl-cols').getBoundingClientRect();
  const i = Math.min(cols.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * cols.length)));
  plot.style.setProperty('--ci', i); read.textContent = cols[i].dataset.tip; host.classList.add('is-hover');
}

// ---------- render: chart ----------
export function renderLegend() {
  const start = rangeStart(), seen = new Set(allCommits().filter((c) => c.t >= start).map((c) => c.type));
  $('#legend').innerHTML = TYPES.filter((t) => seen.has(t) || state.off.has(t)).map((t) =>
    `<button data-type="${t}" aria-pressed="${!state.off.has(t)}" title="Show or hide ${TYPE_LABEL[t]}"><span class="dot" style="background:var(--t-${t})"></span>${TYPE_LABEL[t]}</button>`).join('');
}

export function renderChart(list) {
  const el = $('#chart');
  const n = RANGES[range()];
  const oldest = list.length ? list[list.length - 1].t : Date.now();
  const spanWeeks = n === Infinity ? Math.ceil((Date.now() - oldest) / WEEK) + 1 : n;
  const monthly = spanWeeks > 60;
  $('#chartTitle').textContent = monthly ? 'Commits per month' : 'Commits per week';

  const buckets = [];
  if (monthly) {
    const d = new Date(monthStart(oldest));
    const end = monthStart(Date.now());
    while (d.getTime() <= end) { buckets.push(d.getTime()); d.setMonth(d.getMonth() + 1); }
  } else {
    const end = weekStart(Date.now());
    for (let i = spanWeeks - 1; i >= 0; i--) buckets.push(end - i * WEEK);
  }
  const idx = new Map(buckets.map((b, i) => [b, i]));
  const data = buckets.map(() => Object.fromEntries(TYPES.map((t) => [t, 0])));
  for (const c of list) {
    const k = monthly ? monthStart(c.t) : weekStart(c.t);
    const i = idx.get(k);
    if (i !== undefined) data[i][c.type]++;
  }
  const totals = data.map((d) => TYPES.reduce((s, t) => s + d[t], 0));
  const max = Math.max(4, ...totals);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;

  const W = el.clientWidth || 800, H = el.clientHeight || 168;
  const padL = 28, padB = 20, padT = 4;
  const iw = W - padL, ih = H - padB - padT;
  const bw = iw / buckets.length;
  const barW = Math.max(2, Math.min(28, bw - Math.max(2, bw * 0.28)));
  const y = (v) => padT + ih - (v / top) * ih;

  let grid = '', axis = '';
  for (let v = 0; v <= top; v += step) {
    grid += `<line x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/>`;
    axis += `<text x="${padL - 8}" y="${y(v) + 3}" text-anchor="end">${v}</text>`;
  }
  const labelEvery = Math.ceil(buckets.length / Math.max(1, Math.floor(iw / 64)));
  let cols = '';
  buckets.forEach((b, i) => {
    const x = padL + i * bw + (bw - barW) / 2;
    let acc = 0, segs = '';
    const present = TYPES.filter((t) => data[i][t]);
    present.forEach((t, j) => {
      const v = data[i][t];
      const y1 = y(acc), y0 = y(acc + v);
      let h = y1 - y0 - (j < present.length - 1 ? 2 : 0);
      if (h < 1) h = 1;
      const isTop = j === present.length - 1;
      const r = Math.min(3, barW / 2, h);
      segs += isTop
        ? `<path d="${roundTop(x, y0, barW, h, r)}" fill="var(--t-${t})"/><path class="st-diag" d="${roundTop(x, y0, barW, h, r)}" fill="url(#st-diag)"/>`
        : `<rect x="${x}" y="${y0 + 2}" width="${barW}" height="${Math.max(1, h)}" fill="var(--t-${t})"/><rect class="st-diag" x="${x}" y="${y0 + 2}" width="${barW}" height="${Math.max(1, h)}" fill="url(#st-diag)"/>`;
      acc += v;
    });
    const label = i % labelEvery === 0 || i === buckets.length - 1
      ? `<text x="${x + barW / 2}" y="${H - 5}" text-anchor="middle">${monthly ? dMonth.format(b).replace(' 20', " '") : dShort.format(b)}</text>` : '';
    const detail = TYPES.filter((t) => data[i][t]).map((t) => `${TYPE_LABEL[t]}: ${data[i][t]}`).join(', ') || 'No commits';
    const chartLabel = `${monthly ? dMonth.format(b) : weekLabel(b)}. ${detail}. Total: ${totals[i]} commits${!monthly && state.view === 'week' ? '. Use left and right arrow keys to move between weeks. Press Enter to view this week' : ''}`;
    const navigable = !monthly && state.view === 'week';
    cols += `<g class="col" data-i="${i}" ${navigable ? `role="button" tabindex="${i === 0 ? 0 : -1}"` : 'role="img"'} aria-label="${esc(chartLabel)}" style="--i:${buckets.length - 1 - i}"><rect class="hit" x="${padL + i * bw}" y="${padT}" width="${bw}" height="${ih}" rx="4"/>${segs}</g>`;
    if (label && (i === buckets.length - 1 ? true : buckets.length - 1 - i >= labelEvery * 0.6)) axis += label;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc($('#chartTitle').textContent)}">
    <g class="grid">${grid}</g>
    <line class="baseline" x1="${padL}" x2="${W}" y1="${y(0) + .5}" y2="${y(0) + .5}"/>
    <g>${cols}</g><g class="axis">${axis}</g></svg>`;

  el.onmousemove = (e) => {
    const g = e.target.closest('.col');
    if (!g) return hideTip();
    const i = +g.dataset.i, b = buckets[i];
    const title = monthly ? dMonth.format(b) : weekLabel(b);
    const rows = TYPES.filter((t) => data[i][t]).map((t) =>
      `<div class="tip-row"><span class="dot" style="background:var(--t-${t})"></span>${TYPE_LABEL[t]}<b>${data[i][t]}</b></div>`).join('');
    showTip(e, `<div class="tip-title">${esc(title)}</div>${rows || '<div class="tip-row">No commits</div>'}<div class="tip-row" style="margin-top:4px">Total<b>${totals[i]}</b></div>`);
  };
  el.onmouseleave = hideTip;
  el.onclick = (e) => {
    const g = e.target.closest('.col');
    if (!g || monthly || state.view !== 'week') return;
    document.getElementById('w' + buckets[+g.dataset.i])?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  };
  el.onkeydown = (e) => {
    if (!e.target.matches('.col[role="button"]')) return;
    const bars = [...el.querySelectorAll('.col[role="button"]')];
    const at = bars.indexOf(e.target);
    const next = e.key === 'ArrowRight' ? Math.min(bars.length - 1, at + 1)
      : e.key === 'ArrowLeft' ? Math.max(0, at - 1)
        : e.key === 'Home' ? 0 : e.key === 'End' ? bars.length - 1 : -1;
    if (next >= 0) {
      e.preventDefault();
      bars.forEach((bar, i) => { bar.tabIndex = i === next ? 0 : -1; });
      bars[next].focus();
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    const i = +e.target.dataset.i;
    const section = document.getElementById('w' + buckets[i]);
    section?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    section?.setAttribute('tabindex', '-1');
    section?.focus({ preventScroll: true });
  };
}
function roundTop(x, y, w, h, r) {
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function niceStep(max) {
  const raw = max / 3;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}

function showTip(e, html) {
  const tip = $('#tip');
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 14, yy = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (yy + r.height > innerHeight - 8) yy = e.clientY - r.height - 14;
  tip.style.left = x + 'px';
  tip.style.top = yy + 'px';
}
function hideTip() { $('#tip').hidden = true; }

// ---------- codebase: language mix, frameworks and tooling for the open repo ----------
const stacks = new Map();
export async function loadStack(name) {
  try {
    const s = await api(`/api/x/stack?repo=${encodeURIComponent(name)}`);
    const changed = JSON.stringify(stacks.get(name)) !== JSON.stringify(s);
    stacks.set(name, s);
    if (changed && state.data && state.repo === name) { renderHeader(); renderStack(); }
  } catch {}
}
// Codebase colours are Staged's own brand greens, darkest to lightest by size. The shades are spread over
// the whole ramp so neighbours stay easy to tell apart: two languages get deep green and lime, not two greens.
const BRAND_RAMP = ['var(--logo-box)', 'var(--logo-2)', 'var(--logo-1)', 'color-mix(in srgb, var(--logo-1) 45%, var(--surface))'];
const rampFor = (n) => n <= 1 ? [BRAND_RAMP[0]] : n === 2 ? [BRAND_RAMP[0], BRAND_RAMP[2]] : n === 3 ? BRAND_RAMP.slice(0, 3) : BRAND_RAMP;
const fmtSize = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
export function renderStack() {
  const el = $('#stack');
  const sk = state.repo !== 'all' && state.view === 'week' ? stacks.get(state.repo) : null;
  el.hidden = !sk || !sk.languages.length;
  if (el.hidden) { setHTML(el, ''); return; }
  const langs = sk.languages.filter((l) => l.share >= 0.005);
  const ramp = rampFor(langs.length);
  const color = (n) => ramp[langs.findIndex((l) => l.name === n)] || 'var(--t-other)';
  const pct = (x) => (x >= 0.1 ? Math.round(x * 100) : (x * 100).toFixed(1)) + '%';
  const facts = [['Package manager', sk.packageManager], ['License', sk.license], ['Files', `${sk.files.toLocaleString()} · ${fmtSize(sk.size)}`]].filter(([, v]) => v);
  setHTML(el, `<div class="stack-head"><h2>Codebase</h2></div>
    ${bar(langs.map((l) => ({ value: l.share, color: color(l.name), title: `${l.name} ${pct(l.share)}` })), { cls: 'stack-bar' })}
    <div class="stack-langs">${langs.map((l) => `<span><i style="background:${color(l.name)}"></i>${esc(l.name)} <b class="mono">${pct(l.share)}</b></span>`).join('')}</div>
    ${facts.map(([k, v]) => `<div class="stack-row"><span class="stack-k">${k}</span><span class="mono">${esc(v)}</span></div>`).join('')}`);
}

export const chartShown = () => getComputedStyle($('#chart').parentElement).display !== 'none'; // style only, no layout
