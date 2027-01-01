// The sidebar: Home and the repo list, each repo's commits ready count, and its status line while something runs.
import { icon } from '../icons.js';
import { runningAll } from '../run.js';
import { hostOf, esc, ago } from '../ui.js';
import { $, GLOBAL_VIEWS, state } from './core.js';

// ---------- render: chrome ----------
export function renderSidebar() {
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
export function paintRunDots() {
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
