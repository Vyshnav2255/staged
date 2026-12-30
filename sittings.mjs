// When files were saved, and what that says about which changes belong together.
//
// While staged runs it notes the time each changed file is saved: paths and times only, never contents,
// kept on this machine in <config>/sittings/<repo>.json. Saves close together are one sitting. Files worked
// on in one sitting usually belong to one change, and files saved hours apart usually don't; the engine
// uses that as soft evidence, only where it was already unsure (see applySittings).
//
// Three parts: sittingsOf (pure: times -> sittings), applySittings and timeDoubt (pure: the engine's use),
// and makeRecorder (the part that watches and writes the file).
import fs from 'node:fs';
import path from 'node:path';

export const SIT = {
  gapMin: 12,        // saves less than this apart are one sitting
  farMin: 45,        // sittings at least this far apart are "hours apart" for the brake
  hubShare: 0.5,     // a file saved in more than this share of the sittings is edited all day: no signal
  minShare: 0.3,     // a sitting counts for a file when it holds at least this share of the file's saves
  bulkCount: 25,     // more than this many files saved within bulkMs is not a person (checkout, formatter, generator)
  bulkMs: 2000,
  maxPerFile: 50,
  maxFiles: 2000,
  keepDays: 14,
  graceMs: 10 * 60_000, // a file that stopped being changed is forgotten after this long
  freshMs: 60_000,   // a first-seen file saved within this long was seen as it was saved; older is a weak time
  // engine use
  join: false, brake: false, doubt: true,
  joinShare: 0.5,    // an orphan joins a commit when at least this share of that commit's timed files share its sitting
  joinMinFiles: 1,
  nearMin: 0.5,        // "together" means the saves interleave, give or take this many minutes
  rejoin: true, rejoinMin: 0.5, rejoinTimed: 1, // two commits once linked by a weak tie, all saved in one sitting
  rejoinAny: false,  // time alone merging two commits: measured (see the bench notes), kept off
  joinSingles: false,
};

// times: { path: [ms, ...] }, weak: { path: ms } (a time read off the disk for work done before staged was
// looking: the last save only). Returns { count, spans: [[start, end]], byPath: { path: { in: {sid: share}, t: [ms], weak, hub } } }.
export function sittingsOf(times, opts = {}) {
  const o = { ...SIT, ...opts };
  const weak = opts.weak || {};
  const all = [];
  for (const [p, ts] of Object.entries(times || {})) for (const t of ts || []) if (Number.isFinite(t)) all.push([t, p, false]);
  for (const [p, t] of Object.entries(weak)) if (Number.isFinite(t) && !(times?.[p]?.length)) all.push([t, p, true]);
  all.sort((a, b) => a[0] - b[0]);
  // a burst of many files at once carries no signal, whenever it happened
  const bulk = new Set();
  for (let i = 0, j = 0; i < all.length; i++) {
    while (all[i][0] - all[j][0] > o.bulkMs) j++;
    const paths = new Set(); for (let k = j; k <= i; k++) paths.add(all[k][1]);
    if (paths.size > o.bulkCount) for (let k = j; k <= i; k++) bulk.add(k);
  }
  const kept = all.filter((_, i) => !bulk.has(i));
  const spans = [], per = new Map();
  let sid = -1, last = -Infinity;
  for (const [t, p, w] of kept) {
    if (t - last >= o.gapMin * 60_000) { sid++; spans.push([t, t]); }
    spans[sid][1] = t; last = t;
    const rec = per.get(p) || per.set(p, { n: 0, by: new Map(), weak: true, t: [] }).get(p);
    rec.t.push(t); rec.n++; rec.by.set(sid, (rec.by.get(sid) || 0) + 1); if (!w) rec.weak = false;
  }
  const count = spans.length, byPath = {};
  for (const [p, rec] of per) {
    const inn = {};
    for (const [s, k] of rec.by) if (k / rec.n >= o.minShare) inn[s] = +(k / rec.n).toFixed(3);
    byPath[p] = { in: inn, t: rec.t, ...(rec.weak ? { weak: true } : {}), ...(count >= 3 && rec.by.size > count * o.hubShare ? { hub: true } : {}) };
  }
  return { count, spans, byPath };
}

