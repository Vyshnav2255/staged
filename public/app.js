import { icon } from './icons.js';
import { emojify } from './fluent.js';
import { openNewRepo, closeNewRepo } from './newrepo.js';
import { openGithub, closeGithub, githubButton } from './github.js';
import { mountCommit, prefetchChanges, refreshCommit, setPanelRoute, openPanel, refreshCart, openStatement, renameLast, applyStyle, learnedStyle } from './commit-view.js';
import { mountTree, prefetchTree } from './tree.js';
import { bar } from './bar.js';
import { mountKinds, openMedia } from './health.js';
import { mountHome, homeHeadline, homeSkeleton, showWeek, homePushed } from './today.js';
import { mountReadme } from './readme.js';
import { mountAbout } from './about.js';
import { mountSettings } from './settings.js';
import { openProjectSettings } from './project.js';
import { openRun, loadRun, running, runCache, runCommand, onRunChange, loadRunning, runningAll, onRunningChange } from './run.js';
import { initUpdates, openNotes, replayUpdate } from './update.js';
import { soundOn, setSound } from './sfx.js';
import { initSegs, initFluidHover, initMotionSystem, enter, MS, EASE as M_EASE } from './motion.js';
import { initPalette, open as openPalette } from './palette.js';
import { openStory, releasePanel, openRelease, openChangelog, paintPending } from './release.js';
import { branchButton, openBranchMenu, closeBranchMenu } from './branch.js';
import { api, hostOf, commitUrl, esc, compact, ago, dShort, dLong, toast, closeDock, syncDock } from './ui.js';
import { ART_ERROR, ART_NO_RELEASES, ART_NO_MATCH, ART_ALL_CLEAN } from './empty-art.js';

// ---------- constants ----------
const TYPES = ['feature', 'ui', 'fix', 'perf', 'refactor', 'other'];
const TYPE_LABEL = { feature: 'Feature', ui: 'Design', fix: 'Fix', perf: 'Perf', refactor: 'Chore', other: 'Other' };
const NOTES_LABEL = { feature: 'New', ui: 'Design', fix: 'Fixes', perf: 'Performance', refactor: 'Maintenance', other: 'Other' };
const RANGES = { '4w': 4, '12w': 12, '1y': 52, all: Infinity };
const DAY = 86400000;
const WEEK = 7 * DAY;

const $ = (s) => document.querySelector(s);
const fmt = new Intl.NumberFormat('en');
const dMonth = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
const dTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
function monthStart(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); }
function weekLabel(ws) {
  const we = ws + 6 * DAY;
  const a = new Date(ws), b = new Date(we);
  const thisWeek = weekStart(Date.now());
  const prefix = ws === thisWeek ? 'This week' : ws === thisWeek - WEEK ? 'Last week' : '';
  const range = a.getMonth() === b.getMonth()
    ? `${a.getDate()} – ${dShort.format(b)}`
    : `${dShort.format(a)} – ${dShort.format(b)}`;
  const year = b.getFullYear() !== new Date().getFullYear() ? ' ' + b.getFullYear() : '';
  return prefix ? `${prefix} · ${range}` : range + year;
}

// ---------- state ----------
const VIEWS = ['week', 'release', 'tree', 'commit', 'readme', 'settings', 'about'];
const PANE_VIEWS = ['tree', 'commit', 'readme', 'settings', 'about'];
const GLOBAL_VIEWS = ['readme', 'settings', 'about'];
const isHome = () => state.repo === 'all' && state.view === 'week';
const state = { repoState: null, data: null, repo: 'all', view: 'week', range: '12w', q: '', off: new Set(), open: new Set(), expanded: new Set() };

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('repo')) state.repo = h.get('repo');
  if (VIEWS.includes(h.get('view'))) state.view = h.get('view');
  if (RANGES[h.get('range')]) state.range = h.get('range');
}
function writeHash() {
  const h = new URLSearchParams({ repo: state.repo, view: state.view, range: state.range });
  history.replaceState(null, '', '#' + h);
}

// ---------- data ----------
// `also` is another read to wait for (the Commit tab's changes), so the page repaints once with both.
async function load(_, also) {
  try {
    const [data] = await Promise.all([fetch('/api/repos').then((res) => res.json()), also?.catch(() => {})]);
    for (const r of data.repos) {
      for (const c of r.commits) { c.t = Date.parse(c.date); c.repo = r.name; c.url = commitUrl(r, c.sha); }
      r.last = r.commits[0]?.t || 0;
    }
    data.repos.sort((a, b) => b.last - a.last);
    state.data = data;
    if (state.repo !== 'all' && !data.repos.some((r) => r.name === state.repo)) state.repo = 'all';
    render();
  } catch (e) {
    $('#list').innerHTML = `<div class="empty">${ART_ERROR}<h3>Couldn't read your repos</h3><p>${esc(e.message)}</p></div>`;
  }
}

function currentRepos() {
  return state.repo === 'all' ? state.data.repos : state.data.repos.filter((r) => r.name === state.repo);
}
function allCommits() {
  const list = currentRepos().flatMap((r) => r.commits);
  return state.repo === 'all' ? list.sort((a, b) => b.t - a.t) : list;
}
// Releases always show every release, so the time range doesn't apply there.
function range() { return state.view === 'release' ? 'all' : state.range; }
function rangeStart() {
  const n = RANGES[range()];
  return n === Infinity ? -Infinity : weekStart(Date.now()) - (n - 1) * WEEK;
}
function matches(c) {
  if (state.off.has(c.type)) return false;
  if (!state.q) return true;
  const q = state.q.toLowerCase();
  return c.subject.toLowerCase().includes(q) || c.areas.some((a) => a.toLowerCase().includes(q)) || c.sha.startsWith(q) || c.repo.toLowerCase().includes(q);
}
function visible() {
  const start = rangeStart();
  return allCommits().filter((c) => c.t >= start && matches(c));
}

