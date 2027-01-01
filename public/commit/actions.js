// What the buttons do: discard, sort again, commit one card or all of them, rename the last commit.
import { icon } from '../icons.js';
import { MS } from '../motion.js';
import { discardOut } from '../fx.js';
import { sfxTick, sfxLand } from '../sfx.js';
import { confirmDialog, modal, toast, api } from '../ui.js';
import { esc, cs, host, ctx, messageFor, calm, groupById } from './state.js';
import { allHunks, isSplit, ownedHunks, pickedHunks, isOn, viewOf, engineSubject, note, originOf, sameSet, chunkKey, adoptGroups } from './plan.js';
import { loadChanges } from './load.js';
import { draw } from './cards.js';
import { panelEl, pd, closedRepos, demo, cartKey, onCommitView, refreshOutgoing, paintPanel } from './panel.js';

// Hold to discard a suggested commit: 1.5s of holding, let go to cancel. Keyboard users get the dialog.
const HOLD_MS = 1500;
export function discardWhat(g) {
  const files = [], partial = {};
  for (const p of g.files.filter((x) => cs.files.has(x))) isSplit(g, p) ? (partial[p] = g.hunks[p]) : files.push(p);
  return Object.keys(partial).length ? { files, partial } : { files };
}
export function onHold(e) {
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

// ---------- actions ----------
// Re-run the engine against the current working tree and replace the proposed groups.
export async function regroup() {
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

export async function discard(what, el) {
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
export function undoDiscard() {
  return run('undo', async () => {
    const r = await api(`/api/changes/discard-undo?repo=${encodeURIComponent(cs.repo)}`, {});
    toast(`Brought back ${r.restored} file${r.restored > 1 ? 's' : ''}`, { type: 'success' });
  });
}

export async function commitGroup(g) {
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
export function handIn(r) {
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

export async function warnOk(groups) {
  const highs = groups.flatMap((g) => g.files.filter((p) => isOn(g, p)).flatMap((p) => (cs.files.get(p)?.warnings || []).filter((w) => w.level === 'high').map((w) => `<li><b>${esc(p)}</b> ${esc(w.text)}</li>`)));
  if (!highs.length) return true;
  return confirmDialog({ title: 'Commit anyway?', text: `These look risky to commit:<ul class="warn-list">${highs.join('')}</ul>Untick them to leave them out.`, ok: 'Commit anyway', danger: true });
}

export function reviewAll() {
  const P = cs.panel;
  P.mode = 'review'; P.order = cs.groups.filter((x) => x.files.some((p) => isOn(x, p))); P.state = new Map(); closedRepos.delete(cs.repo); P.pushed = null;
  paintPanel(true);
}
export async function makeAll() {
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

// After a card leaves, the next one slides up under the pointer. Its hover (the Add to cart label
// opening) waits until the pointer actually moves, so nothing pops open by itself.
export function calmHover() {
  if (!host) return;
  host.classList.add('is-calm-hover');
  const off = () => { host.classList.remove('is-calm-hover'); removeEventListener('pointermove', arm); };
  let armed = false;
  const arm = () => { if (armed) off(); };
  setTimeout(() => { armed = true; addEventListener('pointermove', arm); }, MS.smooth + 400);
}
export async function run(id, fn) {
  cs.busy = id; cs.error = ''; draw();
  try { await fn(); }
  catch (e) { cs.banner = { html: esc(e.message), error: true }; }
  finally { cs.busy = null; }
  await loadChanges(cs.repo, { keep: true });
  ctx.onChange && ctx.onChange();
}