// ---- the engine's use -------------------------------------------------------------------------------
// groups: [{ idx: [unit index] }], files: the engine's units (path, unitOf), edges: [{a, b, confidence}],
// why: [Set] per unit. Returns the groups (new array when anything moved) and fills `note`.
// Time never decides between parts of one file (they share its times), never speaks for a file saved in
// most sittings, and does nothing when the whole pile was saved in one sitting.
export function applySittings({ groups, files, edges, why, sittings, target = 0.83, apart, keyOf, opts = {}, note = new Map() }) {
  const o = { ...SIT, ...opts, ...(sittings?.opts || {}) };
  if (!sittings || !(sittings.count >= 2) || !sittings.byPath) return groups;
  const sig = (p) => { const r = sittings.byPath[p]; if (!r || r.hub) return null; const s = Object.keys(r.in).map(Number); return s.length ? s : null; };
  const span = (s) => sittings.spans[s];
  const pathsOf = (g) => [...new Set(g.idx.map((i) => files[i].path))];
  const far = (A, B) => { // every sitting of A at least farMin from every sitting of B
    let min = Infinity;
    for (const a of A) for (const b of B) { if (a === b) return 0; const [a0, a1] = span(a), [b0, b1] = span(b); min = Math.min(min, a0 > b1 ? a0 - b1 : b0 - a1); }
    return min;
  };
  // Saves of path p inside sitting s; and "worked on together": one side's saves fall inside the stretch of
  // the other's (give or take nearMin), not merely before or after it in the same sitting.
  const tin = (p, s) => { const [s0, s1] = span(s); return (sittings.byPath[p]?.t || []).filter((t) => t >= s0 && t <= s1); };
  const near = (A, B) => { if (!A.length || !B.length) return false; if (!o.nearMin) return true; const m = o.nearMin * 60_000; const a0 = Math.min(...A), a1 = Math.max(...A), b0 = Math.min(...B), b1 = Math.max(...B); return a0 <= b1 + m && b0 <= a1 + m && (A.some((t) => t >= b0 - m && t <= b1 + m) || B.some((t) => t >= a0 - m && t <= a1 + m)); };
  let out = groups.map((g) => ({ ...g, idx: [...g.idx] }));
  let changed = false;

  // (2) The brake. A commit held together only by weak links, whose two sides (two files or more each)
  // were saved in sittings far apart, is two pieces of work.
  if (o.brake) {
    const next = [];
    for (const g of out) {
      const paths = pathsOf(g);
      if (paths.length < 4) { next.push(g); continue; }
      const root = new Map(paths.map((p) => [p, p]));
      const find = (p) => { while (root.get(p) !== p) { root.set(p, root.get(root.get(p))); p = root.get(p); } return p; };
      const inG = new Set(g.idx);
      for (const e of edges) if (e.confidence >= target && inG.has(e.a) && inG.has(e.b)) { const a = find(files[e.a].path), b = find(files[e.b].path); if (a !== b) root.set(b, a); }
      const comps = new Map(); for (const p of paths) (comps.get(find(p)) || comps.set(find(p), []).get(find(p))).push(p);
      if (comps.size < 2) { next.push(g); continue; }
      const sides = [...comps.values()].map((ps) => { const timed = ps.filter((p) => sig(p)); return { ps, timed, s: new Set(timed.flatMap((p) => sig(p))) }; }).sort((a, b) => b.ps.length - a.ps.length);
      // Sides that can speak (two timed files or more, every file timed) gather into clusters of sides saved
      // near each other; only clusters far from the biggest one leave, each as one commit.
      const able = sides.filter((s) => s.timed.length >= 2 && s.timed.length === s.ps.length);
      const anchor = sides.find((s) => s.timed.length >= 2);
      if (!anchor || able.length < 1) { next.push(g); continue; }
      const cl = able.filter((s) => s !== anchor).map((s) => ({ ps: [...s.ps], s: new Set(s.s) }));
      for (let merged = true; merged;) {
        merged = false;
        for (let i = 0; i < cl.length && !merged; i++) for (let j = i + 1; j < cl.length && !merged; j++) if (far(cl[i].s, cl[j].s) < o.farMin * 60_000) { cl[i].ps.push(...cl[j].ps); for (const x of cl[j].s) cl[i].s.add(x); cl.splice(j, 1); merged = true; }
      }
      const rest = new Set(sides.filter((s) => !able.includes(s) || s === anchor).flatMap((s) => s.timed.flatMap((p) => sig(p))));
      const off = cl.filter((c) => c.ps.length >= 2 && far(c.s, rest) >= o.farMin * 60_000);
      if (!off.length) { next.push(g); continue; }
      const gone = new Set();
      for (const c of off) {
        const idx = g.idx.filter((i) => c.ps.includes(files[i].path));
        for (const i of idx) { gone.add(i); why[i].add('saved hours apart'); }
        next.push({ idx }); changed = true;
        note.set(idx[0], 'apart');
      }
      next.push({ ...g, idx: g.idx.filter((i) => !gone.has(i)) });
    }
    out = next.filter((g) => g.idx.length);
  }

  // (1) The tiebreak. A file left on its own, saved in one sitting, goes to the one commit whose files were
  // saved in that sitting too, when other commits were plainly saved at other times.
  if (o.join) {
    const info = out.map((g) => { const paths = pathsOf(g); const timed = paths.filter((p) => sig(p)); return { g, paths, timed }; });
    const moves = [];
    for (const me of info) {
      if (me.paths.length !== 1 || me.timed.length !== 1) continue;
      const p = me.paths[0], mine = sig(p);
      if (mine.length !== 1) continue; // saved in two sittings: can't tell which this piece belongs to
      if (out.some((g) => g !== me.g && g.idx.some((i) => files[i].path === p))) continue; // other pieces of this file live elsewhere: time says nothing between them
      let hits = [], others = 0;
      for (const it of info) {
        if (it === me) continue;
        const their = it.timed.filter((q) => q !== p);
        if (!their.length) continue;
        const share = their.filter((q) => sig(q).includes(mine[0])).length;
        if (share) hits.push({ it, share, of: their.length, near: near(tin(p, mine[0]), their.flatMap((q) => tin(q, mine[0]))) }); else others++;
      }
      if (hits.length !== 1 || !others || !hits[0].near) continue;
      const h = hits[0];
      if (h.it.paths.length < 2 && !o.joinSingles) continue; // two lone files saved together are not yet a commit
      if (h.share < o.joinMinFiles || h.share / h.of < o.joinShare) continue;
      if (apart && keyOf && h.it.g.idx.some((i) => apart.has(keyOf(me.g.idx[0], i)))) continue;
      moves.push([me, h.it]);
    }
    for (const [me, to] of moves) {
      if (!me.g.idx.length || !to.g.idx.length) continue;
      for (const i of me.g.idx) { why[i].add('saved in the same sitting'); edges.push({ a: i, b: to.g.idx[0], confidence: 0.8, reason: 'saved in the same sitting' }); }
      note.set(me.g.idx[0], 'joined');
      to.g.idx.push(...me.g.idx); me.g.idx = []; changed = true;
    }
    out = out.filter((g) => g.idx.length);
  }
  // (1b) The same tiebreak for two commits the rules once linked and then cut apart as too weak a tie:
  // when every timed file on both sides was saved in one sitting, and other commits were saved at other
  // times, the weak tie holds.
  if (o.rejoin) {
    let again = true, rounds = 0;
    while (again && rounds++ < 20) {
      again = false;
      const info = out.map((g) => { const paths = pathsOf(g); const timed = paths.filter((p) => sig(p)); const s = timed.map((p) => sig(p)); const one = s.length && s.every((x) => x.length === 1 && x[0] === s[0][0]) ? s[0][0] : null; return { g, paths, timed, one }; });
      const at = new Map(); out.forEach((g, k) => { for (const i of g.idx) at.set(i, k); });
      const sitsSeen = new Set(info.flatMap((it) => it.timed.flatMap((p) => sig(p))));
      if (sitsSeen.size < 2) break;
      const cand = new Map();
      for (const e of edges) { const a = at.get(e.a), b = at.get(e.b); if (a == null || b == null || a === b) continue; const k = a < b ? a + ':' + b : b + ':' + a; if ((cand.get(k) || 0) < e.confidence) cand.set(k, e.confidence); }
      if (o.rejoinAny) for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) if (!cand.has(a + ':' + b)) cand.set(a + ':' + b, 0.5);
      for (const [k, conf] of [...cand].sort((x, y) => y[1] - x[1])) {
        const [a, b] = k.split(':').map(Number), A = info[a], B = info[b];
        if (conf < o.rejoinMin || A.one == null || A.one !== B.one) continue;
        if (!near(A.timed.flatMap((p) => tin(p, A.one)), B.timed.flatMap((p) => tin(p, B.one)))) continue;
        if (A.timed.length < A.paths.length * o.rejoinTimed || B.timed.length < B.paths.length * o.rejoinTimed) continue;
        if (A.paths.some((p) => B.paths.includes(p))) continue;
        if (apart && keyOf && A.g.idx.some((i) => B.g.idx.some((j) => apart.has(keyOf(i, j))))) continue;
        for (const i of B.g.idx) why[i].add('saved in the same sitting');
        edges.push({ a: A.g.idx[0], b: B.g.idx[0], confidence: 0.8, reason: 'saved in the same sitting' });
        A.g.idx.push(...B.g.idx); B.g.idx = []; changed = true; again = true;
        break;
      }
      out = out.filter((g) => g.idx.length);
    }
  }
  return changed ? out : groups;
}

