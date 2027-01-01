// The app's entry: attaches the events, then reads the address and the repos. The order of the statements below
// is the order the app starts in. Each part of the shell lives in shell/.
import { icon } from './icons.js';
import './fluent.js'; // not used here: it asks for its emoji images as it loads, and that stays ahead of the files below
import { openNewRepo, closeNewRepo } from './newrepo.js';
import { openGithub, closeGithub } from './github.js';
import { refreshCommit, openPanel, refreshCart } from './commit-view.js';
import { homeSkeleton } from './today.js';
import { openRun, loadRun, running, onRunChange, loadRunning, onRunningChange } from './run.js';
import { initUpdates } from './update.js';
import { initSegs, initFluidHover, initMotionSystem, MS, EASE as M_EASE } from './motion.js';
import { initPalette } from './palette.js';
import { openStory, openRelease, openChangelog } from './release.js';
import { closeDock } from './ui.js';
import { TYPES, $, PANE_VIEWS, GLOBAL_VIEWS, isHome, state, readHash, visible } from './shell/core.js';
import { paintRunDots } from './shell/sidebar.js';
import { paintRunBtn } from './shell/header.js';
import { statsHover, renderLegend, renderChart } from './shell/overview.js';
import { featureIndex, toggleRelease, notes } from './shell/commit-list.js';
import { fluid } from './shell/search-motion.js';
import { load, refreshRepoState, render, openSettings, openAbout, projectSettings, goHome } from './shell/view.js';
import { paletteItems } from './shell/palette-items.js';
import { liveReload } from './shell/live-reload.js';

// ---------- events ----------
$('#searchIcon').innerHTML = icon('Search01', 15);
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
initPalette(paletteItems);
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

liveReload();
