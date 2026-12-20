// Home: anything waiting to be committed, pushed or pulled first, then what's running, then how
// your week is going and your last six months at a glance. Details live in each repo's own views.
import { icon } from './icons.js';
import { emo, emojify } from './fluent.js';
import { esc, ago, api, hostOf, toast, modal, reducedMotion } from './ui.js';
import { openStatement } from './commit-view.js';
import { runningAll } from './run.js';
import { animate, SPRING, MS, EASE } from './motion.js';

const DAY = 864e5;
// Our springs (motion.js): cards glide, new ones rise, cleared ones fold away.
const GLIDE = SPRING.smooth, RISE = SPRING.smooth;
let host = null, ctx = null, data = null, loadedAt = 0, painted = {}, upTick = null;
let shownCount = -1, clearIsNew = false, busy = false, again = false, dayPanel = null;
// Each dirty repo's commit plan, from the same grouping rules the Commit screen uses.
const plans = new Map();
// Repos folded shut in Waiting on you, remembered between visits.
const folded = new Set((() => { try { return JSON.parse(localStorage.getItem('staged.home.folded') || '[]'); } catch { return []; } })());
const saveFolded = () => { try { localStorage.setItem('staged.home.folded', JSON.stringify([...folded])); } catch {} };

export function mountHome(el, context) {
  host = el; ctx = context;
  if (!host.dataset.homeBound) {
    host.addEventListener('click', onClick);
    host.dataset.homeBound = '1';
  }
  draw();
  if (Date.now() - loadedAt > 3000) load();
}

async function load() {
  loadedAt = Date.now();
  try { data = await api('/api/x/today'); } catch (e) { data = { error: e.message || 'Unknown error', repos: null }; }
  draw();
  loadPlans();
}

// All plans are read at once and drawn together, so the ledger settles in one move, not one per repo.
async function loadPlans() {
  const todo = [];
  for (const r of data?.repos || []) {
    if (!r.dirty) { plans.delete(r.name); continue; }
    const key = `${r.dirty}:${r.oldest}`;
    if (plans.get(r.name)?.key === key) continue;
    plans.set(r.name, { key, loading: true });
    todo.push(api(`/api/changes?repo=${encodeURIComponent(r.name)}`).then((d) => {
      const g = d.groups || [];
      plans.set(r.name, { key, groups: g.map((x) => ({ emoji: x.emoji || '', name: x.gitmoji || x.title || 'Changes', files: (x.files || []).length })) });
    }, () => { plans.set(r.name, { key, failed: true }); }));
  }
  if (todo.length) { await Promise.all(todo); draw(); }
}