// ---------- render: chrome ----------
function renderSidebar() {
  const repos = state.data.repos;
  const nameOf = (r) => `<span class="repo-name">${r.remote ? `<span class="repo-host" title="On ${esc(hostOf(r).name)}">${icon(hostOf(r).icon, 14)}</span>` : `<span class="repo-host is-local" title="Local only">${icon('Folder01', 14)}</span>`}<span class="repo-label">${esc(r.name)}</span>${r.dirty ? `<span class="repo-dirty" title="${r.dirty} uncommitted"></span>` : ''}</span>`;
  // Home is the first row of the same list as the repos, so one highlight and one hover serve them all.
  let html = `<div class="repo-list scroll-fade"><i class="repo-hover" aria-hidden="true"></i>
    <button class="repo is-home" data-home aria-current="${state.repo === 'all' && !GLOBAL_VIEWS.includes(state.view)}">
      <span class="repo-name"><span class="repo-host">${icon('Home01', 14)}</span><span class="repo-label">Home</span></span>
    </button>
    <div class="side-sec">${repos.length > 6 ? `<label class="side-filter is-label"><input id="repoFilter" type="search" placeholder="Repos" value="${esc(state.sideQ || '')}" autocomplete="off" spellcheck="false" aria-label="Find a repo" title="Find a repo">${icon('Search01', 13)}</label>` : '<span class="side-sec-h">Repos</span>'}</div>`;
  for (const r of repos) {
    const meta = r.last ? ago(r.last) : 'no commits';
    const hide = state.sideQ && !r.name.toLowerCase().includes(state.sideQ.toLowerCase());
    html += `<button class="repo" data-repo="${esc(r.name)}" aria-current="${state.repo === r.name && !GLOBAL_VIEWS.includes(state.view)}" title="${esc(r.name)}"${hide ? ' hidden' : ''}>
      ${nameOf(r)}
      ${runLine(r.name) || `<span class="repo-meta mono">${esc(meta)}</span>`}
      ${sideEnd(r)}
    </button>`;
  }
  html += `<p class="side-empty muted" ${repos.some((r) => !state.sideQ || r.name.toLowerCase().includes(state.sideQ.toLowerCase())) ? 'hidden' : ''}>No repo matches</p></div>`;
  // Leave the sidebar alone when nothing in it changed, so a refresh doesn't blink it or lose its scroll.
  const box = $('#repos');
  if (box.__html === html && box.firstElementChild) return;
  // Only the selection moved: flip aria-current on the rows that are there. The fill eases across, and the
  // hover highlight, keyboard focus and scroll position stay where they were (a rebuild dropped all four).
  const shape = html.replace(/ aria-current="(?:true|false)"/g, '');
  if (box.__shape === shape && box.firstElementChild && !box.querySelector('.sk-box')) {
    const on = !GLOBAL_VIEWS.includes(state.view);
    for (const b of box.querySelectorAll('.repo')) {
      const cur = String(on && (b.hasAttribute('data-home') ? state.repo === 'all' : state.repo === b.dataset.repo));
      if (b.getAttribute('aria-current') !== cur) b.setAttribute('aria-current', cur);
    }
    box.__html = html;
    return;
  }
  const top = box.querySelector('.repo-list')?.scrollTop || 0;
  box.innerHTML = html; box.__html = html; box.__shape = shape;
  if (top) box.querySelector('.repo-list').scrollTop = top;
}
// Write HTML only when it differs from what's already there, so refreshes don't rebuild the header.
function setHTML(el, html) { if (el && el.__html !== html) { el.innerHTML = html; el.__html = html; } }
// Compact sidebar (Settings › Sidebar): one line per repo, with what matters at the right edge:
// the server's port while one runs, else how many files wait to commit, else how long since the last commit.
// The number beside a repo with changes is how many commits staged would make of them, the same number its
// Commit page leads with. git's own count of changed entries is not that: a new folder of 44 files is one entry.
// Asked for one repo at a time, and again only when the repo's head or its changes move.
const READY = new Map(); let readyBusy = false;
const readyKey = (r) => r.name + ':' + (r.head || '') + ':' + r.dirty;
function readyCount(r) { const k = readyKey(r); if (READY.has(k)) return READY.get(k); queueMicrotask(fillReady); return null; }
async function fillReady() {
  if (readyBusy) return; readyBusy = true;
  try {
    for (;;) {
      const r = (state.data?.repos || []).find((x) => x.dirty && !READY.has(readyKey(x)));
      if (!r) break;
      const k = readyKey(r);
      try { const d = await (await fetch('/api/changes/count?repo=' + encodeURIComponent(r.name))).json(); READY.set(k, Number.isInteger(d.ready) ? d.ready : NaN); } catch { READY.set(k, NaN); }
      const el = document.querySelector(`.repo[data-repo="${CSS.escape(r.name)}"] .repo-end.is-dirty`), n = READY.get(k);
      if (el && Number.isFinite(n)) { el.title = `${n} commit${n === 1 ? '' : 's'} ready`; el.innerHTML = '<i></i>' + n; }
    }
  } finally { readyBusy = false; }
}
function sideEnd(r) {
  const j = runFor(r.name);
  if (j?.url) return `<span class="repo-end is-live"><i class="rl-tri"></i>${esc(portOf(j.url))}</span>`;
  if (r.dirty) { const n = readyCount(r); return n == null || !Number.isFinite(n) ? `<span class="repo-end is-dirty" title="Changes to commit"><i></i></span>` : `<span class="repo-end is-dirty" title="${n} commit${n === 1 ? '' : 's'} ready"><i></i>${n}</span>`; }
  return `<span class="repo-end">${r.last ? esc(ago(r.last).replace(' ago', '')) : ''}</span>`;
}
// While one of a repo's commands runs, its date line becomes a status line:
// "▶ serving :4000 · 12m" once a dev server says its address, "▶ starting… 00:04" before that.
const runFor = (name) => { const l = runningAll().filter((j) => j.repo === name); return l.find((j) => j.url) || l[0] || null; };
const portOf = (url) => { try { const u = new URL(url); return u.port ? ':' + u.port : u.host; } catch { return url; } };
const clock = (t) => { const s = Math.max(0, Math.floor((Date.now() - t) / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const upFor = (t) => { const m = Math.max(0, Math.floor((Date.now() - t) / 60000)); return m < 1 ? 'now' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
function runText(j) {
  if (j.url) return `<i class="rl-tri"></i>serving ${esc(portOf(j.url))}<span class="rl-sep">·</span><span class="rl-up">${upFor(j.at)}</span>`;
  return `<i class="rl-tri"></i>${j.kind === 'serve' ? 'starting…' : 'running'}&nbsp;<span class="rl-tk">${clock(j.at)}</span>`;
}
function runLine(name) {
  const j = runFor(name);
  if (!j) return '';
  const all = runningAll().filter((x) => x.repo === name).map((x) => x.label).join(', ');
  return `<span class="repo-meta mono repo-runline ${j.url ? 'is-live' : 'is-boot'}" data-run-at="${j.at}" title="Running: ${esc(all)}${j.url ? ' · ' + esc(j.url) : ''}">${runText(j)}</span>`;
}
let runTick = null;
function paintRunDots() {
  for (const b of document.querySelectorAll('#repos .repo[data-repo]')) {
    const r = state.data?.repos.find((x) => x.name === b.dataset.repo);
    const line = runLine(b.dataset.repo) || `<span class="repo-meta mono">${esc(r?.last ? ago(r.last) : 'no commits')}</span>`;
    // a plain date line that is still a plain date line with the same words is left alone
    const old = b.querySelector('.repo-meta');
    if (old && !old.classList.contains('repo-runline') && !line.includes('repo-runline') && old.textContent === (r?.last ? ago(r.last) : 'no commits')) continue;
    old?.remove();
    b.insertAdjacentHTML('beforeend', line);
  }
  // keep the counters moving: every second while one is starting, otherwise each minute is enough
  clearInterval(runTick);
  const jobs = runningAll();
  if (jobs.length) runTick = setInterval(() => {
    for (const el of document.querySelectorAll('#repos .repo-runline')) {
      const j = runFor(el.closest('.repo')?.dataset.repo);
      if (!j) continue;
      if (j.url) { const up = el.querySelector('.rl-up'); if (up) up.textContent = upFor(j.at); }
      else { const tk = el.querySelector('.rl-tk'); if (tk) tk.textContent = clock(j.at); }
    }
  }, jobs.some((j) => !j.url) ? 1000 : 15000);
}

function renderHeader() {
  const repos = currentRepos();
  const gh = $('#ghLink');
  if (state.repo === 'all') {
    // Home's title says what's waiting (today.js keeps it current); the date sits at the far right.
    const hl = isHome() ? homeHeadline() : null;
    { const t = hl?.title || greeting(); if ($('#title').textContent !== t || $('#title').firstElementChild) $('#title').textContent = t; }
    setHTML($('#meta'), `<span class="home-sub">${esc(hl?.sub || '')}</span><span class="home-date">${icon('Calendar03', 13)}${new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}</span>`);
    gh.hidden = true; $('#ghPutBtn').hidden = true;
  } else {
    const r = repos[0];
    if ($('#title').textContent !== r.name) $('#title').textContent = r.name;
    let metaHtml = branchButton(r.branch);
    gh.hidden = !r.remote;
    { const pb = $('#ghPutBtn'); pb.hidden = !!r.remote || GLOBAL_VIEWS.includes(state.view); if (!pb.innerHTML) pb.innerHTML = githubButton(); }
    gh.href = r.remote || '#';
    { const h = hostOf(r); setHTML(gh, icon(h.icon, 16)); gh.title = `Open ${r.name} on ${h.name}`; gh.setAttribute('aria-label', gh.title); }
    const rs = state.repoState && state.repoState.repo === r.name ? state.repoState : null;
    if (rs && rs.behind) metaHtml += `<span>${icon('ArrowDown01', 13)}${rs.behind} behind</span>`;
    setHTML($('#meta'), metaHtml);
  }
  const push = $('#pushBtn');
  const rs2 = state.repo !== 'all' && state.repoState && state.repoState.repo === state.repo ? state.repoState : null;
  push.hidden = !(rs2 && rs2.ahead && !GLOBAL_VIEWS.includes(state.view));
  setHTML(push, `${icon('ShoppingCart01', 16)}<span>Cart</span><b>${rs2?.ahead || ''}</b>`);
  push.title = 'Open the cart';
  $('#projectBtn').hidden = state.repo === 'all' || GLOBAL_VIEWS.includes(state.view);
  { const nb = $('#newRepoBtn'); nb.hidden = !isHome(); if (!nb.innerHTML) nb.innerHTML = `${icon('Add01', 16)}<span>New repo</span>`; }
  paintRunBtn();
  syncDock(GLOBAL_VIEWS.includes(state.view) ? 'all' : state.repo);
  $('#readmeLink').setAttribute('aria-current', state.view === 'readme');
  $('#settingsLink').setAttribute('aria-current', state.view === 'settings');
  $('#aboutLink').setAttribute('aria-current', state.view === 'about');
  if (GLOBAL_VIEWS.includes(state.view)) $('#runBtn').hidden = true;
  if (state.view === 'readme') { $('#title').textContent = 'README'; setHTML($('#meta'), '<span>How staged works</span>'); gh.hidden = true; push.hidden = true; }
  if (state.view === 'about') { $('#title').textContent = 'About'; setHTML($('#meta'), ''); gh.hidden = true; push.hidden = true; }
  if (state.view === 'settings') { $('#title').textContent = 'Settings'; setHTML($('#meta'), '<span>Repos, sound and updates</span>'); gh.hidden = true; push.hidden = true; }
  const viewTabs = [...document.querySelectorAll('#viewSeg button')];
  const hasViewTab = viewTabs.some((b) => b.dataset.v === state.view);
  for (const b of viewTabs) {
    const selected = b.dataset.v === state.view;
    setAttr(b, 'aria-selected', selected);
    b.tabIndex = selected || (!hasViewTab && b.dataset.v === 'week') ? 0 : -1;
  }
  // An orange dot on the Commit tab while there are changes to commit; hidden while you're on that tab.
  const dirty = repos.reduce((s, r) => s + (r.dirty || 0), 0), dc = $('#dirtyCount');
  if (dc.firstChild) dc.textContent = '';
  dc.classList.toggle('is-dot', !!dirty && state.view !== 'commit');
  for (const b of document.querySelectorAll('#rangeSeg button')) setAttr(b, 'aria-selected', b.dataset.r === state.range);
}
// Set an attribute only when it changes, so observers (the tab thumbs) hear about real changes only.
function setAttr(el, name, value) { if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value); }
// The header again, after something arrived late (how far ahead the repo is). A button that appears then
// fades in, and the buttons it pushes aside slide over instead of jumping.
function softHeader() {
  const acts = [...document.querySelector('.head-actions').children], was = acts.map((b) => b.hidden);
  renderHeader();
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const fresh = acts.filter((b, i) => was[i] && !b.hidden);
  if (!fresh.length) return;
  const gap = parseFloat(getComputedStyle(acts[0].parentElement).columnGap) || 0;
  const width = new Map(fresh.map((b) => [b, b.offsetWidth])); // read first, then animate
  const opts = { duration: MS.quick, easing: M_EASE.quick };
  let shift = 0; // the row is pinned to the right, so whatever sits left of a new button has just moved left by its width
  for (let i = acts.length - 1; i >= 0; i--) {
    const b = acts[i];
    if (b.hidden) continue;
    if (width.has(b)) { b.animate([{ opacity: 0, transform: `translateX(${shift}px) scale(.96)` }, { opacity: 1, transform: 'none' }], opts); shift += width.get(b) + gap; }
    else if (shift) b.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], opts);
  }
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

// ---------- render: stats ----------
// The stats card: commits and lines changed in the range, each against the previous range.
let statList = [];
function renderStats(list) {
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
function statsHover(e) {
  const host = $('#stats'), plot = e.type === 'mouseleave' ? null : e.target.closest?.('.tl-plot'), read = host.querySelector('.tl-read');
  if (!plot || !read) { host.classList.remove('is-hover'); return; }
  const cols = plot.querySelectorAll('.tl-col'), r = plot.querySelector('.tl-cols').getBoundingClientRect();
  const i = Math.min(cols.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * cols.length)));
  plot.style.setProperty('--ci', i); read.textContent = cols[i].dataset.tip; host.classList.add('is-hover');
}

// ---------- render: chart ----------
function renderLegend() {
  const start = rangeStart(), seen = new Set(allCommits().filter((c) => c.t >= start).map((c) => c.type));
  $('#legend').innerHTML = TYPES.filter((t) => seen.has(t) || state.off.has(t)).map((t) =>
    `<button data-type="${t}" aria-pressed="${!state.off.has(t)}" title="Show or hide ${TYPE_LABEL[t]}"><span class="dot" style="background:var(--t-${t})"></span>${TYPE_LABEL[t]}</button>`).join('');
}

function renderChart(list) {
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

// ---------- render: rows ----------
function mixBar(counts, w = 72) {
  const total = TYPES.reduce((s, t) => s + (counts[t] || 0), 0);
  if (!total) return '';
  let x = 0, out = '';
  const present = TYPES.filter((t) => counts[t]);
  present.forEach((t, i) => {
    const cw = (counts[t] / total) * w;
    const gap = 0;
    out += `<rect x="${x}" y="0" width="${Math.max(1, cw - gap)}" height="6" fill="var(--t-${t})"/><rect class="st-diag" x="${x}" y="0" width="${Math.max(1, cw - gap)}" height="6" fill="url(#st-diag)"/>`;
    x += cw;
  });
  const title = present.map((t) => `${TYPE_LABEL[t]} ${counts[t]}`).join(' · ');
  return `<svg class="mix" width="${w}" height="6" viewBox="0 0 ${w} 6" preserveAspectRatio="none"><title>${title}</title>${out}</svg>`;
}
function countTypes(list) {
  const c = {};
  for (const x of list) c[x.type] = (c[x.type] || 0) + 1;
  return c;
}

// Search matches are marked in lime, so you can see why a row is in the list.
function hit(text) {
  const t = esc(text);
  if (!state.q || state.q.length < 2) return t;
  const q = esc(state.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t.replace(new RegExp(`(${q})`, 'gi'), '<mark class="q-hit">$1</mark>');
}

// Typing a search moves things instead of cutting: the stats, chart and codebase card fold away
// (and back), rows that stay glide to their new places and rows that join fade in.
const FLIP_SEL = '.row[data-k], .group-head, .feat';
const flipKey = (el) => el.dataset.k || (el.dataset.feat ? 'f:' + el.dataset.feat : el.classList.contains('group-head') ? 'g:' + el.parentElement.id : null);
const SEARCH_HIDES = '.stats, .chart-card, .ov-pair'; // the Codebase and Page assets cards fold as the one row they are
const EASE = M_EASE.smooth;
function fluid(update) {
  const main = document.querySelector('.main'), list = $('#list');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !list || list.hidden || !main.animate) return update();
  const was = main.classList.contains('is-searching');
  // ---- read: where everything is now ----
  const base0 = list.getBoundingClientRect().top;
  const before = new Map();
  for (const el of list.querySelectorAll(FLIP_SEL)) { const k = flipKey(el); if (k) before.set(k, el.getBoundingClientRect().top - base0); }
  const hadMarks = !!list.querySelector('mark.q-hit');
  const blocks = [...main.querySelectorAll(SEARCH_HIDES)].filter((el) => !el.hidden);
  // a block still folding is picked up from where it stands, so clearing the search mid-fold turns it round instead of jumping
  const shape = (el, cs = getComputedStyle(el)) => (cs.display === 'none' ? null : { height: cs.height, opacity: cs.opacity, marginTop: cs.marginTop, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, transform: cs.transform });
  const start = new Map(blocks.map((el) => [el, shape(el)]));
  // ---- write: the new page ----
  update();
  const now = main.classList.contains('is-searching');
  // a fold in flight is only cut when the search turns on or off; typing on lets it finish
  if (was !== now) for (const el of blocks) if (el.__fold) { el.__fold.cancel(); el.__fold = null; el.style.overflow = ''; el.classList.remove('is-leaving'); }
  list.classList.toggle('is-requery', hadMarks); // marks bloom when they first show, not again on every letter
  const none = { height: '0px', opacity: 0, marginTop: '0px', paddingTop: '0px', paddingBottom: '0px', transform: 'translateY(-6px)' };
  const fold = (el, out, from, to) => {
    el.style.overflow = 'hidden';
    const an = el.animate([from, to], { duration: out ? MS.quick : MS.smooth, easing: out ? M_EASE.quick : EASE });
    el.__fold = an;
    an.onfinish = () => { el.__fold = null; el.style.overflow = ''; if (out) el.classList.remove('is-leaving'); };
  };
  if (!was && now) {
    const out = blocks.filter((el) => start.get(el));
    for (const el of out) el.classList.add('is-leaving');
    for (const el of out) fold(el, true, start.get(el), none);
  }
  if (was && !now) {
    // ---- read, then write: the blocks that are back, at their full size ----
    const back = [...main.querySelectorAll(SEARCH_HIDES)].filter((el) => !el.hidden && el.offsetHeight).map((el) => [el, shape(el)]);
    for (const [el, full] of back) if (full) fold(el, false, start.get(el) || none, full);
  }
  // ---- read every row's new place, then write the moves ----
  const base = list.getBoundingClientRect().top, vh = innerHeight;
  const moves = [];
  for (const el of list.querySelectorAll(FLIP_SEL)) {
    const r = el.getBoundingClientRect();
    if (r.bottom < -40 || r.top > vh + 40) continue; // off screen: nothing to see
    moves.push([el, before.get(flipKey(el)), r.top - base]);
  }
  let fresh = 0;
  for (const [el, old, top] of moves) {
    if (old != null) {
      const dy = old - top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: EASE });
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: Math.min(fresh++, 12) * 18, easing: EASE, fill: 'backwards' });
    }
  }
  const empty = list.querySelector(':scope > .empty');
  if (empty) empty.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, easing: EASE });
}

