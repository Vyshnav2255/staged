// The page header: title, branch, the buttons at the right, the tabs' selected state and the Run button.
import { icon } from '../icons.js';
import { githubButton } from '../github.js';
import { homeHeadline } from '../today.js';
import { running } from '../run.js';
import { MS, EASE as M_EASE } from '../motion.js';
import { branchButton } from '../branch.js';
import { hostOf, esc, syncDock } from '../ui.js';
import { $, GLOBAL_VIEWS, isHome, state, currentRepos, setHTML, setAttr } from './core.js';

export function renderHeader() {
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
// The header again, after something arrived late (how far ahead the repo is). A button that appears then
// fades in, and the buttons it pushes aside slide over instead of jumping.
export function softHeader() {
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

// Run: the project's own commands. The button says "Running" with a live dot while any of them is.
export function paintRunBtn() {
  const b = $('#runBtn'), repo = state.repo;
  b.hidden = repo === 'all' || GLOBAL_VIEWS.includes(state.view);
  const n = running(repo).length;
  b.classList.toggle('is-live', n > 0);
  setHTML(b, n ? `<i class="run-dot" aria-hidden="true"></i><span>Running${n > 1 ? ` ${n}` : ''}</span>` : `${icon('Play', 15)}<span>Run</span>`);
  b.title = n ? running(repo).map((j) => j.label).join(', ') : 'Run this project';
}
