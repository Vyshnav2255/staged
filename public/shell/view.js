// Which page is on screen: reading the repos, moving between repos and tabs, and mounting the page for each one.
// The listeners here (branch switcher, presses during a page fade) are attached when this file loads,
// which is before anything in app.js runs.
import { icon } from '../icons.js';
import { mountCommit, prefetchChanges, refreshCommit, setPanelRoute, openPanel, applyStyle, learnedStyle } from '../commit-view.js';
import { mountTree, prefetchTree } from '../tree.js';
import { mountKinds } from '../health.js';
import { mountHome, homePushed } from '../today.js';
import { mountReadme } from '../readme.js';
import { mountAbout } from '../about.js';
import { mountSettings } from '../settings.js';
import { openProjectSettings } from '../project.js';
import { openRun, loadRun, loadRunning } from '../run.js';
import { openBranchMenu, closeBranchMenu } from '../branch.js';
import { api, hostOf, commitUrl, esc, ago } from '../ui.js';
import { ART_ERROR, ART_NO_MATCH, ART_ALL_CLEAN } from '../empty-art.js';
import { $, fmt, VIEWS, PANE_VIEWS, GLOBAL_VIEWS, isHome, state, writeHash, allCommits, matches, visible, setAttr } from './core.js';
import { renderSidebar } from './sidebar.js';
import { renderHeader, softHeader } from './header.js';
import { renderStats, renderLegend, renderChart, loadStack, renderStack, chartShown } from './overview.js';
import { hit, resetNotes, renderWeek, renderRelease } from './commit-list.js';

// ---------- data ----------
// `also` is another read to wait for (the Commit tab's changes), so the page repaints once with both.
export async function load(_, also) {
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

function pane(name) {
  let el = document.getElementById('pane-' + name);
  if (!el) { el = document.createElement('section'); el.id = 'pane-' + name; el.className = 'pane'; $('#list').after(el); }
  return el;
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

export async function refreshRepoState() {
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

export function ctxFor(view) {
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
export function render() {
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
  resetNotes();
  const listEl = $('#list');
  listEl.classList.toggle('all-repos', state.repo === 'all');
  // A repo's Overview ends with its releases, across all time; the commit by commit list lives in Tree.
  listEl.innerHTML = v === 'week' ? (state.repo !== 'all' ? `<h2 class="ov-h">Releases</h2>${renderRelease(allCommits().filter(matches))}` : renderWeek(list)) : renderRelease(list);
}

// Settings is its own page. Commit and Home can open it at a section.
let settingsSection = '', meta = null;
export function openSettings(section = '') {
  if (!GLOBAL_VIEWS.includes(state.view)) state.lastView = state.view;
  settingsSection = section; state.view = 'settings'; render(); if (!section) scrollTo({ top: 0 });
}
async function openSettingsPane(el) {
  if (!meta) meta = await api('/api/update').catch(() => ({})).then((u) => ({ version: u.current || '' }));
  const section = settingsSection; settingsSection = '';
  await mountSettings(el, { ...meta, section, onChange: () => refreshCommit(), onRepos: () => load(false) });
}

export function openAbout() {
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

export const projectSettings = () => openProjectSettings(state.repo, { learned: learnedStyle(state.repo), onChange: () => applyStyle(state.repo) });
export function goHome() {
  state.repo = 'all'; state.view = 'week'; state.repoState = null; state.open.clear(); state.expanded.clear();
  render(); scrollTo({ top: 0, behavior: 'smooth' });
}