function row(c) {
  const showRepo = state.repo === 'all';
  const areas = c.areas.slice(0, 3).map((a, i) => `<span class="area${i ? ' is-more' : ''}">${esc(a)}</span>`).join('') + (c.areas.length > 3 ? `<span class="area is-more">+${c.areas.length - 3}</span>` : '');
  const d = new Date(c.t);
  const when = Date.now() - c.t < 6 * DAY ? ago(c.t) : dShort.format(d);
  const sha = c.sha.slice(0, 7);
  return `<div class="row" data-k="${esc(c.repo + ':' + c.sha)}">
    <span class="type ${c.guessed ? 'guessed' : ''}" style="--c:var(--t-${c.type})" title="${c.guessed ? 'Guessed from the message' : esc(c.mark || TYPE_LABEL[c.type])}"><span class="dot" style="background:var(--t-${c.type})"></span>${TYPE_LABEL[c.type]}</span>
    <span class="subject"><span class="subject-text">${emojify(hit(c.text || c.subject))}</span>${areas ? `<span class="areas">${areas}</span>` : ''}</span>
    ${showRepo ? `<span class="repo-tag">${esc(c.repo)}</span>` : ''}
    <span class="lines mono"><span class="a">+${compact(c.add)}</span> <span class="d">−${compact(c.del)}</span></span>
    ${c.url ? `<a class="sha mono" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.author)} · ${dLong.format(d)} ${dTime.format(d)}">${sha}</a>` : `<span class="sha mono" title="${esc(c.author)}">${sha}</span>`}
    <span class="when mono" title="${dLong.format(d)} ${dTime.format(d)}">${when}</span>
  </div>`;
}

const PAGE = 8;
function group(id, title, sub, commits, opts = {}) {
  const open = state.open.has(id);
  const shown = open ? commits : commits.slice(0, PAGE);
  const add = commits.reduce((s, c) => s + c.add, 0), del = commits.reduce((s, c) => s + c.del, 0);
  return `<section class="group" id="${id}">
    <div class="group-head">
      <span class="group-title">${esc(title)}</span>
      <span class="group-sub mono">${sub ? esc(sub) + ' · ' : ''}${commits.length} commit${commits.length === 1 ? '' : 's'} · +${compact(add)} −${compact(del)}</span>
      ${mixBar(countTypes(commits)).replace('class="mix"', 'class="group-mix"')}
    </div>
    ${shown.map(row).join('')}
    ${commits.length > PAGE ? `<div class="more"><button class="text-btn" data-toggle="${id}">${open ? 'Show less' : `Show ${commits.length - PAGE} more`}</button></div>` : ''}
  </section>`;
}

let notesSource = new Map();
let featureIndex = new Map();

function renderWeek(list) {
  if (!list.length) return emptyState();
  const weeks = new Map();
  for (const c of list) {
    const k = weekStart(c.t);
    if (!weeks.has(k)) weeks.set(k, []);
    weeks.get(k).push(c);
  }
  let html = '';
  for (const [k, commits] of weeks) {
    const id = 'w' + k;
    notesSource.set(id, { title: weekLabel(k), commits });
    html += group(id, weekLabel(k), '', commits);
  }
  return html;
}

function renderRelease(list) {
  const repos = currentRepos();
  const tagged = repos.filter((r) => r.tags.length);
  const panel = state.repo !== 'all' ? releasePanel(repos[0]) : '';
  if (panel) setTimeout(() => paintPending(repos[0]));
  if (!tagged.length) {
    if (panel) return panel;
    return `<div class="empty">${ART_NO_RELEASES}
      <h3>No releases yet</h3>
      <p>${state.repo === 'all' ? 'None of these repos has tags.' : `${esc(state.repo)} has no tags.`} Tag a commit when you ship and it shows up here as a release, with notes written from the commits since the last one.</p>
      ${state.repo === 'all' ? '' : '<p style="margin-top:10px"><code>git tag v0.1 &amp;&amp; git push --tags</code></p>'}
    </div>`;
  }
  const keep = new Set(list.map((c) => c.sha + c.repo));
  let html = panel, rows = '';
  const seenLatest = new Set();
  for (const r of tagged) {
    const sections = [];
    let cur = { name: 'Unreleased', date: null, commits: [] };
    for (const c of r.commits) {
      if (c.tags.length) {
        if (cur.commits.length || cur.name !== 'Unreleased') sections.push(cur);
        // Several tags on one commit: the newest is its own release with nothing new in it.
        const names = [...c.tags].sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
        for (const n of names.slice(0, -1)) sections.push({ name: n, date: c.t, commits: [], same: names[names.length - 1] });
        cur = { name: names[names.length - 1], date: c.t, commits: [] };
      }
      cur.commits.push(c);
    }
    sections.push(cur);
    for (const s of sections) {
      const commits = s.commits.filter((c) => keep.has(c.sha + c.repo));
      if (s.name === 'Unreleased') continue; // the panel above already says what's waiting
      if (!commits.length && !(s.same && !state.q && !state.off.size)) continue;
      const id = 'r' + hash(r.name + s.name);
      const title = (state.repo === 'all' ? r.name + ' ' : '') + s.name;
      const open = state.expanded.has(id) || (!!state.q && commits.length > 0); // a search opens the releases it found something in
      const isNew = s.name === 'Unreleased', latest = !isNew && !seenLatest.has(r.name);
      if (!isNew) seenLatest.add(r.name);
      notesSource.set(id, { title, commits });
      rows += `<div class="rl-item${open ? ' is-open' : ''}${isNew ? ' is-new' : ''}">
        <button class="rl-row" data-feat="${id}" aria-expanded="${open}" ${commits.length ? '' : 'disabled'}>
          <span class="rl-name">${esc(title)}</span>${latest ? '<span class="rl-badge mono">Latest</span>' : ''}
          <span class="rl-date mono">${s.date ? esc(dLong.format(s.date)) : ''}</span>
          ${commits.length ? icon('ArrowRight01', 14) : '<i></i>'}
        </button>
        ${open ? relBody(id, commits) : ''}
      </div>`;
    }
  }
  if (rows) html += `<div class="rl-list">${rows}</div>`;
  else if (state.q) html += emptyState();
  const untagged = repos.length - tagged.length;
  if (state.repo === 'all' && untagged) html += `<p class="note" style="margin-top:0">${untagged} other repos have no tags yet.</p>`;
  return html || emptyState();
}

const relBody = (id, commits) => `<div class="rl-body">${commits.map(row).join('')}<div class="more"><button class="text-btn" data-notes="${id}">${icon('Copy01', 14)}Copy notes</button></div></div>`;
// Opening or closing one release changes only that row: its commits unfold under it (and fold away faster),
// the arrow turns, and a second click mid-way turns it round from where it is. The rest of the page is not redrawn.
function toggleRelease(btn) {
  const id = btn.dataset.feat, item = btn.closest('.rl-item'), src = notesSource.get(id);
  if (!item || !src) return false;
  const open = state.expanded.has(id) || (!!state.q && src.commits.length > 0); // same rule as renderRelease
  if (open === item.classList.contains('is-open')) return true;
  item.classList.toggle('is-open', open);
  btn.setAttribute('aria-expanded', open);
  let body = item.querySelector(':scope > .rl-body');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || !item.animate;
  // where it stands now, if it is already moving
  const moving = body?.__fold, at = moving ? getComputedStyle(body) : null;
  const from = at ? { height: at.height, opacity: at.opacity, paddingBottom: at.paddingBottom, borderTopWidth: at.borderTopWidth } : null;
  moving?.cancel();
  if (open && !body) { btn.insertAdjacentHTML('afterend', relBody(id, src.commits)); body = btn.nextElementSibling; }
  if (!body) return true;
  if (calm) { if (!open) body.remove(); return true; }
  const cs = getComputedStyle(body);
  const full = { height: body.offsetHeight + 'px', opacity: 1, paddingBottom: cs.paddingBottom, borderTopWidth: cs.borderTopWidth };
  const shut = { height: '0px', opacity: 0, paddingBottom: '0px', borderTopWidth: '0px' };
  body.style.overflow = 'hidden';
  const an = body.animate(open ? [from || shut, full] : [from || full, shut], open ? { duration: MS.quick, easing: M_EASE.quick } : { duration: MS.exit, easing: M_EASE.exit, fill: 'forwards' });
  body.__fold = an;
  an.onfinish = () => { body.__fold = null; body.style.overflow = ''; if (!open) body.remove(); };
  return true;
}

function emptyState() {
  return `<div class="empty">${ART_NO_MATCH}<h3>No commits match</h3><p>No commits in this range${state.q ? ' for that search' : ''}${state.off.size ? ' with those types hidden' : ''}.</p></div>`;
}
function hash(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }

function pane(name) {
  let el = document.getElementById('pane-' + name);
  if (!el) { el = document.createElement('section'); el.id = 'pane-' + name; el.className = 'pane'; $('#list').after(el); }
  return el;
}

// ---------- codebase: language mix, frameworks and tooling for the open repo ----------
const stacks = new Map();
async function loadStack(name) {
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
function renderStack() {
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

// Page assets sits beside the Codebase card on a repo's Overview; its media line opens the Media panel.
function renderWeight() {
  const el = $('#weight');
  // Beside Codebase: what the repo is made of.
  if (state.repo === 'all' || state.view !== 'week') { el.hidden = true; el.innerHTML = ''; return; } // Overview only
  el.hidden = false;
  mountKinds(el, ctxFor('week'));
}

// The branch switcher: after a switch, the repo's history, cart and changes all follow the new branch.
$('#meta').addEventListener('click', (e) => {
  const b = e.target.closest('[data-branch-pick]'); if (!b || state.repo === 'all') return;
  openBranchMenu(b, state.repo, async () => { state.repoState = null; await load(); refreshRepoState(); });
});
addEventListener('hashchange', closeBranchMenu);

async function refreshRepoState() {
  if (state.repo === 'all') return;
  const name = state.repo;
  loadRun(name);
  loadStack(name);
  try {
    const s = await api(`/api/x/state?repo=${encodeURIComponent(name)}`);
    state.repoState = { ...s, repo: name };
    if (state.data && state.repo === name) softHeader();
  } catch {}
}

function ctxFor(view) {
  const r = state.data.repos.find((x) => x.name === state.repo);
  return {
    repo: state.repo, view, q: state.q, range: state.range, repos: state.data.repos, remote: r?.remote || '', host: hostOf(r), commitUrl: (sha) => commitUrl(r, sha),
    pickRepo: (name) => { state.repo = name; render(); },
    go: (name, v) => { state.repo = name; state.view = v; render(); scrollTo({ top: 0 }); },
    openRun: (name) => { state.repo = name; state.view = 'week'; state.repoState = null; render(); refreshRepoState(); scrollTo({ top: 0 }); openRun(name); },
    refreshRunning: () => loadRunning(),
    openCart: (name) => { state.repo = name; state.view = 'week'; state.repoState = null; render(); refreshRepoState(); scrollTo({ top: 0 }); openPanel(); },
    onChange: () => { load(false); refreshRepoState(); },
    openSettings,
    typeOf: (() => { const m = new Map((r?.commits || []).map((c) => [c.sha, c.type])); return (sha) => m.get(sha) || null; })(),
  };
}

let lastPlace = '';
// Moving to another repo or tab cross-fades the page (the sidebar and cart stay put) with the
// browser's view transitions; plain refreshes redraw in place.
function render() {
  if (!state.data) return;
  if (state.view === 'release') state.view = 'week'; // Releases live on a repo's Overview now
  const place = state.repo + '|' + state.view;
  const moved = lastPlace && place !== lastPlace;
  // Going to a repo's Commit or Tree tab: read its data first (briefly), then switch the page once with the
  // cards already there. Before, the page faded to a skeleton and then the cards rose in: a double refresh.
  // The sidebar moves straight away so the click still answers at once.
  if (moved && (state.view === 'commit' || state.view === 'tree') && state.repo !== 'all') {
    if (waitingPlace === place) return;
    waitingPlace = place;
    renderSidebar();
    // The tab highlight glides now, not after the wait, so the click answers at once.
    for (const t of document.querySelectorAll('#viewSeg button')) setAttr(t, 'aria-selected', t.dataset.v === state.view);
    const go = () => { if (waitingPlace !== place) return; waitingPlace = null; if (state.repo + '|' + state.view === place) renderMoved(); };
    Promise.race([state.view === 'tree' ? prefetchTree(state.repo) : prefetchChanges(state.repo), new Promise((r) => setTimeout(r, 900))]).then(go);
    return;
  }
  waitingPlace = null;
  if (moved) return renderMoved();
  renderNow();
}
let waitingPlace = null;
function renderMoved() {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden) {
    const vt = pageMove = document.startViewTransition(() => renderNow());
    // a second move before this one has faded in skips it (the browser's own rule); that is not an error
    vt.ready?.catch(() => {});
    vt.finished?.finally(() => { if (pageMove === vt) pageMove = null; });
    return;
  }
  renderNow();
}
// While the page cross-fades the browser shows pictures of it, and a click lands on those pictures, not on
// a button: it used to be dropped (a quarter of a second after every move). Now a press during the fade
// ends the fade at once and the click goes to whatever is really under the pointer.
let pageMove = null, pressedAt = 0;
addEventListener('pointerdown', (e) => {
  if (!pageMove || e.target !== document.documentElement) return;
  pressedAt = performance.now(); pageMove.skipTransition();
}, true);
addEventListener('click', (e) => {
  if (!e.isTrusted || e.target !== document.documentElement || performance.now() - pressedAt > 1500) return;
  pressedAt = 0;
  const pass = () => { const el = document.elementFromPoint(e.clientX, e.clientY); if (el && el !== document.documentElement && el !== document.body) { el.focus?.({ preventScroll: true }); el.click(); } };
  if (pageMove) pageMove.finished.then(pass, pass); else pass();
}, true);
function renderNow() {
  if (!state.data) return;
  writeHash();
  lastPlace = state.repo + '|' + state.view;
  renderSidebar();
  renderHeader();
  { const r = state.data.repos.find((x) => x.name === state.repo); setPanelRoute({ repo: state.repo, view: state.view, remote: r?.remote || '', provider: r?.provider || '' }, () => { homePushed(); refreshRepoState(); load(false); }); }
  const v = state.view;
  const main = document.querySelector('.main');
  for (const x of VIEWS) main.classList.toggle('is-' + x, x === v);
  main.classList.toggle('is-home', isHome());
  main.classList.toggle('is-searching', !!state.q); // while searching, only the matching changes show
  const homeEl = $('#home');
  homeEl.hidden = !isHome();
  if (isHome()) { $('#scopeSeg').classList.add('is-off'); mountHome(homeEl, ctxFor('home')); for (const x of PANE_VIEWS) { const el = document.getElementById('pane-' + x); if (el) el.hidden = true; } return; }
  main.classList.toggle('is-pane', PANE_VIEWS.includes(v));
  $('#q').placeholder = state.repo === 'all' && (v === 'commit' || v === 'tree') ? 'Find a repo' : v === 'commit' ? 'Filter files' : v === 'tree' ? 'Find in tree' : 'Search changes';
  // Nothing to search in a repo with no commits yet (unless a search is already typed).
  { const r = state.data.repos.find((x) => x.name === state.repo); $('.search').hidden = !state.q && ['week', 'release'].includes(v) && state.repo !== 'all' && !(r?.commits?.length); }
  for (const x of PANE_VIEWS) { const el = document.getElementById('pane-' + x); if (el) el.hidden = x !== v; }
  $('#list').hidden = PANE_VIEWS.includes(v);
  $('#scopeSeg').classList.toggle('is-off', !(v === 'tree' && state.repo !== 'all'));
  if (PANE_VIEWS.includes(v)) {
    const el = pane(v);
    el.hidden = false;
    if (v === 'readme') return mountReadme(el);
    if (v === 'settings') return openSettingsPane(el);
    if (v === 'about') return openAboutPane(el);
    if (state.repo === 'all') return pickRepoPane(el, v);
    if (v === 'commit') return mountCommit(el, ctxFor(v));
    if (v === 'tree') return mountTree(el, ctxFor(v));
  }
  const list = visible();
  renderStats(list);
  renderStack();
  renderWeight();
  // The chart card is hidden on every page today (stylesheet), so its legend and bars aren't built for nothing.
  // If it is shown again, it draws here and whenever its box gets a size (the observer below).
  if (chartShown()) { renderLegend(); renderChart(list); }
  notesSource = new Map();
  const listEl = $('#list');
  listEl.classList.toggle('all-repos', state.repo === 'all');
  // A repo's Overview ends with its releases, across all time; the commit by commit list lives in Tree.
  listEl.innerHTML = v === 'week' ? (state.repo !== 'all' ? `<h2 class="ov-h">Releases</h2>${renderRelease(allCommits().filter(matches))}` : renderWeek(list)) : renderRelease(list);
}

// Settings is its own page. Commit and Home can open it at a section.
let settingsSection = '', meta = null;
function openSettings(section = '') {
  if (!GLOBAL_VIEWS.includes(state.view)) state.lastView = state.view;
  settingsSection = section; state.view = 'settings'; render(); if (!section) scrollTo({ top: 0 });
}
async function openSettingsPane(el) {
  if (!meta) meta = await api('/api/update').catch(() => ({})).then((u) => ({ version: u.current || '' }));
  const section = settingsSection; settingsSection = '';
  await mountSettings(el, { ...meta, section, onChange: () => refreshCommit(), onRepos: () => load(false) });
}

function openAbout() {
  if (!GLOBAL_VIEWS.includes(state.view)) state.lastView = state.view;
  state.view = 'about'; render(); scrollTo({ top: 0 });
}
async function openAboutPane(el) {
  if (!meta) { meta = await api('/api/update').catch(() => ({})).then((u) => ({ version: u.current || '' })); renderHeader(); }
  mountAbout(el, meta);
}

function pickRepoPane(el, v) {
  const what = { commit: 'commit changes in', tree: 'see the tree of' }[v];
  const all = v === 'commit' ? state.data.repos.filter((r) => r.dirty).sort((a, b) => b.dirty - a.dirty) : state.data.repos;
  // Here the search box finds a repo by name.
  const q = (state.q || '').trim().toLowerCase();
  const repos = q ? all.filter((r) => r.name.toLowerCase().includes(q)) : all;
  if (q && all.length && !repos.length) {
    el.innerHTML = `<div class="empty">${ART_NO_MATCH}<h3>No repos match</h3><p>None of your ${v === 'commit' ? 'repos with changes' : 'repos'} is called “${esc(state.q.trim())}”. Here the search looks at repo names.</p></div>`;
    el.onclick = null;
    return;
  }
  el.innerHTML = repos.length ? `<p class="note">Pick a repo to ${what}.</p><div class="cm-repos">${repos.map((r) => `<button class="cm-repo" data-pickrepo="${esc(r.name)}">
      <span class="feat-name">${hit(r.name)}</span><span class="mono muted">${v === 'commit' ? `${r.dirty} uncommitted file${r.dirty > 1 ? 's' : ''}` : `${fmt.format(r.commits.length)} commits · ${r.last ? ago(r.last) : ''}`}</span>${icon('ArrowRight01', 14)}
    </button>`).join('')}</div>` : `<div class="empty">${ART_ALL_CLEAN}<h3>Everything is committed</h3><p>None of your repos has uncommitted changes.</p></div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-pickrepo]'); if (b) { el.onclick = null; state.repo = b.dataset.pickrepo; render(); refreshRepoState(); } };
}