// (3) Doubt. Given a finished commit's files and the engine's own answer (review: weak links), say what
// time adds: every file saved in one sitting lifts the doubt; weakly linked files saved far apart keep it
// and say why. Returns { review, say }.
export function timeDoubt(sittings, paths, review, opts = {}) {
  const o = { ...SIT, ...opts, ...(sittings?.opts || {}) };
  if (!o.doubt || !sittings || !(sittings.count >= 2) || paths.length < 2) return { review, say: '' };
  const recs = paths.map((p) => sittings.byPath[p]);
  if (recs.some((r) => !r || r.hub || r.weak || !Object.keys(r.in).length)) {
    // not every file has a time of its own: only the "far apart" half can speak
    const timed = recs.filter((r) => r && !r.hub && Object.keys(r.in).length).map((r) => Object.keys(r.in).map(Number));
    if (review && timed.length >= 2 && apartAll(sittings, timed, o)) return { review, say: 'saved hours apart' };
    return { review, say: '' };
  }
  const sets = recs.map((r) => Object.keys(r.in).map(Number));
  const common = sets.reduce((a, b) => a.filter((x) => b.includes(x)));
  if (common.length) return { review: false, say: 'saved in the same sitting' };
  if (review && apartAll(sittings, sets, o)) return { review, say: 'saved hours apart' };
  return { review, say: '' };
}
function apartAll(sittings, sets, o) {
  // some file shares no sitting with any other, and its nearest sitting to the rest is far
  for (let i = 0; i < sets.length; i++) {
    let min = Infinity;
    for (let j = 0; j < sets.length; j++) if (i !== j) for (const a of sets[i]) for (const b of sets[j]) {
      if (a === b) { min = 0; continue; }
      const [a0, a1] = sittings.spans[a], [b0, b1] = sittings.spans[b]; min = Math.min(min, a0 > b1 ? a0 - b1 : b0 - a1);
    }
    if (min >= o.farMin * 60_000) return true;
  }
  return false;
}