const dayAt = (base, add = 0) => { const d = new Date(base); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + add); return d.getTime(); };
const plural = (n, w, ws = w + 's') => `${n} ${n === 1 ? w : ws}`;
const fmt = new Intl.NumberFormat('en');
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const dayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const monthName = new Intl.DateTimeFormat('en-GB', { month: 'short' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const span = (t) => ago(t).replace(' ago', '');

function activity() {
  const all = (ctx.repos || []).flatMap((r) => r.commits);
  const byDay = new Map();
  for (const c of all) { const k = dayAt(c.t); byDay.set(k, (byDay.get(k) || 0) + 1); }
  const today = dayAt(Date.now());
  let streak = 0, d = byDay.get(today) ? today : dayAt(today, -1);
  while (byDay.get(d)) { streak++; d = dayAt(d, -1); }
  const ws = dayAt(today, -((new Date(today).getDay() + 6) % 7));
  const into = Date.now() - ws, lws = dayAt(ws, -7);
  const week = all.filter((c) => c.t >= ws);
  const lastWeek = all.filter((c) => c.t >= lws && c.t < lws + into);
  const weeks = Array.from({ length: 12 }, (_, i) => { const a = dayAt(ws, -7 * (11 - i)), b = dayAt(a, 7); return all.filter((c) => c.t >= a && c.t < b).length; });
  const last = all.reduce((m, c) => (!m || c.t > m.t ? c : m), null);
  return { byDay, today, streak, week, lastWeek, weeks, ws, last };
}

// ---------- headline: what's waiting, said in one line ----------
// app.js shows this as the page title on Home; until the repos are read it falls back to a greeting.
export function homeHeadline() {
  if (!data || data.error) return null;
  const list = waitList();
  const ready = list.reduce((s, r) => s + (plans.get(r.name)?.groups?.length || 0), 0);
  const dirtyRepos = list.filter((r) => r.dirty).length;
  const push = list.reduce((s, r) => s + (r.ahead || 0), 0);
  const pull = list.reduce((s, r) => s + (r.behind || 0), 0);
  const title = !list.length ? 'Everything is saved'
    : ready ? `${plural(ready, 'commit')} ready in ${plural(dirtyRepos, 'repo')}`
    : dirtyRepos ? `${plural(list.reduce((s, r) => s + (r.dirty || 0), 0), 'file')} to commit`
    : push ? `${plural(push, 'commit')} to push` : `${plural(pull, 'commit')} to pull`;
  const sub = [];
  if (list.length && (ready || dirtyRepos) && push) sub.push(`${push} waiting to push`);
  if (pull && (ready || dirtyRepos || push)) sub.push(`${pull} to pull`);
  if (!list.length) sub.push('every repo is committed and pushed');
  return { title, sub: sub.join(' · ') };
}

// ---------- waiting on you: one ledger, a block per repo, a line per ready commit ----------
const head = (title, count = '', extra = '') => `<div class="home-head"><h3 class="h-sub">${title}</h3>${count !== '' ? `<span class="hx-count">${count}</span>` : ''}${extra}</div>`;

function waiting() {
  if (!data) return waitSkeleton();
  if (data.error) {
    return `${head('Waiting on you')}<div class="home-clear is-error">${icon('Alert02', 16)}<span>Couldn't read your repos, so this can't say what's waiting.</span><button class="text-btn bordered sm" data-retry>${icon('Refresh', 13)}Try again</button></div>`;
  }
  const list = waitList();
  if (!list.length) return '';
  const first = list[0]?.name;
  let ready = 0, files = 0;
  const block = (r) => {
    const old = r.oldest && Date.now() - r.oldest > DAY;
    const repo = (ctx.repos || []).find((x) => x.name === r.name);
    const h = hostOf(repo);
    const p = plans.get(r.name);
    const groups = p?.groups || [];
    ready += groups.length; files += groups.reduce((s, g) => s + g.files, 0);
    const lines = !r.dirty ? ''
      : groups.length ? `<ul class="hx-lines">${groups.slice(0, 6).map((g) => `<li><span class="hx-em" aria-hidden="true">${emo(g.emoji || '•')}</span><span class="hx-cname" title="${esc(g.name)}">${esc(g.name)}</span><i class="hx-leader" aria-hidden="true"></i><span class="hx-files">${plural(g.files, 'file')}</span></li>`).join('')}${groups.length > 6 ? `<li class="hx-more"><span></span><span>and ${groups.length - 6} more</span></li>` : ''}</ul>`
      : p?.failed ? `<p class="hx-note">${plural(r.dirty, 'file')} changed</p>` : skLines(Math.min(r.dirty, 4));
    const notes = [
      r.ahead ? `${icon('ArrowUp02', 13)}${plural(r.ahead, 'commit')} made, not pushed` : '',
      r.behind ? `${icon('ArrowDown02', 13)}${plural(r.behind, 'commit')} to pull from ${esc(h.name)}` : '',
      r.dirty && !r.ahead && !r.behind && groups.length ? `${plural(r.dirty, 'file')} changed, nothing to push` : '',
    ].filter(Boolean);
    // One clear action per repo: commit first, then push, then pull.
    const main = r.dirty ? `<button class="text-btn bordered hx-act" data-commit="${esc(r.name)}">${icon('GitCommit', 14)}Commit${groups.length ? ` <b>${groups.length}</b>` : ''}</button>`
      : r.ahead ? `<button class="text-btn bordered hx-act" data-cart="${esc(r.name)}" title="Open the cart to push">${icon('ArrowUp02', 14)}Push <b>${r.ahead}</b></button>`
      : `<button class="text-btn bordered hx-act" data-pull="${esc(r.name)}">${icon('Download04', 14)}Pull <b>${r.behind}</b></button>`;
    const second = r.dirty && r.ahead ? `<button class="text-btn bordered hx-act2" data-cart="${esc(r.name)}" title="Open the cart to push">Push ${r.ahead}</button>` : '';
    const shut = folded.has(r.name);
    const summary = [groups.length ? plural(groups.length, 'commit') + ' ready' : r.dirty ? plural(r.dirty, 'file') : '', r.ahead ? `${r.ahead} to push` : '', r.behind ? `${r.behind} to pull` : ''].filter(Boolean).join(' · ');
    return `<div class="hx-repo${r.name === first ? ' is-first' : ''}${shut ? ' is-shut' : ''}" data-repo="${esc(r.name)}">
      <div class="hx-repo-h">
        <button class="hx-fold" data-fold="${esc(r.name)}" aria-expanded="${!shut}" title="${shut ? 'Show' : 'Hide'} ${esc(r.name)}'s commits">${icon('ArrowRight01', 14)}</button>
        <span class="hv-host" title="${repo?.remote ? `On ${esc(h.name)}` : 'Local only'}">${icon(repo?.remote ? h.icon : 'Folder01', 14)}</span>
        <button class="hv-wname" data-open="${esc(r.name)}">${esc(r.name)}</button>
        ${r.branch ? `<span class="hx-branch">${esc(r.branch)}</span>` : ''}
        ${shut && summary ? `<span class="hx-sum">${esc(summary)}</span>` : ''}
        ${r.oldest ? `<span class="hx-age${old ? ' is-old' : ''}" title="Oldest change: ${esc(new Date(r.oldest).toLocaleString('en-GB'))}">${old ? 'waiting ' : ''}${span(r.oldest)}</span>` : ''}
      </div>
      ${shut ? '' : lines}
      <div class="hx-repo-f"${shut ? ' hidden' : ''}><span class="hx-note">${notes.join('<span class="hx-sep">·</span>')}</span>${second}${main}</div>
    </div>`;
  };
  const blocks = list.map(block).join('');
  const total = ready ? `<div class="hx-total"><span>Total</span><b>${plural(ready, 'commit')} ready<span class="hx-sep">·</span>${plural(files, 'file')}</b></div>` : '';
  return `${head('Waiting on you', list.length)}<div class="hx-panel hx-ledger">${blocks}${total}</div>`;
}

// ---------- skeletons: the shapes of what's coming, so nothing moves when it arrives ----------
const SKW = [46, 34, 52, 40];
const skLines = (n) => `<ul class="hx-lines sk-lines" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<li><i class="sk" style="width:${SKW[i % 4]}%"></i></li>`).join('')}</ul>`;
const skRepo = (n) => `<div class="hx-repo"><div class="hx-repo-h"><i class="sk sk-ic"></i><i class="sk sk-t" style="width:96px"></i><i class="sk sk-chip"></i></div>${n ? skLines(n) : ''}<div class="hx-repo-f"><i class="sk" style="width:150px"></i><i class="sk sk-btn" style="margin-left:auto"></i></div></div>`;
const waitSkeleton = () => `${head('Waiting on you')}<div class="hx-panel hx-ledger sk-box" aria-busy="true">${skRepo(3)}${skRepo(1)}${skRepo(0)}</div>`;
// Home before anything is read (app.js calls this at start): the page's own shape, in grey.
export function homeSkeleton(el) {
  if (!el) return;
  el.innerHTML = SHELL; painted = {};
  el.querySelector('[data-part="act"]').innerHTML = `${head('Activity')}<div class="hx-panel hx-act-sk sk-box" aria-busy="true"><i class="sk sk-heat"></i><div class="hx-sk-stats"><i class="sk" style="width:80%"></i><i class="sk" style="width:60%"></i><i class="sk" style="width:70%"></i></div></div>`;
  el.querySelector('[data-part="wait"]').innerHTML = waitSkeleton();
  el.querySelector('[data-part="stmt"]').innerHTML = `${head("This week's statement")}<div class="hx-panel hx-rc-sk sk-box" aria-busy="true"><i class="sk sk-t" style="width:40%"></i><i class="sk" style="width:90%"></i><i class="sk" style="width:75%"></i><i class="sk" style="width:85%"></i><i class="sk sk-t" style="width:55%;margin-top:14px"></i></div>`;
}

// ---------- activity: one heatmap with the week's figures in its header ----------
function activityPanel(a) {
  const start = dayAt(a.ws, -25 * 7);
  let max = 1, total = 0, days = 0;
  const wd = [0, 0, 0, 0, 0, 0, 0];
  for (const [k, n] of a.byDay) if (k >= start) { max = Math.max(max, n); total += n; days++; wd[new Date(k).getDay()] += n; }
  const busiest = total ? new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(new Date(2024, 0, 7 + wd.indexOf(Math.max(...wd)))) : '';
  let cells = '', months = '', lastM = -1;
  for (let w = 0; w < 26; w++) {
    const m = new Date(dayAt(start, w * 7)).getMonth();
    if (m !== lastM) { if (w > 0 || new Date(start).getDate() <= 7) months += `<span style="grid-column:${w + 1}">${monthName.format(dayAt(start, w * 7))}</span>`; lastM = m; }
  }
  for (let i = 0; i < 26 * 7; i++) {
    const t = dayAt(start, i);
    if (t > a.today) { cells += '<i class="hm-c is-future"></i>'; continue; }
    const n = a.byDay.get(t) || 0;
    const lv = !n ? 0 : n / max > 0.66 ? 4 : n / max > 0.33 ? 3 : n > 1 ? 2 : 1;
    cells += `<i class="hm-c l${lv}${t === a.today ? ' is-today' : ''}${dayPanel?.day === t ? ' is-picked' : ''}" title="${dayName.format(t)}: ${plural(n, 'commit')}"${n ? ` data-day="${t}"` : ''}></i>`;
  }
  const streak = a.streak ? `${plural(a.streak, 'day')} streak` : 'no streak yet';
  return `${head('Activity', '', `<span class="hx-figs"><b>${a.week.length}</b> ${a.week.length === 1 ? 'commit' : 'commits'} this week<span class="hx-sep">·</span><b>${a.streak}</b> ${a.streak === 1 ? 'day' : 'day'} streak</span>`)}
  <div class="hx-panel hx-act-panel">
    <div class="hx-heat">
      <div class="hm-wrap">
        <div class="hm-months" aria-hidden="true">${months}</div>
        <div class="hm" role="img" aria-label="Commits per day over the last 6 months, ${streak}. Pick a day to see its commits.">${cells}</div>
      </div>
    </div>
    <dl class="hx-stats">
      <div><dt>Last 6 months</dt><dd>${plural(total, 'commit')}</dd></div>
      <div><dt>Active days</dt><dd>${days}</dd></div>
      ${busiest ? `<div><dt>Busiest day</dt><dd>${busiest}</dd></div>` : ''}
      <span class="hm-key">less <i class="hm-c l1"></i><i class="hm-c l2"></i><i class="hm-c l3"></i><i class="hm-c l4"></i> more</span>
    </dl>
  </div>`;
}

// ---------- right column: the week as a receipt (what's running sits under it) ----------
function side(a) {
  const add = a.week.reduce((s, c) => s + c.add, 0), del = a.week.reduce((s, c) => s + c.del, 0);
  const repos = new Set(a.week.map((c) => c.repo)).size;
  const diff = a.week.length - a.lastWeek.length;
  const wk = isoWeek(a.ws);
  const range = `${new Intl.DateTimeFormat('en-GB', { day: 'numeric' }).format(a.ws)} to ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(dayAt(a.ws, 6))}`;
  const receipt = `<div class="hx-panel hx-receipt">
      <div class="hx-rc-h"><b>Week ${wk}</b><span>${range}</span></div>
      <div class="hx-rc-sec">
        <div class="hx-rc-l"><span>commits</span><span>${a.week.length}</span></div>
        <div class="hx-rc-l"><span>lines</span><span><span class="a">+${fmt.format(add)}</span> <span class="d">−${fmt.format(del)}</span></span></div>
        <div class="hx-rc-l"><span>repos touched</span><span>${repos}</span></div>
      </div>
      <div class="hx-rc-total"><span>Total</span><b>${a.week.length}<small>${a.week.length === 1 ? 'commit' : 'commits'}</small></b></div>
      <div class="hx-rc-foot"><span>${a.lastWeek.length || a.week.length ? (diff === 0 ? 'same as last week' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)} vs last week`) : 'a fresh start'}</span><button class="text-btn bordered sm" data-stmt>${icon('ReceiptText', 13)}Print statement</button></div>
    </div>`;
  return `${head("This week's statement")}${receipt}`;
}

