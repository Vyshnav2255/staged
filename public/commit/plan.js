// A repo's plan: which file (or chunk) goes in which suggested commit, kept between visits, and the
// record of what you changed about a suggestion.
import { cs, subjectFor } from './state.js';

// Each repo's plan (groups, messages, your edits, unticked files) is kept, so
// leaving the Commit tab or switching repos and coming back picks up where you left off. Files
// that were committed or reverted drop out; new ones land in a "New changes" card.
const PLANS = 'staged-commit-plans';
const plans = (() => { try { return JSON.parse(localStorage.getItem(PLANS) || '{}'); } catch { return {}; } })();
let planT;
// A file can be split across commits: g.hunks[path] lists the chunks this commit owns. A path missing
// from g.hunks means the commit takes the whole file.
export const allHunks = (p) => cs.files.get(p)?.hunks || [];
export const isSplit = (g, p) => !!g.hunks?.[p] && allHunks(p).length > 0;
export const ownedHunks = (g, p) => (isSplit(g, p) ? allHunks(p).filter((h) => g.hunks[p].includes(h.id)) : allHunks(p));
export const pickedHunks = (g, p) => { const off = cs.hunksOff.get(p); return ownedHunks(g, p).filter((h) => !off?.has(h.id)); };
export const isOn = (g, p) => (isSplit(g, p) ? pickedHunks(g, p).length > 0 : !cs.off.has(p));
// What this commit changes in a file: its own chunks only, when the file is split.
export function viewOf(g, p) {
  const f = cs.files.get(p);
  if (!f || !isSplit(g, p)) return f;
  const hs = pickedHunks(g, p).length ? pickedHunks(g, p) : ownedHunks(g, p);
  return { ...f, diff: hs.map((h) => h.head + '\n' + h.lines.join('\n')).join('\n'), add: hs.reduce((n, h) => n + h.add, 0), del: hs.reduce((n, h) => n + h.del, 0) };
}
// Hands a file (or the chunks of it a commit owns) from one commit to another.
// What you change about a suggestion is kept on this computer (corrections.jsonl in your settings
// folder): paths, chunk ids and subjects only. It is sent after the fact and never waited for, so a
// commit or a move can't be held up or broken by it.
export const unitsOf = (g, files = g.files) => files.flatMap((p) => (isSplit(g, p) ? g.hunks[p].map((id) => p + '#' + id) : [p]));
export const engineSubject = (g) => (g.gitmoji || g.conventional ? subjectFor({ ...g, edited: null }).trim() : null);
export const snapshot = (g) => ({ subject: subjectFor(g).trim(), units: unitsOf(g) });
export function note(kind, fields) {
  try {
    if (!cs.repo) return;
    fetch('/api/corrections', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify({ kind, repo: cs.repo, ...fields }) }).catch(() => {});
  } catch {}
}
// The suggestion a file started in: the commit it was moved from, else the one it is still in.
export const originOf = (g, p) => (g.came && p in g.came ? g.came[p] : g.origin?.subject ?? null);
export const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
// The chunks a commit takes from split files, as one comparable string: a suggestion that takes part of a file is still the engine's own.
export const chunkKey = (hunks) => Object.entries(hunks || {}).flatMap(([p, ids]) => (ids || []).map((id) => p + '#' + id)).sort().join('|');

export function give(from, to, p) {
  const ids = isSplit(from, p) ? [...from.hunks[p]] : null;
  from.files = from.files.filter((x) => x !== p);
  if (from.hunks) delete from.hunks[p];
  if (!to.files.includes(p)) { to.files.push(p); if (ids) (to.hunks ||= {})[p] = ids; }
  else if (isSplit(to, p)) to.hunks[p] = ids ? [...new Set([...to.hunks[p], ...ids])] : allHunks(p).map((h) => h.id);
  if (isSplit(to, p) && to.hunks[p].length >= allHunks(p).length && !cs.groups.some((g) => g !== to && g.files.includes(p))) delete to.hunks[p];
}
export function remember() {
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
export function restore(repo, files) {
  const p = plans[repo];
  if (!p?.groups?.length) return false;
  cs.groups = p.groups.map((g) => ({ ...g, files: [...g.files], hunks: g.hunks ? JSON.parse(JSON.stringify(g.hunks)) : undefined }));
  cs.off = new Set(p.off || []);
  // unticked chunks come back too (ids are content hashes, so they still match; mergeFiles drops any that changed)
  cs.hunksOff = new Map(Object.entries(p.hunksOff || {}).map(([k, v]) => [k, new Set(v)]));
  mergeFiles(files);
  return cs.groups.length > 0;
}

export function adoptGroups(groups) {
  cs.groups = groups.map((g) => ({ ...g, files: [...new Set(g.files)], hunks: g.hunks ? JSON.parse(JSON.stringify(g.hunks)) : undefined, edited: null }));
  for (const g of cs.groups) { g.origin = { subject: engineSubject(g), files: [...g.files], chunks: chunkKey(g.hunks) }; delete g.came; }
  orderBySafety();
}

// Safe commits stay on top. A commit that needs others sits below everything it needs, so the
// list reads top to bottom in the order you can push it, and each commit you add to the cart
// unlocks the next one, which then rises into place.
export function orderBySafety() {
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
export function mergeFiles(newFiles) {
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