// ---- the recorder -----------------------------------------------------------------------------------
// One per staged process. note(repo, dir, paths) is called whenever staged has just read a repo's changed
// files (it already ran git status for its own reasons; the recorder never runs git). It stats those files
// and keeps each new modification time. Between those reads a file watcher on the repo folder (where the
// platform can watch a tree cheaply) notes saves as they happen; a time for a file git later doesn't list
// as changed is dropped. forRepo(repo, paths) gives the engine its input.
const SKIP = /(^|[\\/])(\.git|node_modules|\.next|dist|build|out|target|\.cache|\.turbo|coverage|vendor|\.venv|__pycache__)([\\/]|$)|\.DS_Store$|~$|\.sw[px]$/;
export function makeRecorder({ dir: storeDir, now = () => Date.now(), watch = process.platform === 'darwin' || process.platform === 'win32', tickMs = 30_000, opts = {} } = {}) {
  const o = { ...SIT, ...opts };
  const repos = new Map(); // repo -> { dir, times: Map(path -> [ms]), weak: Map(path -> ms), gone: Map(path -> ms), pending: Map(path -> [ms]), watcher, dirty, over, seenAt }
  const fileOf = (repo) => path.join(storeDir, repo.replace(/[^\w.-]+/g, '_') + '.json');
  const load = (repo) => {
    try {
      const j = JSON.parse(fs.readFileSync(fileOf(repo), 'utf8'));
      const cut = now() - o.keepDays * 86_400_000;
      const times = new Map(Object.entries(j.times || {}).map(([p, ts]) => [p, ts.filter((t) => t >= cut)]).filter(([, ts]) => ts.length));
      const weak = new Map(Object.entries(j.weak || {}).filter(([, t]) => t >= cut));
      return { times, weak, gone: new Map(Object.entries(j.gone || {})) };
    } catch { return { times: new Map(), weak: new Map(), gone: new Map() }; }
  };
  const get = (repo, dir) => {
    let r = repos.get(repo);
    if (!r) { r = { dir, ...load(repo), pending: new Map(), watcher: null, dirty: false, over: false, seenAt: 0, timer: null }; repos.set(repo, r); }
    if (dir && r.dir !== dir) { r.dir = dir; stopWatch(r); }
    return r;
  };
  const stopWatch = (r) => { try { r.watcher?.close(); } catch {} r.watcher = null; };
  const startWatch = (r) => {
    if (!watch || r.watcher || !r.dir) return;
    try {
      r.watcher = fs.watch(r.dir, { recursive: true, persistent: false }, (_, name) => {
        if (!name) return;
        const rel = String(name).split(path.sep).join('/');
        if (SKIP.test(rel)) return;
        if (r.pending.size >= o.maxFiles && !r.pending.has(rel)) return;
        fs.stat(path.join(r.dir, rel), (err, st) => {
          if (err || !st.isFile()) return;
          const m = Math.round(st.mtimeMs);
          if (r.weak.has(rel) && !r.times.has(rel)) { if (m <= r.weak.get(rel)) return; add(r.times, rel, r.weak.get(rel), r); r.weak.delete(rel); }
          add(r.times.has(rel) ? r.times : r.pending, rel, m, r);
        });
      });
      r.watcher.on('error', () => stopWatch(r));
    } catch { r.watcher = null; }
  };
  const add = (map, rel, t, r) => {
    const ts = map.get(rel) || map.set(rel, []).get(rel);
    if (ts.length && t <= ts[ts.length - 1]) return false;
    ts.push(t); if (ts.length > o.maxPerFile) ts.splice(0, ts.length - o.maxPerFile);
    if (map === r.times) touch(r);
    return true;
  };
  const touch = (r) => { r.dirty = true; if (!r.timer) { r.timer = setTimeout(() => { r.timer = null; flush(r); }, 5000); r.timer.unref?.(); } };
  const flush = (r) => {
    if (!r.dirty) return;
    r.dirty = false;
    const repo = [...repos].find(([, x]) => x === r)?.[0]; if (!repo) return;
    try {
      fs.mkdirSync(storeDir, { recursive: true });
      const f = fileOf(repo), tmp = f + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, times: Object.fromEntries(r.times), weak: Object.fromEntries(r.weak), gone: Object.fromEntries(r.gone) }));
      fs.renameSync(tmp, f);
    } catch { /* a recorder that can't write must never break the app */ }
  };
  // staged has just listed this repo's changed files
  function note(repo, dir, paths) {
    try {
      const r = get(repo, dir), t = now();
      r.over = paths.length > o.maxFiles;
      if (r.over) return { recorded: false, reason: `more than ${o.maxFiles} changed files` };
      const live = new Set(paths);
      const first = !r.seenAt; r.seenAt = t;
      for (const rel of paths) {
        if (SKIP.test(rel)) continue;
        let st; try { st = fs.statSync(path.join(dir, rel)); } catch { continue; } // deleted files have no save to time
        if (!st.isFile()) continue;
        const m = Math.round(st.mtimeMs);
        r.gone.delete(rel);
        const had = r.times.get(rel);
        const pend = r.pending.get(rel);
        if (pend) { for (const x of pend) add(r.times, rel, x, r); r.pending.delete(rel); r.weak.delete(rel); }
        if (had?.length || r.times.get(rel)?.length) { if (add(r.times, rel, m, r)) r.weak.delete(rel); continue; }
        // first sight of this file: a save from the last minute was seen as it happened, an older one is weak
        if (r.weak.has(rel)) { const w = r.weak.get(rel); if (m > w) { add(r.times, rel, w, r); add(r.times, rel, m, r); r.weak.delete(rel); } continue; }
        if (!first && t - m <= o.freshMs) add(r.times, rel, m, r);
        else { r.weak.set(rel, m); touch(r); }
      }
      // files no longer changed (committed, discarded) are forgotten after a grace period
      for (const map of [r.times, r.weak]) for (const rel of [...map.keys()]) {
        if (live.has(rel)) continue;
        const since = r.gone.get(rel);
        if (since == null) { r.gone.set(rel, t); touch(r); }
        else if (t - since >= o.graceMs) { r.times.delete(rel); r.weak.delete(rel); r.gone.delete(rel); touch(r); }
      }
      for (const rel of [...r.gone.keys()]) if (!r.times.has(rel) && !r.weak.has(rel)) r.gone.delete(rel);
      // saves the watcher saw for files git doesn't list (ignored, or saved back to what they were) are dropped
      for (const rel of [...r.pending.keys()]) if (!live.has(rel)) { const ts = r.pending.get(rel); if (!ts.length || t - ts[ts.length - 1] > o.graceMs) r.pending.delete(rel); }
      const cut = t - o.keepDays * 86_400_000;
      for (const [rel, ts] of r.times) { const k = ts.filter((x) => x >= cut); if (k.length !== ts.length) { if (k.length) r.times.set(rel, k); else r.times.delete(rel); touch(r); } }
      for (const [rel, x] of r.weak) if (x < cut) { r.weak.delete(rel); touch(r); }
      startWatch(r);
      return { recorded: true };
    } catch { return { recorded: false, reason: 'error' }; }
  }
  // Between reads: look again at the files already known to be changed (no git, a stat each).
  function tick() {
    for (const r of repos.values()) {
      if (r.over || r.watcher) continue; // the watcher already sees these saves
      for (const rel of [...r.times.keys(), ...r.weak.keys()]) {
        if (r.gone.has(rel)) continue;
        let st; try { st = fs.statSync(path.join(r.dir, rel)); } catch { continue; }
        const m = Math.round(st.mtimeMs);
        if (r.times.has(rel)) add(r.times, rel, m, r);
        else if (m > r.weak.get(rel)) { add(r.times, rel, r.weak.get(rel), r); add(r.times, rel, m, r); r.weak.delete(rel); }
      }
    }
  }
  const timer = tickMs ? setInterval(tick, tickMs) : null; timer?.unref?.();
  function forRepo(repo, paths) {
    const r = repos.get(repo); if (!r || r.over) return null;
    const want = paths ? new Set(paths) : null;
    const times = {}, weak = {};
    for (const [p, ts] of r.times) if (!want || want.has(p)) times[p] = ts;
    for (const [p, t] of r.weak) if (!want || want.has(p)) weak[p] = t;
    if (!Object.keys(times).length && !Object.keys(weak).length) return null;
    return sittingsOf(times, { ...o, weak });
  }
  function close() { if (timer) clearInterval(timer); for (const r of repos.values()) { stopWatch(r); if (r.timer) clearTimeout(r.timer); r.timer = null; flush(r); } }
  return { note, forRepo, tick, close, flushAll: () => { for (const r of repos.values()) flush(r); }, _repos: repos };
}
