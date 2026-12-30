import { icon } from './icons.js';
import { emo, emojify } from './fluent.js';
import { pixelCharge } from './ripple.js';
import { MS, EASE as M_EASE, leave } from './motion.js';
import { commitFold, discardOut } from './fx.js';
import { pickEmoji as emojiPicker } from './emoji.js';
import { sfxTick, sfxLand, sfxDrain, sfxApproved, sfxLaser, sfxStamp, sfxTear, sfxBeeps } from './sfx.js';
import { confirmDialog, modal, toast, ago, api } from './ui.js';
import { shareSpec } from './receipt-image.js';
import { cardHtml, drawCard } from './week-card.js';
import { MARK, specHtml, receiptSpec, statementSpec, compareUrl, logPush, weekOf, bestWeek } from './receipt.js';
import { ART_CART_EMPTY as ART_EMPTY, ART_CART_LOADED as ART_LOADED, ART_ALL_CLEAN, ART_ERROR, ART_NO_MATCH } from './empty-art.js';

// The header search filters this screen: a commit whose message matches shows whole, otherwise
// only its matching files show, with a row saying how many more it holds.
const qNow = () => (ctx?.q || '').trim().toLowerCase();
const qHit = (text) => {
  const t = esc(text), q = qNow();
  if (q.length < 2) return t;
  return t.replace(new RegExp(`(${esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark class="q-hit">$1</mark>');
};
function clearSearch() { const el = document.getElementById('q'); if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); } }
function shownFiles(g) {
  const files = g.files.filter((p) => cs.files.has(p)), q = qNow();
  if (!q || subjectFor(g).toLowerCase().includes(q)) return files;
  return files.filter((p) => p.toLowerCase().includes(q) || (cs.files.get(p)?.from || '').toLowerCase().includes(q));
}
const LEAD = /^\s*(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\uFE0F|\u200D)+\s*/u;

// Commit workspace: uncommitted files, grouped into suggested commits.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const compact = (n) => (n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
const STATUS = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', U: 'Conflict' };

// Empty-state art: the cart, loaded (everything committed, waiting to push) and empty (nothing to push).
// The cart drawings (two-ink print) live in empty-art.js with the other empty states.
const GITMOJI = [
  ['✨', 'feat', 'New feature'], ['🎉', 'feat', 'Big milestone'], ['💄', 'style', 'UI and styles'], ['💫', 'style', 'Animations'],
  ['🎨', 'style', 'Structure and format'], ['🍱', 'chore', 'Assets'], ['🐛', 'fix', 'Bug fix'], ['🚑️', 'fix', 'Hotfix'],
  ['✏️', 'docs', 'Typos'], ['📝', 'docs', 'Docs and content'], ['⚡️', 'perf', 'Performance'], ['♻️', 'refactor', 'Refactor'],
  ['🔥', 'refactor', 'Remove code or files'], ['🚚', 'refactor', 'Move or rename'], ['🔧', 'chore', 'Config'], ['📦️', 'build', 'Packages'],
  ['⬆️', 'build', 'Upgrade dependencies'], ['🚸', 'feat', 'Usability'], ['♿️', 'feat', 'Accessibility'], ['📱', 'style', 'Responsive'],
  ['🔍️', 'feat', 'SEO'], ['🌐', 'feat', 'Translations'], ['💬', 'docs', 'Text and copy'], ['🙈', 'chore', '.gitignore'],
  ['👷', 'ci', 'CI'], ['✅', 'test', 'Tests'], ['🔒️', 'fix', 'Security'], ['⏪️', 'revert', 'Revert'],
  ['🔀', 'chore', 'Merge'], ['🧑‍💻', 'chore', 'Developer experience'], ['🥚', 'feat', 'Easter egg'], ['🚀', 'chore', 'Deploy'],
];
const TYPE_EMOJI = { feat: '✨', fix: '🐛', style: '💄', perf: '⚡️', refactor: '♻️', docs: '📝', chore: '🔧', build: '📦', ci: '👷', test: '✅' };

let store = {};
try { store = JSON.parse(localStorage.getItem('changes.commit') || '{}'); } catch {}
const save = () => { try { localStorage.setItem('changes.commit', JSON.stringify(store)); } catch {} };
// Message style is per project: your pick for this repo, else the style its history already uses
// (conventional or plain), else your default from Settings.
export function learnedStyle(repo) { return cs.repo === repo ? cs.data?.grouping?.style?.format : undefined; }
// Project settings changed this repo's style: re-read it and redraw the cards.
export function applyStyle(repo) {
  try { store = JSON.parse(localStorage.getItem('changes.commit') || '{}'); } catch {}
  if (cs.repo !== repo) return;
  cs.format = formatFor(repo, learnedStyle(repo));
  for (const g of cs.groups) if (g.edited != null && g.editedFormat !== cs.format) g.edited = null;
  if (host && !host.hidden) draw();
}
function formatFor(repo, learned) {
  const own = store.formats?.[repo];
  if (own) return own;
  if (learned === 'conventional' || learned === 'plain') return learned;
  return store.format || 'gitmoji';
}

const cs = {
  repo: null, data: null, groups: [], files: new Map(), off: new Set(), open: new Set(), bodyOpen: new Set(),
  busy: null, error: '', banner: null, format: store.format || 'gitmoji', loading: false, hunksOff: new Map(), hunkOpen: new Set(),
  grouping: false,
  // The side panel: reviewing a batch before it's made, making it, then everything waiting to be pushed.
  panel: { mode: null, order: [], state: new Map(), pushed: null, fresh: null },
};
let host = null, ctx = null;


function subjectFor(g, format = cs.format) {
  if (g.edited != null) return format === 'conventional' || format === 'plain' ? g.edited : `${g.emoji || '✨'} ${g.edited.replace(LEAD, '')}`;
  const scope = g.scope ? `(${g.scope})` : '';
  const emoji = g.emoji || TYPE_EMOJI[g.type] || '✨';
  if (format === 'conventional') return `${g.type}${scope}: ${g.conventional}`;
  if (format === 'both') return `${emoji} ${g.type}${scope}: ${g.conventional}`;
  if (format === 'plain') return cs.data?.grouping?.style?.tense === 'imperative' ? g.conventional.replace(/^\w/, (c) => c.toUpperCase()) : g.gitmoji;
  return `${emoji} ${g.gitmoji}`;
}
const messageFor = (g) => {
  const subj = subjectFor(g).trim();
  const body = (g.body || '').trim();
  return body ? `${subj}\n\n${body}` : subj;
};

// Each repo's plan (groups, messages, your edits, unticked files) is kept, so
// leaving the Commit tab or switching repos and coming back picks up where you left off. Files
// that were committed or reverted drop out; new ones land in a "New changes" card.
const PLANS = 'staged-commit-plans';
const plans = (() => { try { return JSON.parse(localStorage.getItem(PLANS) || '{}'); } catch { return {}; } })();
let planT;
// A file can be split across commits: g.hunks[path] lists the chunks this commit owns. A path missing
// from g.hunks means the commit takes the whole file.
const allHunks = (p) => cs.files.get(p)?.hunks || [];
const isSplit = (g, p) => !!g.hunks?.[p] && allHunks(p).length > 0;
const ownedHunks = (g, p) => (isSplit(g, p) ? allHunks(p).filter((h) => g.hunks[p].includes(h.id)) : allHunks(p));
const pickedHunks = (g, p) => { const off = cs.hunksOff.get(p); return ownedHunks(g, p).filter((h) => !off?.has(h.id)); };
const isOn = (g, p) => (isSplit(g, p) ? pickedHunks(g, p).length > 0 : !cs.off.has(p));
// What this commit changes in a file: its own chunks only, when the file is split.
function viewOf(g, p) {
  const f = cs.files.get(p);
  if (!f || !isSplit(g, p)) return f;
  const hs = pickedHunks(g, p).length ? pickedHunks(g, p) : ownedHunks(g, p);
  return { ...f, diff: hs.map((h) => h.head + '\n' + h.lines.join('\n')).join('\n'), add: hs.reduce((n, h) => n + h.add, 0), del: hs.reduce((n, h) => n + h.del, 0) };
}
// Hands a file (or the chunks of it a commit owns) from one commit to another.
// What you change about a suggestion is kept on this computer (corrections.jsonl in your settings
// folder): paths, chunk ids and subjects only. It is sent after the fact and never waited for, so a
// commit or a move can't be held up or broken by it.
const unitsOf = (g, files = g.files) => files.flatMap((p) => (isSplit(g, p) ? g.hunks[p].map((id) => p + '#' + id) : [p]));
const engineSubject = (g) => (g.gitmoji || g.conventional ? subjectFor({ ...g, edited: null }).trim() : null);
const snapshot = (g) => ({ subject: subjectFor(g).trim(), units: unitsOf(g) });
function note(kind, fields) {
  try {
    if (!cs.repo) return;
    fetch('/api/corrections', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ kind, repo: cs.repo, ...fields }) }).catch(() => {});
  } catch {}
}
// The suggestion a file started in: the commit it was moved from, else the one it is still in.
const originOf = (g, p) => (g.came && p in g.came ? g.came[p] : g.origin?.subject ?? null);
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
// The chunks a commit takes from split files, as one comparable string: a suggestion that takes part of a file is still the engine's own.
const chunkKey = (hunks) => Object.entries(hunks || {}).flatMap(([p, ids]) => (ids || []).map((id) => p + '#' + id)).sort().join('|');

function give(from, to, p) {
  const ids = isSplit(from, p) ? [...from.hunks[p]] : null;
  from.files = from.files.filter((x) => x !== p);
  if (from.hunks) delete from.hunks[p];
  if (!to.files.includes(p)) { to.files.push(p); if (ids) (to.hunks ||= {})[p] = ids; }
  else if (isSplit(to, p)) to.hunks[p] = ids ? [...new Set([...to.hunks[p], ...ids])] : allHunks(p).map((h) => h.id);
  if (isSplit(to, p) && to.hunks[p].length >= allHunks(p).length && !cs.groups.some((g) => g !== to && g.files.includes(p))) delete to.hunks[p];
}
function remember() {
  if (!cs.repo || !cs.data) return;
  clearTimeout(planT);
  const repo = cs.repo;
  planT = setTimeout(() => {
    plans[repo] = { at: Date.now(), groups: cs.groups.map(({ id, title, why, type, scope, emoji, emojiSuggestions, conventional, gitmoji, body, files, hunks, edited, editedFormat, emojiPicked, source, aiDone, confidence, review, origin, came }) => ({ id, title, why, type, scope, emoji, emojiSuggestions, conventional, gitmoji, body, files, hunks, edited, editedFormat, emojiPicked, source, aiDone, confidence, review, origin, came })), off: [...cs.off], hunksOff: Object.fromEntries([...cs.hunksOff].map(([k, v]) => [k, [...v]])) };
    // Keep the 30 most recent repos.
    for (const k of Object.keys(plans).sort((a, b) => plans[b].at - plans[a].at).slice(30)) delete plans[k];
    try { localStorage.setItem(PLANS, JSON.stringify(plans)); } catch {}
  }, 300);
}
function restore(repo, files) {
  const p = plans[repo];
  if (!p?.groups?.length) return false;
  cs.groups = p.groups.map((g) => ({ ...g, files: [...g.files], hunks: g.hunks ? JSON.parse(JSON.stringify(g.hunks)) : undefined }));
  cs.off = new Set(p.off || []);
  // unticked chunks come back too (ids are content hashes, so they still match; mergeFiles drops any that changed)
  cs.hunksOff = new Map(Object.entries(p.hunksOff || {}).map(([k, v]) => [k, new Set(v)]));
  mergeFiles(files);
  return cs.groups.length > 0;
}

function adoptGroups(groups) {
  cs.groups = groups.map((g) => ({ ...g, files: [...new Set(g.files)], hunks: g.hunks ? JSON.parse(JSON.stringify(g.hunks)) : undefined, edited: null }));
  for (const g of cs.groups) { g.origin = { subject: engineSubject(g), files: [...g.files], chunks: chunkKey(g.hunks) }; delete g.came; }
  orderBySafety();
}

// Safe commits stay on top. A commit that needs others sits below everything it needs, so the
// list reads top to bottom in the order you can push it, and each commit you add to the cart
// unlocks the next one, which then rises into place.
function orderBySafety() {
  // Depth = how many commits stand between a card and being safe. Worked out the same way whatever
  // order the cards are in, so sorting by it settles at once: commits that need each other (a loop)
  // all get the same depth and keep their places instead of swapping back and forth.
  const byId = new Map(cs.groups.map((g) => [g.id, g]));
  const cap = cs.groups.length + 1;
  const depth = new Map(cs.groups.map((g) => [g.id, g.safe === false ? 1 : 0]));
  for (let round = 0; round < cap; round++) {
    let moved = false;
    for (const g of cs.groups) {
      if (g.safe !== false) continue;
      const d = Math.min(cap, 1 + Math.max(0, ...(g.needs || []).map((n) => (byId.has(n.id) ? depth.get(n.id) : 0))));
      if (d !== depth.get(g.id)) { depth.set(g.id, d); moved = true; }
    }
    if (!moved) break;
  }
  const at = new Map(cs.groups.map((g, i) => [g.id, i]));
  cs.groups.sort((a, b) => depth.get(a.id) - depth.get(b.id) || at.get(a.id) - at.get(b.id));
}

// Keep the user's arrangement when files change underneath us.
function mergeFiles(newFiles) {
  const paths = new Set(newFiles.map((f) => f.path));
  for (const g of cs.groups) g.files = g.files.filter((p) => paths.has(p));
  const byPath = new Map(newFiles.map((f) => [f.path, f]));
  const split = new Set(), lost = new Map();
  for (const g of cs.groups) for (const p of Object.keys(g.hunks || {})) {
    const ids = new Set((byPath.get(p)?.hunks || []).map((h) => h.id));
    g.hunks[p] = g.hunks[p].filter((id) => ids.has(id));
    if (!g.hunks[p].length) { delete g.hunks[p]; g.files = g.files.filter((x) => x !== p); if (!lost.has(p)) lost.set(p, g); } else split.add(p);
  }
  // A file whose chunks all changed stays in the commit it was in, rather than dropping to "New changes".
  for (const [p, g] of lost) if (!cs.groups.some((x) => x.files.includes(p))) g.files.push(p);
  for (const p of split) {
    const holders = cs.groups.filter((g) => g.files.includes(p));
    if (holders.some((g) => !g.hunks?.[p])) continue; // someone takes the whole file already
    const owned = new Set(holders.flatMap((g) => g.hunks[p]));
    const extra = (byPath.get(p)?.hunks || []).map((h) => h.id).filter((id) => !owned.has(id));
    if (extra.length) holders[0].hunks[p].push(...extra);
    if (holders.length === 1) delete holders[0].hunks[p];
  }
  cs.groups = cs.groups.filter((g) => g.files.length);
  const placed = new Set(cs.groups.flatMap((g) => g.files));
  const fresh = newFiles.map((f) => f.path).filter((p) => !placed.has(p));
  if (fresh.length) {
    let g = cs.groups.find((x) => x.id === 'new');
    if (!g) { g = { id: 'new', title: 'New changes', why: 'appeared since you opened this', type: 'chore', scope: '', emoji: '🔧', conventional: 'update files', gitmoji: 'Updated files', body: '', files: [], edited: null }; cs.groups.push(g); }
    g.files.push(...fresh);
  }
  for (const p of [...cs.off]) if (!paths.has(p)) cs.off.delete(p);
  // forget chunk picks whose chunks no longer exist
  for (const [p, set] of cs.hunksOff) {
    const f = newFiles.find((x) => x.path === p);
    const ids = new Set((f?.hunks || []).map((h) => h.id));
    for (const id of [...set]) if (!ids.has(id)) set.delete(id);
    if (!set.size) cs.hunksOff.delete(p);
  }
}

// hold: read and apply the changes but leave the painting to the caller (a focus refresh paints the
// whole page once when the repos are read too).
async function loadChanges(repo, { keep, hold } = {}) {
  const same = cs.repo === repo;
  // A read started ahead of time (switching repo onto the Commit tab) is used instead of a new one.
  // If it has already landed, the cards draw straight away: no skeleton, no second animation.
  const early = !keep && pre?.repo === repo && Date.now() - pre.at < 5000 ? pre : null;
  if (early || pre?.repo !== repo) pre = null;
  const ready = early && early.data ? early : null;
  cs.repo = repo;
  cs.loading = !same || !cs.data;
  if (!same) { paintedNode = null; cs.data = null; cs.groups = []; cs.off.clear(); cs.open.clear(); cs.bodyOpen.clear(); cs.hunksOff.clear(); cs.hunkOpen.clear(); cs.panel = { mode: null, order: [], state: new Map(), pushed: null, fresh: null }; cs.banner = null; cs.error = ''; }
  if (!ready && (!hold || cs.loading)) draw();
  try {
    const data = ready ? ready.data : early ? await early.p.then(() => { if (early.err) throw early.err; return early.data; }) : await api(`/api/changes?repo=${encodeURIComponent(repo)}`);
    if (cs.repo !== repo) return;
    cs.data = data;
    if (pd.repo === repo) Object.assign(pd, { branch: data.branch, canUndo: data.canUndo, outgoing: data.outgoing, at: Date.now() });
    cs.format = formatFor(repo, data.grouping?.style?.format);
    cs.files = new Map(data.files.map((f) => [f.path, f]));
    let restored = false;
    if (keep && cs.groups.length) mergeFiles(data.files);
    else if (!(restored = restore(repo, data.files))) adoptGroups(data.groups);
    cs.error = '';
  } catch (e) {
    cs.error = e.message;
  }
  cs.loading = false;
  if ((!same || !keep) && !ready) intro();
  if (!hold) draw();
}
// Start reading a repo's changes before its Commit tab shows, so the page can switch once, cards and all.
let pre = null;
export function prefetchChanges(repo) {
  if (cs.repo === repo && cs.data) return Promise.resolve();
  if (pre?.repo === repo) return pre.p;
  const me = { repo, at: Date.now() };
  me.p = api(`/api/changes?repo=${encodeURIComponent(repo)}`).then((d) => { me.data = d; }, (e) => { me.err = e; });
  pre = me;
  return me.p;
}
// Cards rise in one after another only when a repo's changes first show up, not on every redraw.
let introT;
function intro() { host?.classList.add('is-intro'); clearTimeout(introT); introT = setTimeout(() => host?.classList.remove('is-intro'), 900); }

// Hold to discard a suggested commit: 1.5s of holding, let go to cancel. Keyboard users get the dialog.
const HOLD_MS = 1500;
function discardWhat(g) {
  const files = [], partial = {};
  for (const p of g.files.filter((x) => cs.files.has(x))) isSplit(g, p) ? (partial[p] = g.hunks[p]) : files.push(p);
  return Object.keys(partial).length ? { files, partial } : { files };
}
function onHold(e) {
  const b = e.target.closest('[data-discardgroup]');
  if (!b || b.disabled || e.button > 0) return;
  b.classList.add('is-holding');
  const done = setTimeout(() => {
    stop();
    const g = groupById(b.dataset.discardgroup);
    if (g) discard(discardWhat(g), host.querySelector(`[data-group="${CSS.escape(g.id)}"]`));
  }, HOLD_MS);
  const t0 = Date.now();
  const stop = () => { clearTimeout(done); b.classList.remove('is-holding'); for (const k of ['pointerup', 'pointerleave', 'pointercancel']) b.removeEventListener(k, early); };
  const early = () => { if (Date.now() - t0 < HOLD_MS) { stop(); if (Date.now() - t0 < 300) toast('Hold the button to discard'); } };
  for (const k of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(k, early);
}

export function mountCommit(el, context) {
  host = el; ctx = context;
  if (!host.dataset.holdBound) { host.addEventListener('pointerdown', onHold); host.addEventListener('pointerdown', dragStart); host.dataset.holdBound = '1'; }
  try { store = JSON.parse(localStorage.getItem('changes.commit') || '{}'); } catch {}
  cs.format = formatFor(ctx.repo, cs.repo === ctx.repo ? cs.data?.grouping?.style?.format : undefined);
  if (!host.dataset.bound) { host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('change', onChange); host.dataset.bound = '1'; }
  if (ctx.repo === 'all') return drawAll();
  if (cs.repo !== ctx.repo || !cs.data) loadChanges(ctx.repo);
  else draw();
}
// One re-read at a time: a second ask while one is out shares it instead of reading (and painting) again.
let rereading = null;
export function refreshCommit({ hold } = {}) {
  if (!(host && ctx && ctx.repo !== 'all' && cs.repo === ctx.repo && !cs.busy)) return Promise.resolve();
  if (rereading) return rereading;
  rereading = loadChanges(ctx.repo, { keep: true, hold }).finally(() => { rereading = null; });
  return rereading;
}

// ---------- drawing ----------
function drawAll() {
  paintPanel();
  const dirty = ctx.repos.filter((r) => r.dirty).sort((a, b) => b.dirty - a.dirty);
  host.innerHTML = dirty.length
    ? `<div class="cm-repos">${dirty.map((r) => `<button class="cm-repo" data-pick="${esc(r.name)}">
        <span class="feat-name">${esc(r.name)}</span><span class="mono muted">${r.dirty} uncommitted file${r.dirty > 1 ? 's' : ''}</span>${icon('ArrowRight01', 14)}
      </button>`).join('')}</div>`
    : `<div class="empty">${ART_ALL_CLEAN}<h3>Everything is committed</h3><p>None of your repos has uncommitted changes.</p></div>`;
}

function fileRow(p, g) {
  const f = cs.files.get(p);
  if (!f) return '';
  const dirn = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
  const base = p.slice(dirn.length);
  const on = isOn(g, p);
  const key = g.id + '|' + p; // a file split across commits opens per card, not everywhere it appears
  const open = cs.open.has(key);
  const all = f.hunks || [];
  const hk = ownedHunks(g, p);
  const split = isSplit(g, p);
  const offH = cs.hunksOff.get(p) || new Set();
  const offN = hk.filter((h) => offH.has(h.id)).length;
  const v = viewOf(g, p);
  const hOpen = cs.hunkOpen.has(key);
  const warn = (f.warnings || []);
  const moved = cs.justMoved === p + '|' + g.id;
  return `<div class="cm-file ${on ? '' : 'is-off'} ${moved ? 'is-moved' : ''}" data-k="f:${esc(p)}" data-row="${esc(p)}" data-g="${esc(g.id)}">
    <button class="cm-grip" data-moveopen="${esc(p)}" data-g="${esc(g.id)}" aria-haspopup="menu" title="Drag to another commit, or click to pick one" aria-label="Move ${esc(base)} to another commit"><i></i></button>
    <label class="cm-check" title="${on ? 'Leave out of this commit' : 'Include in this commit'}"><input type="checkbox" data-file="${esc(p)}" data-g="${esc(g.id)}" ${on ? 'checked' : ''}><span></span></label>
    <span class="cm-status s-${f.status}" title="${STATUS[f.status] || f.status}${f.untracked ? ' (new file)' : ''}">${f.status}</span>
    <button class="cm-path" data-diff="${esc(p)}" data-g="${esc(g.id)}" aria-expanded="${open}" title="${esc(f.from ? `${f.from} → ${p}` : p)}"><span class="dir">${qHit(dirn)}</span>${qHit(base)}</button>
    <span class="cm-extra">
      ${warn.map((w) => `<span class="chip ${w.level === 'high' ? 'is-bad' : w.level === 'mid' ? 'is-warn' : ''}" title="${esc(w.text)}">${icon('Alert02', 12)}${esc(w.text)}</span>`).join('')}
      ${hk.length && (all.length > 1 || split) ? `<button class="chip is-btn ${offN || split ? 'is-on' : ''}" data-chunks="${esc(p)}" data-g="${esc(g.id)}" aria-expanded="${hOpen}" title="${split ? `This commit takes ${hk.length} of the file's ${all.length} chunks; the rest are in other commits. Click to pick.` : 'Pick which chunks of this file go in'}">${split || offN ? `${hk.length - offN} of ${all.length} chunks` : `${all.length} chunks`}</button>` : ''}
      <span class="lines mono">${f.binary ? '<span class="muted">binary</span>' : `<span class="a">+${compact(v.add)}</span> <span class="d">−${compact(v.del)}</span>`}</span>
    </span>
    ${cs.groups.length > 1 ? `<button class="cm-move" data-moveopen="${esc(p)}" data-g="${esc(g.id)}" aria-haspopup="menu" title="Move to another commit" aria-label="Move ${esc(base)} to another commit">${icon('FolderMoveTo', 14)}</button>` : ''}
    <button class="cm-discard" data-discard="${esc(p)}" data-g="${esc(g.id)}" title="Discard ${split ? 'these chunks of' : 'changes to'} ${esc(base)}" aria-label="Discard changes to ${esc(base)}">${icon('Delete02', 14)}</button>
  </div>
  ${hOpen && hk.length ? keyed(fresh(chunkView(f, offH, g), key), 'h:' + p) : ''}
  ${open && !hOpen ? keyed(fresh(diffView(v), key), 'd:' + p) : ''}`;
}

// Diffs and chunk pickers open and close with their real height, so the cards below glide instead of jumping.
const EASE = M_EASE.smooth, EASE_Q = M_EASE.quick;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function boxFrames(el, open) {
  const cs2 = getComputedStyle(el);
  const full = { height: el.offsetHeight - parseFloat(cs2.paddingTop) - parseFloat(cs2.paddingBottom) - parseFloat(cs2.borderTopWidth) - parseFloat(cs2.borderBottomWidth) + 'px', paddingTop: cs2.paddingTop, paddingBottom: cs2.paddingBottom, marginTop: cs2.marginTop, marginBottom: cs2.marginBottom, opacity: 1, transform: 'none' };
  const none = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0, transform: 'translateY(-4px)' };
  return { frames: open ? [none, full] : [full, none], ms: Math.round(Math.min(open ? 420 : 300, (open ? 240 : 170) + el.offsetHeight * 0.12)) };
}
// Opening and closing can be caught: a second click while a panel is still moving sends it the other
// way on a new spring from exactly where it is, instead of waiting for it to finish or jumping.
const folds = new Map(); // key -> { el, anim, open }
const FOLD = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'opacity', 'transform'];
async function togglePanel(set, p, btn) {
  const key = (set === cs.open ? 'd' : 'h') + p;
  const live = folds.get(key);
  if (live) {
    const c = getComputedStyle(live.el), now = Object.fromEntries(FOLD.map((k) => [k, c[k]]));
    live.open = !live.open; btn.setAttribute('aria-expanded', live.open);
    live.anim.cancel();
    const { frames, ms } = boxFrames(live.el, live.open);
    live.anim = live.el.animate([now, frames[1]], { duration: ms, easing: EASE, fill: 'both' });
    return;
  }
  let el = null, open = !set.has(p);
  if (open) { set.add(p); cs.justOpened = p; draw(); cs.justOpened = null; el = host.querySelector('.cm-diff.is-new, .cm-chunks.is-new'); }
  else { const next = btn.closest('.cm-file')?.nextElementSibling; el = next?.matches('.cm-diff, .cm-chunks') ? next : null; }
  if (el && !calm()) {
    const { frames, ms } = boxFrames(el, open);
    el.style.overflow = 'hidden';
    const rec = { el, open, anim: el.animate(frames, { duration: ms, easing: EASE, fill: 'both' }) };
    folds.set(key, rec);
    if (!open) btn.setAttribute('aria-expanded', 'false');
    for (let a; a !== rec.anim;) { a = rec.anim; await a.finished.catch(() => {}); } // a caught one carries on with its new animation
    folds.delete(key);
    open = rec.open;
    if (open) { rec.anim.cancel(); el.style.overflow = ''; } // open: back to its own height
  }
  if (open) { if (!set.has(p)) { set.add(p); draw(); } return; }
  set.delete(p); draw();
}

// The panel you just opened slides in; the ones already open stay still on redraws.
const fresh = (html, p) => (cs.justOpened === p ? html.replace(/class="(cm-chunks|cm-diff)/, 'class="$1 is-new') : html);
// Names the panel for patch(), so a redraw keeps the one that is open (its scroll, its animation) instead of making it again.
const keyed = (html, k) => html.replace('<div class="', () => `<div data-k="${esc(k)}" class="`);

function chunkView(f, offH, g) {
  const own = new Set(ownedHunks(g, f.path).map((h) => h.id));
  return `<div class="cm-chunks">${f.hunks.map((h, i) => {
    if (!own.has(h.id)) return '';
    const on = !offH.has(h.id);
    return `<div class="cm-chunk ${on ? '' : 'is-off'}" data-k="${esc(h.id)}">
      <label class="cm-chunk-head"><span class="cm-check"><input type="checkbox" data-hunk="${esc(f.path)}" data-g="${esc(g.id)}" data-hid="${h.id}" ${on ? 'checked' : ''}><span></span></span>
        <span class="mono">Chunk ${i + 1}</span><span class="mono muted">${esc(h.head.replace(/^@@[^@]*@@\s?/, '') || 'line ' + (h.head.match(/\+(\d+)/) || [])[1])}</span>
        <span class="lines mono"><span class="a">+${h.add}</span> <span class="d">−${h.del}</span></span>
        <button class="cm-discard" data-discardhunk="${esc(f.path)}" data-hid="${h.id}" title="Discard this chunk" aria-label="Discard chunk ${i + 1}">${icon('Delete02', 13)}</button></label>
      <div class="cm-dv mono">${diffRows([h.head, ...h.lines], { heads: false, max: 40 })}</div>
    </div>`;
  }).join('')}</div>`;
}

// A diff as rows: old and new line numbers, the sign, then the code. Long lines wrap instead of scrolling sideways.
function diffRows(lines, { heads = true, max = 400 } = {}) {
  let o = 0, n = 0, out = '', shown = 0;
  for (const l of lines) {
    if (l.startsWith('@@')) {
      const m = l.match(/-(\d+)(?:,\d+)?\s+\+(\d+)/); if (m) { o = +m[1]; n = +m[2]; }
      if (heads) out += `<div class="dl h"><span>From line ${n}</span></div>`;
      continue;
    }
    if (l.startsWith('\\') || (shown >= max)) continue;
    const k = l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : '';
    const on = k === 'a' ? '' : o++, nn = k === 'd' ? '' : n++;
    out += `<div class="dl ${k}"><i>${on}</i><i>${nn}</i><b>${k === 'a' ? '+' : k === 'd' ? '−' : ''}</b><code>${esc(l.slice(1)) || ' '}</code></div>`;
    shown++;
  }
  const more = lines.filter((l) => !l.startsWith('@@')).length - shown;
  return out + (more > 0 ? `<div class="dl h"><span>${more} more line${more > 1 ? 's' : ''}</span></div>` : '');
}
function diffView(f) {
  if (f.binary) return `<div class="cm-diff cm-dv is-note">Binary file${f.bytes ? ` · ${compact(Math.round(f.bytes / 1024))} KB` : ''}</div>`;
  if (!f.diff) return `<div class="cm-diff cm-dv is-note">No text changes</div>`;
  return `<div class="cm-diff cm-dv mono">${diffRows(f.diff.replace(/\n$/, '').split('\n'))}</div>`;
}

// Whenever the cards change (a file or chunk moved, a new card, a plan brought back), ask the
// server again which ones can go out alone, so every card keeps an up-to-date Safe to push.
let safeT = 0;
const unlocked = new Set(); // cards that just became safe: their pill pops once
const renamed = new Set(); // cards whose message was just written again: the title swaps in once

// Move a file into or out of a commit and its message is written again from what's in it now,
// the same way the first suggestion was. A message you typed yourself is never touched.
let nameT = 0;
function renameReshaped(ids) {
  const repo = cs.repo;
  const want = () => [...new Set(ids)].map(groupById).filter((g) => g && g.edited == null && g.files.length);
  if (!repo || !want().length) return;
  clearTimeout(nameT);
  nameT = setTimeout(async () => {
    const gs = want();
    if (!gs.length) return;
    const sent = new Map(gs.map((g) => [g.id, JSON.stringify([g.files, g.hunks || null])]));
    try {
      const r = await fetch(`/api/changes/name?repo=${encodeURIComponent(repo)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ groups: gs.map((g) => ({ id: g.id, files: g.files, hunks: g.hunks })) }) });
      if (!r.ok || cs.repo !== repo) return;
      const { groups } = await r.json();
      let changed = false;
      for (const x of groups) {
        const g = groupById(x.id);
        // you typed over it, or moved more files since: this answer is out of date
        if (!g || g.edited != null || sent.get(g.id) !== JSON.stringify([g.files, g.hunks || null])) continue;
        const before = subjectFor(g);
        const { emoji, emojiSuggestions, ...rest } = x;
        Object.assign(g, rest, { emojiSuggestions });
        // the reasons were worked out again, so the "Check grouping" flag follows them. A commit you
        // moved a file into yourself is your call, not a doubt to raise.
        if (typeof rest.why === 'string') g.review = /weak links/.test(rest.why) && !(g.came && Object.keys(g.came).length);
        if (!g.emojiPicked) g.emoji = emoji;
        if (subjectFor(g) !== before) { renamed.add(g.id); changed = true; }
      }
      if (!changed) return;
      // a "Needs …" pill elsewhere names these commits by their old message
      for (const g of cs.groups) for (const n of g.needs || []) { const t = groupById(n.id); if (t && renamed.has(t.id)) n.title = subjectFor(t); }
      remember();
      draw();
    } catch {}
  }, 120);
}
function recheckSafe() {
  if (!cs.repo || !cs.groups.length) return;
  const sig = cs.repo + JSON.stringify(cs.groups.map((g) => [g.id, g.files, g.hunks || null]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  if (sig === cs.safeSig) return;
  cs.safeSig = sig;
  clearTimeout(safeT);
  safeT = setTimeout(async () => {
    try {
      const repo = cs.repo;
      const r = await fetch(`/api/changes/needs?repo=${encodeURIComponent(repo)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ groups: cs.groups.map((g) => ({ id: g.id, title: subjectFor(g), files: g.files, hunks: g.hunks })) }) });
      if (!r.ok || cs.repo !== repo || cs.safeSig !== sig) return;
      const { groups } = await r.json();
      const byId = new Map(groups.map((x) => [x.id, x]));
      let changed = false;
      for (const g of cs.groups) {
        const x = byId.get(g.id); if (!x) continue;
        const needs = x.needs.length ? x.needs : undefined;
        if (g.safe === x.safe && JSON.stringify(g.needs) === JSON.stringify(needs)) continue;
        if (g.safe === false && x.safe) unlocked.add(g.id);
        g.safe = x.safe; g.needs = needs; changed = true;
      }
      if (!changed) return;
      orderBySafety();
      draw();
    } catch {}
  }, 250);
}

// Safe to push: a suggestion that uses something only another suggestion brings in can't go out alone.
function safePill(g) {
  if (g.safe == null || cs.groups.length < 2) return '';
  if (g.safe) return `<span class="sp-pill is-safe" title="Nothing here needs your other changes">${icon('Tick02', 12)}Safe to push</span>`;
  const n = g.needs || [], why = n.map((x) => `${x.title}: ${x.why.join(', ')}`).join('\n');
  const label = n.length === 1 ? `Needs “${esc(n[0].title)}”` : `Needs ${n.length} other commits`;
  return `<span class="sp-pill is-risk" title="Commit and push it together with:\n${esc(why)}">${icon('Link01', 12)}<span class="sp-txt">${label}</span></span>`;
}
function card(g, i) {
  const files = g.files.filter((p) => cs.files.has(p));
  const shown = shownFiles(g);
  const picked = files.filter((p) => isOn(g, p));
  const add = picked.reduce((s, p) => s + (viewOf(g, p)?.add || 0), 0);
  const del = picked.reduce((s, p) => s + (viewOf(g, p)?.del || 0), 0);
  const busy = cs.busy === g.id;
  const subj = subjectFor(g);
  const highs = picked.flatMap((p) => (cs.files.get(p)?.warnings || []).filter((w) => w.level === 'high').map((w) => `${p.split('/').pop()} ${w.text}`));
  const long = subj.length > 72;
  // The description is optional, so it stays tucked away until asked for.
  const bodyOpen = cs.bodyOpen.has(g.id), hasBody = !!(g.body || '').trim();
  return `<section class="cm-card" data-k="c:${esc(g.id)}" data-drop="${esc(g.id)}" data-group="${esc(g.id)}">
    <header class="cm-head">
      <div class="cm-subject ${long ? 'is-long' : ''} ${cs.format === 'gitmoji' || cs.format === 'both' ? 'has-emoji' : ''}">
        ${cs.format === 'gitmoji' || cs.format === 'both' ? `<button class="cm-emoji" data-emoji="${esc(g.id)}" title="Pick a gitmoji">${emo(g.emoji || '✨')}</button>` : ''}
        <input data-subject="${esc(g.id)}" value="${esc(cs.format === 'conventional' ? subj : subj.replace(LEAD, ''))}" spellcheck="true" aria-label="Commit message" placeholder="Write your own message" title="Click to edit the message">
        <span class="cm-subj-tools"><span class="cm-count mono" title="Keep the first line under 72 characters">${subj.length >= 60 ? subj.length : ''}</span></span>
      </div>
      <span class="cm-head-tools">
        ${safePill(g)}
        ${g.review ? `<span class="cm-badge is-review" title="${esc(doubtWhy(g))}">Check grouping</span>` : ''}
        ${g.edited != null ? `<button class="text-btn" data-reset="${esc(g.id)}" title="Go back to the suggested message">Reset</button>` : ''}
        <button class="icon-btn sm cm-more" data-more="${esc(g.id)}" aria-haspopup="menu" title="More" aria-label="More for this commit">${icon('MoreHorizontal', 15)}</button>
        <button class="${cs.groups.length > 1 ? 'btn-secondary' : 'btn-primary'} cm-add" data-commit="${esc(g.id)}" ${picked.length ? '' : 'disabled'} title="Commit this and put it in the cart">${icon('ShoppingCartAdd01', 15)}<span>Add to cart</span></button>
      </span>
    </header>
    ${files.length > 1 ? `<p class="cm-sub mono">${picked.length < files.length ? `${picked.length} of ${files.length} files` : `${files.length} file${files.length > 1 ? 's' : ''}`} · <span class="a">+${compact(add)}</span> <span class="d">−${compact(del)}</span></p>` : ''}
    ${g.review && g.why && !/^grouped by/i.test(g.why) ? `<p class="cm-why">${esc(g.why)}</p>` : ''}
    ${highs.length ? `<div class="cm-alert">${icon('Alert02', 14)}<span>Heads up: ${esc(highs.slice(0, 2).join('; '))}${highs.length > 2 ? ` and ${highs.length - 2} more` : ''}.</span></div>` : ''}
    ${bodyOpen ? `<div class="cm-msg"><textarea data-body="${esc(g.id)}" rows="${Math.min(8, Math.max(2, (g.body || '').split('\n').length))}" placeholder="Optional description: what changed and why">${esc(g.body || '')}</textarea></div>` : ''}
    <div class="cm-files">${shown.map((p) => fileRow(p, g)).join('')}${shown.length < files.length ? `<button class="cm-qmore mono" data-clearq title="Clear the search to see every file">${icon('Search01', 13)}${files.length - shown.length} more file${files.length - shown.length > 1 ? 's' : ''} in this commit</button>` : ''}</div>
  </section>`;
}

const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);

function draw() {
  remember();
  if (!host || !ctx || ctx.view !== 'commit' || ctx.repo === 'all') return paintPanel();
  if (cs.loading && !cs.data) {
    if (host.querySelector('.cm-sk')) return;
    // the commit cards' shape, so the real cards land where these sit
    const card = (n, w) => `<div class="cm-sk-card"><div class="cm-sk-h"><i class="sk sk-ic"></i><i class="sk sk-t" style="width:${w}%"></i><i class="sk sk-chip" style="margin-left:auto"></i><i class="sk sk-btn"></i></div>${Array.from({ length: n }, (_, i) => `<div class="cm-sk-f"><i class="sk sk-box-sm"></i><i class="sk" style="width:${[38, 30, 44][i % 3]}%"></i><i class="sk" style="width:44px;margin-left:auto"></i></div>`).join('')}</div>`;
    host.innerHTML = `<div class="cm-sk sk-box" aria-busy="true"><i class="sk sk-t" style="width:140px;height:16px"></i><i class="sk" style="width:200px;margin:-4px 0 6px"></i>${card(2, 34)}${card(1, 28)}${card(3, 40)}</div>`;
    return;
  }
  if (cs.error && !cs.data) { host.innerHTML = `<div class="empty">${ART_ERROR}<h3>Couldn't read changes</h3><p>${esc(cs.error)}</p></div>`; return; }
  const d = cs.data;
  const total = d.files.length;
  const q = qNow();
  const groups = q ? cs.groups.filter((g) => shownFiles(g).length) : cs.groups;
  const commitable = cs.groups.filter((g) => g.files.some((p) => isOn(g, p)));
  const add = d.files.reduce((s, f) => s + f.add, 0), del = d.files.reduce((s, f) => s + f.del, 0);
  if (cs.banner && !cs.banner.t) cs.banner.t = Date.now();
  const settled = cs.banner && Date.now() - cs.banner.t > 1700 ? 'is-settled' : '';
  const banner = cs.banner ? `<div data-k="b${cs.banner.t}" class="cm-banner ${cs.banner.error ? 'is-error' : ''} ${cs.banner.kind ? 'is-' + cs.banner.kind : ''} ${settled}">
      <span>${cs.banner.html}</span>
      ${cs.banner.undoDiscard && d.canUndoDiscard ? `<button class="text-btn bordered" data-undodiscard>${icon('Undo02', 14)}Bring back</button>` : ''}
      <button class="text-btn" data-dismiss aria-label="Dismiss">${icon('Cancel01', 14)}</button>
    </div>` : '';

  paintPanel();
  recheckSafe();
  // The Commit tab's badge: how many commits are ready, once they are sorted.
  if (!total) {
    paintHost(banner + (outgoing().length ? `<div class="empty cm-done cm-art">${ART_LOADED}<h3>Everything is in the cart</h3><p>Nothing left to commit. Hold to push when you're ready.</p></div>` : `<div class="empty cm-art">${ART_EMPTY}<h3>Your cart is empty</h3><p>${esc(ctx.repo)} is clean on ${esc(d.branch)}. Commits you make wait in the cart until you push.</p></div>`), true);
    return;
  }

  paintHost(`${banner}
    <div class="cm-bar">
      <div class="cm-summary">
        <h2>${q ? `${groups.length} of ${cs.groups.length} commit${cs.groups.length > 1 ? 's' : ''} match` : `${cs.groups.length} commit${cs.groups.length > 1 ? 's' : ''} ready`}</h2>
        <p class="mono">${total} changed file${total > 1 ? 's' : ''} · <span class="a">+${compact(add)}</span> <span class="d">−${compact(del)}</span>${cs.grouping ? ' · sorting…' : ''}</p>
      </div>
      <div class="cm-tools">
        <button class="text-btn bordered cm-regroup" data-regroup ${cs.grouping ? 'disabled' : ''} title="Sort the changes into commits again">${icon('MagicWand01', 14)}<span>Sort again</span></button>
        ${cs.groups.length > 1 ? `<button class="btn-primary cm-addall" data-commitall ${commitable.length && !cs.grouping ? '' : 'disabled'}>${icon('ShoppingCartAdd01', 15)}<span>Add all ${commitable.length} to cart</span></button>` : ''}
      </div>
    </div>
    ${cs.error ? `<div class="cm-banner is-error"><span>${esc(cs.error)}</span></div>` : ''}
    ${q && !groups.length ? `<div class="empty cm-nomatch">${ART_NO_MATCH}<h3>No files match</h3><p>Nothing in these ${cs.groups.length} commit${cs.groups.length > 1 ? 's' : ''} matches “${esc(ctx.q.trim())}”. Search looks at file names and commit messages.</p><button class="text-btn bordered" data-clearq>Clear search</button></div>` : `<div class="cm-list">${groups.map((g) => card(g, cs.groups.indexOf(g))).join('')}${q ? '' : `<div class="cm-newdrop" data-drop="__new">${icon('Add01', 14)}Drop here for a new commit</div>`}</div>`}`);
}

// Redraws that would change nothing leave the page alone, so animations in flight keep going.
// A redraw that does change something patches the page in place (patch, below) instead of replacing
// it: what stayed the same stays the same element. So the caret and focus stay where you are typing,
// an open diff keeps its scroll, hover states don't blink off and on under the pointer, and tick,
// entrance and FLIP animations that are running carry on instead of starting over.
// A node is the same one when its tag, its data-k (or, without one, its first class) match.
// data-re on a new node asks for a fresh element (to replay an entrance); el.__gone marks an element
// that an exit animation has already folded away, which is never used again.
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-k') : null);
const sameNode = (o, n) => o.nodeType === n.nodeType && o.nodeName === n.nodeName
  && (o.nodeType !== 1 || (!o.__gone && !n.hasAttribute('data-re') && keyOf(o) === keyOf(n) && (o.classList[0] || '') === (n.classList[0] || '')));
function patchNode(o, n) {
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  const html = o.namespaceURI === 'http://www.w3.org/1999/xhtml';
  // icons and diff bodies are big and rarely change: one native compare instead of walking them
  if ((!html || o.classList.contains('cm-dv')) && o.isEqualNode(n)) return;
  // inline styles belong to whoever set them (a running fold, the banner's clock) unless the markup has its own
  for (const a of n.attributes) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
  for (let i = o.attributes.length - 1; i >= 0; i--) { const name = o.attributes[i].name; if (name !== 'style' && !n.hasAttribute(name)) o.removeAttribute(name); }
  if (html && (o.nodeName === 'INPUT' || o.nodeName === 'TEXTAREA')) {
    if (o.type === 'checkbox' || o.type === 'radio') { const on = n.hasAttribute('checked'); if (o.checked !== on) o.checked = on; }
    else if (o.value !== n.value) {
      // what you typed is already what the markup says, so this only runs when the message itself changed (Reset, a new style)
      const at = o === document.activeElement ? [o.selectionStart, o.selectionEnd, o.selectionDirection] : null;
      o.value = n.value;
      if (at) try { o.setSelectionRange(...at); } catch {}
    }
    return;
  }
  patchKids(o, n);
}
function patchKids(from, to) {
  let o = from.firstChild, olds = null, news = null;
  for (let n = to.firstChild, next; n; n = next) {
    next = n.nextSibling;
    const k = keyOf(n);
    let hit = null;
    if (k != null) {
      if (!olds) { olds = new Map(); for (let c = o; c; c = c.nextSibling) { const ck = keyOf(c); if (ck != null && !c.__gone && !olds.has(ck)) olds.set(ck, c); } }
      hit = olds.get(k) || null;
      if (hit && (hit.parentNode !== from || !sameNode(hit, n))) hit = null;
      if (hit) olds.delete(k);
    } else if (n.nodeType !== 1) {
      if (o && o.nodeType === n.nodeType) hit = o; // text only pairs with the text right here: looking ahead for it would throw away the elements in between
    } else {
      for (let c = o; c; c = c.nextSibling) if (keyOf(c) == null && sameNode(c, n)) { hit = c; break; }
    }
    if (!hit) { from.insertBefore(n, o); continue; }
    // Whatever sits before it and isn't coming back goes now, so the one we keep doesn't have to move
    // (a move would restart its animations and drop focus inside it).
    while (o && o !== hit) {
      const ok = keyOf(o);
      if (ok != null && !o.__gone) {
        if (!news) { news = new Set(); for (let c = n; c; c = c.nextSibling) { const ck = keyOf(c); if (ck != null) news.add(ck); } }
        if (news.has(ok) && (!olds || olds.get(ok) === o)) break; // still wanted further down
      }
      const dead = o; o = o.nextSibling; dead.remove();
    }
    if (o === hit) o = o.nextSibling; else from.insertBefore(hit, o);
    patchNode(hit, n);
  }
  while (o) { const dead = o; o = o.nextSibling; dead.remove(); }
}
function patch(root, html) {
  const t = document.createElement('template'); t.innerHTML = html;
  const act = document.activeElement, own = act && act !== document.body && root.contains(act);
  const sel = own && act.selectionStart != null ? [act.selectionStart, act.selectionEnd, act.selectionDirection] : null;
  patchKids(root, t.content);
  // a card that changed places took its focused field with it: hand the focus back
  if (own && act.isConnected && document.activeElement !== act) { act.focus({ preventScroll: true }); if (sel) try { act.setSelectionRange(...sel); } catch {} }
}

let painted = '', paintedNode = null;
// renew: draw from scratch (empty states, whose art plays as it arrives).
function paintHost(html, renew = false) {
  if (html !== painted || !paintedNode || host.firstElementChild !== paintedNode) {
    // When cards swap order (one just became safe and rose), they glide there (FLIP) instead of jumping.
    // The same after a file moved from one card to another: the cards below slide to make room.
    const ours = !!paintedNode && host.firstElementChild === paintedNode;
    const was = new Map(ours ? [...host.querySelectorAll('.cm-card[data-group]')].map((el) => [el.dataset.group, el.getBoundingClientRect().top]) : []);
    if (ours && !renew) patch(host, html); else host.innerHTML = html;
    painted = html; paintedNode = host.firstElementChild;
    const now = [...host.querySelectorAll('.cm-card[data-group]')];
    const moved = cs.flip || now.map((el) => el.dataset.group).filter((id) => was.has(id)).join() !== [...was.keys()].filter((id) => now.some((el) => el.dataset.group === id)).join();
    cs.flip = false;
    if (moved && was.size && !calm()) {
      // read every card's new place first, then start the animations: one layout, not one per card
      const tops = now.map((el) => el.getBoundingClientRect().top);
      now.forEach((el, i) => {
        const top = was.get(el.dataset.group);
        const dy = top == null ? 0 : top - tops[i];
        if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: M_EASE.smooth });
      });
    }
  }
  for (const id of unlocked) {
    const pill = host.querySelector(`.cm-card[data-group="${CSS.escape(id)}"] .sp-pill.is-safe`);
    if (pill && !calm()) pill.animate([{ transform: 'scale(.6)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: .6 }, { transform: 'none' }], { duration: MS.soft, easing: M_EASE.smooth });
  }
  unlocked.clear();
  for (const id of renamed) {
    const input = host.querySelector(`.cm-card[data-group="${CSS.escape(id)}"] .cm-subject input`);
    if (input && !calm() && document.activeElement !== input) input.animate([{ opacity: 0, transform: 'translateY(4px)', filter: 'blur(2px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: MS.quick, easing: M_EASE.quick });
  }
  renamed.clear();
  const b = host.querySelector('.cm-banner');
  if (b && cs.banner?.t) b.style.setProperty('--fx-t', `${-(Date.now() - cs.banner.t)}ms`);
}

// ---------- actions ----------
// Re-run the engine against the current working tree and replace the proposed groups.
async function regroup() {
  if (cs.grouping || cs.busy || !cs.repo) return;
  cs.grouping = true; draw();
  try {
    const data = await api(`/api/changes?repo=${encodeURIComponent(cs.repo)}`);
    if (cs.repo !== data.repo) return;
    cs.data = data;
    cs.files = new Map(data.files.map((file) => [file.path, file]));
    adoptGroups(data.groups);
    cs.off.clear(); cs.hunksOff.clear();
    toast(`Regrouped into ${data.groups.length} suggested commit${data.groups.length === 1 ? '' : 's'}`);
  } catch (error) {
    toast(`Couldn’t regroup: ${error.message}`, { type: 'error' });
  } finally {
    cs.grouping = false; draw();
  }
}

async function discard(what, el) {
  if (el) el.__gone = true; // folded away: the next redraw makes a new one rather than reusing it
  await discardOut(el);
  return run('discard', async () => {
    const r = await api(`/api/changes/discard?repo=${encodeURIComponent(cs.repo)}`, what);
    const names = [...(what.files || []), ...Object.keys(what.partial || {})].map((p) => p.split('/').pop());
    const label = what.partial && !what.files?.length && names.length === 1 ? `${Object.values(what.partial)[0].length > 1 ? 'chunks' : 'a chunk'} of ${names[0]}` : names.length === 1 ? names[0] : `${r.discarded} files`;
    cs.banner = null;
    toast(`Discarded ${label}`, { action: 'Undo', onAction: undoDiscard });
  });
}
// Brings back the last discard, from the toast's Undo.
function undoDiscard() {
  return run('undo', async () => {
    const r = await api(`/api/changes/discard-undo?repo=${encodeURIComponent(cs.repo)}`, {});
    toast(`Brought back ${r.restored} file${r.restored > 1 ? 's' : ''}`, { type: 'success' });
  });
}

const groupById = (id) => cs.groups.find((g) => g.id === id);

// Why a "Check grouping" badge is there, in plain words, from the reasons the grouping gave.
const DOUBT = [
  [/^you grouped these before/, 'you put them together before'],
  [/^same name/, 'the files share a name'],
  [/co-change/, 'they have changed together before'],
  [/^imports /, 'one file loads another'],
  [/^(uses|changes|removes|both (touch|add|drop)) /, 'they mention the same names in the code'],
  [/^(one topic|share rare changed terms|related code|same kind of edit)/, 'the changes use similar words'],
  [/^(one folder|same file|one file split up)/, 'they sit in the same place'],
  [/^styles /, 'one styles the other'],
  [/^tests for /, 'one tests the other'],
  [/^(documents it|changelog entry)/, 'one describes the other'],
  [/^(removed together|same clear-out|takes one mode out)/, 'they remove the same thing'],
  [/^built and used together/, 'one is used by the other'],
  [/^saved in the same sitting/, 'you saved them around the same time'],
  [/^saved hours apart/, 'you saved them hours apart'],
];
function doubtWhy(g) {
  const said = new Set();
  for (const part of String(g.why || '').split('·').map((x) => x.trim())) {
    const hit = DOUBT.find(([re]) => re.test(part));
    if (hit) said.add(hit[1]);
  }
  const two = [...said].slice(0, 2);
  const lead = "staged isn't sure these files belong together.";
  if (!two.length) return `${lead} Nothing strong links them.`;
  return `${lead} They were grouped because ${two.join(' and ')}, and that link is weak for at least one file.`;
}

async function commitGroup(g) {
  const picked = g.files.filter((p) => isOn(g, p));
  const whole = [], partial = {};
  for (const p of picked) {
    const ids = pickedHunks(g, p).map((h) => h.id);
    if (allHunks(p).length && ids.length < allHunks(p).length) partial[p] = ids;
    else whole.push(p);
  }
  const message = messageFor(g);
  const add = picked.reduce((s, p) => s + (viewOf(g, p)?.add || 0), 0), del = picked.reduce((s, p) => s + (viewOf(g, p)?.del || 0), 0);
  const res = await api(`/api/changes/commit?repo=${encodeURIComponent(cs.repo)}`, { files: whole, partial, message });
  try {
    const tally = new Map();
    for (const p of picked) { const o = originOf(g, p); tally.set(o, (tally.get(o) || 0) + 1); }
    const originSubject = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const touched = !g.origin || picked.some((p) => g.came && p in g.came) || !sameSet(g.origin.files, picked) || (g.origin.chunks ?? '') !== chunkKey(Object.fromEntries(picked.filter((p) => partial[p] || (g.origin.chunks || '').includes(p + '#')).map((p) => [p, pickedHunks(g, p).map((h) => h.id)])));
    note('commit', { sha: res.sha, units: [...whole, ...Object.entries(partial).flatMap(([p, ids]) => ids.map((id) => p + '#' + id))], subject: message.split('\n')[0], engineSubject: engineSubject(g), originSubject, touched, renamed: g.edited != null, review: !!g.review });
  } catch {}
  // whole files leave the group; partly committed files stay with their remaining chunks
  // chunks you left unticked stay here; the file's other chunks stay with their own commits
  for (const p of Object.keys(partial)) {
    const left = ownedHunks(g, p).filter((h) => !partial[p].includes(h.id)).map((h) => h.id);
    const elsewhere = cs.groups.some((x) => x !== g && x.files.includes(p));
    if (!left.length) { partial[p] = null; if (g.hunks) delete g.hunks[p]; }
    else if (elsewhere) (g.hunks ||= {})[p] = left;
    const off = cs.hunksOff.get(p);
    if (off) { for (const id of ownedHunks(g, p).map((h) => h.id)) if (!left.includes(id)) off.delete(id); if (!off.size) cs.hunksOff.delete(p); }
  }
  g.files = g.files.filter((p) => (cs.off.has(p) && !isSplit(g, p)) || partial[p]);
  return { sha: res.sha, subject: message.split('\n')[0], n: picked.length, add, del };
}
// Hand over: the moment the commit exists, its row goes into the cart, so it slides in while the card
// is still leaving instead of after the reloads. The server's copy replaces it on the next refresh.
function handIn(r) {
  if (r?.sha && pd.repo === cs.repo && !demo && (pd.outgoing?.upstream || pd.outgoing?.commits?.length)) {
    const list = pd.outgoing?.commits;
    const row = { sha: r.sha, subject: r.subject, at: Date.now(), files: r.n, add: r.add, del: r.del, undo: true, safe: true };
    if (list) { if (!list.some((c) => c.sha === r.sha)) list.unshift(row); }
    else if (pd.outgoing) pd.outgoing.commits = [row];
    // If the cart is already open, the row slides in while the card leaves. If it isn't, opening it now
    // would squeeze the cards mid-fold (they reflow to the narrower width), so it opens right after.
    if (pd.outgoing) { cs.panel.fresh = r.sha; closedRepos.delete(cs.repo); if (panelEl && document.body.classList.contains('has-cmp')) paintPanel(); }
  }
  return r;
}

async function warnOk(groups) {
  const highs = groups.flatMap((g) => g.files.filter((p) => isOn(g, p)).flatMap((p) => (cs.files.get(p)?.warnings || []).filter((w) => w.level === 'high').map((w) => `<li><b>${esc(p)}</b> ${esc(w.text)}</li>`)));
  if (!highs.length) return true;
  return confirmDialog({ title: 'Commit anyway?', text: `These look risky to commit:<ul class="warn-list">${highs.join('')}</ul>Untick them to leave them out.`, ok: 'Commit anyway', danger: true });
}

function reviewAll() {
  const P = cs.panel;
  P.mode = 'review'; P.order = cs.groups.filter((x) => x.files.some((p) => isOn(x, p))); P.state = new Map(); closedRepos.delete(cs.repo); P.pushed = null;
  paintPanel(true);
}
async function makeAll() {
  const P = cs.panel, order = P.order;
  if (!(await warnOk(order))) return;
  // keep the main list in the reviewed order too
  cs.groups = [...order, ...cs.groups.filter((g) => !order.includes(g))];
  P.mode = 'run'; P.shaOf = new Map();
  // committing empties g.files, so keep the counts the rows show
  P.count = new Map(order.map((g) => [g.id, g.files.filter((p) => isOn(g, p)).length]));
  paintPanel();
  await run('all', async () => {
    for (const [i, g] of order.entries()) {
      P.state.set(g.id, 'busy'); paintPanel();
      const r = await commitGroup(g);
      // each one ticks with a note a step higher than the last, so a batch plays a little run
      P.state.set(g.id, 'done'); P.tick = g.id; P.shaOf.set(g.id, r.sha); paintPanel(); P.tick = null;
      if (!calm()) sfxTick(i);
      if (!calm()) await new Promise((ok) => setTimeout(ok, 180));
    }
    if (!calm()) await new Promise((ok) => setTimeout(ok, 380));
  });
  // The rows you just made turn into the commits waiting to push, gliding to their new places.
  P.mode = null; P.order = []; P.state = new Map();
  paintPanel();
  if (!calm()) setTimeout(sfxLand, 120);
}

// ---------- side panel ----------
// Docked on the right, not a dialog: the commits you're about to make, then every commit that is
// waiting to be pushed (not just the last one), and once they're pushed it empties and goes away.
// It isn't tied to the Commit tab: while a repo has commits to push, the panel stays docked on every
// view of that repo, and swaps to the next repo's commits when you switch. Closing it hides it for
// that repo until you open it again from the "N to push" button in the header.
let panelEl = null;
const pd = { repo: null, branch: '', canUndo: false, outgoing: null, at: 0 };
const closedRepos = new Set();
let route = { repo: null, view: null }, onPushed = null;
const NO_PANEL = ['readme', 'settings'];
const onRepoView = () => !!route.repo && route.repo !== 'all' && !NO_PANEL.includes(route.view) && pd.repo === route.repo;
// The practice cart was removed; demo stays null, so the cart always shows the repo's real commits.
let demo = null;
const cartKey = () => (demo ? '__practice' : route.repo);
const outgoing = () => (demo ? demo.items : onRepoView() ? pd.outgoing?.commits || [] : []);
const onCommitView = () => onRepoView() && route.view === 'commit' && !!host?.isConnected && ctx?.view === 'commit' && cs.repo === route.repo;
// A sheet: this repo's push receipt, printed on paper, or the weekly statement, a card of pixels (which can show anywhere).
let stmt = null;
const curSheet = () => stmt || (cs.panel.pushed?.repo === cartKey() ? cs.panel.pushed : null);
// last: show last week instead of this one. from: the card on screen being swapped (the button on it).
export function openStatement(last = false, from = null) {
  const now = Date.now(), lastWeek = weekOf(now).start - 1, at = last ? lastWeek : now;
  // Half a year of pushes, for the best week the bar is measured against. The other week is read from the same ones.
  const pushes = from?.pushes || api(`/api/changes/pushes?since=${weekOf(lastWeek - 182 * 864e5).start}`).then((d) => d.pushes, () => null);
  if (from && stmt !== from) return;
  const fresh = !panelEl;
  stmt = { id: 's' + now, last, pushes, refocus: !!from, ready: pushes.then((p) => ({ spec: statementSpec(p, at, now), best: bestWeek(p, at) })) };
  paintPanel(fresh);
}
const panelOpen = () => !!(stmt || demo || ((cs.panel.mode && onCommitView()) || (cs.panel.pushed && cs.panel.pushed.repo === route.repo)) || (outgoing().length && !closedRepos.has(route.repo)));
export function setPanelRoute(r, pushed) {
  onPushed = pushed;
  const was = route.repo;
  route = { repo: r.repo, view: r.view, remote: r.remote || '', provider: r.provider || '' };
  if (stmt && r.repo === 'all' && r.view === 'week') closeStatement(); // Home has the statement on the page itself
  if (was !== r.repo && !cs.panel.pushed && cs.panel.mode !== 'run') { cs.panel.mode = null; cs.panel.order = []; }
  if (r.repo && r.repo !== 'all' && !NO_PANEL.includes(r.view)) {
    if (pd.repo !== r.repo) Object.assign(pd, { repo: r.repo, branch: '', canUndo: false, outgoing: null, at: 0 });
    if (Date.now() - pd.at > 4000) refreshOutgoing();
  }
  paintPanel();
}
// The cart's check follows your files: coming back to staged re-reads it right away.
export function refreshCart() { if (pd.repo && onRepoView()) refreshOutgoing(); }
export function openPanel() { closedRepos.delete(route.repo); paintPanel(true); if (onCommitView()) draw(); }
async function refreshOutgoing() {
  const repo = pd.repo; pd.at = Date.now();
  try {
    const d = await api(`/api/changes/outgoing?repo=${encodeURIComponent(repo)}`);
    if (pd.repo !== repo) return;
    Object.assign(pd, { branch: d.branch, canUndo: d.canUndo, outgoing: d.outgoing, at: Date.now() });
  } catch {}
  paintPanel();
}
// The panel and the page move together on one curve: it slides in from the edge while the page
// makes room, and slides back out while the page settles. Rows keep their place across redraws
// (FLIP), so a new commit pushes the others down instead of the list blinking.
const SLIDE = M_EASE.smooth;
let lastMode = '';
// The cart on its way out. Opening it again while it is still sliding catches that same panel and
// brings it back from where it is, rather than a second one sliding in over the first.
let leaving = null;
const slideX = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
function landTarget() {
  const dot = panelEl?.querySelector('.cmp-item .cmp-dot');
  if (!dot) return null;
  // While the panel is still sliding in, aim for where the dot will be, not where it is now.
  return { isConnected: true, getBoundingClientRect() {
    const r = dot.getBoundingClientRect();
    const dx = panelEl ? document.documentElement.clientWidth - panelEl.offsetWidth - panelEl.getBoundingClientRect().left : 0;
    return new DOMRect(r.left + dx, r.top, r.width, r.height);
  } };
}
function paintPanel(animate = false) {
  const show = stmt || demo || (onRepoView() && pd.outgoing && panelOpen());
  document.body.classList.toggle('has-cmp', !!show);
  if (!show) {
    lastMode = '';
    if (panelEl && !panelEl.classList.contains('is-leaving')) {
      const el = panelEl; panelEl = null;
      if (calm()) el.remove();
      else {
        // Out on the close curve (shorter than the way in, the same pair the page settles on), starting
        // from wherever the panel is: closed while it was still sliding in, it turns round mid-way.
        const x = slideX(el);
        for (const a of el.getAnimations()) if (a.id === 'cmp-slide') a.cancel();
        el.classList.add('is-leaving');
        const out = el.animate([{ transform: `translateX(${x}px)` }, { transform: 'translateX(100%)' }], { duration: MS.close, easing: M_EASE.close, fill: 'forwards', id: 'cmp-slide' });
        leaving = { el, out };
        out.finished.then(() => { if (leaving?.el === el) leaving = null; el.remove(); }, () => {});
      }
    }
    return;
  }
  // The panel only slides in when it arrives. Asked to open while it is already there (Add all with the
  // cart showing), it used to jump off the edge and slide back in; now just its rows change.
  let from = null, arrives = !panelEl;
  if (!panelEl && leaving) {
    panelEl = leaving.el; from = slideX(panelEl); leaving.out.cancel(); leaving = null;
    panelEl.classList.remove('is-leaving'); panelEl.__html = null;
    animate = true;
  }
  if (!panelEl) {
    panelEl = document.createElement('aside');
    panelEl.className = 'cmp';
    panelEl.setAttribute('aria-label', 'Commits');
    panelEl.addEventListener('click', onPanelClick);
    // Keep a "Why?" open across redraws.
    panelEl.addEventListener('toggle', (e) => {
      const k = e.target?.dataset?.why; if (!k) return;
      const P = cs.panel; P.why ??= new Set();
      e.target.open ? P.why.add(k) : P.why.delete(k);
      if (panelEl) panelEl.__html = null;
    }, true);
    panelEl.addEventListener('dragstart', onPanelDrag);
    panelEl.addEventListener('dragover', onPanelDrag);
    panelEl.addEventListener('drop', onPanelDrag);
    panelEl.addEventListener('dragend', onPanelDrag);
    // The panel scrolls on its own: wheeling over the receipt (or the cart list) never moves the page behind it,
    // even when the paper is shorter than the panel or still printing.
    panelEl.addEventListener('wheel', (e) => {
      const box = e.target.closest('.rcpt-wrap, .wk-wrap, .cmp-list');
      if (!box) return e.preventDefault();
      const up = e.deltaY < 0;
      const can = !box.classList.contains('is-printing') && (up ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight - 1);
      if (!can) e.preventDefault();
    }, { passive: false });
    panelEl.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-cmp-push]'); if (b && e.button === 0) { e.preventDefault(); b.focus(); startCharge(b, e.clientX); } });
    panelEl.addEventListener('keydown', (e) => { const b = e.target.closest('[data-cmp-push]'); if (b && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); if (!e.repeat) startCharge(b); } });
    // Reorder from the keyboard: Alt + up or down on a focused row.
    panelEl.addEventListener('keydown', (e) => {
      const li = e.target.closest?.('.cmp-item[draggable="true"]'); if (!li || !e.altKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
      const i = +li.dataset.i, j = i + (e.key === 'ArrowUp' ? -1 : 1); if (j < 0 || j >= P.order.length) return;
      e.preventDefault(); [P.order[i], P.order[j]] = [P.order[j], P.order[i]]; paintPanel();
      panelEl.querySelector(`.cmp-item[data-i="${j}"]`)?.focus();
    });
    panelEl.addEventListener('keyup', (e) => { if ((e.key === ' ' || e.key === 'Enter') && charge) charge.finish(false); });
    document.body.appendChild(panelEl);
    animate = true;
  }
  const P = cs.panel, out = outgoing(), remote = demo ? true : pd.outgoing?.remote;
  const mode = curSheet() ? 'sheet' : (!demo && onCommitView() && P.mode) || 'out', prevMode = lastMode, switched = !animate && mode !== prevMode;
  lastMode = mode;
  // A printing receipt must not be redrawn halfway through, so later repaints leave it alone.
  if (mode === 'sheet' && prevMode === 'sheet' && panelEl.dataset.rcpt === curSheet().id) return;
  // Nor the cart while its push button is being held: a refresh landing mid-hold would swap the button
  // out from under the finger and the charge with it. It is painted when the hold ends.
  if (charge && !animate && !switched) { charge.stale = true; return; }
  const before = new Map();
  if (!animate) for (const li of panelEl.querySelectorAll('.cmp-item[data-k]')) before.set(li.dataset.k, li.getBoundingClientRect().top);
  const prevProg = P.prog ?? 0;
  let prog = null;
  const branch = esc(demo ? 'practice' : pd.branch || 'HEAD'), upstream = esc(demo ? 'nowhere (practice)' : pd.outgoing?.upstream || 'the remote');
  let title, sub, list, foot = '', body = null;
  const sheet = curSheet();
  if ((P.mode === 'review' || P.mode === 'run') && onCommitView() && !demo) {
    const n = P.order.length, done = [...P.state.values()].filter((x) => x === 'done').length;
    if (P.mode === 'run') prog = n ? done / n : 0;
    title = P.mode === 'run' ? `Adding ${Math.min(done + 1, n)} of ${n} to the cart` : `Add ${n} to the cart`;
    sub = P.mode === 'run' ? 'Hang on, this takes a moment' : '';
    list = P.order.map((g, i) => {
      const k = P.state.get(g.id), files = P.mode === 'run' && P.count?.has(g.id) ? P.count.get(g.id) : g.files.filter((p) => isOn(g, p)).length;
      const mark = k === 'done' ? `<i class="cmp-dot is-done">${icon('Tick02', 11)}</i>` : k === 'busy' ? '<i class="cmp-dot is-busy"></i>' : `<span class="cm-num mono">${i + 1}</span>`;
      return `<li class="cmp-item ${k ? 'is-' + k : ''} ${P.tick === g.id ? 'is-tick' : ''}" ${P.mode === 'review' ? 'draggable="true" tabindex="0" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="Drag, or Alt + arrow keys, to reorder"' : ''} data-i="${i}" data-k="${esc(P.shaOf?.get(g.id) || g.id)}">
        ${P.mode === 'review' ? `<span class="rv-grip" aria-hidden="true">${icon('DragDropVertical', 14)}</span>` : ''}${mark}
        <span class="cmp-main"><span class="cmp-subj">${esc(subjectFor(g))}</span><span class="mono muted">${files} file${files === 1 ? '' : 's'}</span></span>
        ${P.mode === 'review' ? `<span class="cmp-tools">
          <button class="icon-btn sm" data-cmp-merge="${i}" ${i ? '' : 'disabled'} title="Fold into the commit above" aria-label="Merge into the commit above">${icon('GitMerge', 13)}</button>
        </span>` : ''}
      </li>`;
    }).join('');
    foot = P.mode === 'review'
      ? `<button class="text-btn bordered" data-cmp-cancel>Cancel</button><button class="btn-primary" data-cmp-go>${icon('ShoppingCartAdd01', 15)}Add ${n} to cart</button>`
      : `<button class="btn-primary" disabled>Committing…</button>`;
  } else if (sheet) {
    // Pushed: no header, the paper says it all. Just a save and a close floating in the corner, and the
    // printer the paper comes out of. A weekly statement has a week switch too, and its card instead of the printer.
    const arrive = sheet.printed ? '' : ' is-arrive', week = sheet === stmt;
    body = `<div class="cmp-float">
        ${week ? `<button class="cmp-fbtn" data-stmt-week title="Show ${sheet.last ? 'this' : 'last'} week" disabled>${icon('Calendar03', 15)}<span>${sheet.last ? 'This' : 'Last'} week</span></button>` : ''}
        <button class="cmp-fbtn" data-rcpt-save title="Save as image" ${week ? 'disabled' : ''}>${icon('Image01', 15)}<span>Save image</span></button>
        <button class="cmp-fbtn is-icon" data-cmp-close title="Close" aria-label="Close">${icon('Cancel01', 14)}</button>
      </div>${week ? `
      <div class="wk-wrap">${cardHtml()}</div>` : `
      <div class="rcpt-wrap ${arrive ? 'is-printing' : ''}"><div class="rcpt-feed">${specHtml(sheet.spec)}</div></div>
      <div class="prn ${arrive ? 'is-on' : ''}" aria-hidden="true"><span class="prn-slot"><i></i></span><span class="prn-face">${MARK.replace('<svg ', '<svg class="prn-mark" ').replace('width="22" height="22"', 'width="14" height="14"')}<span class="prn-name">staged</span><span class="prn-grille"></span><i class="prn-led"></i></span></div>`}`;
  } else {
    const n = out.length;
    // The panel is your cart: commits drop in as you make them, and pushing is checking out.
    const bump = n > (P.lastN ?? n) ? ' is-bump' : '';
    P.lastN = n;
    title = `Cart<span class="cmp-count${bump}"${bump ? ' data-re' : ''}>${n}</span>`;
    sub = remote ? `${branch} → ${upstream}` : `${branch} · no remote yet`;
    const tf = out.reduce((s, c) => s + (c.files || 0), 0), ta = out.reduce((s, c) => s + (c.add || 0), 0), td = out.reduce((s, c) => s + (c.del || 0), 0);
    // A commit that needs something you haven't committed gets that file as a ghost row just above it,
    // tied to it by a dashed line, with "Add to commit" to fold it in (only the needed chunk, when
    // the file has other changes too). Problems with no file to add stay as a quiet line on the row.
    const ghosts = (c) => {
      const seen = new Set();
      return (c.risks || []).filter((r) => !r.soft && r.fix).filter((r) => { const k = r.fix.path + '#' + (r.fix.hunk || ''); return !seen.has(k) && seen.add(k); });
    };
    // Two short lines: the path, then how much of it and a "Why?" that opens the reason. While it's
    // going in, the dot on the rail spins and the button steps aside.
    P.why ??= new Set();
    const cap = (t) => t[0].toUpperCase() + t.slice(1);
    const ghostRow = (c, r) => {
      const busy = P.fixing === c.sha + '|' + r.fix.path;
      const k = c.sha + '|' + r.fix.path, open = P.why.has(k);
      const part = r.fix.hunk ? `1 of ${r.fix.hunks} chunks` : 'Whole file';
      return `<li class="cmp-ghost${busy ? ' is-busy' : ''}" data-k="g:${esc(k)}#${esc(r.fix.hunk || '')}">
        <i class="cmp-ring" aria-hidden="true"></i>
        <span class="cmp-gmain"><span class="mono" title="${esc(r.fix.path)}">${esc(r.fix.path)}</span>${busy
          ? `<small>Adding to “${esc(c.subject)}”…</small>`
          : `<details class="cmp-why" data-why="${esc(k)}"${open ? ' open' : ''}><summary>${part} · <u>Why?</u>${icon('ArrowDown01', 11)}</summary><p>“${esc(c.subject)}” ${esc(r.why)}.</p></details>`}</span>
        ${busy ? '' : `<button class="icon-btn sm bordered cmp-gadd" data-fix="${esc(c.sha)}" data-fix-path="${esc(r.fix.path)}" data-fix-hunk="${esc(r.fix.hunk || '')}" ${P.fixing || demo ? 'disabled' : ''} aria-label="Add to “${esc(c.subject)}”" title="Add to “${esc(c.subject)}”">${icon('Add01', 14)}</button>`}
      </li>`;
    };
    list = out.map((c, i) => `${ghosts(c).map((r) => ghostRow(c, r)).join('')}<li class="cmp-item is-out ${c.sha === P.fresh ? 'is-fresh' : ''} ${ghosts(c).length ? 'is-tied' : ''}" data-k="${c.sha}">
        <i class="cmp-dot" aria-hidden="true"></i>
        <span class="cmp-main"><span class="cmp-srow"><span class="cmp-subj" title="${esc(c.subject)}">${emojify(esc(c.subject))}</span>${(() => {
          const g = ghosts(c);
          if (g.length) { const w = g.length === 1 ? (g[0].fix.hunk ? '1 chunk' : '1 file') : `${g.length} files`; return `<i class="cmp-mark" title="Needs ${w}">${icon('Link01', 13)}</i>`; }
          return ''; // a heads-up says so once, in its own line under the commit
        })()}</span><span class="mono muted">${c.sha.slice(0, 7)}${c.files ? ` · ${c.files} file${c.files === 1 ? '' : 's'}` : ''} · ${ago(c.at)}</span></span>
        ${(() => {
          // what the ghost rows above don't cover: hard problems with nothing to add, then heads-ups
          const hard = (c.risks || []).filter((x) => !x.soft && !x.fix), soft = (c.risks || []).filter((x) => x.soft);
          let h = '';
          if (hard.length) h += `<span class="sp-why">${esc(cap(hard[0].why))}.${hard.length > 1 ? ` And ${hard.length - 1} more.` : ''}</span>`;
          if (soft.length) {
            const k = c.sha + '|soft';
            h += `<details class="cmp-why is-soft" data-why="${esc(k)}"${P.why.has(k) ? ' open' : ''}><summary>${icon('InformationCircle', 12)}<u>Heads-up</u>${icon('ArrowDown01', 11)}</summary>${soft.map((x) => `<p>${esc(cap(x.why))}.</p>`).join('')}</details>`;
          }
          return h;
        })()}
        ${i === 0 && c.undo && pd.canUndo && onCommitView() && !demo ? `<button class="text-btn sm" data-cmp-undo ${cs.busy ? 'disabled' : ''} title="Put this commit's changes back">Undo</button>` : ''}
      </li>`).join('');
    // Pushing is a big moment, so it's a hold, not a click: the bar charges, each commit lights up
    // from the oldest, and letting go early drains it back.
    const risky = out.filter((c) => c.safe === false).length;
    const missing = new Set(out.flatMap((c) => ghosts(c).map((r) => r.fix.path))).size;
    // One inset note: what's wrong, what it means, and one button that adds every missing piece.
    // Once the last one goes in, it turns green for a moment, then the footer is plain again.
    const needy = out.filter((c) => ghosts(c).length);
    const pieces = needy.reduce((s, c) => s + ghosts(c).length, 0);
    let verdict = '';
    if (needy.length) {
      const one = needy.length === 1, g1 = ghosts(needy[0]);
      const head = one ? `1 commit is missing ${g1.length === 1 ? (g1[0].fix.hunk ? 'a chunk' : 'a file') : 'files'}` : `${needy.length} commits are missing files`;
      const line = one ? `“${esc(needy[0].subject)}” needs ${g1.length === 1 ? (g1[0].fix.hunk ? '1 chunk' : '1 file') : `${g1.length} files`}.` : 'They work here, but not on GitHub yet.';
      const btn = pieces === 1 ? 'Add it' : pieces === 2 ? 'Add both' : `Add all ${pieces}`;
      verdict = `<div class="sp-sum"><i class="sp-sum-ic">${icon('Link01', 15)}</i><span class="sp-sum-tx"><b>${head}</b>${line}</span><button class="text-btn sm bordered" data-fix-all ${P.fixing || demo ? 'disabled' : ''}>${P.fixing === 'all' ? 'Adding…' : btn}</button></div>`;
    } else if (risky) {
      verdict = `<div class="sp-sum"><i class="sp-sum-ic">${icon('Link01', 15)}</i><span class="sp-sum-tx"><b>${risky === 1 ? '1 commit needs' : `${risky} commits need`} something you haven’t committed yet</b>Push anyway, or commit it first.</span></div>`;
    } else if (P.allIn && Date.now() - P.allIn < 5000) {
      verdict = `<div class="sp-sum is-ok"><i class="sp-sum-ic">${icon('Tick02', 14)}</i><span class="sp-sum-tx"><b>Every commit has what it needs</b>Safe to push.</span></div>`;
    }
    void missing;
    const total = verdict + `<div class="cmp-total"><span>Total</span><span class="mono">${tf} file${tf === 1 ? '' : 's'} · <b class="a">+${ta}</b> <b class="d">−${td}</b></span></div>`;
    if (remote) foot = total + (P.pushing
      ? `<button class="btn-primary cmp-push is-pushing is-approved" disabled>${icon('ArrowUp02', 15)}<span class="cmp-lbl">Pushing…</span></button>`
      : `<button class="btn-primary cmp-push" data-cmp-push ${cs.busy ? 'disabled' : ''} aria-label="Hold to push ${n} commit${n === 1 ? '' : 's'}"><i class="cmp-charge" aria-hidden="true"></i><span class="cmp-lbl"><span class="cmp-lbl-idle">${risky ? 'Hold to push anyway' : 'Hold to push'}</span><span class="cmp-lbl-hold">Keep holding…</span></span></button>`);
  }
  const html = `${sheet ? '' : `<header class="cmp-head">
      <div class="cmp-titles"><h3>${title}</h3>${sub ? `<p class="mono">${sub}</p>` : ''}</div>
      ${P.mode === 'run' ? '' : `<button class="icon-btn sm cmp-x" data-cmp-close aria-label="Close">${icon('Cancel01', 14)}</button>`}
      ${prog != null ? '<i class="cmp-prog" aria-hidden="true"></i>' : ''}</header>`}
    ${body ?? `<ol class="cmp-list scroll-fade">${list}</ol>`}
    ${foot ? `<footer class="cmp-foot">${foot}</footer>` : ''}`;
  // Nothing changed (several refreshes land after a commit): leave the DOM alone so running animations finish.
  if (!animate && !switched && html === panelEl.__html) return;
  // Same kind of list as before: patch it in place, so the list keeps its scroll, an open "Why?" and
  // the row under the pointer stay as they are. A different one (or the panel arriving) is drawn whole.
  const inPlace = !animate && !switched && !sheet && !!panelEl.firstElementChild;
  panelEl.__html = html;
  panelEl.classList.toggle('is-sheet', !!sheet);
  if (inPlace) patch(panelEl, html); else panelEl.innerHTML = html;
  if (P.fresh && P.freshShown === P.fresh) panelEl.querySelector('.cmp-item.is-fresh')?.classList.add('is-settled');
  if ((animate || switched) && P.fresh) P.freshShown = P.fresh; // it came in with the panel itself
  P.prog = prog;
  panelEl.dataset.rcpt = sheet ? sheet.id : '';
  if (sheet && sheet === stmt) openCard(sheet);
  else if (sheet && !sheet.printed) { sheet.printed = true; printReceipt(); }
  else if (sheet) panelEl.querySelector('.rcpt-stamp')?.classList.add('is-on');
  const bar = panelEl.querySelector('.cmp-prog');
  if (bar) { bar.style.transform = `scaleX(${prog})`; if (!calm()) bar.animate([{ transform: `scaleX(${prevProg})` }, { transform: `scaleX(${prog})` }], { duration: MS.smooth, easing: SLIDE }); }
  if (!calm()) {
    if (animate && arrives) panelEl.animate([{ transform: from == null ? 'translateX(100%)' : `translateX(${from}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: SLIDE, id: 'cmp-slide' });
    let n = 0;
    // A commit just made (hand over): its row opens a slot at the top, pushing the rows below down,
    // and slides out of the cart's left edge as the card slides off toward it. A thin green mark
    // on the edge shows where it came through.
    // (a later repaint redraws the row already settled, so its entrance never plays twice)
    const fresh = !animate && !switched && P.freshShown !== P.fresh ? panelEl.querySelector('.cmp-item.is-fresh') : null;
    if (fresh) {
      P.freshShown = P.fresh;
      // measure first, then start: reading the row's place after its height began to animate laid the panel out twice
      const h = fresh.offsetHeight, top = fresh.getBoundingClientRect().top - panelEl.getBoundingClientRect().top;
      fresh.style.overflow = 'hidden';
      fresh.animate([{ height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' }, { height: h + 'px' }], { duration: MS.smooth, easing: SLIDE, fill: 'backwards' }).finished.then(() => { fresh.style.overflow = ''; }, () => {});
      fresh.animate([{ opacity: 0, transform: 'translateX(-44px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: 40, easing: SLIDE, fill: 'backwards' });
      const slot = document.createElement('i');
      slot.className = 'cmp-slot';
      Object.assign(slot.style, { top: top + 6 + 'px', height: Math.max(12, h - 12) + 'px' });
      panelEl.append(slot);
      slot.animate([{ opacity: 0, transform: 'scaleY(.3)' }, { opacity: 1, transform: 'none', offset: .35 }, { opacity: 0, transform: 'none' }], { duration: 420, easing: 'ease-out', fill: 'both' }).finished.then(() => slot.remove(), () => slot.remove());
      setTimeout(sfxLand, 120);
    }
    // read every row's new place first, then start the animations
    const lis = fresh ? [] : [...panelEl.querySelectorAll('.cmp-item')];
    const tops = before.size ? lis.map((li) => (before.has(li.dataset.k) ? li.getBoundingClientRect().top : 0)) : [];
    for (const [i, li] of lis.entries()) {
      const was = before.get(li.dataset.k);
      if (was != null) {
        const dy = was - tops[i];
        if (Math.abs(dy) > 1) li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: SLIDE });
      } else if ((animate || switched) && !li.classList.contains('is-fresh')) {
        li.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: (animate ? 120 : 30) + n++ * 35, easing: SLIDE, fill: 'backwards' });
      }
    }
  }
  // keep the new row marked for a moment, so a repaint right after a commit doesn't restart its entrance
  if (P.fresh && !P.freshT) P.freshT = setTimeout(() => { P.fresh = null; P.freshT = null; }, 1600);
}
let dragI = null;
function onPanelDrag(e) {
  const P = cs.panel; if (P.mode !== 'review') return;
  const li = e.target.closest?.('.cmp-item');
  if (e.type === 'dragstart') {
    dragI = +li.dataset.i; li.classList.add('is-drag'); e.dataTransfer.effectAllowed = 'move';
    // A clear card follows the pointer instead of the browser's faint copy of the row.
    const ghost = document.createElement('div');
    ghost.className = 'cm-ghost'; ghost.style.cssText = 'left:-9999px;top:-9999px;transform:none';
    ghost.innerHTML = `<span class="cm-ghost-grip"><i></i></span><span class="cm-ghost-name">${esc(li.querySelector('.cmp-subj')?.textContent || '')}</span>`;
    document.body.appendChild(ghost); e.dataTransfer.setDragImage(ghost, 18, 18); setTimeout(() => ghost.remove(), 0);
  }
  else if (e.type === 'dragover') { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; for (const x of panelEl.querySelectorAll('.cmp-item')) x.classList.toggle('is-over', x === li && +x.dataset.i !== dragI); }
  else if (e.type === 'drop') { e.preventDefault(); if (!li || dragI == null) return; const [g] = P.order.splice(dragI, 1); P.order.splice(+li.dataset.i, 0, g); dragI = null; paintPanel(); }
  else { dragI = null; for (const x of panelEl.querySelectorAll('.is-drag, .is-over')) x.classList.remove('is-drag', 'is-over'); paintPanel(); } // let go outside the list: nothing changed, so nothing is redrawn and the marks are lifted by hand
}
function onPanelClick(e) {
  const P = cs.panel, t = (q) => e.target.closest(q);
  let b;
  if (t('[data-cmp-close]') && curSheet()) return tearReceipt();
  if (t('[data-cmp-close]')) { if (P.mode === 'review') { P.mode = null; P.order = []; } P.pushed = null; if (demo) demo = null; else closedRepos.add(route.repo); paintPanel(); return onCommitView() ? draw() : undefined; }
  if ((b = t('[data-stmt-week]')) && stmt) { b.disabled = true; return openStatement(!stmt.last, stmt); }
  if ((b = t('[data-rcpt-save]')) && curSheet()) {
    b.disabled = true;
    const sheet = curSheet();
    return Promise.resolve(sheet.ready || sheet).then(({ spec, best }) => shareSpec(spec, best)).then(({ copied }) => toast(copied ? 'Saved to Downloads and copied. Paste it into a post.' : 'Saved to Downloads'), (err) => toast(err.message, { type: 'error' })).finally(() => { b.disabled = false; });
  }
  if (t('[data-cmp-cancel]')) { P.mode = null; P.order = []; paintPanel(); return draw(); }
  if (t('[data-cmp-go]')) return makeAll();
  if ((b = t('[data-cmp-merge]'))) {
    const i = +b.dataset.cmpMerge; const [g] = P.order.splice(i, 1);
    P.order[i - 1].files.push(...g.files); cs.groups = cs.groups.filter((x) => x !== g);
    if (P.order.length < 2) { P.mode = null; P.order = []; }
    paintPanel(); return draw();
  }
  if ((b = t('[data-fix]'))) return addToCommit(b.dataset.fix, b.dataset.fixPath, b.dataset.fixHunk);
  if (t('[data-fix-all]')) return addAllMissing();
  if (t('[data-cmp-undo]')) {
    return run('undo', async () => {
      await api(`/api/changes/undo?repo=${encodeURIComponent(cs.repo)}`, {});
      toast('Undid the last commit. Its files are back in your changes.');
    });
  }
}

// Fold a file you haven't committed (or the one chunk that's needed) into a commit in the cart.
async function addToCommit(sha, path, hunk) {
  const repo = pd.repo, P = cs.panel;
  if (!repo || P.fixing) return;
  P.fixing = sha + '|' + path; paintPanel();
  try {
    const r = await api(`/api/changes/fixup?repo=${encodeURIComponent(repo)}`, { sha, path, hunk: hunk || undefined });
    P.fixing = null;
    try { if (!calm()) sfxTick(0); } catch {}
    toast(`Added ${path.split('/').pop()} to “${r.subject}”`, { type: 'success', action: 'Undo', onAction: async () => {
      try { await api(`/api/changes/fixup-undo?repo=${encodeURIComponent(repo)}`, {}); toast('Put back as it was'); } catch (e) { toast(e.message, { type: 'error' }); }
      await refreshOutgoing();
      if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
    } });
  } catch (e) { P.fixing = null; toast(e.message, { type: 'error' }); }
  await refreshOutgoing();
  markAllIn();
  if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
}
// Nothing missing any more: the footer note turns green for a moment.
function markAllIn() {
  const P = cs.panel;
  if ((pd.outgoing?.commits || []).some((c) => (c.risks || []).some((r) => !r.soft && r.fix))) return;
  P.allIn = Date.now(); paintPanel();
  setTimeout(() => paintPanel(), 5100);
}
// "Add both": fold every missing piece in, one at a time (each one rewrites the commits after it,
// so the list is read again between them). Stops at the first one that can't go in.
async function addAllMissing() {
  const repo = pd.repo, P = cs.panel;
  if (!repo || P.fixing) return;
  P.fixing = 'all'; paintPanel();
  let n = 0, err = null, last = null;
  for (let i = 0; i < 12; i++) {
    const c = (pd.outgoing?.commits || []).find((x) => (x.risks || []).some((r) => !r.soft && r.fix));
    if (!c) break;
    const r = c.risks.find((x) => !x.soft && x.fix);
    try {
      const res = await api(`/api/changes/fixup?repo=${encodeURIComponent(repo)}`, { sha: c.sha, path: r.fix.path, hunk: r.fix.hunk || undefined });
      last = { path: r.fix.path, subject: res.subject }; n++;
    } catch (e) { err = e; break; }
    await refreshOutgoing();
    if (pd.repo !== repo) break;
  }
  P.fixing = null;
  try { if (n && !calm()) sfxTick(0); } catch {}
  if (err) toast(n ? `Added ${n}, then: ${err.message}` : err.message, { type: 'error' });
  else if (n) toast(n === 1 ? `Added ${last.path.split('/').pop()} to “${last.subject}”` : `Added all ${n} missing pieces`, { type: 'success' });
  await refreshOutgoing();
  markAllIn();
  if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
}

// ---------- rename the last commit ----------
// Before a push it's a plain amend. After a push it's the newest commit only, the person is told it
// rewrites the remote, and the server updates it with a safe force push.
export async function renameLast(repo = cartKey(), onDone) {
  if (!repo || repo === 'all') return toast('Open a repo first');
  let h;
  try { h = await api(`/api/changes/head?repo=${encodeURIComponent(repo)}`); } catch (e) { return toast(e.message, { type: 'error' }); }
  if (!h.sha) return toast('This repo has no commits yet');
  if (!h.renamable) return toast('Only the newest pushed commit can be renamed', { type: 'warning' });
  const m = modal({
    title: 'Rename last commit',
    body: `<label class="field"><span>Message <em class="muted mono">${esc(h.sha.slice(0, 7))}</em></span><input data-rn value="${esc(h.subject)}" spellcheck="true" autofocus></label>
      ${h.pushed ? `<p class="modal-text">${icon('Alert02', 13)} Already pushed. Saving changes it on the remote too, unless someone has pushed since.</p>` : ''}`,
    actions: `<button class="text-btn bordered" data-no>Cancel</button><button class="btn-primary" data-yes>${h.pushed ? 'Rename and update remote' : 'Rename'}</button>`,
  });
  const input = m.el.querySelector('[data-rn]'), yes = m.el.querySelector('[data-yes]');
  setTimeout(() => input.select(), 40);
  m.el.querySelector('[data-no]').onclick = () => m.close();
  const save = async () => {
    const message = input.value.trim();
    if (!message) return input.focus();
    if (message === h.subject) return m.close();
    yes.disabled = true; yes.textContent = h.pushed ? 'Updating remote…' : 'Renaming…';
    try {
      await api(`/api/changes/rename?repo=${encodeURIComponent(repo)}`, { sha: h.sha, message, pushed: h.pushed });
      m.close(); toast(h.pushed ? 'Renamed, and the remote is updated' : 'Renamed', { type: 'success' });
      onDone?.();
      await refreshOutgoing();
      if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
    } catch (e) { yes.disabled = false; yes.textContent = h.pushed ? 'Rename and update remote' : 'Rename'; toast(e.message, { type: 'error' }); }
  };
  yes.onclick = save;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } });
}

// ---------- hold to push ----------
const HOLD_PUSH = 1200;
let charge = null;
function startCharge(btn, x = null) {
  const P = cs.panel;
  if (charge || P.pushing || btn.disabled) return;
  const t0 = performance.now();
  // oldest first: they leave in the order they were made
  const rows = [...panelEl.querySelectorAll('.cmp-item.is-out')].reverse();
  const fill = btn.querySelector('.cmp-charge');
  btn.classList.add('is-charging'); panelEl.classList.add('is-charging');
  // the charge fills in as pixels (ripple.js); the plain bar is only the reduced-motion fallback
  const px = pixelCharge(btn, HOLD_PUSH);
  const fa = calm() || px ? null : fill?.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: HOLD_PUSH, easing: 'cubic-bezier(.5, 0, .75, 1)', fill: 'forwards' });
  const timers = rows.map((li, i) => setTimeout(() => { li.classList.add('is-armed'); sfxTick(i); }, ((i + 1) / (rows.length + 1)) * HOLD_PUSH * 0.9));
  timers.push(setTimeout(() => btn.classList.add('is-ready'), HOLD_PUSH * 0.72));
  timers.push(setTimeout(() => finish(true), HOLD_PUSH));
  const early = () => finish(false);
  const finish = (go) => {
    if (charge?.finish !== finish) return;
    const stale = charge.stale;
    charge = null;
    timers.forEach(clearTimeout);
    removeEventListener('pointerup', early); removeEventListener('pointercancel', early); btn.removeEventListener('pointerleave', early); removeEventListener('blur', early);
    btn.classList.remove('is-ready'); panelEl?.classList.remove('is-charging');
    if (go) { px?.done(); return pushNow(btn); }
    if (stale) setTimeout(paintPanel, MS.close); // what was held back, once the charge has drained
    px?.drain(MS.close);
    btn.classList.remove('is-charging');
    for (const li of rows) li.classList.remove('is-armed');
    const held = performance.now() - t0;
    if (fa) {
      const m = new DOMMatrixReadOnly(getComputedStyle(fill).transform);
      fa.cancel();
      fill.animate([{ transform: `scaleX(${m.a})` }, { transform: 'scaleX(0)' }], { duration: MS.smooth, easing: SLIDE });
    }
    if (held > 160) sfxDrain();
    // a tap instead of a hold: the button gives a little shake so you know to keep pressing
    if (held < 300 && !calm()) btn.animate([{ transform: 'none' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(-1.5px)' }, { transform: 'none' }], { duration: 340, easing: 'ease-out' });
  };
  charge = { finish };
  addEventListener('pointerup', early); addEventListener('pointercancel', early); btn.addEventListener('pointerleave', early); addEventListener('blur', early);
}
async function pushNow(btn) {
  const P = cs.panel, practice = !!demo, repo = cartKey(), items = outgoing().slice();
  P.pushing = true; panelEl?.classList.add('is-sending');
  btn.classList.remove('is-charging'); btn.classList.add('is-pushing', 'is-launch');
  // Card accepted: the reader beeps, then the commits fly off to the remote.
  const lbl = btn.querySelector('.cmp-lbl');
  btn.classList.add('is-approved');
  if (lbl) lbl.innerHTML = `${icon('Tick02', 14)}Approved`;
  if (!calm()) { sfxApproved(); await new Promise((ok) => setTimeout(ok, 420)); }
  const upstream = practice ? 'nowhere (practice)' : pd.outgoing?.upstream || 'the remote', branch = practice ? 'practice' : pd.branch;
  // The receipt starts printing straight away and the push runs while it feeds out, so the wait
  // is the printer working, not a button that looks stuck. The stamp waits for the remote.
  const k = `staged-push-no:${repo}`;
  let no = 1;
  try { no = (+localStorage.getItem(k) || 0) + 1; } catch {}
  const link = practice ? '' : compareUrl(route.remote, route.provider, pd.outgoing?.base, items[0]?.sha);
  const R = { id: String(Date.now()), items, repo, name: practice ? 'practice' : repo, upstream, branch, at: Date.now(), practice, no, link };
  R.spec = receiptSpec(R);
  R.sent = (practice ? new Promise((ok) => setTimeout(ok, 600)) : api(`/api/x/push?repo=${encodeURIComponent(repo)}`, {})).then(() => {
    try { localStorage.setItem(k, String(no)); } catch {}
    if (!practice) logPush(R);
    return true;
  }, (e) => { toast(e.message, { type: 'error' }); return false; });
  P.pushed = R;
  panelEl?.classList.remove('is-sending');
  paintPanel();
  // P.pushing stays on until the remote answers, so closing the receipt early can't start a second push.
  const ok = await R.sent;
  P.pushing = false;
  if (!ok && !curSheet()) paintPanel();
  if (practice || !ok) return;
  await refreshOutgoing();
  if (onCommitView()) loadChanges(cs.repo, { keep: true });
  onPushed?.();
}
// The receipt glides up out of the printer at the bottom of the panel in one smooth pass, like a
// laser printer: it warms up, feeds the page out evenly, eases to a stop, then gets stamped.
function printReceipt() {
  const sheet = curSheet();
  const wrap = panelEl?.querySelector('.rcpt-wrap'), paper = panelEl?.querySelector('.rcpt'), prn = panelEl?.querySelector('.prn');
  // The old slip's timer must not stamp the paper that replaced it.
  const stamp = () => { if (curSheet() !== sheet) return; const st = panelEl?.querySelector('.rcpt-stamp'); if (!st) return; st.classList.add('is-on'); if (!calm()) { st.classList.add('is-slam'); sfxStamp(); } };
  const done = async () => {
    // Still pushing once the paper is out: the printer's light keeps breathing until the remote answers.
    const ok = await (sheet?.sent ?? true);
    if (curSheet() !== sheet) return;
    if (!ok) return unprint();
    wrap?.classList.remove('is-printing'); prn?.classList.remove('is-on');
    if (!calm()) { sfxBeeps(0.38); prn?.classList.add('is-beep'); setTimeout(() => prn?.classList.remove('is-beep'), 1200); } setTimeout(stamp, calm() ? 0 : 1050);
  };
  // The push failed: no stamp, the paper slides back into the printer and the cart comes back.
  const unprint = () => {
    const back = () => { if (cs.panel.pushed === sheet) { cs.panel.pushed = null; paintPanel(); } };
    prn?.classList.remove('is-on');
    if (!paper || calm()) return back();
    paper.animate([{ transform: 'none' }, { transform: 'translateY(100%)' }], { duration: 420, easing: 'cubic-bezier(.5, 0, .75, 0)', fill: 'forwards' }).finished.then(back, back);
  };
  if (!paper || calm()) return done();
  // The paper starts with its top edge right at the printer's slot (the bottom of the panel), so it
  // shows the moment the motor starts. A receipt taller than the panel used to start a whole paper
  // length down, out of sight, and the motor ran for seconds before anything appeared.
  // It feeds at a steady speed (about 4.5ms a pixel), and the motor runs exactly as long as it moves.
  const from = Math.max(1, Math.round((wrap ? wrap.getBoundingClientRect().bottom : paper.getBoundingClientRect().bottom) - paper.getBoundingClientRect().top));
  const warm = 380, ms = Math.round(Math.max(900, Math.min(7000, from * 4.5)));
  sfxLaser(warm, ms);
  const a = warm / (warm + ms), z = (warm + ms) / (warm + ms + 120);
  paper.animate([{ transform: `translateY(${from}px)`, offset: 0 }, { transform: `translateY(${from}px)`, offset: a * z }, { transform: 'translateY(-3px)', offset: z }, { transform: 'none', offset: 1 }],
    { duration: warm + ms + 120, easing: 'linear', fill: 'backwards' }).finished.then(done, done);
}
// The weekly statement's card: unlit until the pushes are read, then drawn and its buttons wake.
function openCard(sheet) {
  const el = panelEl.querySelector('.wk');
  drawCard(el);
  sheet.ready.then((week) => {
    if (stmt !== sheet || !el.isConnected) return;
    drawCard(el, week);
    for (const b of panelEl.querySelectorAll('[data-stmt-week], [data-rcpt-save]')) b.disabled = false;
    // Its old copy went with the last card, so focus comes back here.
    if (sheet.refocus && document.activeElement === document.body) panelEl.querySelector('[data-stmt-week]').focus();
  });
}
function closeStatement() { stmt = null; paintPanel(); if (onCommitView()) draw(); }
// Done: the receipt is torn off and the panel slides away.
function tearReceipt() {
  if (stmt) return closeStatement();
  const P = cs.panel, which = curSheet();
  const paper = panelEl?.querySelector('.rcpt');
  if (!which) return;
  if (which.tearing) return; // a second click doesn't tear it again
  which.tearing = true;
  const end = () => {
    if (curSheet() !== which) return;
    P.pushed = null; if (which.practice) demo = null;
    paintPanel(); if (onCommitView()) draw();
  };
  if (!paper || calm()) return end();
  sfxTear();
  paper.animate([{ transform: 'none', opacity: 1 }, { transform: 'translate(8px, -60px) rotate(5deg)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.5, 0, .75, 0)', fill: 'forwards' }).finished.then(end, end);
}

// After a card leaves, the next one slides up under the pointer. Its hover (the Add to cart label
// opening) waits until the pointer actually moves, so nothing pops open by itself.
function calmHover() {
  if (!host) return;
  host.classList.add('is-calm-hover');
  const off = () => { host.classList.remove('is-calm-hover'); removeEventListener('pointermove', arm); };
  let armed = false;
  const arm = () => { if (armed) off(); };
  setTimeout(() => { armed = true; addEventListener('pointermove', arm); }, MS.smooth + 400);
}
async function run(id, fn) {
  cs.busy = id; cs.error = ''; draw();
  try { await fn(); }
  catch (e) { cs.banner = { html: esc(e.message), error: true }; }
  finally { cs.busy = null; }
  await loadChanges(cs.repo, { keep: true });
  ctx.onChange && ctx.onChange();
}

function onClick(e) {
  const t = (s) => e.target.closest(s);
  let b;
  if ((b = t('[data-pick]'))) return ctx.pickRepo(b.dataset.pick);
  if (t('[data-clearq]')) return clearSearch();
  if ((b = t('[data-format]'))) {
    const f = b.dataset.format;
    for (const g of cs.groups) if (g.edited != null && g.editedFormat !== f) g.edited = null;
    cs.format = f; store.formats = { ...(store.formats || {}), [cs.repo]: f }; save(); return draw();
  }
  if ((b = t('[data-emoji]'))) { const g = groupById(b.dataset.emoji); return emojiPicker(b, { current: g.emoji, type: g.type, suggested: g.emojiSuggestions, onPick: (e, type) => { g.emoji = e; g.emojiPicked = true; if (type !== 'revert' && g.edited == null) { g.type = type; fetch(`/api/changes/learn-style?repo=${encodeURIComponent(cs.repo)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ type, emoji: e }) }).catch(() => {}); } draw(); } }); }
  if ((b = t('[data-moveopen]'))) return b.dataset.dragged ? undefined : openMoveMenu(b);
  if ((b = t('[data-more]'))) return openMoreMenu(b);
  if (t('[data-regroup]')) return regroup();
  if ((b = t('[data-chunks]'))) return togglePanel(cs.hunkOpen, b.dataset.g + '|' + b.dataset.chunks, b);
  if ((b = t('[data-diff]'))) return togglePanel(cs.open, b.dataset.g + '|' + b.dataset.diff, b);
  if ((b = t('[data-addbody]'))) {
    const id = b.dataset.addbody;
    if (cs.bodyOpen.has(id)) { cs.bodyOpen.delete(id); return draw(); }
    cs.bodyOpen.add(id); draw(); return host.querySelector(`[data-body="${CSS.escape(id)}"]`)?.focus();
  }
  if ((b = t('[data-reset]'))) { groupById(b.dataset.reset).edited = null; draw(); return renameReshaped([b.dataset.reset]); }
  if ((b = t('[data-dismiss]'))) { cs.banner = null; return draw(); }
  if ((b = t('[data-regroup]'))) return regroup();
  if ((b = t('[data-discard]'))) {
    const g = groupById(b.dataset.g), p = b.dataset.discard;
    return discard(g && isSplit(g, p) ? { partial: { [p]: g.hunks[p] } } : { files: [p] }, b.closest('.cm-file'));
  }
  if ((b = t('[data-discardhunk]'))) { e.preventDefault(); return discard({ partial: { [b.dataset.discardhunk]: [b.dataset.hid] } }, b.closest('.cm-chunk')); }
  if ((b = t('[data-discardgroup]'))) {
    if (e.detail !== 0) return; // a mouse or finger holds instead; see onHold
    const g = groupById(b.dataset.discardgroup);
    const files = g.files.filter((p) => cs.files.has(p));
    return confirmDialog({ title: `Discard ${files.length} file${files.length > 1 ? 's' : ''}?`, text: `Your changes to ${files.length > 1 ? 'these files' : esc(files[0])} go away. You can undo it right after, from the note at the bottom.`, ok: 'Discard', danger: true })
      .then((go) => go && discard(discardWhat(g), host.querySelector(`[data-group="${CSS.escape(g.id)}"]`)));
  }
  if ((b = t('[data-undodiscard]'))) return undoDiscard();
  if ((b = t('[data-commit]'))) {
    if (cs.busy) return;
    const g = groupById(b.dataset.commit);
    calmHover();
    return warnOk([g]).then((go) => {
      if (!go) return;
      let land = null;
      return run(g.id, async () => {
        // after run's first redraw, so the card being closed is the one on screen
        const cardEl = host.querySelector(`[data-group="${CSS.escape(g.id)}"]`);
        if (cardEl) cardEl.__gone = true; // folded away: if it has files left, the redraw makes it again
        land = commitFold(cardEl);
        const [r] = await Promise.all([commitGroup(g).then(handIn), land.ready]);
        if (!g.files.length) cs.groups = cs.groups.filter((x) => x !== g); // gone for good: don't draw it again before the reload
        closedRepos.delete(cs.repo); cs.panel.fresh = r.sha; cs.panel.made = true;
      }).then(() => { const ok = cs.panel.made; cs.panel.made = false; land?.(ok ? landTarget() : false); });
    });
  }
  if ((b = t('[data-commitall]'))) {
    if (cs.busy) return;
    const order = cs.groups.filter((x) => x.files.some((p) => isOn(x, p)));
    if (order.length > 1) return reviewAll();
    const g = order[0];
    return warnOk([g]).then((go) => {
      if (!go) return;
      let land = null;
      return run(g.id, async () => {
        // after run's first redraw, so the card being closed is the one on screen
        const cardEl = host.querySelector(`[data-group="${CSS.escape(g.id)}"]`);
        if (cardEl) cardEl.__gone = true; // folded away: if it has files left, the redraw makes it again
        land = commitFold(cardEl);
        const [r] = await Promise.all([commitGroup(g).then(handIn), land.ready]);
        if (!g.files.length) cs.groups = cs.groups.filter((x) => x !== g); // gone for good: don't draw it again before the reload
        closedRepos.delete(cs.repo); cs.panel.fresh = r.sha; cs.panel.made = true;
      }).then(() => { const ok = cs.panel.made; cs.panel.made = false; land?.(ok ? landTarget() : false); });
    });
  }
}

