// Commit workspace: uncommitted files, grouped into suggested commits.
// The parts live in commit/. This file mounts the page, answers its clicks and typing, and is the one
// other files import from.
import { commitFold } from './fx.js';
import { pickEmoji as emojiPicker } from './emoji.js';
import { confirmDialog } from './ui.js';
import { esc, store, save, setStore, learnedStyle, formatFor, cs, host, ctx, setMount, subjectFor, groupById } from './commit/state.js';
import { allHunks, isSplit, ownedHunks, isOn, unitsOf, engineSubject, note, remember } from './commit/plan.js';
import { loadChanges } from './commit/load.js';
import { togglePanel } from './commit/diffs.js';
import { clearSearch, drawAll, renameReshaped, draw } from './commit/cards.js';
import { discardWhat, onHold, regroup, discard, undoDiscard, commitGroup, handIn, warnOk, reviewAll, calmHover, run } from './commit/actions.js';
import { openMoveMenu, openMoreMenu, dragStart } from './commit/moves.js';
import { closedRepos, landTarget } from './commit/panel.js';
export { learnedStyle } from './commit/state.js';
export { prefetchChanges, refreshCommit } from './commit/load.js';
export { renameLast } from './commit/actions.js';
export { setPanelRoute, openPanel, refreshCart } from './commit/panel.js';
export { openStatement } from './commit/sheet.js';

// Project settings changed this repo's style: re-read it and redraw the cards.
export function applyStyle(repo) {
  try { setStore(JSON.parse(localStorage.getItem('changes.commit') || '{}')); } catch {}
  if (cs.repo !== repo) return;
  cs.format = formatFor(repo, learnedStyle(repo));
  for (const g of cs.groups) if (g.edited != null && g.editedFormat !== cs.format) g.edited = null;
  if (host && !host.hidden) draw();
}

export function mountCommit(el, context) {
  setMount(el, context);
  if (!host.dataset.holdBound) { host.addEventListener('pointerdown', onHold); host.addEventListener('pointerdown', dragStart); host.dataset.holdBound = '1'; }
  try { setStore(JSON.parse(localStorage.getItem('changes.commit') || '{}')); } catch {}
  cs.format = formatFor(ctx.repo, cs.repo === ctx.repo ? cs.data?.grouping?.style?.format : undefined);
  if (!host.dataset.bound) { host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('change', onChange); host.dataset.bound = '1'; }
  if (ctx.repo === 'all') return drawAll();
  if (cs.repo !== ctx.repo || !cs.data) loadChanges(ctx.repo);
  else draw();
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