// ---------- notes ----------
function notes(id) {
  const src = notesSource.get(id);
  if (!src) return;
  let md = `## ${src.title}\n`;
  for (const t of TYPES) {
    const cs = src.commits.filter((c) => c.type === t);
    if (!cs.length) continue;
    md += `\n### ${NOTES_LABEL[t]}\n`;
    for (const c of cs) md += `- ${c.text || c.subject}${state.repo === 'all' ? ` (${c.repo})` : ''} \`${c.sha.slice(0, 7)}\`\n`;
  }
  navigator.clipboard.writeText(md).then(() => toast('Release notes copied'), () => toast('Couldn’t copy', { type: 'error' }));
}
// ---------- events ----------
$('#searchIcon').innerHTML = icon('Search01', 15);
// Run: the project's own commands. The button says "Running" with a live dot while any of them is.
function paintRunBtn() {
  const b = $('#runBtn'), repo = state.repo;
  b.hidden = repo === 'all' || GLOBAL_VIEWS.includes(state.view);
  const n = running(repo).length;
  b.classList.toggle('is-live', n > 0);
  setHTML(b, n ? `<i class="run-dot" aria-hidden="true"></i><span>Running${n > 1 ? ` ${n}` : ''}</span>` : `${icon('Play', 15)}<span>Run</span>`);
  b.title = n ? running(repo).map((j) => j.label).join(', ') : 'Run this project';
}
onRunChange((repo) => { if (repo === state.repo) paintRunBtn(); });
onRunningChange(() => { paintRunDots(); if (isHome()) render(); });
loadRunning();
setInterval(() => { if (!document.hidden) loadRunning(); }, 5000);
$('#runBtn').addEventListener('click', () => openRun(state.repo));
$('#stats').addEventListener('mousemove', statsHover);
$('#stats').addEventListener('mouseleave', statsHover);
// Keep the dot honest when something stops on its own (a build finishing) while the panel is closed.
setInterval(() => { if (state.repo !== 'all' && running(state.repo).length && !document.hidden) loadRun(state.repo); }, 5000);
$('#projectBtn').innerHTML = icon('Settings02', 16);
const projectSettings = () => openProjectSettings(state.repo, { learned: learnedStyle(state.repo), onChange: () => applyStyle(state.repo) });
$('#projectBtn').addEventListener('click', projectSettings);
addEventListener('staged:project-settings', projectSettings);
$('#readmeLink').innerHTML = icon('BookOpen01', 15);
$('#readmeLink').title = 'README'; $('#readmeLink').setAttribute('aria-label', 'README');
$('#settingsLink').innerHTML = `${icon('Settings02', 15)}<span>Settings</span>`;
$('#settingsLink').addEventListener('click', () => openSettings());
$('#aboutLink').innerHTML = icon('InformationCircle', 15);
$('#aboutLink').title = 'About'; $('#aboutLink').setAttribute('aria-label', 'About');
try { if (localStorage.getItem('staged.sidebar') === 'compact') document.body.classList.add('side-compact'); } catch {}
$('#aboutLink').addEventListener('click', openAbout);
initUpdates(document.querySelector('.side'));
initMotionSystem();
initSegs();
initFluidHover($('#repos'));
$('#readmeLink').addEventListener('click', () => { if (!GLOBAL_VIEWS.includes(state.view)) state.lastView = state.view; state.view = 'readme'; render(); scrollTo({ top: 0 }); });