function isoWeek(t) {
  const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / DAY - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

// How long a command has been up. It ticks in place, so the page itself is never redrawn for it.
const upFor = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
function tickUp() {
  const els = host?.querySelectorAll('[data-up]') || [];
  for (const el of els) el.textContent = 'up ' + upFor(+el.dataset.up);
  clearInterval(upTick); upTick = null;
  if (els.length) upTick = setInterval(() => { if (!host?.isConnected || host.hidden) { clearInterval(upTick); upTick = null; return; } for (const el of host.querySelectorAll('[data-up]')) el.textContent = 'up ' + upFor(+el.dataset.up); }, 1000);
}

// What's running right now across every repo (a dev server, a build), each with its page and a stop.
function runningNow() {
  const jobs = runningAll();
  if (!jobs.length) return '';
  // Each one is a mini mixtape, the small sibling of the Run panel's deck: the label names the repo and
  // the command, the reels turn while it runs (fast while it starts), the counter says how long it's been up.
  const card = (j) => {
    const addr = j.url ? j.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : '', boot = !j.url && j.kind === 'serve';
    return `<div class="hv-run mx is-${boot ? 'boot' : 'live'}" data-job="${esc(j.repo + '|' + j.id)}">
      <div class="mx-tape">
        <div class="mx-label">
          <div class="mx-row"><button class="mx-name" data-run-repo="${esc(j.repo)}" title="Open ${esc(j.repo)}'s commands">${esc(j.repo)}</button><span class="mx-what"${j.external ? ' title="Started outside staged: in a Terminal, or before staged restarted"' : ''}>${esc(j.label)}${j.external ? ' · outside staged' : ''}</span></div>
          <code class="mx-cmd mono" title="${esc(j.cmd)}">${esc(j.cmd)}</code>
          ${addr ? `<button class="mx-addr mono" data-run-open="${esc(j.repo)}" data-id="${esc(j.id)}" title="Open ${esc(j.url)}">${esc(addr)}${icon('LinkSquare02', 12)}</button>` : `<span class="mx-addr is-quiet">${boot ? 'Starting…' : 'Running…'}</span>`}
        </div>
        <div class="mx-deck">
          <button class="mx-key" ${addr ? `data-run-open="${esc(j.repo)}" data-id="${esc(j.id)}" title="Open ${esc(addr)}"` : 'disabled title="Opens once it serves a page"'} aria-label="Open ${esc(j.label)}">${icon('LinkSquare02', 14)}</button>
          <div class="mx-window" aria-hidden="true"><span class="mx-reel is-l"><i></i></span><span class="mx-band"></span><span class="mx-reel is-r"><i></i></span><span class="mx-up mono" data-up="${j.at}"></span></div>
          <button class="mx-key is-stop" data-run-stop="${esc(j.repo)}" data-id="${esc(j.id)}" title="Stop ${esc(j.label)}" aria-label="Stop ${esc(j.label)}">${icon('Stop', 13)}</button>
        </div>
      </div>
    </div>`;
  };
  return `<div class="home-head"><h3 class="h-sub">Running now</h3><span class="hx-count">${plural(jobs.length, 'command')}</span></div><div class="hv-cards is-1">${jobs.map(card).join('')}</div>`;
}

const waitList = () => (data?.repos || []).filter((r) => r.dirty || r.ahead || r.behind)
  .sort((x, y) => (x.oldest || Infinity) - (y.oldest || Infinity) || (y.ahead || 0) - (x.ahead || 0));

// The page title on Home is the headline; the date sits at the right of the line under it.
function headline() {
  const hl = homeHeadline(), t = document.getElementById('title'), m = document.getElementById('meta');
  if (!hl || !t || !m || ctx.isHome && !ctx.isHome()) return;
  const sub = m.querySelector('.home-sub');
  const changed = t.textContent !== hl.title || (sub && sub.textContent !== hl.sub);
  const had = !!t.textContent.trim();
  t.textContent = hl.title;
  if (sub) sub.textContent = hl.sub;
  // a new headline swaps in softly instead of jumping
  if (changed && had && !reducedMotion()) for (const el of [t, sub]) el?.animate([{ opacity: 0, transform: 'translateY(4px)', filter: 'blur(2px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: MS.quick, easing: EASE.quick });
}

// Home is painted in four parts (activity, waiting, statement, running). Only a part whose content
// changed is touched, so a refresh never rebuilds the page under the pointer.
const SHELL = '<div class="hx"><div class="hx-main"><div class="hx-part" data-part="act"></div><div class="hx-part" data-part="wait"></div></div><aside class="hx-side"><div class="hx-part" data-part="stmt"></div><div class="hx-part" data-part="run"></div></aside></div>';
const part = (k) => host.querySelector(`.hx-part[data-part="${k}"]`);
const keyed = (el, sel, attr) => new Map([...el.querySelectorAll(sel)].map((x) => [x.getAttribute(attr), x]));
let foldNext = null; // the repo whose fold was just toggled, so its block opens or closes in place

function draw() {
  if (!host || host.hidden) return;
  if (busy) { again = true; return; }
  const a = activity();
  const count = data && !data.error ? waitList().length : -1;
  // The tick draws itself only when the last thing waiting was just cleared, not on every visit.
  if (count === 0 && shownCount > 0) clearIsNew = true; else if (count !== 0) clearIsNew = false;
  if (count >= 0) shownCount = count;
  const next = { act: activityPanel(a), wait: waiting(), stmt: side(a), run: runningNow() };
  headline();
  if (!host.querySelector('.hx')) { host.innerHTML = SHELL; painted = {}; }
  const first = !painted.wait && !painted.act;
  const calm = reducedMotion() || first;
  const jobs = [];
  for (const k of ['act', 'stmt']) if (next[k] !== painted[k]) { part(k).innerHTML = next[k]; painted[k] = next[k]; }
  if (next.wait !== painted.wait) jobs.push(paintWait(next.wait, calm));
  if (next.run !== painted.run) jobs.push(paintRun(next.run, calm));
  tickUp();
  if (!jobs.length) return;
  busy = true;
  Promise.all(jobs).then(() => { busy = false; if (again) { again = false; draw(); } });
}

const exitTo = (el) => el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }], { duration: MS.exit, easing: EASE.exit, fill: 'forwards' }).finished.catch(() => {});
// Shut a block's height (and the space around it) so everything below rises with it, in layout.
function shut(el) {
  const st = getComputedStyle(el);
  el.style.overflow = 'hidden';
  return el.animate([{ height: el.offsetHeight + 'px', paddingTop: st.paddingTop, paddingBottom: st.paddingBottom, marginTop: st.marginTop, marginBottom: st.marginBottom },
    { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', borderTopWidth: '0px' }], { duration: MS.smooth, easing: EASE.smooth, fill: 'forwards' }).finished.catch(() => {});
}
// Grow or shrink a block from the height it had to the height it has now.
function resize(el, h0) {
  const h1 = el.offsetHeight;
  if (Math.abs(h1 - h0) < 1) return null;
  el.style.overflow = 'hidden';
  const an = el.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: MS.smooth, easing: EASE.smooth });
  return an.finished.then(() => { el.style.overflow = ''; }, () => { el.style.overflow = ''; });
}
const fadeIn = (els, delay = 0) => { for (const el of els) el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, easing: EASE.smooth, delay, fill: 'backwards' }); };