function onInput(e) {
  const el = e.target;
  if (el.dataset.subject) {
    const g = groupById(el.dataset.subject);
    g.edited = el.value;
    g.editedFormat = cs.format;
    const full = subjectFor(g);
    const wrap = el.closest('.cm-subject');
    wrap.querySelector('.cm-count').textContent = full.length >= 60 ? full.length : '';
    wrap.classList.toggle('is-long', full.length > 72);
  } else if (el.dataset.body) {
    groupById(el.dataset.body).body = el.value;
  } else if (el.dataset.title) {
    groupById(el.dataset.title).title = el.value;
  }
  remember();
}

function onChange(e) {
  const el = e.target;
  if (el.dataset.subject) {
    const g = groupById(el.dataset.subject);
    if (g && g.edited != null && subjectFor(g).trim() !== engineSubject(g)) note('rename', { units: unitsOf(g), engineSubject: engineSubject(g), subject: subjectFor(g).trim() });
    return;
  }
  if (el.dataset.file) {
    const g = groupById(el.dataset.g), p = el.dataset.file;
    if (g && isSplit(g, p)) {
      const set = cs.hunksOff.get(p) || new Set();
      for (const h of ownedHunks(g, p)) el.checked ? set.delete(h.id) : set.add(h.id);
      set.size ? cs.hunksOff.set(p, set) : cs.hunksOff.delete(p);
    } else el.checked ? cs.off.delete(p) : cs.off.add(p);
    return draw();
  }
  if (el.dataset.hunk) {
    const p = el.dataset.hunk;
    const set = cs.hunksOff.get(p) || new Set();
    el.checked ? set.delete(el.dataset.hid) : set.add(el.dataset.hid);
    const g = groupById(el.dataset.g);
    if (!g || !isSplit(g, p)) {
      const total = allHunks(p).length;
      if (set.size >= total) { set.clear(); cs.off.add(p); } // nothing picked: leave the file out
      else cs.off.delete(p);
    }
    set.size ? cs.hunksOff.set(p, set) : cs.hunksOff.delete(p);
    return draw();
  }
}