$('#repos').addEventListener('input', (e) => {
  if (e.target.id !== 'repoFilter') return;
  state.sideQ = e.target.value.trim();
  const q = state.sideQ.toLowerCase();
  let any = false;
  for (const b of $('#repos').querySelectorAll('.repo-list [data-repo]')) { const show = !q || b.dataset.repo.toLowerCase().includes(q); b.hidden = !show; any ||= show; }
  $('#repos').querySelector('.side-empty').hidden = any;
});
$('#repos').addEventListener('keydown', (e) => {
  if (e.target.id !== 'repoFilter') return;
  if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input', { bubbles: true })); e.target.blur(); }
  if (e.key === 'Enter') { const first = $('#repos').querySelector('.repo-list [data-repo]:not([hidden])'); if (first) first.click(); }
});
$('#repos').addEventListener('click', (e) => {
  if (e.target.closest('[data-home]')) { goHome(); return; }
  const b = e.target.closest('[data-repo]');
  if (!b) return;
  state.repo = b.dataset.repo;
  if (GLOBAL_VIEWS.includes(state.view)) state.view = state.lastView && !GLOBAL_VIEWS.includes(state.lastView) ? state.lastView : 'week';
  state.open.clear(); state.expanded.clear();
  state.repoState = null;
  render();
  refreshRepoState();
  scrollTo({ top: 0 });
});
function goHome() {
  state.repo = 'all'; state.view = 'week'; state.repoState = null; state.open.clear(); state.expanded.clear();
  render(); scrollTo({ top: 0, behavior: 'smooth' });
}
$('#brandHome').addEventListener('click', (e) => { e.preventDefault(); goHome(); });
// Pushing happens in the side panel (hold to push). This button brings the panel back after you close it.
$('#pushBtn').addEventListener('click', () => { closeDock(); openPanel(); });
$('#newRepoBtn').addEventListener('click', (e) => openNewRepo(e.currentTarget, async (name) => {
  await load(false);
  const r = (state.data?.repos || []).find((x) => x.name === name || x.name.startsWith(name + ' ('));
  if (r) { state.repo = r.name; state.view = 'commit'; state.repoState = null; render(); refreshRepoState(); scrollTo({ top: 0 }); const tryOpen = (n = 0) => { const pb = $('#ghPutBtn'); if (pb.hidden || !pb.offsetWidth) { if (n < 30) setTimeout(() => tryOpen(n + 1), 100); return; } openGithub(pb, r.name, afterGithub); }; tryOpen(); }
}));
// Once a repo is on GitHub, read the repos again so the header shows its GitHub link.
const afterGithub = async () => { await load(false); state.repoState = null; refreshRepoState(); };
$('#ghPutBtn').addEventListener('click', (e) => openGithub(e.currentTarget, state.repo, afterGithub));
addEventListener('hashchange', closeGithub);
addEventListener('hashchange', closeNewRepo);
initPalette((q) => {
  const items = [];
  const repos = state.data ? state.data.repos : [];
  const goRepo = (name, view) => () => { state.repo = name; if (view) state.view = view; else if (GLOBAL_VIEWS.includes(state.view)) state.view = 'week'; state.repoState = null; render(); refreshRepoState(); scrollTo({ top: 0 }); };
  items.push({ group: 'Go to', label: 'Home', hint: 'what is waiting, across every repo', run: goHome });
  items.push({ group: 'Actions', label: "Open this week's statement", hint: 'every push this week, added up', run: () => setTimeout(() => (isHome() ? showWeek() : openStatement()), 200) });
  items.push({ group: 'Actions', label: soundOn() ? 'Turn sounds off' : 'Turn sounds on', hint: 'commit and push sounds', run: () => { setSound(!soundOn()); toast(soundOn() ? 'Sounds on' : 'Sounds off'); } });
  items.push({ group: 'Go to', label: 'Settings', hint: 'Repos, sound, updates', run: () => openSettings() });
  items.push({ group: 'Actions', label: "What's new", hint: 'what changed in this version', run: () => setTimeout(openNotes, 200) });
  items.push({ group: 'Actions', label: 'Replay the last update', hint: 'watch the update screen again, nothing is installed', run: () => setTimeout(replayUpdate, 200) });
  if (state.repo !== 'all') {
    items.push({ group: 'Actions', label: 'Shrink media', hint: `${state.repo}: heavy images and videos`, run: () => setTimeout(() => openMedia(state.repo, ctxFor('week')), 200) });
    items.push({ group: 'Run', label: 'Run…', hint: `${state.repo}: all its commands`, run: () => setTimeout(() => openRun(state.repo), 200) });
    for (const c of runCache(state.repo)?.commands || []) items.push({ group: 'Run', label: `Run ${c.label}`, hint: c.cmd, run: () => { runCommand(state.repo, c.id); toast(`Running ${c.label}${c.kind === 'serve' ? '. The page opens when it’s ready.' : ''}`); } });
  }
  if (state.repo !== 'all') items.push({ group: 'Actions', label: 'Rename last commit', hint: `${state.repo}: change its message, even after a push`, run: () => setTimeout(() => renameLast(state.repo), 200) });
  if (state.repo !== 'all') items.push({ group: 'Go to', label: 'Project settings', hint: `${state.repo}: commit message style`, run: projectSettings });
  items.push({ group: 'Go to', label: 'README', hint: 'how staged works', run: () => { state.view = 'readme'; render(); scrollTo({ top: 0 }); } });
  items.push({ group: 'Go to', label: 'About', hint: 'who makes staged, and buy me a coffee', run: openAbout });
  for (const r of repos) items.push({ group: 'Repos', label: r.name, hint: r.dirty ? `${r.dirty} uncommitted` : r.last ? ago(r.last) : '', run: goRepo(r.name) });
  const views = [['week', 'Overview'], ['tree', 'Tree'], ['commit', 'Commit']];
  for (const [v, label] of views) items.push({ group: 'Views', label, hint: state.repo === 'all' ? '' : state.repo, run: () => { state.view = v; render(); } });
  const cur = repos.find((r) => r.name === state.repo);
  if (cur) {
    items.push({ group: 'Actions', label: `New release of ${cur.name}`, run: () => openRelease(cur, () => load(false)) });
    items.push({ group: 'Actions', label: `Write changelog for ${cur.name}`, run: () => openChangelog(cur, () => load(false)) });
    if (state.repoState?.ahead) items.push({ group: 'Actions', label: `Push ${cur.name}`, hint: `${state.repoState.ahead} to push`, boost: 1, run: () => $('#pushBtn').click() });
  }
  for (const r of repos.filter((x) => x.dirty)) items.push({ group: 'Actions', label: `Commit changes in ${r.name}`, hint: `${r.dirty} files`, run: goRepo(r.name, 'commit') });
  if (q.length >= 2) {
    let n = 0;
    for (const r of repos) for (const c of r.commits) {
      if (n >= 30) break;
      if (c.subject.toLowerCase().includes(q) || c.sha.startsWith(q)) { n++; items.push({ group: 'Commits', label: c.subject, hint: `${r.name} · ${ago(c.t)}`, run: () => { state.repo = r.name; state.view = 'week'; state.range = 'all'; state.q = c.sha.slice(0, 7); $('#q').value = state.q; render(); } }); }
    }
  }
  return items;
});
$('#viewSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { state.view = b.dataset.v; render(); } });
$('#viewSeg').addEventListener('keydown', (e) => {
  const current = e.target.closest('[role="tab"]');
  if (!current) return;
  const tabs = [...document.querySelectorAll('#viewSeg [role="tab"]')];
  const at = tabs.indexOf(current);
  const next = e.key === 'ArrowRight' ? (at + 1) % tabs.length
    : e.key === 'ArrowLeft' ? (at - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
  if (next < 0) return;
  e.preventDefault();
  tabs[next].focus();
  tabs[next].click();
});
$('#rangeSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) { state.range = b.dataset.r; render(); } });
$('#legend').addEventListener('click', (e) => {
  const b = e.target.closest('[data-type]');
  if (!b) return;
  const t = b.dataset.type;
  if (e.altKey || e.metaKey) { state.off = new Set(TYPES.filter((x) => x !== t)); }
  else state.off.has(t) ? state.off.delete(t) : state.off.add(t);
  if (state.off.size === TYPES.length) state.off.clear();
  render();
});
let qT;
$('#q').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { state.q = e.target.value.trim(); fluid(render); }, 120); });
$('#list').addEventListener('click', (e) => {
  const t = e.target.closest('[data-toggle]');
  if (t) { const id = t.dataset.toggle; state.open.has(id) ? state.open.delete(id) : state.open.add(id); render(); return; }
  const n = e.target.closest('[data-notes]');
  if (n) { notes(n.dataset.notes); return; }
  const f = e.target.closest('[data-feat]');
  if (f) { const k = f.dataset.feat; state.expanded.has(k) ? state.expanded.delete(k) : state.expanded.add(k); if (!toggleRelease(f)) render(); return; }
  const st = e.target.closest('[data-story]');
  if (st) { const f = featureIndex.get(st.dataset.story); if (f) openStory(f.name, f.commits, f.repo); return; }
  const repo = state.data.repos.find((r) => r.name === state.repo);
  if (e.target.closest('[data-release]') && repo) return openRelease(repo, () => load(false));
  if (e.target.closest('[data-publish]') && repo) return openRelease(repo, () => load(false), e.target.closest('[data-publish]').dataset.publish);
  if (e.target.closest('[data-changelog]') && repo) return openChangelog(repo, () => load(false));
});
addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'r' && !e.metaKey && !e.ctrlKey) refreshAll();
});
// Redraw the chart whenever its box changes size: the window, or the cart opening beside it.
let rT, chartW = 0;
const chartShown = () => getComputedStyle($('#chart').parentElement).display !== 'none'; // style only, no layout
new ResizeObserver(([e]) => {
  const w = Math.round(e.contentRect.width);
  if (!w || w === chartW) return;
  chartW = w; clearTimeout(rT);
  rT = setTimeout(() => { if (state.data && !$('#chart').closest('[hidden]')) { renderLegend(); renderChart(visible()); } }, 60);
}).observe($('#chart'));
// Coming back to staged re-reads everything once. On the Commit tab the repos and the changes are read
// together and painted in one go (they used to land one after the other: a double refresh).
let refreshing = null;
function refreshAll() {
  if (refreshing) return refreshing;
  const changes = state.view === 'commit' ? refreshCommit({ hold: true }) : (refreshCart(), null);
  refreshing = load(false, changes).finally(() => { refreshing = null; });
  return refreshing;
}
addEventListener('focus', () => { if (state.data) refreshAll(); });