// Waiting on you: cleared repos leave first (fade, then their space closes), then the ledger is redrawn.
// Repos that stay keep their place: a block whose content changed grows or shrinks to fit, and if the
// order changed they glide to their new place.
async function paintWait(html, calm) {
  const el = part('wait');
  const before = keyed(el, '.hx-repo[data-repo]', 'data-repo');
  const keep = new Set([...html.matchAll(/class="hx-repo[^"]*" data-repo="([^"]*)"/g)].map((m) => m[1]));
  const fold = foldNext; foldNext = null;
  if (!calm) {
    const gone = [...before].filter(([k]) => !keep.has(k)).map(([, b]) => b);
    if (gone.length && keep.size) { await Promise.all(gone.map(exitTo)); await Promise.all(gone.map(shut)); }
    else if (gone.length || !html) await Promise.all([...el.children].map(exitTo)); // the whole list is leaving
    // closing a fold: the block shrinks first, its lines fading, then the summary takes their place
    if (fold && before.get(fold) && keep.has(fold) && folded.has(fold)) {
      const b = before.get(fold), body = [...b.children].slice(1);
      body.forEach(exitTo);
      const ic = b.querySelector('.hx-fold .ic');
      ic?.animate([{ transform: 'rotate(90deg)' }, { transform: 'none' }], { duration: MS.quick, easing: EASE.quick, fill: 'forwards' });
      const h0 = b.offsetHeight, hd = b.firstElementChild.offsetHeight;
      b.style.overflow = 'hidden';
      // a shut block is the header plus 12px above and below (see .hx-repo.is-shut)
      await b.animate([{ height: h0 + 'px' }, { height: hd + 24 + 'px', paddingTop: '12px', paddingBottom: '12px' }], { duration: MS.smooth, easing: EASE.smooth, fill: 'forwards' }).finished.catch(() => {});
    }
  }
  const order0 = [...before.keys()].filter((k) => keep.has(k));
  const rects = new Map([...before].filter(([k]) => keep.has(k)).map(([k, b]) => [k, { top: b.getBoundingClientRect().top, h: b.offsetHeight, lines: !!b.querySelector('.hx-lines:not(.sk-lines)') }]));
  el.innerHTML = html; painted.wait = html;
  if (calm) return;
  const after = keyed(el, '.hx-repo[data-repo]', 'data-repo');
  const order1 = [...after.keys()].filter((k) => rects.has(k));
  const sameOrder = order0.join('\n') === order1.join('\n');
  const moves = [];
  for (const [k, b] of after) {
    const r = rects.get(k);
    if (!r) { if (before.size) animate(b, { opacity: [0, 1], y: [6, 0] }, RISE); continue; }
    if (k === fold && !folded.has(k)) {
      // opening a fold: the block grows to fit and its lines fade in under the header
      b.querySelector('.hx-fold .ic')?.animate([{ transform: 'none' }, { transform: 'rotate(90deg)' }], { duration: MS.quick, easing: EASE.quick });
      moves.push(resize(b, r.h)); fadeIn([...b.children].slice(1), 40);
      continue;
    }
    if (k === fold) { b.querySelector('.hx-sum') && fadeIn([b.querySelector('.hx-sum')]); continue; }
    if (sameOrder) {
      // same order: grow or shrink in place (the blocks below follow in layout, no double move)
      moves.push(resize(b, r.h));
      if (!r.lines && b.querySelector('.hx-lines')) fadeIn([b.querySelector('.hx-lines')], 60);
    } else {
      const dy = r.top - b.getBoundingClientRect().top;
      if (Math.abs(dy) > 0.5) animate(b, { y: [dy, 0] }, GLIDE);
    }
  }
  if (!before.size && html) fadeIn([...el.children]);
  await Promise.all(moves.filter(Boolean));
}

// A fold opens and shuts in place, from wherever it is: a second click half-way turns it round at once
// instead of waiting in line behind the first. Only this block is touched; the rest of the ledger follows
// in layout. (A fold clicked while the ledger itself is being redrawn, or under reduced motion, goes through draw.)
const folds = new WeakMap(); // block -> { anim, ghosts } while it moves
function toggleFold(name) {
  const el = host?.querySelector('.hx') && part('wait');
  const find = (root) => [...root.querySelectorAll('.hx-repo[data-repo]')].find((x) => x.dataset.repo === name);
  const b = el && find(el);
  const html = b && !busy && !reducedMotion() ? waiting() : '';
  const t = document.createElement('template'); t.innerHTML = html;
  const nb = html && find(t.content);
  if (!nb || !b.firstElementChild?.querySelector('.hx-fold')) { foldNext = name; return draw(); }
  // read where the block is right now (half-way through a move counts), then let go of that move
  const cs = getComputedStyle(b);
  const from = { height: b.getBoundingClientRect().height + 'px', paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom };
  const was = folds.get(b);
  was?.anim.cancel(); was?.ghosts.forEach((g) => g.remove());
  const shutNow = folded.has(name);
  // The header stays (so the arrow turns by its own transition and keeps the focus); what's beside the arrow is renewed.
  const h = b.firstElementChild, nh = nb.firstElementChild, btn = h.querySelector('.hx-fold'), nbtn = nh.querySelector('.hx-fold');
  for (const a of ['aria-expanded', 'title']) btn.setAttribute(a, nbtn.getAttribute(a));
  for (const x of [...h.childNodes]) if (x !== btn) x.remove();
  nbtn.remove(); h.append(...nh.childNodes);
  const oldBody = [...b.children].slice(1), newBody = [...nb.children].slice(1);
  for (const x of oldBody) x.remove();
  b.className = nb.className;
  b.append(...newBody);
  const cs1 = getComputedStyle(b);
  const to = { height: b.offsetHeight + 'px', paddingTop: cs1.paddingTop, paddingBottom: cs1.paddingBottom };
  // shutting: the lines stay while the block closes over them, fading; opening: they fade in as it grows
  const ghosts = shutNow ? oldBody.filter((x) => !x.hidden) : [];
  if (shutNow) { h.after(...ghosts); for (const g of ghosts) { g.style.pointerEvents = 'none'; g.setAttribute('aria-hidden', 'true'); exitTo(g); } const sum = h.querySelector('.hx-sum'); if (sum) fadeIn([sum]); }
  else fadeIn(newBody, 40);
  b.style.overflow = 'hidden';
  const anim = b.animate([from, to], { duration: shutNow ? MS.close : MS.smooth, easing: shutNow ? EASE.close : EASE.smooth });
  folds.set(b, { anim, ghosts });
  anim.finished.then(() => { for (const g of ghosts) g.remove(); b.style.overflow = ''; folds.delete(b); }, () => {});
  painted.wait = html;
}

// Running now: a command that stops fades out, a new one rises in, the rest stay put.
async function paintRun(html, calm) {
  const el = part('run');
  const before = keyed(el, '[data-job]', 'data-job');
  const keep = new Set([...html.matchAll(/data-job="([^"]*)"/g)].map((m) => m[1]));
  if (!calm) {
    const gone = [...before].filter(([k]) => !keep.has(k)).map(([, b]) => b);
    if (gone.length) { await Promise.all((keep.size ? gone : [...el.children]).map(exitTo)); if (keep.size) await Promise.all(gone.map(shut)); }
  }
  el.innerHTML = html; painted.run = html;
  if (calm) return;
  const fresh = [...keyed(el, '[data-job]', 'data-job')].filter(([k]) => !before.has(k)).map(([, b]) => b);
  if (fresh.length) fadeIn(before.size ? fresh : [...el.children]);
}

async function pull(name, btn) {
  if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
  try {
    const r = await api(`/api/x/pull?repo=${encodeURIComponent(name)}`, {});
    toast(r?.pulled ? `Pulled ${plural(r.pulled, 'commit')} into ${name}` : `${name} is already up to date`, { type: r?.pulled ? 'success' : 'info' });
    ctx.onChange?.();
    load();
  } catch (e) {
    toast(e.message || `Couldn’t pull ${name}`, { type: 'error' });
    if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); }
  }
}