function moveFile(p, fromId, to) {
  if (!to) return;
  const from = groupById(fromId) || cs.groups.find((g) => g.files.includes(p));
  let dest = groupById(to);
  if (to === '__new') {
    const f = cs.files.get(p);
    dest = { id: 'n' + Date.now(), title: 'New commit', why: '', type: 'chore', scope: '', emoji: '🔧', conventional: `update ${p.split('/').pop()}`, gitmoji: `Updated ${p.split('/').pop()}`, body: '', files: [], edited: null };
    if (f?.status === 'A') Object.assign(dest, { type: 'feat', emoji: '✨', conventional: `add ${p.split('/').pop()}`, gitmoji: `Added ${p.split('/').pop()}` });
    cs.groups.push(dest);
  }
  const learnTo = dest.files.filter((x) => x !== p);
  const moved = unitsOf(from, [p]), was = { from: snapshot(from), to: to === '__new' ? { subject: null, units: [] } : snapshot(dest) };
  const origin = originOf(from, p);
  give(from, dest, p);
  if (from.came) delete from.came[p];
  (dest.came ||= {})[p] = origin;
  // a file back in the suggestion it started in is not a change any more
  if (dest.origin && dest.origin.subject === origin && dest.origin.files.includes(p)) delete dest.came[p];
  note(to === '__new' ? 'split' : from.files.length ? 'move' : 'merge', { units: moved, ...was });
  cs.groups = cs.groups.filter((g) => g.files.length);
  renameReshaped([from.id, dest.id]);
  cs.justMoved = p + '|' + dest.id; clearTimeout(cs.movedT); cs.movedT = setTimeout(() => { cs.justMoved = null; }, 1200);
  cs.flip = true; // the cards under the two that changed height glide to their new places
  draw();
  cs.flip = false;
  // remember this correction for next time
  fetch(`/api/changes/learn?repo=${encodeURIComponent(cs.repo)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ file: p, from: from.files, to: learnTo }) }).catch(() => {});
  toast('Moved. It will remember this next time.');
}
let moveMenu = null;
function closeMoveMenu() { moveMenu?.opener?.removeAttribute('aria-expanded'); leave(moveMenu); moveMenu = null; removeEventListener('pointerdown', outsideMove, true); removeEventListener('keydown', keyMove, true); }
const outsideMove = (e) => { if (moveMenu && !moveMenu.contains(e.target) && !e.target.closest('[data-moveopen], [data-more]')) closeMoveMenu(); };
const keyMove = (e) => {
  if (!moveMenu) return;
  const items = [...moveMenu.querySelectorAll('button')], at = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.stopPropagation(); const back = moveMenu.opener; closeMoveMenu(); back?.focus(); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
};
function openMoveMenu(btn) {
  if (moveMenu?.opener === btn) return closeMoveMenu();
  closeMoveMenu();
  const g = groupById(btn.dataset.g), p = btn.dataset.moveopen;
  const others = cs.groups.filter((x) => x !== g);
  moveMenu = document.createElement('div');
  moveMenu.className = 'cm-menu'; moveMenu.setAttribute('role', 'menu'); moveMenu.opener = btn; btn.setAttribute('aria-expanded', 'true');
  moveMenu.innerHTML = `<p class="cm-menu-h mono muted">Move ${esc(p.split('/').pop())} to</p>
    ${others.map((o, i) => `<button role="menuitem" data-moveto="${esc(o.id)}"><span class="cm-num mono">${cs.groups.indexOf(o) + 1}</span><span>${esc(clip(subjectFor(o), 56))}</span></button>`).join('')}
    <button role="menuitem" data-moveto="__new"><span class="cm-num mono">+</span><span>New commit</span></button>`;
  document.body.appendChild(moveMenu);
  const r = btn.getBoundingClientRect(), w = Math.min(320, innerWidth - 24);
  Object.assign(moveMenu.style, { width: w + 'px', left: Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px' });
  const below = r.bottom + 6 + moveMenu.offsetHeight < innerHeight;
  moveMenu.style.top = (below ? r.bottom + 6 : Math.max(12, r.top - 6 - moveMenu.offsetHeight)) + 'px';
  if (!below) moveMenu.style.transformOrigin = 'bottom center'; // it grows from the button it belongs to
  moveMenu.addEventListener('click', (e) => { const b = e.target.closest('[data-moveto]'); if (!b) return; closeMoveMenu(); moveFile(p, g?.id, b.dataset.moveto); });
  addEventListener('pointerdown', outsideMove, true); addEventListener('keydown', keyMove, true);
  moveMenu.querySelector('button')?.focus();
}

// The rarely used actions of a commit card, out of the way: a description, and throwing it all away.
function openMoreMenu(btn) {
  if (moveMenu?.opener === btn) return closeMoveMenu();
  closeMoveMenu();
  const g = groupById(btn.dataset.more); if (!g) return;
  const open = cs.bodyOpen.has(g.id), has = !!(g.body || '').trim();
  moveMenu = document.createElement('div');
  moveMenu.className = 'cm-menu'; moveMenu.setAttribute('role', 'menu'); moveMenu.opener = btn;
  moveMenu.innerHTML = `<button role="menuitem" data-act="desc"><span class="cm-menu-ic">${icon('Note01', 14)}</span><span>${open ? 'Hide description' : has ? 'Edit description' : 'Add description'}</span></button>
    <button role="menuitem" data-act="discard" class="is-danger"><span class="cm-menu-ic">${icon('Delete02', 14)}</span><span>Discard these changes…</span></button>`;
  document.body.appendChild(moveMenu);
  const r = btn.getBoundingClientRect(), w = 220;
  Object.assign(moveMenu.style, { width: w + 'px', left: Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px' });
  const below = r.bottom + 6 + moveMenu.offsetHeight < innerHeight;
  moveMenu.style.top = (below ? r.bottom + 6 : Math.max(12, r.top - 6 - moveMenu.offsetHeight)) + 'px';
  if (!below) moveMenu.style.transformOrigin = 'bottom center'; // it grows from the button it belongs to
  moveMenu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    closeMoveMenu();
    if (b.dataset.act === 'desc') {
      if (cs.bodyOpen.has(g.id)) { cs.bodyOpen.delete(g.id); return draw(); }
      cs.bodyOpen.add(g.id); draw(); return host.querySelector(`[data-body="${CSS.escape(g.id)}"]`)?.focus();
    }
    const files = g.files.filter((p) => cs.files.has(p));
    confirmDialog({ title: `Discard ${files.length} file${files.length > 1 ? 's' : ''}?`, text: `Your changes to ${files.length > 1 ? 'these files' : esc(files[0])} go away. You can bring them back right after.`, ok: 'Discard', danger: true })
      .then((go) => go && discard(discardWhat(g), host.querySelector(`[data-group="${CSS.escape(g.id)}"]`)));
  });
  addEventListener('pointerdown', outsideMove, true); addEventListener('keydown', keyMove, true);
  moveMenu.querySelector('button')?.focus();
}


// Drag a file by its grip or its name onto another commit (or the "new commit" strip) to move it there.
// The row lifts into a small card that follows the pointer, the commits it can land on light up, and the
// one under the pointer says "Move here".
let drag = null;
function dragStart(e) {
  if (e.button !== 0 || cs.groups.length < 1) return;
  const handle = e.target.closest('.cm-grip, .cm-path, .cm-status, .cm-file > .cm-extra .lines');
  if (!handle) return;
  const row = handle.closest('.cm-file'); if (!row || !host.contains(row)) return;
  const sx = e.clientX, sy = e.clientY;
  // The card follows the pointer with `translate` (the compositor moves it; left/top would lay the page
  // out on every move) and never needs hiding to see what's under it: it has pointer-events: none.
  const aim = () => {
    const d = drag;
    d.ghost.style.translate = `${d.x - d.x0}px ${d.y - d.y0}px`;
    let tgt = document.elementFromPoint(d.x, d.y)?.closest('[data-drop]'); if (tgt && tgt.dataset.drop === d.from) tgt = null;
    if (tgt !== d.over) { d.over?.classList.remove('is-over'); tgt?.classList.add('is-over'); d.over = tgt; d.ghost.classList.toggle('is-armed', !!tgt); }
  };
  // Near the top or bottom edge the page keeps moving for as long as the pointer rests there, one step a frame.
  const edge = 60;
  const creep = () => {
    if (!drag) return;
    const dir = drag.y < edge ? -1 : drag.y > innerHeight - edge ? 1 : 0;
    if (!dir) { drag.raf = 0; return; }
    scrollBy(0, dir * 12); aim();
    drag.raf = requestAnimationFrame(creep);
  };
  const move = (ev) => {
    if (!drag) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      const r = row.getBoundingClientRect();
      const name = row.querySelector('.cm-path')?.innerHTML || esc(row.dataset.row);
      const lines = row.querySelector('.lines')?.innerHTML || '';
      const ghost = document.createElement('div');
      ghost.className = 'cm-ghost';
      ghost.innerHTML = `<span class="cm-ghost-grip"><i></i></span><span class="cm-ghost-name">${name}</span><span class="lines mono">${lines}</span>`;
      const dx = Math.min(Math.max(sx - r.left, 16), 240);
      Object.assign(ghost.style, { left: ev.clientX - dx + 'px', top: ev.clientY - 20 + 'px' });
      document.body.appendChild(ghost);
      drag = { p: row.dataset.row, from: row.dataset.g, row, ghost, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, over: null, raf: 0 };
      row.classList.add('is-lifted'); host.classList.add('is-dragging'); document.body.classList.add('is-grabbing');
      row.closest('.cm-card')?.classList.add('is-source');
      if (!calm()) ghost.animate([{ transform: 'scale(.96)', opacity: 0 }, { transform: 'scale(1.03) rotate(-1.5deg)', opacity: 1 }], { duration: MS.quick, easing: EASE_Q, fill: 'forwards' });
      else ghost.style.transform = 'none';
    }
    drag.x = ev.clientX; drag.y = ev.clientY;
    aim();
    if (!drag.raf && (ev.clientY < edge || ev.clientY > innerHeight - edge)) drag.raf = requestAnimationFrame(creep);
  };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    if (!drag) return; // a plain click: the grip opens the move menu, the name opens the diff
    const d = drag; drag = null;
    cancelAnimationFrame(d.raf);
    // The click that ends a drag shouldn't also open the diff or the move menu.
    const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 60);
    host.classList.remove('is-dragging'); document.body.classList.remove('is-grabbing');
    d.row.classList.remove('is-lifted'); d.over?.classList.remove('is-over');
    host.querySelector('.cm-card.is-source')?.classList.remove('is-source');
    const to = d.over?.dataset.drop;
    if (to) {
      const box = d.over.getBoundingClientRect(), g = d.ghost.getBoundingClientRect();
      if (calm()) { d.ghost.remove(); moveFile(d.p, d.from, to); return; }
      d.ghost.animate([{ transform: 'scale(1.03) rotate(-1.5deg)', opacity: 1 }, { transform: `translate(${box.left + 24 - g.left}px, ${box.top + 24 - g.top}px) scale(.9)`, opacity: 0 }], { duration: MS.smooth, easing: EASE, fill: 'forwards' }).finished.then(() => d.ghost.remove(), () => d.ghost.remove());
      moveFile(d.p, d.from, to); return;
    }
    const r = d.row.getBoundingClientRect(), g = d.ghost.getBoundingClientRect();
    d.ghost.animate([{ transform: 'scale(1.03) rotate(-1.5deg)' }, { transform: `translate(${r.left - g.left}px, ${r.top - g.top}px)`, opacity: .4 }], { duration: calm() ? 0 : MS.smooth, easing: EASE, fill: 'forwards' }).finished.then(() => d.ghost.remove(), () => d.ghost.remove());
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