readHash();
refreshRepoState();
bootSkeleton();
load(false);

// Before the repos are read, every part of the page shows its own shape in grey (no "Reading…" text,
// and no flash of the wrong screen): the sidebar rows, the title, and Home or the list.
function bootSkeleton() {
  const row = (w) => `<div class="sk-repo sk-box" aria-hidden="true"><i class="sk" style="width:${w}%"></i><i class="sk sk-s" style="width:${w - 30}%"></i></div>`;
  $('#repos').innerHTML = [62, 54, 70, 48, 58, 66].map(row).join('');
  $('#title').innerHTML = '<i class="sk sk-h1 sk-box" aria-hidden="true"></i>';
  if (isHome()) {
    const main = document.querySelector('.main');
    main.classList.add('is-home');
    $('#home').hidden = false;
    homeSkeleton($('#home'));
    for (const x of PANE_VIEWS) { const el = document.getElementById('pane-' + x); if (el) el.hidden = true; }
  } else $('#list').innerHTML = `<div class="sk-list sk-box" aria-busy="true">${[70, 52, 64, 46, 58].map((w) => `<div class="sk-row"><i class="sk sk-ic"></i><i class="sk" style="width:${w}%"></i><i class="sk" style="width:60px;margin-left:auto"></i></div>`).join('')}</div>`;
}
// When a skeleton is replaced by the real thing, the real thing fades in over it instead of popping.
new MutationObserver((recs) => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const r of recs) {
    if (!r.removedNodes.length || !r.addedNodes.length) continue; // most changes on the page end here
    let sk = false;
    for (const n of r.removedNodes) if (n.classList?.contains('sk-box')) { sk = true; break; }
    if (!sk) continue;
    for (const n of r.addedNodes) if (n.nodeType === 1 && !n.classList.contains('sk-box')) n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.quick, easing: M_EASE.quick });
  }
}).observe(document.body, { childList: true, subtree: true });

