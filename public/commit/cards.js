// The list of suggested commits: file rows, cards, and every redraw of the page.
import { icon } from '../icons.js';
import { emo } from '../fluent.js';
import { MS, EASE as M_EASE } from '../motion.js';
import { ART_CART_EMPTY as ART_EMPTY, ART_CART_LOADED as ART_LOADED, ART_ALL_CLEAN, ART_ERROR, ART_NO_MATCH } from '../empty-art.js';
import { LEAD, esc, compact, cs, ctx, host, subjectFor, calm, groupById } from './state.js';
import { isSplit, ownedHunks, isOn, viewOf, remember, orderBySafety } from './plan.js';
import { patch } from './patch.js';
import { fresh, keyed, chunkView, diffView } from './diffs.js';
import { outgoing, paintPanel } from './panel.js';

// The header search filters this screen: a commit whose message matches shows whole, otherwise
// only its matching files show, with a row saying how many more it holds.
const qNow = () => (ctx?.q || '').trim().toLowerCase();
const qHit = (text) => {
  const t = esc(text), q = qNow();
  if (q.length < 2) return t;
  return t.replace(new RegExp(`(${esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark class="q-hit">$1</mark>');
};
export function clearSearch() { const el = document.getElementById('q'); if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); } }
function shownFiles(g) {
  const files = g.files.filter((p) => cs.files.has(p)), q = qNow();
  if (!q || subjectFor(g).toLowerCase().includes(q)) return files;
  return files.filter((p) => p.toLowerCase().includes(q) || (cs.files.get(p)?.from || '').toLowerCase().includes(q));
}
const STATUS = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', U: 'Conflict' };

// Empty-state art: the cart, loaded (everything committed, waiting to push) and empty (nothing to push).
// The cart drawings (two-ink print) live in empty-art.js with the other empty states.

// ---------- drawing ----------
export function drawAll() {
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

// Whenever the cards change (a file or chunk moved, a new card, a plan brought back), ask the
// server again which ones can go out alone, so every card keeps an up-to-date Safe to push.
let safeT = 0;
const unlocked = new Set(); // cards that just became safe: their pill pops once
const renamed = new Set(); // cards whose message was just written again: the title swaps in once

// Move a file into or out of a commit and its message is written again from what's in it now,
// the same way the first suggestion was. A message you typed yourself is never touched.
let nameT = 0;
export function renameReshaped(ids) {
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

export function draw() {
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

let painted = '', paintedNode = null;
export function setPaintedNode(v) { paintedNode = v; }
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