// A day on the heatmap opens beside the page: what you committed that day, per repo.
function openDay(t) {
  if (dayPanel?.day === t) { dayPanel.m.close(); return; }
  const commits = (ctx.repos || []).flatMap((r) => r.commits).filter((c) => dayAt(c.t) === t).sort((x, y) => y.t - x.t);
  const by = new Map();
  for (const c of commits) { if (!by.has(c.repo)) by.set(c.repo, []); by.get(c.repo).push(c); }
  const row = (c) => `<li class="dp-row">
      <span class="dp-t mono">${clock.format(c.t)}</span>
      ${c.url ? `<a class="dp-s" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.subject)}">${emojify(esc(c.subject))}</a>` : `<span class="dp-s" title="${esc(c.subject)}">${emojify(esc(c.subject))}</span>`}
      <span class="dp-n mono">${c.add ? `<span class="a">+${fmt.format(c.add)}</span>` : ''}${c.del ? ` <span class="d">−${fmt.format(c.del)}</span>` : ''}</span>
    </li>`;
  const body = `<div class="dp">
    <p class="dp-sum muted">${plural(commits.length, 'commit')} in ${plural(by.size, 'repo')}</p>
    ${[...by].map(([repo, cs]) => `<section class="dp-repo">
      <div class="dp-h"><button class="hv-wname" data-dp-open="${esc(repo)}">${esc(repo)}</button><span class="mono muted">${plural(cs.length, 'commit')}</span></div>
      <ul>${cs.map(row).join('')}</ul>
    </section>`).join('')}
  </div>`;
  const m = modal({ title: dayLong.format(t), body, side: true, onClose: () => { if (dayPanel?.m === m) { dayPanel = null; mark(); } } });
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dp-open]');
    if (b) { m.close(); ctx.go(b.dataset.dpOpen, 'week'); }
  });
  dayPanel = { day: t, m };
  mark();
}
const mark = () => host?.querySelectorAll('.hm-c[data-day]').forEach((el) => el.classList.toggle('is-picked', +el.dataset.day === dayPanel?.day));

function onClick(e) {
  let b;
  if (e.target.closest('[data-retry]')) { data = null; draw(); return load(); }
  if ((b = e.target.closest('[data-fold]'))) { const n = b.dataset.fold; folded.has(n) ? folded.delete(n) : folded.add(n); saveFolded(); return toggleFold(n); }
  if ((b = e.target.closest('[data-day]'))) return openDay(+b.dataset.day);
  if (e.target.closest('[data-stmt]')) return openStatement();
  if ((b = e.target.closest('[data-commit]'))) return ctx.go(b.dataset.commit, 'commit');
  if ((b = e.target.closest('[data-pull]'))) return pull(b.dataset.pull, b);
  if ((b = e.target.closest('[data-open]'))) { const r = (data?.repos || []).find((x) => x.name === b.dataset.open); return ctx.go(b.dataset.open, r?.dirty ? 'commit' : 'week'); }
  // Pushing always goes through the cart (hold to push, then the receipt).
  if ((b = e.target.closest('[data-cart]'))) return ctx.openCart(b.dataset.cart);
  if ((b = e.target.closest('[data-run-repo]'))) return ctx.openRun?.(b.dataset.runRepo);
  if ((b = e.target.closest('[data-run-open]'))) return api(`/api/run/open?repo=${encodeURIComponent(b.dataset.runOpen)}`, { id: b.dataset.id }).catch(() => {});
  if ((b = e.target.closest('[data-run-stop]'))) { b.disabled = true; return api(`/api/run/stop?repo=${encodeURIComponent(b.dataset.runStop)}`, { id: b.dataset.id }).then(() => ctx.refreshRunning?.(), () => { b.disabled = false; }); }
}