// ---------- live reload ----------
// When staged's own files change (or it restarts after an update), refresh without losing your place.
// If you're typing or have a dialog open, wait until you're done.
(() => {
  if (!('EventSource' in window)) return;
  let boot = null, pending = false;
  const busy = () => document.querySelector('.modal-wrap, .pal-wrap, .upv.is-busy') || (document.activeElement?.matches('input, textarea') && document.activeElement.value);
  // Never loop: after 3 automatic reloads in 20 seconds, stop and wait for a manual refresh.
  const looping = () => {
    try {
      const now = Date.now(), recent = JSON.parse(sessionStorage.getItem('staged-reloads') || '[]').filter((t) => now - t < 20000);
      if (recent.length >= 3) { console.warn('staged: skipped an automatic reload (too many in a row)'); return true; }
      sessionStorage.setItem('staged-reloads', JSON.stringify([...recent, now]));
    } catch {}
    return false;
  };
  const reload = () => {
    if (looping()) return;
    if (busy()) { if (!pending) { pending = true; const t = setInterval(() => { if (!busy()) { clearInterval(t); location.reload(); } }, 1500); } return; }
    location.reload();
  };
  const es = new EventSource('/api/live');
  es.addEventListener('hello', (e) => { const id = JSON.parse(e.data); if (boot && boot !== id) reload(); boot = id; });
  es.addEventListener('change', (e) => {
    const { file } = JSON.parse(e.data);
    // An update is under way: its files are changing and staged is about to restart. The update screen
    // reloads the page itself when the new staged is up, so nothing here should be swapped in between.
    if (document.querySelector('.upv.is-busy')) return;
    if (/\.css$/.test(file)) {
      // The new sheet loads beside the old one and replaces it only once it has arrived. If staged is
      // down at that moment the old one simply stays, so the page can never be left without its styles.
      for (const l of document.querySelectorAll('link[rel="stylesheet"]:not([data-next])')) {
        const next = l.cloneNode();
        next.dataset.next = '1'; next.href = l.href.replace(/(\?.*)?$/, `?v=${Date.now()}`);
        next.onload = () => { delete next.dataset.next; l.remove(); };
        next.onerror = () => next.remove();
        l.after(next);
      }
      return;
    }
    reload();
  });
})();
