// Moving a file to another commit: the move itself, the menu (shared with a card's More menu) and the drag.
import { icon } from '../icons.js';
import { MS, leave } from '../motion.js';
import { confirmDialog, toast } from '../ui.js';
import { esc, cs, host, subjectFor, EASE_Q, EASE, calm, groupById } from './state.js';
import { unitsOf, snapshot, note, originOf, give } from './plan.js';
import { renameReshaped, draw } from './cards.js';
import { discardWhat, discard } from './actions.js';

const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);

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
export function openMoveMenu(btn) {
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
export function openMoreMenu(btn) {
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
export function dragStart(e) {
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
