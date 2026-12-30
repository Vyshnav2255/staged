// Grouping: suggestGroups, from files and chunks to commits. Moved verbatim from commit.mjs.
import path from 'node:path';
import { kindOf, isAsset, nameOf, list } from '../writer.mjs';
import { langOf } from '../syntax.mjs';
import { applyVoice, bareVerb } from '../voice.mjs';
import { applySittings, timeDoubt } from '../sittings.mjs';
import { buildTermIndex, CONFIDENCE_TARGET } from '../feature-index.mjs';
import { LOCK_FILE, isTestPath, STOPWORDS, DOM_API, CODE_FILE } from './shared.mjs';
import { collectionOf, definesNameIn, cleanOutChunks, stemOf, addedText, WEAK_STEMS, importsIn, resolveImport, introducedHooks, exportsOf, specificName, commentsIn, defineUseLinks, BUILTIN, signalsOf, definitionsIn } from './links.mjs';
import { shapeSubject, featureName, parserHelper, localValue, plainField, NOT_A_THING, commentPhrase, labelPhrase, TWO_VERBS, NOUN_OF } from './phrases.mjs';
import { labelFor, messageFor, toImperative, weakSubject, storyOf, visibleCopy, thinAddedWhy, newFileTitle, readIntent, routeSubject, recordsSubject, recordFieldSubject, configSubject, jsonKeysSubject, metaSubject, jsonRecordsSubject, pastPhrase, TO_IMP, plainerSubject } from './name.mjs';
import { pushResolve, pushNeeds } from './push.mjs';
const MEANING_MIN = 0.16;
// Soft semantic edges below this score are useful hints, but too weak to turn two
// independently reviewable changes into one suggested commit. Explicit imports,
// same-file chunks, learned pairs, collections, and strong history links remain intact.
export const MIN_GROUP_LINK_EVIDENCE = 0.83;
function normalise(v) { let s = 0; for (const w of v.values()) s += w * w; s = Math.sqrt(s) || 1; for (const [t, w] of v) v.set(t, w / s); return v; }
function cosine(a, b) { if (a.size > b.size) [a, b] = [b, a]; let s = 0; for (const [t, w] of a) { const o = b.get(t); if (o) s += w * o; } return s; }

// A changelog (CHANGELOG.md, CHANGES.rst, HISTORY, NEWS): one entry per change, each belonging with the code it describes.
const CHANGELOG_FILE = /(^|\/)(change(s|log)|history|news|release[-_]?notes)(\.(md|rst|txt))?$/i;
// The source file a test file is for, by the naming each language uses: x_test.go beside x.go,
// test_x.py or x_test.py for x.py, x.test.ts / x.spec.js for x.ts, and a Rust integration test
// tests/x_case.rs for src/x.rs. Returns a predicate over paths, or null when the file is no test.
function testedBy(p) {
  const dir = path.posix.dirname(p), base = path.posix.basename(p);
  let m;
  if ((m = base.match(/^(.+)_test\.go$/))) return (q) => q === path.posix.join(dir, m[1] + '.go');
  if ((m = base.match(/^test_(.+)\.py$/) || base.match(/^(.+)_test\.py$/))) return (q) => new RegExp('(^|/)_?' + m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.py$').test(q) && !/(^|\/)tests?\//.test(q);
  if ((m = base.match(/^(.+)[._-](?:test|spec)\.([cm]?[jt]sx?)$/))) return (q) => !/[._-](test|spec)\.[cm]?[jt]sx?$/.test(q) && new RegExp('^' + m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.[cm]?[jt]sx?$').test(path.posix.basename(q));
  if ((m = p.match(/^(.*?)tests\/([a-z0-9_]+)\.rs$/))) return (q) => { const s = q.startsWith(m[1]) && q.match(/(?:^|\/)src\/(?:.*\/)?([a-z0-9_]+)\.rs$/)?.[1]; return !!s && s.length >= 4 && !/^(lib|main|mod)$/.test(s) && (m[2] === s || m[2].startsWith(s + '_')); };
  return null;
}
// ---------- parts of a chunk ----------
// readChanges lists a big chunk as its parts (one block of rules, one function). Grouping still starts
// from whole chunks, exactly as before; then each part is asked one question: is there proof it belongs
// to another commit? A part whose own names (classes, functions) show up in another commit's changes
// and nowhere in the rest of its own goes there. A part with no ties to anything, in a chunk whose
// other parts do have ties, is a change of its own. Everything else stays where its chunk went.
const PART_NAME = /[A-Za-z_$][\w$]*(?:-[\w$]+)*/g;
const PART_SHEET = /\.(s?css|less)$/i;
// The names a unit's changed lines speak. In a stylesheet only what a rule is for counts (the classes
// and ids of its selector, a custom property it sets), never the properties: every rule has margin-top.
// Names the pile itself declares (function runFor, const WF_ROWS, class Deck): a plain identifier is proof
// only when it is one of these. addEventListener and ResizeObserver are everyone's.
const partDeclared = (lines, into) => { for (const l of lines) { if (l[0] !== '+' && l[0] !== '-') continue; for (const m of l.slice(1).matchAll(/\b(?:function\*?|class|const|let|var|def|fn|func|type|struct|enum|trait|interface)\s+([A-Za-z_$][\w$]*)/g)) into.add(m[1]); } };
const partNames = (p, lines, declared) => {
  const out = new Set(), sheet = PART_SHEET.test(p);
  for (const l of lines) {
    if (l[0] !== '+' && l[0] !== '-') continue;
    let t = l.slice(1);
    if (sheet) {
      if (/^\s*\/\*/.test(t)) continue;
      const set = t.match(/^\s*(--[\w-]+)\s*:/);
      if (set) { out.add(set[1]); continue; }
      if (!t.includes('{') && !/,\s*$/.test(t)) continue;
      t = t.split('{')[0];
      // .side or .pair alone is any panel's word; a compound (.side-filter, .pr-row) is one feature's
      for (const m of t.matchAll(/[.#]([A-Za-z_][\w-]*)/g)) if (m[1].length >= 5 && /[-_]/.test(m[1].slice(1))) out.add(m[1]);
      continue;
    }
    if (/^\s*(\/\/|\*|\/\*|#)/.test(t)) continue;
    for (const m of t.matchAll(PART_NAME)) {
      const w = m[0];
      if (w.length < 4 || !(/[-_]/.test(w.slice(1)) || /[a-z][A-Z]/.test(w))) continue;
      // el.tagName, e.preventDefault(): a member of something, most often the platform's, proves nothing
      if (t[m.index - 1] === '.' && !w.includes('-')) continue;
      if (/^(aria|http|x)-/i.test(w) || /^(content-type|user-agent|utf-8|no-cache|no-store)$/i.test(w)) continue; // the web's own words
      if (declared && !w.includes('-') && !declared.has(w)) continue;
      out.add(w);
    }
  }
  return out;
};
function suggestGroups(input, learn = {}) {
  const cut = !Array.isArray(learn.fixed) && !learn.wholeChunks && input.some((f) => f.hunks?.some((h) => h.parent && h.whole));
  if (!cut) return suggestGroupsWhole(input, learn);
  const coarse = input.map((f) => (f.hunks?.some((h) => h.parent) ? { ...f, hunks: f.hunks.filter((h) => !h.parent || h.whole).map((h) => h.whole || h) } : f));
  const base = suggestGroupsWhole(coarse, learn).slice().sort((a, b) => +a.id.slice(1) - +b.id.slice(1));
  // every unit (a file, a chunk, a part) and the commit its chunk went to
  const units = [];
  for (const f of input) {
    const at = (parent) => base.findIndex((g) => g.files.includes(f.path) && (!g.hunks?.[f.path] || g.hunks[f.path].includes(parent)));
    if (!f.hunks?.length) { units.push({ f, key: f.path, g: base.findIndex((g) => g.files.includes(f.path)), lines: (f.diff || '').split('\n').filter((l) => !/^(\+\+\+|---)/.test(l)) }); continue; }
    for (const h of f.hunks) units.push({ f, h, key: f.path + '#' + h.id, chunk: h.parent ? f.path + '#' + h.parent : null, g: at(h.parent || h.id), lines: h.all || h.lines });
  }
  const live = units.filter((u) => u.g >= 0);
  const T = PART_RULES;
  const spoken = new Map(); // name -> how many units speak it
  const declared = new Set(); for (const u of live) if (!PART_SHEET.test(u.f.path)) partDeclared(u.lines, declared);
  for (const u of live) { u.names = partNames(u.f.path, u.lines, declared); u.size = u.h ? u.h.add + u.h.del : u.f.add + u.f.del; for (const t of u.names) spoken.set(t, (spoken.get(t) || 0) + 1); }
  for (const u of live) u.rare = new Set([...u.names].filter((t) => spoken.get(t) <= T.rare));
  const moves = new Map(); const fresh = [];
  const log = (...a) => { if (process.env.STAGED_PARTS_LOG) console.log(...a); };
  // 1. A commit that holds the parts of a cut chunk, and whose units fall into sets that share no rare
  // name with each other: each set that a part leads, with at least one more unit to back it, is a
  // commit of its own. The biggest set, and everything that speaks no rare name, stays.
  if (T.apart) for (let g = 0; g < base.length; g++) {
    const us = live.filter((u) => u.g === g);
    const cut = us.filter((u) => u.chunk);
    if (cut.length < 2 || us.length < 3) continue;
    const root = us.map((_, i) => i); const find = (i) => (root[i] === i ? i : (root[i] = find(root[i])));
    // two units belong together when they share enough rare names (one is often chance: a helper both call)
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
      if (find(i) === find(j)) continue;
      let n = 0; const shared = [];
      for (const t of us[i].rare) if (us[j].rare.has(t)) { n++; shared.push(t); }
      const need = us[i].chunk && us[i].chunk === us[j].chunk ? T.linkSib : T.link;
      if (n >= Math.min(need, us[i].rare.size, us[j].rare.size) && n > 0) { root[find(i)] = find(j); log('  link', us[i].key.slice(-28), us[j].key.slice(-28), shared.slice(0, 4).join(',')); }
    }
    const sets = new Map(); us.forEach((u, i) => { const r = find(i); (sets.get(r) || sets.set(r, []).get(r)).push(u); });
    if (sets.size < 2) continue;
    const weight = (set) => set.reduce((n, u) => n + u.size, 0);
    const ranked = [...sets.values()].sort((a, b) => weight(b) - weight(a));
    // only when a chunk's own parts sit in different sets is the seam proof of two jobs
    const torn = new Set(); for (const u of cut) { const mine = find(us.indexOf(u)); if (cut.some((v) => v.chunk === u.chunk && find(us.indexOf(v)) !== mine)) torn.add(u.chunk); }
    if (!torn.size) continue;
    log('sets of', base[g].id, ranked.map((set) => weight(set) + ':' + set.map((u) => u.key.slice(-18) + (u.h?.parent ? '@' + u.h.part : '')).join(',')).join('  ||  '));
    for (const set of ranked.slice(1)) {
      const lead = set.filter((u) => torn.has(u.chunk));
      if (!lead.length) continue;
      const files_ = new Set(set.map((u) => u.f.path));
      const backed = set.length >= 2 && files_.size >= 2;
      const alone = set.length === 1 && T.alone && set[0].size >= T.aloneMin && set[0].names.size >= 2 && ![...set[0].names].some((t) => us.some((v) => v !== set[0] && v.names.has(t)));
      if (!backed && !alone) continue;
      if (weight(set) < T.setMin) continue;
      // things taken out in one sweep are one clean-up, however many they were: a set must add something
      if (T.adds && set.reduce((n, u) => n + (u.h ? u.h.add : u.f.add), 0) * 4 < weight(set)) continue;
      // and nothing outside the set may speak any of its names, rare or not: one shared name is a tie
      const mine = new Set(set), said = new Set(set.flatMap((u) => [...u.names].filter((t) => spoken.get(t) <= T.common)));
      if (T.clean) { const hit = us.filter((v) => !mine.has(v) && [...v.names].some((t) => said.has(t))); if (hit.length) { log('  kept', set.map((u) => u.key.slice(-22)).join('|'), 'shares', hit.slice(0, 3).map((v) => v.key.slice(-22) + ':' + [...v.names].filter((t) => said.has(t)).slice(0, 4).join(',')).join(' ; ')); continue; } }
      fresh.push(set.map((u) => u.key));
      for (const u of set) moves.set(u.key, base.length + fresh.length - 1);
      log('apart', base[g].id, '->', set.map((u) => u.key.slice(-34) + (u.h?.parent ? '@' + u.h.part : '')).join(' | '));
    }
  }
  // 2. A part whose rare names are all spoken by another commit, and by nothing else in its own, goes there.
  const chunks = new Map(); for (const u of live) if (u.chunk && !moves.has(u.key)) (chunks.get(u.chunk) || chunks.set(u.chunk, []).get(u.chunk)).push(u);
  if (T.across) for (const [chunk, parts] of chunks) {
    const g0 = parts[0].g;
    const inGroup = new Map();
    for (const u of live) { if (u.chunk === chunk) continue; const g = moves.has(u.key) ? moves.get(u.key) : u.g; for (const t of u.rare) (inGroup.get(t) || inGroup.set(t, new Set()).get(t)).add(g); }
    let staying = parts.length;
    for (const p of parts) {
      if (staying <= 1) break;
      const tally = new Map(); let own = 0;
      for (const t of p.rare) { const gs = inGroup.get(t); if (!gs) continue; for (const g of gs) { if (g === g0) own++; else tally.set(g, (tally.get(g) || 0) + 1); } }
      const best = [...tally].sort((a, b) => b[1] - a[1])[0] || [-1, 0];
      const sib = [...p.rare].filter((t) => parts.some((q) => q !== p && q.names.has(t))).length;
      log('part', p.key.slice(-40), '@' + p.h.part, 'in', base[g0].id, 'own', own, 'to', best[0], 'ties', best[1], 'sib', sib, 'size', p.size, [...p.rare].slice(0, 6).join(','));
      if (own === 0 && best[1] >= T.ties && sib <= T.sib && best[0] < base.length) { moves.set(p.key, best[0]); staying--; }
    }
  }
  // chunk ids become part ids, in the commit each part ended up in
  const keysOf = base.map(() => []).concat(fresh.map(() => []));
  const wholeFile = new Set();
  for (const u of live) {
    const g = moves.has(u.key) ? moves.get(u.key) : u.g;
    if (!u.h || (!base[u.g].hunks?.[u.f.path] && !u.f.hunks.some((h) => moves.has(u.f.path + '#' + h.id)))) { if (!wholeFile.has(u.f.path)) { wholeFile.add(u.f.path); keysOf[g].push(u.f.path); } continue; }
    keysOf[g].push(u.key);
  }
  const partsNote = (g, k) => {
    const hunks = {};
    for (const key of keysOf[k]) { const at = key.indexOf('#'); if (at < 0 || !g.files.includes(key.slice(0, at))) continue; (hunks[key.slice(0, at)] ||= []).push(key.slice(at + 1)); }
    return Object.keys(hunks).length ? { hunks } : {};
  };
  if (!moves.size) return base.map((g, k) => { const { hunks, ...rest } = g; return { ...rest, ...partsNote(g, k) }; }).sort((a, b) => b.size - a.size);
  // the commits that gained or lost a part are named again from what they hold now
  const touched = new Set(); for (const [key, to] of moves) { touched.add(to); touched.add(live.find((u) => u.key === key).g); }
  const named = suggestGroupsWhole(input, { ...learn, fixed: keysOf });
  const byAt = new Map(named.map((o) => [o.fixedAt, o]));
  const idOf = new Map(named.map((o) => [o.id, 'g' + (o.fixedAt + 1)]));
  const out = [];
  for (let k = 0; k < keysOf.length; k++) {
    const o = byAt.get(k); if (!o) continue;
    const fixNeeds = o.needs ? { needs: o.needs.map((x) => ({ ...x, id: idOf.get(x.id) || x.id })) } : {};
    const { fixedAt, needs, ...fresh_ } = o;
    if (k < base.length && !touched.has(k)) { const { hunks, needs: _n, ...rest } = base[k]; out.push({ ...rest, ...(o.hunks ? { hunks: o.hunks } : {}), ...fixNeeds, safe: !o.needs }); continue; }
    const movedIn = [...moves].filter(([, to]) => to === k).map(([key]) => key);
    out.push({ ...fresh_, id: 'g' + (k + 1), ...fixNeeds, safe: !o.needs, why: k >= base.length ? `${o.why}·cut from a chunk that held more than one thing` : movedIn.length ? `${o.why}·part of a chunk its names point here` : o.why, ...(movedIn.length ? { movedParts: movedIn } : {}) });
  }
  return out.sort((a, b) => b.size - a.size);
}
// rare: a name counts as proof when this many units or fewer speak it. apart: a commit whose units fall
// into sets with no rare name in common is cut along the seams of its chunks (setMin: the fewest changed
// lines such a set has; alone, aloneMin: a single part with names nothing else speaks may leave too).
// across: a part may move to another commit; ties: the rare names it must share with it; sib: the rare
// names it may share with the parts it leaves.
export const PART_RULES = { rare: 3, common: 6, clean: true, adds: true, link: 2, linkSib: 2, apart: true, setMin: 6, alone: false, aloneMin: 6, across: true, ties: 3, sib: 0 };
if (process.env.STAGED_PARTS) { try { Object.assign(PART_RULES, JSON.parse(process.env.STAGED_PARTS)); } catch {} }

function suggestGroupsWhole(input, learn = {}) {
  const ANCHOR_MIN = 3;
  // Chunks, not just files: a modified file with a few separate chunks is split into one unit per chunk,
  // so app.js's glance chunk can go with the glance feature and its settings chunk with settings. Rules
  // that only look at the path (names, folders, history, what you taught it) go through one unit per
  // file, the biggest chunk, its "home"; rules that read the change itself (imports, hooks, words) see
  // every chunk. Chunks that find no feature of their own stay with the home chunk.
  const files = [];
  for (const f of input) {
    const hs = f.hunks;
    const splittable = hs && hs.length >= 2 && hs.length <= 120 && !collectionOf(f.path) && (!/\.(md|mdx|txt|json|ya?ml|toml|lock)$/i.test(f.path) || CHANGELOG_FILE.test(f.path)) && !LOCK_FILE.test(f.path);
    if (!splittable) { files.push(f); continue; }
    const big = hs.reduce((b, h) => (h.add + h.del > b.add + b.del ? h : b), hs[0]);
    for (const [at, h] of hs.entries()) files.push({ ...f, unitOf: f.path, hunk: h.id, at, home: h === big, units: hs.length, diff: h.head + '\n' + (h.all || h.lines).join('\n'), add: h.add, del: h.del, hunks: undefined });
  }
  const whole = (i) => !files[i].unitOf || files[i].home;
  const n = files.length;
  const parent = files.map((_, i) => i);
  const why = files.map(() => new Set());
  const linkEvidence = [], heldEvidence = [];
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const apart = learn.apart || new Set();
  const keyOf = (a, b) => (files[a].path < files[b].path ? files[a].path + '\0' + files[b].path : files[b].path + '\0' + files[a].path);
  const members = (r) => files.map((_, k) => k).filter((k) => find(k) === r);
  const evidenceWeight = (reason) => reason === 'you grouped these before' ? 0.99
    : reason === 'imports new file' ? 0.97
      : reason.startsWith('uses ') ? 0.94
        : reason.startsWith('drops ') || reason === 'manifest and lock' ? 0.90
        : reason.startsWith('changes ') || reason.startsWith('defines ') || reason.startsWith('moves ') || reason === 'same edit' || reason === 'same kind of edit' ? 0.88
          : reason.startsWith('both add ') || reason.startsWith('replaced by ') || reason.startsWith('both drop ') ? 0.86
        : reason === 'includes new file' ? 0.90
          : reason === 'same file' ? 0.90
            : reason === 'usually change together' ? 0.88
              : reason === 'recurring co-change pattern' ? 0.76
                : reason.startsWith('both touch ') ? 0.84
                  : reason === 'share rare changed terms' ? 0.72
                    : reason === 'same collection' ? 0.86
                      : reason === 'same font folder' || reason === 'same kind of asset' || reason === 'app icons' ? 0.84
                        : reason === 'one topic' ? 0.68
                            : reason === 'same name' ? 0.86
                            : reason === 'same folder' ? 0.58
                                  : 0.60;
  const union = (a, b, reason, confidence = evidenceWeight(reason), names = 1) => {
    const ra = find(a), rb = find(b);
    // Already joined, maybe only by a weak link that the bridge split will cut: keep a stronger fact
    // on record so it still holds the pair (about.md including skills.html after "one topic" joined them).
    // A chunk that is nearly all removal and declares one new name on its way (see strayDef in
    // defineUseLinks) is not that name's feature: its users are not pulled into the removal.
    if (reason.startsWith('uses ')) for (const d of [a, b]) if (files[d].unitOf && files[d].add <= 2 && files[d].del >= 6 && files[d].del >= 3 * Math.max(1, files[d].add) && definesNameIn(files[d], reason.slice(5))) return;
    // A stylesheet chunk that is part of a clean-out names its classes only to trim them: no tie by name.
    if (/^(uses|moves|replaced by) /.test(reason) && (cleanOutChunks(files).has(a) || cleanOutChunks(files).has(b))) return;
    if (ra === rb) { if (a !== b && confidence >= MIN_GROUP_LINK_EVIDENCE) heldEvidence.push({ a, b, confidence, reason, names }); return; }
    // never join groups that contain a pair you split apart before
    if (apart.size) for (const x of members(ra)) for (const y of members(rb)) if (apart.has(keyOf(x, y))) return;
    parent[rb] = ra; why[a].add(reason); why[b].add(reason);
    linkEvidence.push({ a, b, confidence, reason, names });
  };
  // What you taught it: files you moved together before.
  if (learn.together) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (whole(i) && whole(j) && learn.together.has(keyOf(i, j))) union(i, j, 'you grouped these before');

  const stems = files.map((f) => stemOf(f.path));
  const coll = files.map((f) => collectionOf(f.path));
  const top = files.map((f) => f.path.split('/')[0]);

  // Hidden tool folders (.agents, .claude, .github …) travel together.
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const sameDirectory = path.dirname(files[i].path) === path.dirname(files[j].path);
    if (whole(i) && whole(j) && top[i].startsWith('.') && top[i] === top[j] && sameDirectory && files[i].path.includes('/')) union(i, j, 'same folder');
  }
  // A dependency manifest and its lock file move together: package.json with package-lock.json, Gemfile with Gemfile.lock.
  const LOCKS = { 'package.json': /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/, Gemfile: /^Gemfile\.lock$/, 'Cargo.toml': /^Cargo\.lock$/, 'composer.json': /^composer\.lock$/, 'pyproject.toml': /^(poetry|uv|pdm)\.lock$/, Pipfile: /^Pipfile\.lock$/, 'go.mod': /^go\.sum$/ };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const lock = LOCKS[path.basename(files[i].path)];
    if (i !== j && whole(i) && whole(j) && lock && lock.test(path.basename(files[j].path)) && path.dirname(files[i].path) === path.dirname(files[j].path)) union(i, j, 'manifest and lock');
  }
  // A dependency the manifest gains and the one new file that loads it ('sharp' in package.json, a
  // new shrink.mjs that resolves 'sharp') are one feature; so is a new file the manifest lists by name,
  // or runs by its path in a script ("test": "node --test test/engine.test.mjs test/package.test.mjs").
  for (let i = 0; i < n; i++) {
    if (!LOCKS[path.basename(files[i].path)] || !whole(i) || files[i].status !== 'M') continue;
    const added = (files[i].hunks ? files[i].hunks.flatMap((h) => h.all || h.lines) : (files[i].diff || '').split('\n')).filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
    const gone = (files[i].diff || '').split('\n').filter((l) => l[0] === '-').join('\n');
    const deps = added.map((l) => (l.match(/^\s*"(@?[\w./-]+)"\s*:\s*"[^"]*\d[^"]*"/) || l.match(/^\s*gem\s+['"]([\w.-]+)['"]/) || [])[1]).filter((d) => d && d.length >= 3 && !gone.includes(`"${d}"`) && !gone.includes(`'${d}'`));
    const fresh = files.map((_, j) => j).filter((j) => j !== i && files[j].status === 'A' && !files[j].binary && /\.(m?[jt]sx?|cjs|rb|py)$/i.test(files[j].path));
    const textOf = (j) => (files[j].content && files[j].content.length > (files[j].diff || '').length ? files[j].content : files[j].diff || '');
    const takers = new Set();
    for (const d of deps) { const by = fresh.filter((j) => textOf(j).includes(`'${d}'`) || textOf(j).includes(`"${d}"`)); if (by.length === 1) takers.add(by[0]); }
    for (const j of fresh) { const base = path.basename(files[j].path); if (base.length >= 6 && added.some((l) => l.includes(`"${base}"`) || l.includes(`'${base}'`) || (files[j].path.includes('/') && /[:=]\s*["'][^"']*\s$/.test(l.slice(0, Math.max(0, l.indexOf(files[j].path)))) && l.includes(files[j].path) && /^["'\s]/.test(l.slice(l.indexOf(files[j].path) + files[j].path.length))))) takers.add(j); }
    if (takers.size === 1) union(i, [...takers][0], 'imports new file');
  }
  // Content collections: _books/* with Images/Books/*
  // Content collections: _books/* with Images/Books/*. Images there travel together; so do edits to
  // entries already there. A new written entry (a book note) is a commit of its own, with the images
  // its front matter names: two new notes are two commits.
  {
    const kindsEarly = files.map((f) => kindOf(f.path));
    const asset = (i) => isAsset(kindsEarly[i]), fresh = (i) => files[i].status === 'A';
    const written = (i) => /\.(md|markdown|mdx)$/i.test(files[i].path);
    const entryText = (i) => (fresh(i) && files[i].content ? files[i].content.slice(0, 20000) : addedText(files[i]));
    const mentions = (i, j) => { const base = path.basename(files[j].path); return base.length >= 5 && entryText(i).includes(base); };
    const inColl = files.map((_, i) => i).filter((i) => coll[i]);
    const newNotes = (c) => inColl.filter((i) => coll[i] === c && written(i) && fresh(i));
    const claimed = new Map();
    for (const j of inColl) {
      if (!asset(j) || files[j].status === 'D') continue;
      const by = newNotes(coll[j]).filter((i) => mentions(i, j));
      if (by.length === 1) { union(by[0], j, 'same collection'); claimed.set(j, by[0]); }
    }
    // A data file whose new records carry a new entry's title as a value ("book": "Creative Selection")
    // was filled in from that entry: it goes with it, when it names just the one.
    {
      const fresh_ = inColl.filter((i) => written(i) && fresh(i));
      const titleOf_ = (i) => (entryText(i).match(/^\+?title:\s*["']?(.+?)["']?\s*$/m) || [])[1] || '';
      const titles = fresh_.map((i) => [i, titleOf_(i)]).filter(([, t]) => t.length >= 8);
      if (titles.length) for (let d = 0; d < n; d++) {
        if (!/\.(json|ya?ml|toml|csv)$/i.test(files[d].path) || files[d].status === 'D' || (coll[d] && written(d))) continue;
        const text = files[d].hunks ? files[d].hunks.flatMap((h) => h.all || h.lines).filter((l) => l[0] === '+').join('\n') : addedText(files[d]);
        const hit = titles.filter(([, t]) => text.includes(`"${t}"`) || text.includes(`: ${t}\n`));
        if (hit.length === 1) union(hit[0][0], d, 'same collection');
      }
    }
    // One collection can hold more than one job at a time, and the files say which is which:
    // entries taken out, with the pictures only they showed (ten old posts and their images), are a
    // removal; pictures swapped for the same name in another format (fund/1.png -> fund/1.webp), with
    // the entry that now points at the new names, are a conversion. Each is its own change; whatever
    // is left (edits, re-saved pictures) is the usual one.
    const job = new Map();
    {
      const goneText = (i) => (files[i].diff || '').split('\n').filter((l) => l[0] === '-' && !l.startsWith('---')).join('\n');
      const named = (text, j) => text.includes(files[j].path) || text.includes('/' + path.basename(files[j].path));
      const goneNotes = inColl.filter((i) => written(i) && files[i].status === 'D');
      const goneTexts = new Map(goneNotes.map((i) => [i, goneText(i)]));
      for (const j of inColl) if (asset(j) && files[j].status === 'D' && goneNotes.some((i) => named(goneTexts.get(i), j))) job.set(j, 'gone');
      if (job.size) for (const i of goneNotes) job.set(i, 'gone');
      const bare = (k) => files[k].path.slice(0, files[k].path.length - path.extname(files[k].path).length);
      const freshAt = new Map(inColl.filter((j) => asset(j) && fresh(j)).map((j) => [bare(j), j]));
      const swaps = [];
      for (const j of inColl) {
        if (!asset(j) || files[j].status !== 'D' || job.has(j)) continue;
        const k = freshAt.get(bare(j));
        if (k != null && path.extname(files[k].path).toLowerCase() !== path.extname(files[j].path).toLowerCase()) { job.set(j, 'swap'); job.set(k, 'swap'); swaps.push([j, k]); }
      }
      if (swaps.length) for (const i of inColl) {
        if (!written(i) || files[i].status !== 'M') continue;
        const out = goneText(i), into = addedText(files[i]);
        if (swaps.some(([j, k]) => named(out, j) && named(into, k))) job.set(i, 'swap');
      }
      // The entry and its pictures may sit in folders named a little differently (_blogs, Images/Blog).
      for (const kind of ['gone', 'swap']) { const is = inColl.filter((i) => job.get(i) === kind); if (is.some(written) && is.some(asset)) for (const i of is.slice(1)) union(is[0], i, 'same collection'); }
    }
    for (const i of inColl) for (const j of inColl) {
      if (j <= i || coll[i] !== coll[j]) continue;
      if ((job.get(i) || '') !== (job.get(j) || '')) continue;
      // Two or more new notes stay apart, each with what it claimed; everything else is one change.
      // So does one new note beside a pass over the notes already there (the same tidy-up in eight
      // of them or more): the pass would have been made with or without it.
      const several = newNotes(coll[i]).length >= 2 || (newNotes(coll[i]).length === 1 && inColl.filter((k) => coll[k] === coll[i] && written(k) && files[k].status === 'M').length >= 8);
      const own = (k) => (written(k) && fresh(k) ? k : claimed.has(k) ? claimed.get(k) : -1);
      if (several && (own(i) >= 0 || own(j) >= 0)) continue;
      union(i, j, 'same collection');
    }
  }
  // New assets of one kind in one folder travel together: a font family, a set of icons. Licences go with their fonts.
  const kinds = files.map((f) => kindOf(f.path));
  const dirOf = (p) => p.split('/').slice(0, -1).join('/');
  const fam = (p) => path.basename(p).split(/[-_ .]/)[0].toLowerCase();
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (!whole(i) || !whole(j) || !isAsset(kinds[i]) || !isAsset(kinds[j]) || coll[i] || coll[j]) continue;
    const sameDir = dirOf(files[i].path) === dirOf(files[j].path);
    const licenceFont = (kinds[i] === 'licence' || kinds[j] === 'licence') && [kinds[i], kinds[j]].some((k) => k === 'font' || k === 'licence');
    if (sameDir && (kinds[i] === kinds[j] || licenceFont) && files[i].status === files[j].status) union(i, j, kinds[i] === 'font' || licenceFont ? 'same font folder' : 'same kind of asset');
    else if (kinds[i] === 'app-icon' && kinds[j] === 'app-icon') union(i, j, 'app icons');
  }
  // Pictures saved again with nothing pointing at them differently (a pass through a compressor) are
  // one job wherever they sit: twenty re-encoded WebPs across three folders are not three changes.
  {
    const resaved = files.map((_, i) => i).filter((i) => whole(i) && files[i].status === 'M' && files[i].binary && kinds[i] === 'image');
    if (resaved.length >= 4) for (const i of resaved.slice(1)) union(resaved[0], i, 'same kind of asset');
  }
  // Built files with nothing to read (three zips in dist/, rebuilt together) are one refresh: same
  // folder, same type, same status, and no diff to tell them apart.
  const opaque = (i) => whole(i) && files[i].binary && !files[i].diff && !isAsset(kinds[i]) && !coll[i] && path.extname(files[i].path);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (opaque(i) && opaque(j) && dirOf(files[i].path) === dirOf(files[j].path) && files[i].status === files[j].status && path.extname(files[i].path).toLowerCase() === path.extname(files[j].path).toLowerCase()) union(i, j, 'same kind of asset');
  }
  // A web manifest lists the app icons, so it goes with them.
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (/(^|\/)(manifest\.webmanifest|site\.webmanifest)$/i.test(files[i].path) && kinds[j] === 'app-icon') { union(i, j, 'app icons'); break; }
  }
  // Same file stem: delights.js + _delights.scss, pages/tags.html + post/tags.html
  // Both gone counts too: deleting _data/programs.yml and _includes/about/programs.html takes one part out.
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (whole(i) && whole(j) && (files[i].status === 'A' || files[j].status === 'A' || (files[i].status === 'D' && files[j].status === 'D')) && stems[i].length >= 3 && stems[i] === stems[j] && !WEAK_STEMS.has(stems[i])) union(i, j, 'same name');
  }
  // A JS/TS test file goes with the file it tests, by name: compose.test.ts with compose.ts beside it,
  // tests/vanilla/shallow.test.tsx with src/vanilla/shallow.ts, packages/x/test/index.test.tsx with
  // packages/x/src/index.ts. With no file of its own name changed, a test beside one changed file
  // whose name extends its own (hono.test.ts, hono-base.ts) goes with that.
  {
    const JS = /\.(?:[cm]?[jt]sx?)$/i, TEST_DIR = /(^|\/)(tests?|specs?|__tests__)\//i;
    const isTest = (q) => JS.test(q) && !/\.d\.[cm]?ts$/i.test(q) && (TEST_DIR.test(q) || /[._-](test|spec)\.[cm]?[jt]sx?$/i.test(q));
    const bare = (q) => path.basename(q).replace(JS, '').replace(/[._-](test|spec)$/i, '').toLowerCase();
    const idxs = files.map((_, i) => i).filter((i) => whole(i) && JS.test(files[i].path) && files[i].status !== 'D');
    const srcs = idxs.filter((i) => !isTest(files[i].path));
    for (const t of idxs) {
      const tp = files[t].path; if (!isTest(tp)) continue;
      const st = bare(tp), m = tp.match(TEST_DIR);
      const root = m ? tp.slice(0, m.index + m[1].length) : null;
      const sub = m ? dirOf(tp.slice(m.index + m[0].length)) : '';
      const beside = srcs.filter((i) => dirOf(files[i].path) === dirOf(tp));
      const same = srcs.filter((i) => bare(files[i].path) === st);
      let hit = same.filter((i) => beside.includes(i));
      if (!hit.length && root != null) {
        const under = same.filter((i) => files[i].path.startsWith(root));
        const exact = under.filter((i) => sub && dirOf(files[i].path).endsWith('/' + sub));
        hit = exact.length === 1 ? exact : under.length === 1 && (!sub || !/^(index|main|mod|lib)$/.test(st)) ? under : [];
      }
      if (!hit.length && !same.length && st.length >= 3) { const ext = beside.filter((i) => bare(files[i].path).startsWith(st + '-') || bare(files[i].path).startsWith(st + '_') || bare(files[i].path).startsWith(st + '.')); if (ext.length === 1) hit = ext; }
      if (!hit.length && !same.length && root) { const only = [...new Set(srcs.filter((i) => files[i].path.startsWith(root) && !/(^|\/)[\w.-]*\.config\.[cm]?[jt]s$/.test(files[i].path)).map((i) => files[i].path))]; if (only.length === 1) hit = srcs.filter((i) => files[i].path === only[0]); }
      if (hit.length === 1) union(hit[0], t, 'tests it', 0.9);
    }
  }
  // A docs page named for a changed source file (docs/apis/shallow.md, src/vanilla/shallow.ts) and
  // changed with it documents that change, when its new lines use a name the source's changed lines use.
  {
    const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs)$/i;
    const idsIn = (i, signs) => new Set((files[i].status === 'A' && files[i].content ? files[i].content : (files[i].diff || '').split('\n').filter((l) => signs.includes(l[0]) && !/^(\+\+\+|---)/.test(l)).join('\n')).match(/[A-Za-z_$][\w$]{4,}/g) || []);
    for (let d = 0; d < n; d++) {
      if (!whole(d) || files[d].status === 'D' || !/(^|\/)docs?\/.*\.mdx?$/i.test(files[d].path) || stems[d].length < 4 || WEAK_STEMS.has(stems[d]) || /^(index|readme|changelog)$/.test(stems[d])) continue;
      const srcs = files.map((_, i) => i).filter((i) => CODE.test(files[i].path) && files[i].status !== 'D' && !isTestPath(files[i].path) && stems[i] === stems[d]);
      if (new Set(srcs.map((i) => files[i].path)).size !== 1) continue;
      const said = idsIn(d, '+');
      const hit = srcs.find((i) => [...idsIn(i, '+-')].some((x) => said.has(x) && (/[a-z0-9][A-Z]|_/.test(x) || x.length >= 7)));
      if (hit != null) union(hit, d, 'documents it', 0.88);
    }
  }
  // A new package is one commit: a new manifest in a folder of its own (packages/x/package.json,
  // crates/x/Cargo.toml) and every other new file under that folder.
  for (let i = 0; i < n; i++) {
    if (files[i].status !== 'A' || !/^(package\.json|Cargo\.toml|pyproject\.toml|go\.mod)$/.test(path.basename(files[i].path)) || !files[i].path.includes('/')) continue;
    const root = dirOf(files[i].path) + '/';
    for (let j = 0; j < n; j++) if (j !== i && files[j].status === 'A' && files[j].path.startsWith(root)) union(i, j, 'new package', 0.9);
  }
  // A file taken out and a new one beside it with nearly the same lines is a rename (cr.yml gone,
  // preview-release.yml new): one change, not a removal and an addition.
  {
    const linesOf = (text, sign) => new Set(text.split('\n').filter((l) => !sign || (l[0] === sign && !l.startsWith(sign.repeat(3)))).map((l) => (sign ? l.slice(1) : l).trim()).filter((l) => l.length >= 4));
    const gone = files.map((_, i) => i).filter((i) => files[i].status === 'D' && !files[i].binary && files[i].diff);
    const fresh = files.map((_, i) => i).filter((i) => files[i].status === 'A' && !files[i].binary && (files[i].content || files[i].diff));
    if (gone.length && fresh.length && gone.length * fresh.length <= 400) for (const d of gone) {
      const was = linesOf(files[d].diff, '-'); if (was.size < 4) continue;
      const alike = fresh.filter((a) => dirOf(files[a].path) === dirOf(files[d].path) && path.extname(files[a].path) === path.extname(files[d].path)).map((a) => {
        const now = files[a].content ? linesOf(files[a].content, '') : linesOf(files[a].diff, '+');
        let both = 0; for (const l of was) if (now.has(l)) both++;
        return [a, both / Math.max(was.size, now.size)];
      }).filter(([, r]) => r >= 0.7).sort((x, y) => y[1] - x[1]);
      if (alike.length === 1 || (alike.length > 1 && alike[0][1] > alike[1][1])) union(d, alike[0][0], 'renamed', 0.92);
    }
  }
  // A changesets release is one commit: the changeset notes it consumes (deleted .changeset/*.md),
  // the changelogs it writes and the manifests whose version it bumps. Without changesets, a
  // changelog still goes with the version bump of the manifest beside it.
  {
    const eaten = files.map((_, i) => i).filter((i) => files[i].status === 'D' && /(^|\/)\.changeset\/[^/]+\.md$/i.test(files[i].path) && !/readme\.md$/i.test(files[i].path));
    const logs = files.map((_, i) => i).filter((i) => files[i].status !== 'D' && /(^|\/)CHANGELOG\.md$/i.test(files[i].path));
    const bumped = (i) => /^\+\s*"version"\s*:/m.test(files[i].diff || '') && /^-\s*"version"\s*:/m.test(files[i].diff || '');
    const bumps = files.map((_, i) => i).filter((i) => /(^|\/)package\.json$/.test(files[i].path) && files[i].status === 'M' && bumped(i));
    const release = [];
    for (const l of logs) { const b = bumps.find((i) => dirOf(files[i].path) === dirOf(files[l].path)); if (b != null) { union(l, b, 'one release', 0.9); release.push(l); } else if (eaten.length) release.push(l); }
    if (eaten.length && release.length) for (const i of [...eaten, ...release]) union(release[0], i, 'one release', 0.9);
    // A new changeset note names the package it is for ("@scope/name-core": minor): it goes with the
    // one changed source file of that package, when there is just one.
    const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
    for (let c = 0; c < n; c++) {
      if (files[c].status !== 'A' || !/(^|\/)\.changeset\/[^/]+\.md$/i.test(files[c].path)) continue;
      const head = ((files[c].content || addedText(files[c]) || '').match(/^\+?---\n([\s\S]*?)\n\+?---/) || [])[1] || '';
      const pkgs = [...head.matchAll(/^\+?\s*["']?(@?[\w./-]+)["']?\s*:\s*(patch|minor|major)\s*$/gm)].map((x) => x[1]);
      if (pkgs.length !== 1) continue;
      const base = pkgs[0].split('/').pop().toLowerCase(), scope = pkgs[0].startsWith('@') ? pkgs[0].slice(1).split('/')[0].toLowerCase() : '';
      let best = null;
      for (let i = 0; i < n; i++) {
        if (!whole(i) || !CODE.test(files[i].path) || files[i].status === 'D' || isTestPath(files[i].path)) continue;
        const segs = files[i].path.split('/').slice(0, -1);
        segs.forEach((seg, k) => { const s2 = seg.toLowerCase(); const score = s2 === base ? 1000 : base.endsWith('-' + s2) && s2.length >= 3 ? s2.length : scope && s2 === scope ? 1 : 0; if (score && (!best || score > best.score)) best = { score, dir: segs.slice(0, k + 1).join('/') + '/' }; });
      }
      if (!best) continue;
      const mine = [...new Set(files.map((_, i) => i).filter((i) => whole(i) && CODE.test(files[i].path) && files[i].status !== 'D' && !isTestPath(files[i].path) && files[i].path.startsWith(best.dir)))];
      if (mine.length === 1) union(mine[0], c, 'changeset for it', 0.9);
    }
  }
  // A test goes with the code it tests when both changed: duplicate.test.tsx with duplicate.ts,
  // test_parser.py with parser.py. Only when the name points at one file.
  {
    const testBase = (p) => { const b = path.basename(p).toLowerCase(); const m = b.match(/^(.+?)[._-](?:test|spec)\.[a-z0-9]+$/) || b.match(/^test[_-](.+?)\.[a-z0-9]+$/) || b.match(/^(.+?)_test\.[a-z0-9]+$/); return m ? m[1] : ''; };
    for (let i = 0; i < n; i++) {
      const base = whole(i) && files[i].status !== 'D' ? testBase(files[i].path) : '';
      if (base.length < 3 || WEAK_STEMS.has(base)) continue;
      const src = files.map((_, j) => j).filter((j) => j !== i && whole(j) && files[j].status !== 'D' && !testBase(files[j].path) && !isAsset(kinds[j]) && !/\.(md|mdx|txt|json|ya?ml|toml|snap)$/i.test(files[j].path) && path.basename(files[j].path, path.extname(files[j].path)).toLowerCase() === base);
      if (src.length === 1) union(i, src[0], 'same name');
    }
  }
  // New sibling files named on one pattern are one set: raycast/busy-lamp-focus.sh with
  // raycast/busy-lamp-free.sh, .githooks/pre-commit with .githooks/pre-push.
  const nameParts = (p) => path.basename(p, path.extname(p)).toLowerCase().split(/(?<=[-_.])/);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (!whole(i) || !whole(j) || files[i].status !== 'A' || files[j].status !== 'A' || coll[i] || coll[j]) continue;
    if (dirOf(files[i].path) !== dirOf(files[j].path) || path.extname(files[i].path) !== path.extname(files[j].path)) continue;
    const a = nameParts(files[i].path), b = nameParts(files[j].path);
    let shared = ''; for (let k = 0; k < Math.min(a.length, b.length) - 1 && a[k] === b[k] && /[-_.]$/.test(a[k]); k++) shared += a[k];
    if (shared.length >= 4 && !/^(index|main|test|spec)[-_.]$/.test(shared)) union(i, j, 'same name');
  }
  // Two new files where one's whole name starts the other's (receipt.js, receipt-image.js) are one
  // feature as surely as a shared stem, so that counts as the same name, not a weak shared topic.
  // One topic in the name: update.js and updater.mjs; server.mjs and
  // app-server.mjs. At least one of the two must be new: a shared word in a
  // new file's name is a strong sign of one feature.
  const words = stems.map((st) => st.split(/[-_.]+/).filter((w) => w.length >= 2 && !WEAK_STEMS.has(w)));
  const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));
  const folders = files.map((f) => f.path.split('/').slice(0, -1));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (!whole(i) || !whole(j)) continue;
    const named = (a, b) => folders[a].length && folders[a].at(-1).toLowerCase() === stems[b] && folders[a].slice(0, -1).join('/') === folders[b].join('/');
    if (named(i, j) || named(j, i)) { union(i, j, 'same name'); continue; }
    if ((files[i].status === 'A' || files[j].status === 'A') && !coll[i] && !coll[j] && !isAsset(kinds[i]) && !isAsset(kinds[j]) && words[i].some((a) => words[j].some((b) => sameWord(a, b)))) union(i, j, files[i].status === 'A' && files[j].status === 'A' && [[i, j], [j, i]].some(([x, y]) => words[x].length === 1 && words[y].length > 1 && words[y][0] === words[x][0]) ? 'same name' : 'one topic');
  }
  // Connected: a change that imports, includes or hooks into a new file. Real import statements are
  // resolved to paths (import, require, new URL, <script src>, <link href>, @import, url()), which is
  // exact; for anything else (templates, includes) the new file's name showing up in the change counts.
  // Links are collected first so a hub (app.js, a server, index.html: files that wire up three or more
  // new files) can't chain every feature into one giant commit. A new file joins its importer only when
  // that's the one file using it, and the importer isn't a hub.
  const isNew = files.map((f) => f.status === 'A');
  const prose = (p) => /\.(md|mdx|txt|json|ya?ml|toml)$/i.test(p) || /(^|\/)(readme|changelog|licen[cs]e)/i.test(p);
  const byPath = new Map(files.map((f, i) => [f.path, i]));
  const namedInComment = new Map();
  const links = [];
  for (let i = 0; i < n; i++) {
    if (isNew[i] && coll[i]) continue;
    // A page written in Markdown still pulls in parts with a template tag: {% include about/skills.html %}.
    if (prose(files[i].path)) {
      if (!/\.(md|markdown|mdx)$/i.test(files[i].path)) continue;
      const tags = addedText(files[i]).match(/\{%-?\s*(?:include|render)\s+[^%]+%\}/g) || [];
      for (let j = 0; j < n; j++) if (j !== i && isNew[j] && !coll[j] && tags.some((t) => t.includes(files[j].path.replace(/^_includes\//, '')))) links.push([i, j, 'includes new file']);
      // So does a picture it shows by its whole path: the README's new screenshot, <img src="docs/readme/hero.webp">.
      const shown = files[i].hunks ? files[i].hunks.flatMap((h) => h.all || h.lines).filter((l) => l[0] === '+').join('\n') : addedText(files[i]);
      for (let j = 0; j < n; j++) if (j !== i && isNew[j] && !coll[j] && isAsset(kinds[j]) && files[j].path.includes('/') && new RegExp('(^|[^\\w./-])(\\./|/)?' + files[j].path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\w/-]|$)', 'm').test(shown) && !links.some(([a, b_]) => a === i && b_ === j)) links.push([i, j, 'includes new file']);
      continue;
    }
    const add = addedText(files[i]);
    if (!add) continue;
    const exact = new Set();
    for (const spec of importsIn(add)) { const j = resolveImport(files[i].path, spec, byPath); if (j != null && j !== i && isNew[j] && !coll[j]) exact.add(j); }
    for (const j of exact) links.push([i, j, 'imports new file']);
    const code = /\.(m?js|cjs|jsx?|tsx?|s?css)$/i.test(files[i].path);
    const hooks = isNew[i] ? new Set() : introducedHooks(files[i]);
    for (let j = 0; j < n; j++) {
      if (i === j || exact.has(j) || !isNew[j] || coll[j]) continue;
      // Outside code, a file counts as used when its full name appears ("hero.html", "logo.svg") or it's
      // pulled in by an include or render tag; a bare word could be anything, like the project's name.
      const s = stems[j], esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const base = path.basename(files[j].path);
      if (!code && s.length >= 3 && (new RegExp(`(^|[^\\w.-])${esc(base)}([^\\w.-]|$)`, 'i').test(add) || new RegExp(`\\{%-?\\s*(include|render|section|partial)\\s+['"]?${esc(s)}\\b`, 'i').test(add))) { links.push([i, j, 'includes new file']); continue; }
      const body = files[j].content || '';
      let hit = null;
      for (const h of hooks) if (body.includes(h)) { hit = h; break; }
      // A chunk that calls what a new file exports (glanceRail()), or styles a class only a new file uses.
      if (!hit && code) hit = exportsOf(body).find((x) => specificName(x) && new RegExp(`\\b${esc(x)}\\b`).test(add));
      if (!hit && /\.s?css$/i.test(files[i].path)) hit = [...add.matchAll(/\.([a-z][\w]*-[\w-]{2,})/g)].map((m) => m[1]).find((c) => c.length >= 6 && !/^(is|has|no|js|u|with)-/.test(c) && body.includes(c));
      // A comment that points at a new file by its full name ("the text is traced once (pen-trace.js)")
      // says in so many words that this code leans on it.
      if (!hit && code && s.length >= 4 && /\.(m?js|cjs|jsx?|tsx?)$/i.test(base) && commentsIn(add).some((l) => !/\b(import|require)\b|src=|href=/.test(l) && new RegExp(`(^|[^\\w./-])${esc(base)}([^\\w-]|$)`).test(l))) { (namedInComment.get(j) || namedInComment.set(j, []).get(j)).push(i); }
      if (hit) links.push([i, j, `uses ${hit}`]);
    }
  }
  // A new image or video named by its path in a string or a data file is that file's: app.js gaining
  // icon: 'assets/globe.svg', or portfolio-data.json listing "videoUrl": "assets/videos/2113…-0.mp4".
  // Code naming a new data file counts too (server.js reading "hidden-book-notes.json"). Data files are
  // read in full (their shown diff is cut short), so a long list still finds its media.
  for (let i = 0; i < n; i++) {
    const p = files[i].path, data = /\.(json|ya?ml)$/i.test(p) && !coll[i];
    if (!data && !/\.(m?js|cjs|jsx?|tsx?)$/i.test(p)) continue;
    const add = (files[i].hunks ? files[i].hunks.flatMap((h) => h.all || h.lines) : (files[i].diff || '').split('\n')).filter((l) => l[0] === '+').join('\n');
    for (let j = 0; j < n; j++) {
      if (i === j || !isNew[j] || !(isAsset(kinds[j]) || (!data && /\.(json|ya?ml|csv)$/i.test(files[j].path))) || links.some(([a, b]) => a === i && b === j)) continue;
      const base = path.basename(files[j].path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Code must quote the path; YAML leaves it bare (logo: /Images/Skills/blender.png).
      const named = data ? new RegExp(`(^|[\\s'"\`:/])${base}(['"\`,]|\\s|$)`, 'm') : new RegExp(`['"\`]([^'"\`\\s]*/)?${base}['"\`]`);
      // Code says what the file is for by its name ("uses arrow-down"); a data list just includes it.
      if (named.test(add)) links.push([i, j, data ? 'includes new file' : `uses ${stems[j]}`]);
    }
  }
  // A Sass import list grows one line at a time: `"now",` -> `"now", "delights";` pulls in the new _delights.scss.
  for (let i = 0; i < n; i++) {
    if (!/\.s[ac]ss$/i.test(files[i].path)) continue;
    const dir = path.posix.dirname(files[i].path), found = new Set();
    for (const m of addedText(files[i]).matchAll(/^\+\s*(?:@(?:import|use|forward)\s+)?["']([\w/-]+)["']\s*[,;]?\s*$/gm)) {
      const name = m[1].split('/'), last = name.pop();
      for (const cand of [[...name, '_' + last], [...name, last]]) for (const ext of ['.scss', '.sass']) {
        const j = byPath.get(path.posix.join(dir, ...cand) + ext);
        if (j != null && j !== i && isNew[j] && !links.some(([a, b]) => a === i && b === j)) found.add(j);
      }
    }
    // The main sheet pulling in two unrelated partials (experience-summary, image-lightbox) is shared by
    // both features, so it joins neither; partials of one name (theme, theme-dark) are one feature.
    const parts = [...found].map((j) => stems[j].split(/[-_]+/));
    if (found.size && parts[0].some((w) => parts.every((ws) => ws.includes(w)))) for (const j of found) links.push([i, j, 'imports new file']);
  }
  const pointedAt = new Set();
  // A file taken out goes with the change that stops pointing at it: app.js dropping <img src="assets/info.svg">
  // and the deleted info.svg are one change.
  for (let j = 0; j < n; j++) {
    if (files[j].status !== 'D' || (coll[j] && !isAsset(kinds[j]))) continue;
    const base = path.basename(files[j].path), esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\w.-])${esc}([^\\w.-]|$)`);
    const who = [];
    // A data file names a picture by its path (image: /Images/works/fig.webp): the entry taken out of
    // the list and the picture deleted are one removal. Data is read in full, its shown diff is cut short.
    const listed = (i) => isAsset(kinds[j]) && /\.(json|ya?ml|toml|csv)$/i.test(files[i].path);
    const gone = (i) => (listed(i) && files[i].hunks ? files[i].hunks.flatMap((h) => h.all || h.lines) : (files[i].diff || '').split('\n'));
    for (let i = 0; i < n; i++) if (i !== j && files[i].status !== 'D' && gone(i).some((l) => l[0] === '-' && !l.startsWith('---') && re.test(l) && (!prose(files[i].path) || listed(i) || /\{%-?\s*(include|render)\b/.test(l)))) who.push(i);
    // Only when one file let go of it; a name dropped in many places is a sweep of its own.
    if (who.length) pointedAt.add(files[j].path);
    if (who.length && new Set(who.map((i) => files[i].path)).size === 1) for (const i of who) union(i, j, `drops ${stems[j]}`);
    // Mentioned in more than one place, the line that actually pulled the file in ({% include
    // js/date-durations.js %}, an import, a <script src>) still goes with it: with the file gone
    // that line cannot stay.
    else if (who.length) { const pulls = who.filter((i) => !/\.(json|ya?ml|toml|csv|md|mdx|txt|lock|snap)$/i.test(files[i].path) && gone(i).some((l) => l[0] === '-' && !l.startsWith('---') && re.test(l) && /\{%-?\s*(include|render)\b|\b(import|require)\b|\bsrc\s*=|\bhref\s*=|@(use|import|forward)\b/.test(l))); if (pulls.length && new Set(pulls.map((i) => files[i].path)).size === 1) for (const i of pulls) union(i, j, `drops ${stems[j]}`); }
  }
  const usedBy = new Array(n).fill(0), uses = new Array(n).fill(0);
  // Users are counted by file, so two chunks of app.js using glance.js count once.
  const seenUse = new Set();
  for (const [i, j] of links) { uses[i]++; const k = files[i].path + '\0' + j; if (!seenUse.has(k)) { seenUse.add(k); usedBy[j]++; } }
  const hub = uses.map((u) => u >= 3);
  // A new file using another new file is one feature (fx.js playing sfx.js), unless the second is shared wider.
  // A chunk is small enough to follow what it wires in, even when a few files share it (the import, the
  // call and the style for one new part).
  const busyImporter = (i) => files[i].add + files[i].del > 10;
  // A new script that only a removal brings in (the one <script> line added where a reader's
  // markup and tags were taken out) and that one other file's comment points at by name belongs
  // with that file's chunk, not with the removal.
  const homeByComment = new Map();
  {
    const mostlyGone = (i) => !!files[i].unitOf && files[i].del >= 6 && files[i].del >= 3 * Math.max(1, files[i].add);
    for (const [j, is] of namedInComment) {
      const importers = links.filter(([, b, r]) => b === j && r === 'imports new file').map(([a]) => a);
      if (!importers.length || !importers.every(mostlyGone) || new Set(is.map((i) => files[i].path)).size !== 1) continue;
      homeByComment.set(j, is[0]);
      union(is[0], j, `uses ${stems[j]}`);
    }
  }
  for (const [i, j, reason] of links) {
    // A hub should not drag every shared module into one commit, but a uniquely used helper
    // still belongs with the importing change even when that hunk also wires in other features.
    // The line that registers a new file (an import, an include) is part of adding it, however many
    // other places then use what it brings.
    const registers = (reason === 'imports new file' || reason === 'includes new file') && !hub[i];
    // A small new helper three files or more start importing is shared ground (one progress bar for
    // the update sheet and two panels). It goes with the short edits that switch to it; a long
    // chunk that imports it on the way to building something of its own keeps to its own feature.
    if (reason === 'imports new file' && usedBy[j] >= 3 && busyImporter(i) && links.some(([a, b, r]) => b === j && r === reason && !busyImporter(a))) continue;
    // A chunk that is nearly all removal (a reader's markup and script tags taken out) and adds one
    // script tag on its way is not the new file's home when other code says by name that it uses it.
    if (reason === 'imports new file' && homeByComment.has(j)) continue;
    if (usedBy[j] === 1 || registers || (!hub[i] && ((isNew[i] && usedBy[j] <= 2) || (files[i].unitOf && usedBy[j] <= 3)))) union(i, j, reason);
  }
  // Uses of a hub chunk's names don't join anything, but they still say what a group is about.
  const nameHints = [];
  defineUseLinks(files, kinds, coll, isNew, union, (a, b, x) => nameHints.push({ a, b, reason: `uses ${x}` }));
  const adopted = new Map();
  // A helper taken up in small edits: a file starts importing a name another changed file now
  // exports (import { MS, leave } from './motion.js'), and a line here and there swaps to it
  // (duration: 520 -> MS.smooth, menu.remove() -> leave(menu)). Those edits are the helper's own
  // roll-out. This is for names too short or plain to count as a tie anywhere else; a telling name
  // (loadRunning) is weighed by the rules above. A long chunk that builds something new with the
  // helper is its own work and is left to the other rules.
  {
    const SMALL = 10, JS = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
    const at = new Map(); files.forEach((f, i) => (at.get(f.path) || at.set(f.path, []).get(f.path)).push(i));
    const changedOf = (i) => (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
    const IMPORT = /^\s*import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/;
    const esc = (x) => x.replace(/[$]/g, '\\$');
    for (let i = 0; i < n; i++) {
      if (!JS.test(files[i].path) || files[i].status !== 'M' || files[i].binary) continue;
      const ls = changedOf(i), had = new Map();
      for (const l of ls) { const m = l[0] === '-' && l.slice(1).match(IMPORT); if (m) for (const part of m[1].split(',')) (had.get(m[2]) || had.set(m[2], new Set()).get(m[2])).add(part.trim().split(/\s+as\s+/)[0]); }
      for (const l of ls) {
        const m = l[0] === '+' && l.slice(1).match(IMPORT);
        if (!m) continue;
        const q = pushResolve(files[i].path, m[2], (c) => at.has(c));
        if (!q || q === files[i].path || files[at.get(q)[0]].status !== 'M') continue;
        for (const part of m[1].split(',')) {
          const [name, local = name] = part.trim().split(/\s+as\s+/);
          if (!/^[A-Za-z_$][\w$]*$/.test(name) || had.get(m[2])?.has(name) || specificName(name)) continue;
          const def = new RegExp('^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+' + esc(name) + '(?![\\w$])');
          const ds = at.get(q).filter((d) => { const c = changedOf(d); return c.some((x) => x[0] === '+' && def.test(x.slice(1))) && !c.some((x) => x[0] === '-' && def.test(x.slice(1))); });
          if (ds.length !== 1) continue;
          const use = new RegExp('(^|[^.\\w$])' + esc(local) + '(?![\\w$])', 'g');
          const count = (c, sign) => c.filter((x) => x[0] === sign && !IMPORT.test(x.slice(1))).reduce((t, x) => t + (x.slice(1).match(use) || []).length, 0);
          const takers = at.get(files[i].path).filter((u) => { const c = changedOf(u); return files[u].add + files[u].del <= SMALL && count(c, '+') > count(c, '-'); });
          if (!takers.length) continue;
          const rec = adopted.get(ds[0]) || adopted.set(ds[0], { names: new Set(), takers: new Set() }).get(ds[0]);
          rec.names.add(name); for (const u of takers) rec.takers.add(u);
          if (files[i].add + files[i].del <= SMALL) union(i, ds[0], `uses ${name}`);
          for (const u of takers) union(u, ds[0], `uses ${name}`);
        }
      }
    }
  }
  // An import that grows to match: a file already there starts importing names that one other changed
  // file only now defines (receipt-image.js taking COLS and barcode from receipt.js, both new there).
  // The import and the definitions are one change, however plain the names. Only when everything new
  // on that chunk's import lines comes from that one file: a list of imports growing for several
  // modules at once (the top of app.js) wires many features and is left to the rules for hubs.
  {
    const JS = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
    const at = new Map(); files.forEach((f, i) => (at.get(f.path) || at.set(f.path, []).get(f.path)).push(i));
    const changedOf = (i) => (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
    const IMPORT = /^\s*import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/;
    const esc = (x) => x.replace(/[$]/g, '\\$');
    for (let i = 0; i < n; i++) {
      if (!JS.test(files[i].path) || files[i].status !== 'M' || files[i].binary) continue;
      const ls = changedOf(i), had = new Map(), gains = new Map();
      for (const l of ls) { const m = l[0] === '-' && l.slice(1).match(IMPORT); if (m) for (const part of m[1].split(',')) (had.get(m[2]) || had.set(m[2], new Set()).get(m[2])).add(part.trim().split(/\s+as\s+/)[0]); }
      let other = false;
      for (const l of ls) {
        const m = l[0] === '+' && l.slice(1).match(IMPORT);
        if (!m) { if (l[0] === '+' && /^\s*import\b/.test(l.slice(1)) && !ls.some((x) => x[0] === '-' && x.slice(1).trim() === l.slice(1).trim())) other = true; continue; }
        const q = pushResolve(files[i].path, m[2], (c) => at.has(c));
        const fresh = m[1].split(',').map((part) => part.trim().split(/\s+as\s+/)[0]).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && !had.get(m[2])?.has(name));
        if (!fresh.length) continue;
        if (!q || q === files[i].path) { other = true; continue; }
        gains.set(q, [...(gains.get(q) || []), ...fresh]);
      }
      if (other || gains.size !== 1) continue;
      const [[q, names]] = [...gains];
      if (files[at.get(q)[0]].status !== 'M') continue;
      for (const name of names) {
        const def = new RegExp('^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+' + esc(name) + '(?![\\w$])');
        const ds = at.get(q).filter((d) => { const c = changedOf(d); return c.some((x) => x[0] === '+' && def.test(x.slice(1))) && !c.some((x) => x[0] === '-' && def.test(x.slice(1))); });
        if (ds.length === 1) union(i, ds[0], `uses ${name}`);
      }
    }
  }
  // A change its author named: comments in several files open with the same new label
  // ("// Hand over: the moment the commit exists…", "/* hand over: the thin mark…", "// Commit (hand
  // over): the card slides…"). A label is two or three plain words before a colon, or in brackets
  // just before one, that no comment already in the code carries. The chunks that carry it are one change.
  {
    const LABEL = /^(?:[-=*\s]*)(?:[A-Za-z][\w' -]{0,40}?\(([a-z][a-z]+(?: [a-z]+){1,2})\)|([A-Za-z][a-z]+(?: [a-z]+){1,2})):\s+\S/;
    const PLAIN = /^(for example|for instance|in short|in other words|note that|to do|so that|that is|as before|same here|not yet|see also|as above|the same|the rest|one more|and then|or else|by default|on desktop|on mobile|on phones|in dark|in light|dark mode|light mode|dark theme|light theme|reduced motion)\b/;
    const labelsOf = (l) => { const c = l.match(/(?:\/\/+|\/\*+|<!--)\s*(.*)$/); if (!c) return []; const m = c[1].match(LABEL); const x = (m?.[1] || m?.[2] || '').toLowerCase(); return x && !PLAIN.test(x) ? [x] : []; };
    const oldLabels = new Set(), where = new Map();
    for (const f of files) if (!f.binary) for (const l of (f.diff || '').split('\n')) if ((l[0] === ' ' || l[0] === '-') && !l.startsWith('---')) for (const x of labelsOf(l)) oldLabels.add(x);
    for (let i = 0; i < n; i++) {
      // (not a long block that only gives the label one of its sections)
      if (files[i].binary || isAsset(kinds[i]) || coll[i] || prose(files[i].path) || files[i].add + files[i].del > 120) continue;
      for (const l of (files[i].diff || '').split('\n')) if (l[0] === '+' && !l.startsWith('+++')) for (const x of labelsOf(l)) if (!oldLabels.has(x)) (where.get(x) || where.set(x, new Set()).get(x)).add(i);
    }
    for (const [x, set] of where) {
      const is = [...set];
      if (is.length < 2 || is.length > 6 || new Set(is.map((i) => files[i].path)).size < 2) continue;
      for (const i of is.slice(1)) union(is[0], i, `both add ${x}`);
    }
  }
  // A field handed across: one script starts putting a new key on what it sends (`soft: true` on a
  // risk) and one other script starts reading it (`x.soft`). No import carries a field, and the name
  // can be as plain as they come, so it only counts when no line already in the code spells it as a
  // key or a property, just these two files bring it in, and the edits on both sides are short.
  {
    const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i, SMALL = 40;
    const EVERYDAY = /^(name|type|kind|title|label|text|value|data|items?|list|count|size|path|file|files|url|key|keys|index|state|status|error|message|result|results|options|config|props|children|style|class|date|time|user|done|open|show|hide|more|next|prev|from|into|then|true|false|null|this|that|with|each|body|head|html|json|code|line|lines|args|self|node|page|view|mode|done|test|main|init|start|stop|width|height|left|right|top|bottom|length|default|return|function|const|async|await)$/;
    const code = (l) => l.slice(1).replace(/\/\*.*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/, '$1').replace(/^\s*\*.*$/, '');
    const KEY = /(?:^|[{,(]\s*)([a-z][A-Za-z0-9]{3,})\s*:(?!:)/g, PROP = /\??\.([a-z][A-Za-z0-9]{3,})(?![\w$]|\s*\()/g;
    const old = new Set(), keyAt = new Map(), readAt = new Map();
    for (let i = 0; i < n; i++) {
      if (!SCRIPT.test(files[i].path) || files[i].binary) continue;
      for (const l of (files[i].diff || '').split('\n')) {
        if (!l || l.startsWith('+++') || l.startsWith('---') || l.startsWith('@@')) continue;
        const c = code(l);
        if (l[0] !== '+') { for (const m of c.matchAll(KEY)) old.add(m[1]); for (const m of c.matchAll(PROP)) old.add(m[1]); continue; }
        if (files[i].status !== 'M') continue;
        for (const m of c.matchAll(KEY)) (keyAt.get(m[1]) || keyAt.set(m[1], new Set()).get(m[1])).add(i);
        for (const m of c.matchAll(PROP)) (readAt.get(m[1]) || readAt.set(m[1], new Set()).get(m[1])).add(i);
      }
    }
    for (const [x, ks] of keyAt) {
      const rs = readAt.get(x);
      if (!rs || old.has(x) || EVERYDAY.test(x) || STOPWORDS.has(x) || BUILTIN.test(x) || DOM_API.test(x)) continue;
      const all = [...new Set([...ks, ...rs])], paths = new Set(all.map((i) => files[i].path));
      const keyPaths = new Set([...ks].map((i) => files[i].path));
      if (paths.size !== 2 || keyPaths.size !== 1 || all.length > 4 || all.some((i) => files[i].add + files[i].del > SMALL)) continue;
      const readers = [...rs].filter((i) => !keyPaths.has(files[i].path));
      if (!readers.length) continue;
      for (const i of all.slice(1)) union(all[0], i, `uses ${x}`, 0.9);
    }
  }
  // A hub whose names mostly (60%+) go to one feature is that feature's own big chunk (the cart's 370
  // lines of styles: 50 of its names used by the cart's view, a few by the cards). Joining it to
  // that one feature fuses nothing else. Run again once the softer evidence below has gathered a
  // hub's scattered users (an import line, a menu item, a settings button) into one group.
  const hubsJoined = new Set();
  const joinHubs = () => {
    const hubVotes = new Map();
    for (const h of nameHints) { const m = hubVotes.get(h.b) || hubVotes.set(h.b, new Map()).get(h.b), r = find(h.a); m.set(r, [...(m.get(r) || []), h.reason]); }
    for (const [d, m] of hubVotes) {
      const total = [...m.values()].reduce((s, v) => s + v.length, 0), [r, rs] = [...m].sort((x, y) => y[1].length - x[1].length)[0];
      if (rs.length >= 3 && rs.length >= 0.6 * total && find(d) !== r) {
        union(r, d, rs[0]); hubsJoined.add(d);
      }
    }
  };
  // A route is a contract between two files: the server answers '/api/x/branch' and the page calls
  // it. A file that adds the call and the chunk that adds (or edits) the answer are one feature.
  // The answering side is the line that tests or registers the path (=== '/api/…', .get('/api/…'));
  // a changed line belongs to the route named by the nearest such line above it in its chunk.
  // The caller has to be a whole file (a new page, a file changed in one place): one chunk of a
  // long file that happens to call a route is too small a hold on everything that route's chunk does.
  {
    const ROUTE = /['"`](\/[a-z][\w-]*(?:\/[\w:.-]+)+)(?=['"`?/$])/gi;
    const SERVES = /(===?|!==?)\s*['"`]\/|['"`]\s*(===?|!==?)|\bcase\s+['"`]\/|\.(get|post|put|patch|delete|all|use|route|on|handle|HandleFunc)\(\s*['"`]\/|@\w+(\.\w+)*\(\s*['"`]\/|\bpath\(\s*['"`]\//;
    const codeUnit = (i) => !isAsset(kinds[i]) && !coll[i] && !prose(files[i].path) && !files[i].binary && files[i].status !== 'D' && !/\.(s?css|less|sass|html?|svg|liquid)$/i.test(files[i].path);
    const serves = new Map(), calls = new Map();
    const note = (m, r, i, v) => { const at = m.get(r) || m.set(r, new Map()).get(r); at.set(i, Math.max(at.get(i) || 0, v)); };
    for (let i = 0; i < n; i++) {
      if (!codeUnit(i)) continue;
      let open = [];
      for (const l of (files[i].diff || '').split('\n')) {
        if (/^(\+\+\+|---|@@)/.test(l)) { if (l.startsWith('@@')) open = []; continue; }
        const body = l.slice(1), rs = [...body.matchAll(ROUTE)].map((m) => m[1]).filter((r) => !/\.[a-z0-9]{1,5}$/i.test(r) && !/^\/(usr|opt|bin|etc|var|tmp|home|Users|dev|proc|lib|mnt|private)\//.test(r));
        const serving = rs.length && SERVES.test(body);
        if (serving) { open = rs; if (l[0] === '+') for (const r of rs) note(serves, r, i, 2); continue; }
        if (l[0] === '+' || l[0] === '-') for (const r of open) note(serves, r, i, 1);
        if (l[0] === '+') for (const r of rs) note(calls, r, i, 1);
      }
    }
    // One chunk that brings in a whole table of routes (a new server file's worth) is a hub: every
    // page calls it, and joining them all through it would make one commit of the lot.
    const freshIn = new Map();
    // (The name of a new file, spelled in the import lines of the two files that load it, is that
    // file's name. When one of the two is itself a new module, it builds on the first: the rules for
    // imports weigh that, and the shared spelling adds nothing.)
    const newStems = new Set(files.filter((f) => f.status === 'A').map((f) => path.basename(f.path).replace(/\.[^.]+$/, '')));
    for (const [, to] of serves) for (const [j, v] of to) if (v === 2) freshIn.set(j, (freshIn.get(j) || 0) + 1);
    for (const [r, from] of calls) {
      const to = serves.get(r);
      if (!to) continue;
      for (const j of [...to.keys()]) if (freshIn.get(j) > 2) to.delete(j);
      const callers = [...from.keys()].filter((i) => !to.has(i) && !files[i].unitOf), paths = new Set(callers.map((i) => files[i].path));
      if (!callers.length || paths.size > 2) continue;
      // An answer that is new settles it; an edited answer counts only for a caller that is itself new.
      const fresh = [...to].filter(([, v]) => v === 2).map(([j]) => j), edited = [...to].filter(([, v]) => v === 1).map(([j]) => j);
      for (const i of callers) for (const j of fresh.length ? fresh : isNew[i] && edited.length === 1 ? edited : []) if (files[i].path !== files[j].path) union(i, j, `uses ${r}`);
    }
    // The same contract one level down: a new page sends a field with its call (api('/api/repos/manage',
    // { action: 'init', add: true })) and one handler chunk starts reading it (body.add). A field the
    // handler read before, or one that several new pages send, settles nothing.
    const sent = new Map(), taken = new Map();
    for (let i = 0; i < n; i++) {
      if (!codeUnit(i)) continue;
      const lines = (files[i].diff || '').split('\n');
      if (isNew[i] && !files[i].unitOf) {
        for (const l of lines) if (l[0] === '+' && !l.startsWith('+++')) for (const call of l.slice(1).matchAll(/['"`]\/[a-z][\w-]*(?:\/[\w:.-]+)+[^'"`]*['"`]\s*,\s*\{([^{}]*)\}/gi)) for (const k of call[1].matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?=[:,]|$)/g)) (sent.get(k[1]) || sent.set(k[1], new Set()).get(k[1])).add(i);
      } else if (files[i].status === 'M') {
        const had = new Set(lines.filter((l) => l[0] === ' ' || (l[0] === '-' && !l.startsWith('---'))).flatMap((l) => [...l.matchAll(/\bbody\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])));
        for (const l of lines) if (l[0] === '+' && !l.startsWith('+++')) for (const m of l.slice(1).matchAll(/\bbody\.([A-Za-z_$][\w$]*)\b(?!\s*\()/g)) if (!had.has(m[1])) (taken.get(m[1]) || taken.set(m[1], new Set()).get(m[1])).add(i);
      }
    }
    for (const [k, from] of sent) {
      const to = taken.get(k);
      if (!to || from.size !== 1 || to.size !== 1 || /^(id|name|type|path|action|act|data|value|text|body|repo|key|kind)$/.test(k)) continue;
      const [i] = from, [j] = to;
      if (files[i].path !== files[j].path) union(i, j, `uses ${k}`);
    }
  }
  // A long address or path in quotes that leaves one file and turns up in one other (the icon
  // font's stylesheet link taken out of the head and put in the footer) was moved there.
  {
    const strs = (i, sign) => { const out = new Set(); for (const l of (files[i].diff || '').split('\n')) if (l[0] === sign && !/^(\+\+\+|---)/.test(l)) for (const m of l.matchAll(/["']([^"'\s<>{}]{24,})["']/g)) if (/[/]/.test(m[1]) && /[a-z]{4}/i.test(m[1])) out.add(m[1]); return out; };
    const code = (i) => !isAsset(kinds[i]) && !coll[i] && !prose(files[i].path);
    const out = new Map(), into = new Map();
    for (let i = 0; i < n; i++) { if (!code(i)) continue; const gone = strs(i, '-'), came = strs(i, '+'); for (const x of gone) if (!came.has(x)) (out.get(x) || out.set(x, []).get(x)).push(i); for (const x of came) if (!gone.has(x)) (into.get(x) || into.set(x, []).get(x)).push(i); }
    for (const [x, from] of out) {
      const to = into.get(x) || [];
      if (from.length !== 1 || to.length !== 1 || files[from[0]].path === files[to[0]].path) continue;
      if (files.some((f, k) => k !== from[0] && k !== to[0] && (f.diff || '').includes(x))) continue;
      union(from[0], to[0], 'moved line', 0.88);
    }
  }
  // A helper taken up across the code: four files or more each start importing and calling the same
  // name (isDevEnv() in place of a build flag), in small edits. That sweep is one change, however
  // the line it replaces was spelled in each place.
  {
    const perFile = new Map();
    for (let i = 0; i < n; i++) {
      const f = files[i];
      if (f.status !== 'M' || isAsset(kinds[i]) || coll[i] || prose(f.path) || !/\.(m?[jt]sx?|cjs|py|rb|go|rs|php|java|kt|swift|vue|svelte)$/i.test(f.path)) continue;
      const e = perFile.get(f.path) || perFile.set(f.path, { plus: new Map(), old: new Set() }).get(f.path);
      for (const l of (f.diff || '').split('\n')) {
        if (/^(@@|\+\+\+|---)/.test(l)) continue;
        for (const m of l.slice(1).matchAll(/[A-Za-z_$][\w$]*/g)) {
          if (l[0] !== '+') { e.old.add(m[0]); continue; }
          const at = e.plus.get(m[0]) || e.plus.set(m[0], { c: 0, units: new Set() }).get(m[0]); at.c++; at.units.add(i);
        }
      }
    }
    const takers = new Map();
    for (const [p_, e] of perFile) for (const [x, at] of e.plus) if (at.c >= 2 && !e.old.has(x) && /[a-z0-9][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/.test(x) && specificName(x)) (takers.get(x) || takers.set(x, []).get(x)).push(at.units);
    for (const [x, sets] of takers) {
      if (sets.length < 4) continue;
      const small = sets.flatMap((u) => [...u]).filter((i) => files[i].add + files[i].del <= 8);
      if (new Set(small.map((i) => files[i].path)).size < 4) continue;
      for (const i of small.slice(1)) union(small[0], i, `uses ${x}`, 0.9);
    }
  }
  joinHubs();
  const editSigs = new Map();
  // Chunks of a sweep: one small edit repeated across the code. A sweep passes through files that
  // other work is going on in; it is never the "rest of the file" that a stray chunk falls back to.
  const passing = new Set(), argSweeps = [];
  let mainEditOf = () => '';
  // The same edit made in many places (every 1px divider turned into a hairline, 600 weights to 500)
  // is one change, even with no new name to tie it together. Each chunk still on its own is read as
  // line pairs; what a pair takes out and puts in is its edit, and chunks whose main edit is the same
  // go together.
  {
    const editTokens = (t) => t.match(/--[\w-]+|[\w.#%-]+|[^\s\w]/g) || [];
    // A note written beside the edit (// one size across the site) is not part of the edit.
    const note = (t) => /^\s*(\/\/|\/\*|\*|#\s|<!--)/.test(t);
    // Nor is one written after it on the same line (border: .5px solid;  // always a hairline).
    const bare = (t) => t.replace(/\s+\/\/\s.*$/, '').replace(/\s*\/\*.*?\*\/\s*$/, '');
    const mainEdit = (f) => {
      const minus = [], plus = [], seen = new Map();
      for (const l of (f.diff || '').split('\n')) { if (note(l.slice(1))) continue; if (l[0] === '-' && !l.startsWith('---')) minus.push(bare(l.slice(1))); else if (l[0] === '+' && !l.startsWith('+++')) plus.push(bare(l.slice(1))); }
      // The very same lines taken out in several places (a border declared on three components, now
      // one shared class) is one edit too.
      if (minus.length && !plus.length && minus.length <= 6) { const ls = minus.map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean); return ls.some((l) => l.length >= 12 && /[a-z]{3}/i.test(l)) ? '-' + ls.join('\n') + ' | ' : ''; }
      if (!minus.length || minus.length !== plus.length || minus.length > 6) return '';
      for (let k = 0; k < minus.length; k++) {
        const a = editTokens(minus[k]), b = editTokens(plus[k]), ca = new Map(), cb = new Map();
        for (const t of a) ca.set(t, (ca.get(t) || 0) + 1);
        for (const t of b) cb.set(t, (cb.get(t) || 0) + 1);
        const out = [...ca].filter(([t, c]) => c > (cb.get(t) || 0)).map(([t]) => '-' + t);
        const inn = [...cb].filter(([t, c]) => c > (ca.get(t) || 0)).map(([t]) => '+' + t);
        if (!out.length && !inn.length || out.length + inn.length > 8) continue;
        const sig = out.join(' ') + ' | ' + inn.join(' ');
        seen.set(sig, (seen.get(sig) || 0) + 1);
      }
      return [...seen].sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    };
    mainEditOf = mainEdit;
    const lone = (i) => members(find(i)).length === 1;
    const bySig = editSigs;
    for (let i = 0; i < n; i++) {
      if (!files[i].unitOf && files[i].status !== 'M' || !lone(i)) continue;
      const sig = mainEdit(files[i]);
      if (sig) { if (!bySig.has(sig)) bySig.set(sig, []); bySig.get(sig).push(i); }
    }
    for (const [sig, is] of bySig) if (is.length >= 2) for (const j of is.slice(1)) union(is[0], j, 'same edit');
    for (const is of bySig.values()) if (is.length >= 3 && is.every((i) => files[i].unitOf) && new Set(is.map((i) => files[i].path)).size >= 3) for (const i of is) passing.add(i);
    // One property taken out everywhere (backdrop-filter gone from seven rules, whatever each was set
    // to, with or without its -webkit- twin): chunks of a stylesheet that only delete declarations of
    // the same property, three or more of them, are one sweep.
    {
      const DECL = /^\s*(?:-(?:webkit|moz|ms|o)-)?([a-z][a-z-]+)\s*:\s*[^;{}]+;?\s*$/;
      const gone = new Map();
      for (let i = 0; i < n; i++) {
        if (!files[i].unitOf || files[i].add || !files[i].del || files[i].del > 4 || !/\.(s?css|less|sass|styl)$/i.test(files[i].path)) continue;
        const ls = (files[i].diff || '').split('\n').filter((l) => l[0] === '-' && !l.startsWith('---') && l.slice(1).trim());
        const props = ls.map((l) => l.slice(1).match(DECL)?.[1]);
        if (!props.length || props.some((x) => !x) || new Set(props).size !== 1) continue;
        (gone.get(props[0]) || gone.set(props[0], []).get(props[0])).push(i);
      }
      for (const is of gone.values()) if (is.length >= 3) for (const j of is.slice(1)) union(is[0], j, 'same edit');
    }
    // The very same lines put in or taken out of several files (one option added to each
    // package's tsconfig) are one edit as well, whatever shape it has.
    {
      const exact = new Map();
      for (let i = 0; i < n; i++) {
        if (!files[i].unitOf && files[i].status !== 'M' || !lone(i) || isAsset(kinds[i]) || coll[i]) continue;
        const ls = (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l) && l.slice(1).trim()).map((l) => l[0] + l.slice(1).trim());
        const text = ls.join('\n');
        if (!ls.length || ls.length > 12 || text.length < 24 || !/[a-z]{4}/i.test(text) || mainEdit(files[i])) continue;
        (exact.get(text) || exact.set(text, []).get(text)).push(i);
      }
      for (const is of exact.values()) if (new Set(is.map((i) => files[i].path)).size >= 2) for (const j of is.slice(1)) union(is[0], j, 'same edit');
    }
    // A new rule that sets the value the edit moves everything to (border: 1px -> .5px in three
    // places, and a new `.icon { border-width: .5px; }` in one of those files) is the same pass.
    for (const [sig, is] of bySig) {
      const m = is.length >= 2 && sig.match(/^-(\S+) \| \+(\S+)$/);
      if (!m || !/\d/.test(m[2])) continue;
      const fam = new Set();
      for (const i of is) for (const l of (files[i].diff || '').split('\n')) if (l[0] === '+' && editTokens(l).includes(m[2])) { const p = l.match(/^\+\s*(?:[^{]*\{\s*)?(--[\w-]+|[a-z]+)[a-z-]*\s*:/); if (p) fam.add(p[1]); }
      if (!fam.size) continue;
      for (let j = 0; j < n; j++) {
        const f = files[j];
        if (!f.unitOf || f.del || f.add > 4 || !lone(j) || !is.some((i) => files[i].path === f.path)) continue;
        const decl = (f.diff || '').split('\n').filter((l) => l[0] === '+' && !note(l.slice(1)) && l.slice(1).trim()).map((l) => bare(l.slice(1)));
        if (decl.length && decl.length <= 2 && decl.every((l) => { const d = l.match(/(?:^|[{;]\s*)\s*(--[\w-]+|[a-z]+)[a-z-]*\s*:\s*([^;{}]+);?\s*}?\s*$/); return d && fam.has(d[1]) && editTokens(d[2]).includes(m[2]); })) union(is[0], j, 'same edit');
      }
    }
  }

  const sweep = new Set(), recoloured = new Set();
  // The same thing done to a call in many places, whatever each call says: toast(msg) becoming
  // toast(msg, { type: 'error' }) in a dozen spots across the scripts, here with one message and
  // there with another. With every string read as just "a string", what each line pair takes out
  // and puts in is the same handful of tokens. Chunks that do nothing else (every pair of theirs
  // makes that one edit), four or more of them over two files or more, are one sweep. It passes
  // through every feature's files, so being in a file with a feature is no reason to join it.
  {
    const STR = /`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
    const toks = (t) => t.replace(STR, ' \u00a7 ').match(/[A-Za-z_$][\w$]*|\u00a7|[^\s\w]/g) || [];
    const shape = (f) => {
      if (f.binary || !/\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|php|java|kt|swift)$/i.test(f.path)) return '';
      const minus = [], plus = [];
      for (const l of (f.diff || '').split('\n')) { if (l[0] === '-' && !l.startsWith('---')) minus.push(l.slice(1)); else if (l[0] === '+' && !l.startsWith('+++')) plus.push(l.slice(1)); }
      if (!minus.length || minus.length !== plus.length || minus.length > 4) return '';
      let sig = '';
      for (let k = 0; k < minus.length; k++) {
        const ca = new Map(), cb = new Map();
        for (const t of toks(minus[k])) ca.set(t, (ca.get(t) || 0) + 1);
        for (const t of toks(plus[k])) cb.set(t, (cb.get(t) || 0) + 1);
        const out = [...ca].filter(([t, c]) => c > (cb.get(t) || 0)).map(([t]) => '-' + t).sort();
        const inn = [...cb].filter(([t, c]) => c > (ca.get(t) || 0)).map(([t]) => '+' + t).sort();
        const one = out.join(' ') + ' | ' + inn.join(' ');
        if (one === ' | ') continue; // only the wording inside a string changed
        if (out.length + inn.length > 10 || (sig && sig !== one)) return '';
        sig = one;
      }
      // It has to bring a word of its own (the new option's name) and take nothing away. A call that
      // was not there before (every bare `err` wrapped in fmt.Errorf) is a different kind of sweep,
      // read further down.
      return /\+[A-Za-z_$][\w$]{2,}/.test(sig) && sig.startsWith(' | ') && !sig.includes('+(') ? sig : '';
    };
    const byShape = new Map(), shapeOf = files.map((f) => (f.unitOf ? shape(f) : ''));
    // (Chunks the rule above already paired, two calls changed letter for letter alike, still count.)
    for (let i = 0; i < n; i++) {
      const sg = shapeOf[i];
      if (sg && members(find(i)).every((k) => shapeOf[k] === sg)) (byShape.get(sg) || byShape.set(sg, []).get(sg)).push(i);
    }
    for (const [sg, is] of byShape) {
      if (is.length < 4 || new Set(is.map((i) => files[i].path)).size < 2) continue;
      for (const i of is.slice(1)) union(is[0], i, 'same edit');
      for (const i of is) { sweep.add(i); passing.add(i); }
      // What it is called by: the call most of the edited lines make, and the word they all gain.
      const calls = new Map(); let lines = 0;
      for (const i of is) for (const l of (files[i].diff || '').split('\n')) { if (l[0] !== '+' || l.startsWith('+++')) continue; lines++; for (const c of new Set([...l.replace(STR, ' ').matchAll(/(?<![\w$.])([A-Za-z_$][\w$]{2,})\(/g)].map((m) => m[1]))) calls.set(c, (calls.get(c) || 0) + 1); }
      const callee = [...calls].filter(([c]) => !/^(if|for|while|switch|catch|return|function|typeof|await|new)$/.test(c)).sort((a, b) => b[1] - a[1])[0];
      const word = sg.match(/\+([A-Za-z_$][\w$]{2,})/)?.[1];
      argSweeps.push({ is, callee: callee && callee[1] >= lines * 0.8 ? callee[0] : '', word });
    }
  }
  // A new palette: chunks that change nothing but colour values (#151514 -> #1c1917, the tint inside
  // an rgb()) are one recolouring, wherever they sit: the tokens at the top of the stylesheet, a
  // hard-coded border further down, the same hexes in the script that draws an image.
  {
    const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^()]*\)/g;
    const recolours = (i) => {
      const f = files[i];
      if (f.status !== 'M' || f.binary || (!f.unitOf && f.hunks?.length > 1)) return false;
      const ls = (f.diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const out = ls.filter((l) => l[0] === '-').map((l) => l.slice(1).trim()), into = ls.filter((l) => l[0] === '+').map((l) => l.slice(1).trim());
      if (!out.length || out.length !== into.length || out.length > 60) return false;
      const mask = (l) => l.replace(COLOUR, '\u0001');
      const a = out.map(mask), b = into.map(mask);
      if (![...a, ...b].every((l) => l.includes('\u0001'))) return false;
      // One rule in four may be redrawn along the way (a gradient with new stops in the new colours).
      const left = [...b]; let same = 0;
      for (const l of a) { const k = left.indexOf(l); if (k >= 0) { left.splice(k, 1); same++; } }
      return same === a.length || (a.length >= 4 && same >= 0.75 * a.length);
    };
    const is = files.map((_, i) => i).filter(recolours);
    if (is.length >= 3) { for (const i of is.slice(1)) union(is[0], i, 'same edit'); for (const i of is) recoloured.add(i); }
    // A sweep that wide passes through every feature's rules. The names it shares with them (the
    // selector it recoloured, a token it kept) say where it went, not what else belongs in it.
    if (is.length >= 8) for (const i of is) sweep.add(i);
  }
  // A motion pass: stylesheet chunks that change nothing but how things move (a transition retimed
  // or taken out, an animation dropped, a keyframe redrawn, a delay removed from each of six rules)
  // are one round of work on the motion, wherever in the sheet they sit. What a chunk changes is read
  // declaration by declaration, so a one-line rule that only loses its animation-delay counts, and a
  // rule that also loses its shadow does not. Six such chunks make a pass; in a wide pass (eight or
  // more) the chunks that only touch a transform or a filter, or only fence a hover effect behind
  // @media (hover), are part of it too.
  const motionPass = new Set();
  {
    const CORE = /^(?:transition|animation)(?:-[a-z-]+)?$|^will-change$/, SOFT = /^(?:transform(?:-origin)?|translate|scale|rotate|filter|backdrop-filter)$/;
    const kindOf = (i) => {
      const f = files[i];
      if (f.status !== 'M' || f.binary || !/\.(s?css|less|sass)$/i.test(f.path) || (!f.unitOf && f.hunks?.length > 1) || sweep.has(i) || recoloured.has(i)) return null;
      const gone = [], came = [];
      // `last` is the property a line with no "prop:" of its own continues (the second line of a
      // long transition list), kept apart for the old and the new side of the chunk.
      let frames = null, depth = 0, core = false, soft = false, inComment = false;
      const last = { '-': '', '+': '' };
      for (const raw of (f.diff || '').split('\n')) {
        if (/^(@@|\+\+\+|---)/.test(raw)) continue;
        const sign = raw[0] === '+' || raw[0] === '-' ? raw[0] : ' ';
        let l = raw.slice(1);
        if (inComment) { const end = l.indexOf('*/'); if (end < 0) continue; l = l.slice(end + 2); inComment = false; }
        l = l.replace(/\/\*.*?\*\//g, ' ');
        if (l.includes('/*')) { l = l.slice(0, l.indexOf('/*')); inComment = true; }
        l = l.trim();
        if (!l) continue;
        const opens = (l.match(/\{/g) || []).length, closes = (l.match(/\}/g) || []).length;
        const inFrames = frames !== null || /@keyframes\b/.test(l);
        if (/@keyframes\b/.test(l) && opens > closes) frames = depth;
        depth += opens - closes;
        if (frames !== null && depth <= frames) frames = null;
        const sides = sign === ' ' ? ['-', '+'] : [sign];
        if (inFrames) { if (sign !== ' ') core = true; continue; }
        if (/^@media\b[^{]*\((?:hover|pointer|prefers-reduced-motion)\b/.test(l)) { if (sign !== ' ') soft = true; continue; }
        if (/^@/.test(l) && sign !== ' ') return null;
        const selector = /\{$/.test(l) || /^\}$/.test(l) || (/,$/.test(l) && !last[sides[0]] && !/^(--[\w-]+|[a-z-]+)\s*:\s/i.test(l));
        if (/[{}]/.test(l)) for (const sd of sides) last[sd] = '';
        if (selector) continue;
        const body = l.includes('{') ? l.slice(l.indexOf('{') + 1).replace(/\}.*$/, '') : l.replace(/\}.*$/, '');
        for (const part of body.split(';')) {
          const d = part.trim(); if (!d) continue;
          const m = d.match(/^(--[\w-]+|[a-z-]+)\s*:\s*(.*)$/i);
          if (m) for (const sd of sides) last[sd] = m[1].toLowerCase();
          else if (!last[sides[0]]) { if (sign === ' ') continue; return null; }
          if (sign !== ' ') (sign === '-' ? gone : came).push(last[sign] + ':' + (m ? m[2] : d).replace(/\s+/g, ' '));
        }
        if (/;\s*\}?\s*$/.test(l)) for (const sd of sides) last[sd] = '';
      }
      const left = [...came], out = [];
      for (const d of gone) { const k = left.indexOf(d); if (k >= 0) left.splice(k, 1); else out.push(d); }
      // A token that holds nothing but a time or a curve (--motion-panel-exit: 200ms, --ease-drawer:
      // cubic-bezier(…)) is motion too, whatever it is called.
      const TIMING = /^(?:(?:\d*\.?\d+m?s|cubic-bezier\([^)]*\)|linear\([^)]*\)|steps\([^)]*\)|ease(?:-in)?(?:-out)?|linear|step-(?:start|end))\s*)+$/i;
      for (const d of [...out, ...left]) { const prop = d.slice(0, d.indexOf(':')); if (CORE.test(prop) || (prop.startsWith('--') && TIMING.test(d.slice(d.indexOf(':') + 1).trim()))) core = true; else if (SOFT.test(prop)) soft = true; else return null; }
      return core ? 'core' : soft ? 'soft' : null;
    };
    const kind = files.map((_, i) => kindOf(i));
    // Only chunks nothing else has claimed: one already tied to a script or to markup is that feature's.
    const freeOf = (i) => members(find(i)).every((k) => kind[k]);
    const cores = kind.map((k, i) => (k === 'core' && freeOf(i) ? i : -1)).filter((i) => i >= 0);
    if (cores.length >= 6) {
      const is = cores.length >= 8 ? kind.map((k, i) => (k && freeOf(i) ? i : -1)).filter((i) => i >= 0) : cores;
      for (const i of is.slice(1)) union(is[0], i, 'same kind of edit');
      for (const i of is) motionPass.add(i);
      if (is.length >= 8) for (const i of is) sweep.add(i);
      // In a wide pass the scripts follow: a chunk that had its timing written out (duration: 440,
      // a cubic-bezier) and now reads a token the pass's own chunks name (--motion-enter, through
      // getPropertyValue or var()) was moved onto the same tokens. Only a chunk nothing else has claimed.
      if (is.length >= 8) {
        const named = new Set(is.flatMap((i) => (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)).flatMap((l) => l.match(/--[a-z][\w-]+/gi) || [])));
        for (let i = 0; i < n; i++) {
          const f = files[i];
          if (!f.unitOf || f.status !== 'M' || !/\.(m?[jt]sx?|cjs|vue|svelte)$/i.test(f.path) || members(find(i)).length !== 1 || f.add + f.del > 40) continue;
          const ls = (f.diff || '').split('\n').slice(1), was = ls.filter((l) => l[0] === '-').join('\n'), now = ls.filter((l) => l[0] === '+').join('\n');
          if (!/\bduration\s*:\s*\d|cubic-bezier\(/.test(was)) continue;
          const read = [...now.matchAll(/(?:getPropertyValue\(\s*['"`]|var\()(--[a-z][\w-]+)/gi)].map((m) => m[1]).filter((t) => !was.includes(t));
          if (!read.length || !read.some((t) => named.has(t))) continue;
          union(is[0], i, 'same kind of edit'); motionPass.add(i); sweep.add(i);
        }
      }
    }
  }
  // An accessibility pass: chunks that change nothing but what assistive technology reads. A role,
  // an aria- label, an alt text or a tabindex put on, changed or taken off; a heading moved to its
  // real level (<h2> to <h1>, `h2 {` to `h1 {`); a skip link or a visually-hidden helper brought in.
  // Read line against line: with those attributes and the heading's number set aside, each new
  // line matches an old one, and whatever is left over is itself about them. Four such chunks over
  // three files or more are one round of work, wherever they sit.
  const a11yPass = new Set(); let a11yStrict = [];
  {
    const TERM = /(?:^|[^\w-])(?:aria-[a-z]+|role=|tabindex|skip-link|visually-hidden|sr-only)(?![\w-])|\bskip to (?:main )?content\b|\bscreen[- ]readers?\b|\.alt\b|:focus(?:-visible|-within)?(?![\w-])/i;
    const strip = (l) => l.replace(/\s(?:role|aria-[a-z]+|tabindex|alt)=(?:"[^"]*"|'[^']*'|\{[^}]*\})/g, '').replace(/\sclass=(["'])h[1-6]\1/g, '').replace(/<(\/?)h[1-6]\b/g, '<$1h').replace(/^(\s*)h[1-6](\s*[{,]\s*)$/, '$1h$2').replace(/(?<![\w$.#-])[a-z][\w-]*\.(?=\$[A-Za-z_])/g, '').replace(/\s+/g, ' ').trim();
    const idle = (l) => /^[\s{}()\[\];,]*$/.test(l) || /^\s*(?:\/\/|\/\*|\*|<!--|\{%-?\s*comment)/.test(l) || /^\s*<\/[\w-]+>\s*$/.test(l);
    const reads = (i) => {
      const f = files[i];
      if (f.status !== 'M' || f.binary || coll[i] || !/\.(html?|liquid|njk|erb|hbs|vue|svelte|[jt]sx?|md|s?css|sass|less)$/i.test(f.path) || (!f.unitOf && f.hunks?.length > 1) || sweep.has(i)) return false;
      const ls = (f.diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const was = ls.filter((l) => l[0] === '-').map((l) => l.slice(1)), now = ls.filter((l) => l[0] === '+').map((l) => l.slice(1));
      if (!ls.length || ls.length > 30) return false;
      let told = false;
      const left = now.slice(), over = [];
      for (const l of was) { const s = strip(l), k = left.findIndex((x) => strip(x) === s); if (k < 0) { over.push(l); continue; } if (left[k].replace(/\s+/g, ' ').trim() !== l.replace(/\s+/g, ' ').trim()) told = true; left.splice(k, 1); }
      // A new rule or mixin named for it (.skip-link { … }, @mixin visually-hidden) is about it down to its closing brace.
      let inside = 0;
      for (const l of left) {
        if (inside) { inside += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length; continue; }
        if (TERM.test(l)) { told = true; if (/\{\s*$/.test(l)) inside = 1; continue; }
        if (!idle(l)) return false;
      }
      for (const l of over) { if (TERM.test(l)) told = true; else if (!idle(l)) return false; }
      return told;
    };
    // Chunks nothing else has claimed, and small sets already tied to each other (the skip link's
    // markup, its style and its mixin; a heading changed the same way in three places) that are
    // mostly such chunks themselves.
    const strict = files.map((_, i) => reads(i));
    a11yStrict = strict;
    const is = [];
    { const seen = new Set(); for (let i = 0; i < n; i++) { const r = find(i); if (seen.has(r)) continue; seen.add(r); const ms = members(r); if (ms.length <= 8 && ms.filter((k) => strict[k]).length * 2 > ms.length) is.push(...ms); } }
    if (is.filter((i) => strict[i]).length >= 4 && new Set(is.map((i) => files[i].path)).size >= 3) {
      for (const i of is.slice(1)) union(is[0], i, 'same kind of edit');
      for (const i of is) { a11yPass.add(i); if (is.length >= 8) { sweep.add(i); passing.add(i); } }
    }
  }
  // A clean-out of one stylesheet: chunk after chunk that only takes declarations away (an
  // overridden colour here, a rule nothing matches there), with no line put in their place. Eight
  // such chunks or more, at least half of what changed in that sheet, are one tidy-up and not the
  // styles of whatever feature sits nearest. When the tidy-up is most of the sheet (twenty chunks,
  // seven in ten), the few chunks that shrink a rule while rewriting a line of it belong to it too.
  const cssCleanup = new Set();
  {
    const bySheet = new Map();
    for (const i of cleanOutChunks(files)) (bySheet.get(files[i].unitOf) || bySheet.set(files[i].unitOf, []).get(files[i].unitOf)).push(i);
    for (const [p, found] of bySheet) {
      const is = files.map((f, i) => (f.unitOf === p ? i : -1)).filter((i) => i >= 0);
      const free = (i) => members(find(i)).every((k) => k === i || found.includes(k));
      const only = found.filter(free);
      if (only.length < 8 || only.length * 2 < is.length) continue;
      const wide = only.length >= 20 && only.length >= is.length * 0.7;
      const all = wide ? is.filter((i) => only.includes(i) || (free(i) && files[i].add <= files[i].del && files[i].add <= 8)) : only;
      for (const i of all.slice(1)) union(all[0], i, 'stylesheet clean-out', 0.88);
      for (const i of all) { cssCleanup.add(i); sweep.add(i); passing.add(i); }
    }
  }
  // A Sass module move: the partials stop sharing everything through one @import list and each
  // says what it uses (@use "variables" at the top, $bp-md becoming variables.$bp-md, @include
  // tooltip becoming @include mixins.tooltip). Three partials or more gaining @use lines while an
  // @import leaves is that move; every chunk that does nothing else (module lines, and lines that
  // read the same once the namespace is taken off) is part of it, whatever file it sits in.
  const sassMove = new Set();
  {
    const isSass = (f) => /\.(scss|sass)$/i.test(f.path);
    const body = (i, sign) => (files[i].diff || '').split('\n').filter((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1));
    const useLine = (l) => /^\s*@(use|forward)\s/.test(l);
    const gainers = new Set(), losers = new Set();
    for (let i = 0; i < n; i++) if (isSass(files[i]) && files[i].status === 'M') {
      if (body(i, '+').some(useLine)) gainers.add(files[i].path);
      if (body(i, '-').some((l) => /^\s*@import\s/.test(l))) losers.add(files[i].path);
    }
    if (gainers.size >= 3 && losers.size >= 1) {
      const bare = (l) => l.replace(/(?<![\w$.#-])[a-z][\w-]*\.(?=\$?[A-Za-z_])/g, '').replace(/\s+/g, ' ').trim();
      for (let i = 0; i < n; i++) {
        const f = files[i];
        if (f.status !== 'M') continue;
        const minus = body(i, '-').filter((l) => l.trim()), plus = body(i, '+').filter((l) => l.trim());
        if (!isSass(f)) {
          // The build setting that kept the old way quiet, or a note about the move, goes with it.
          const all = minus.concat(plus);
          if (all.length && all.length <= 6 && !coll[i] && all.some((l) => /@import|@use|silence[_-]?deprecations/i.test(l)) && all.every((l) => /@import|@use|deprecat/i.test(l))) sassMove.add(i);
          continue;
        }
        const listed = (l) => /^\s*@import\s/.test(l) || /^\s*["'][\w./-]+["']\s*[,;]\s*$/.test(l);
        const restM = minus.filter((l) => !listed(l)).map(bare), restP = plus.filter((l) => !useLine(l) && !listed(l)).map(bare);
        const moduleOnly = !restM.length && !restP.length;
        if (moduleOnly ? minus.length + plus.length > 0 : restM.length === restP.length && restM.every((l, k) => l === restP[k]) && plus.some((l) => /[a-z][\w-]*\.\$?[A-Za-z_]/.test(l))) sassMove.add(i);
      }
      // Lines that only changed place inside a partial the move goes through (declarations lifted
      // above the nested rules, the order the module compiler asks for) change no value either: a
      // chunk whose every line, namespace aside, left or arrived in another chunk of the same file.
      {
        const listed = (l) => /^\s*@import\s/.test(l) || /^\s*["'][\w./-]+["']\s*[,;]\s*$/.test(l);
        const rest = (i, sign) => body(i, sign).filter((l) => l.trim() && !(sign === '+' && useLine(l)) && !listed(l)).map(bare);
        const touched = new Set([...sassMove].map((i) => files[i].path));
        const pool = new Map();
        for (let i = 0; i < n; i++) if (files[i].unitOf && files[i].status === 'M' && isSass(files[i]) && touched.has(files[i].path)) { const at = pool.get(files[i].path) || pool.set(files[i].path, { '-': new Map(), '+': new Map() }).get(files[i].path); for (const sg of ['-', '+']) for (const l of rest(i, sg)) at[sg].set(l, (at[sg].get(l) || 0) + 1); }
        for (let i = 0; i < n; i++) {
          const at = files[i].unitOf && !sassMove.has(i) && pool.get(files[i].path);
          if (!at) continue;
          const m = rest(i, '-'), p = rest(i, '+');
          if (m.length + p.length && m.every((l) => at['+'].has(l)) && p.every((l) => at['-'].has(l))) sassMove.add(i);
        }
      }
      const ms = [...sassMove];
      for (const i of ms.slice(1)) union(ms[0], i, 'moves to Sass modules', 0.92);
      for (const i of ms) passing.add(i);
    }
  }
  // A toolchain move: the manifest swaps the tool that builds one of the pile's languages (the Gemfile
  // gains sass-embedded, package.json a new typescript), and the code is brought in line with it in
  // the same sitting. Those edits change no value: a module line appears (@use "sass:list"), or a
  // function the new tool no longer has is taken out or namespaced wherever it stood (nth -> list.nth,
  // unquote() unwrapped, if() written out). They are the migration, and so is the config section
  // named for the tool (sass: gaining silence_deprecations).
  let toolchain = null;
  {
    const LANG = { scss: 'sass', sass: 'sass', less: 'less', styl: 'stylus', ts: 'typescript', tsx: 'typescript', mts: 'typescript', coffee: 'coffeescript', vue: 'vue', svelte: 'svelte', astro: 'astro', pug: 'pug', haml: 'haml', slim: 'slim', hbs: 'handlebars', liquid: 'liquid', mdx: 'mdx', elm: 'elm', kt: 'kotlin', swift: 'swift' };
    const langOf = (f) => LANG[(f.path.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase()];
    // A dependency line, as [name, version]: gem 'jekyll', '~> 4.4' · "typescript": "^5.4.0" · sass = "1.69".
    const depOf = (l) => { const m = l.match(/^\s*gem\s+['"]([\w.-]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/) || l.match(/^\s*"(@?[\w./-]+)"\s*:\s*"([^"]*\d[^"]*)"/) || l.match(/^\s*([A-Za-z][\w.-]*)\s*(?:=|[<>=~!]=)\s*["{]?([^"\s,{}]*\d[^"\s,{}]*)/); return m ? [m[1], (m[2] || '').match(/\d+(?:\.\d+)*/)?.[0] || ''] : null; };
    for (let i = 0; i < n && !toolchain; i++) {
      if (!LOCKS[path.basename(files[i].path)] || !whole(i) || files[i].status === 'D') continue;
      const gone = new Map(), came = new Map();
      for (const l of (files[i].diff || '').split('\n')) { const d = /^[-+](?![-+])/.test(l) && depOf(l.slice(1)); if (d && !/^(version|name|rust-version|edition)$/.test(d[0])) (l[0] === '-' ? gone : came).set(d[0], d[1]); }
      // New, dropped, or on another version; a line that only moved within the file is none of these.
      // Nor is a step within one major version (typescript 5.5 -> 5.9): that is routine upkeep, not a move.
      const major = (v) => (v || '').split('.')[0];
      const fresh = [...came].filter(([d, v]) => gone.get(d) !== v && !(gone.has(d) && gone.get(d) && v && major(gone.get(d)) === major(v) && major(v) !== '0'));
      const moved = fresh.map(([d]) => d).concat([...gone.keys()].filter((d) => !came.has(d)));
      const words = new Set(moved.flatMap((d) => d.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length >= 4));
      if (words.size) toolchain = { at: i, words, lead: fresh[0] ? { name: fresh[0][0], version: fresh[0][1], bumped: gone.has(fresh[0][0]) } : null };
    }
    if (toolchain) {
      const { at, words } = toolchain;
      const inLang = [...files.keys()].filter((i) => files[i].status === 'M' && words.has(langOf(files[i])));
      const changed = (i, sign) => (files[i].diff || '').split('\n').filter((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1)).filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*\s)/.test(l));
      const calls = (ls) => { const c = new Map(); for (const l of ls) for (const m of l.matchAll(/(?<![\w.@$#-])([A-Za-z_][\w-]*)\(/g)) c.set(m[1], (c.get(m[1]) || 0) + 1); return c; };
      // A function that leaves: called on removed lines in two places or more, on no added line anywhere.
      const out = calls(inLang.flatMap((i) => changed(i, '-'))), back = calls(inLang.flatMap((i) => changed(i, '+')));
      // What CSS itself calls (translateY(2px) -> none) is a value changing, not a function leaving.
      const CSS_FN = /^(var|calc|url|rgba?|hsla?|min|max|clamp|translate\w*|rotate\w*|scale\w*|skew\w*|matrix\w*|perspective|(repeating-)?(linear|radial|conic)-gradient|cubic-bezier|steps|attr|env|blur|brightness|contrast|drop-shadow|grayscale|hue-rotate|invert|opacity|saturate|sepia|minmax|repeat|fit-content|counters?|format|local|not|is|where|has|nth-[a-z-]+)$/;
      const leaving = new Set([...out].filter(([fn, c]) => c >= 2 && !back.has(fn) && !CSS_FN.test(fn)).map(([fn]) => fn));
      const moduleLine = (l) => /^\s*@(use|forward)\s|^\s*import\s.*['"]|^\s*(const|let|var)\s.*=\s*require\(/.test(l);
      const said = [...words].find((w) => inLang.some((i) => langOf(files[i]) === w));
      let joined = 0;
      for (const i of inLang) {
        if (sassMove.has(i)) continue;
        const minus = changed(i, '-'), plus = changed(i, '+');
        const rest = plus.filter((l) => !moduleLine(l));
        const hit = minus.filter((l) => [...calls([l]).keys()].some((fn) => leaving.has(fn))).length;
        // A chunk that only adds module lines follows the tool when a line names it (@use "sass:list");
        // a plain new import is ordinary wiring.
        const namesTool = plus.some((l) => moduleLine(l) && [...words].some((w) => l.toLowerCase().includes(w)));
        if (!(plus.length > rest.length && !minus.length && !rest.length && namesTool) && !(hit && hit * 2 >= minus.length)) continue;
        union(at, i, `follows the ${said} upgrade`, 0.9); joined++;
      }
      // The tool's own section of a config file: every changed key sits under a heading named for it.
      for (let i = 0; i < n; i++) {
        const f = files[i];
        if (i === at || f.unitOf || f.status !== 'M' || coll[i] || !/\.(ya?ml|toml)$/i.test(f.path) || LOCKS[path.basename(f.path)]) continue;
        let under = [], keys = 0, ok = true;
        for (const l of (f.diff || '').split('\n')) {
          if (/^(@@|\+\+\+|---)/.test(l) || !l.slice(1).trim()) { if (l.startsWith('@@')) under = []; continue; }
          const t = l.slice(1), ind = t.match(/^\s*/)[0].length, k = t.match(/^\s*\[?([\w.-]+)\]?\s*[:=\]]/)?.[1];
          if (/^\s*#/.test(t)) continue;
          under = under.filter((u) => u.ind < ind);
          if (/^[-+]/.test(l)) { keys++; if (![...under.map((u) => u.k), k || ''].some((x) => x.toLowerCase().split(/[^a-z0-9]+/).some((w) => words.has(w)))) ok = false; }
          if (k) under.push({ ind, k });
        }
        if (keys && ok) union(at, i, `configures ${[...words].find((w) => (f.diff || '').toLowerCase().includes(w)) || 'the new tool'}`, 0.9);
      }
      toolchain.said = said; toolchain.joined = joined;
    }
  }

  // Two data files of one name with nothing else to read: portfolio-data.json and portfolio.config.json
  // went in together every time new posts were synced. Data has no shared code names, so history decides.
  if (learn.cochange) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const data = (k) => !files[k].unitOf && files[k].status !== 'D' && !coll[k] && /\.(json|ya?ml|toml)$/i.test(files[k].path) && !/(^|\/)package(-lock)?\.json$/.test(files[k].path);
    // They must share a name too: _config.yml changes alongside everything, so history alone over-joins it.
    const w = (k) => stems[k].split(/[-_.]+/).filter((x) => x.length >= 4);
    if (data(i) && data(j) && w(i).some((x) => w(j).includes(x)) && (learn.cochange.get(keyOf(i, j)) || 0) >= 0.5) union(i, j, 'usually change together');
  }
  // Evidence, weighed together. Everything above joins on a hard fact (a new file and the line that
  // imports it). What's left is softer and only counts in sum: the names two changes share (a class
  // styled in one chunk and used in another, a function added here and called there), the words they
  // share, how often the two files were committed together before, and sitting next to each other in one
  // file. Names a change brings in or takes out count double: `.report-dialog` appearing in three chunks
  // for the first time is one feature. Groups merge, most alike first, while they're alike enough.
  let sig = [], oldNames = new Set();
  {
    const T = learn.tune || {};
    sig = files.map((f, i) => (isAsset(kinds[i]) || (coll[i] && isNew[i]) || LOCK_FILE.test(f.path) ? null : signalsOf(f)));
    // A name seen in unchanged or removed lines already existed; one only ever added is new.
    const old = new Set(), added = new Set(), gone = new Set();
    oldNames = old;
    for (const s of sig) if (s) { for (const t of s.kept) old.add(t); for (const t of s.plus.keys()) added.add(t); for (const t of s.minus.keys()) gone.add(t); }
    const docs = sig.map((s, i) => {
      if (!s) return null;
      const d = new Map();
      const light = prose(files[i].path) ? 0.5 : 1;
      for (const [t, c] of s.plus) d.set(t, (d.get(t) || 0) + c * light * (t[0] === 'I' ? (old.has(t) || gone.has(t) ? 1 : (T.fresh ?? 2.5)) : (T.word ?? 1)));
      for (const [t, c] of s.minus) d.set(t, (d.get(t) || 0) + c * light * (t[0] === 'I' ? (old.has(t) || added.has(t) ? 0.6 : 1.5) : 0.3));
      for (const t of s.where) d.set(t, (d.get(t) || 0) + (T.where ?? 1.5));
      return d.size ? d : null;
    });
    const semanticIndex = buildTermIndex(docs, files.map((f) => f.path));
    const vecs = semanticIndex.vectors;
    const cap = Math.max(8, Math.ceil(n * (T.cap ?? 0.5)));
    const roots = [...new Set(files.map((_, i) => find(i)))];
    let live = roots.map((r) => members(r)).filter((m) => m.some((i) => vecs[i]));
    const centroid = (m) => normalise(m.filter((i) => vecs[i]).reduce((acc, i) => { for (const [t, w] of vecs[i]) acc.set(t, (acc.get(t) || 0) + w); return acc; }, new Map()));
    let cents = live.map(centroid);
    const blocked = new Set();
    const co = (A, B) => { if (!learn.cochange) return 0; let best = 0; for (const i of A) for (const j of B) if (files[i].path !== files[j].path) { const sc = learn.cochange.get(keyOf(i, j)) || 0; if (sc > best) best = sc; } return best; };
    const near = (A, B) => A.some((i) => files[i].unitOf && !(files[i].units >= (T.cssNear ?? 10) && /\.(s?css|less|sass)$/i.test(files[i].unitOf)) && B.some((j) => files[j].unitOf === files[i].unitOf && Math.abs(files[i].at - files[j].at) === 1));
    const MIN = T.min ?? 0.1, GROW = T.grow ?? 0.15;
    const bigNew = (m) => m.some((i) => isNew[i] && !isAsset(kinds[i]) && files[i].add >= 10);
    for (;;) {
      let best = 0, a = -1, b = -1, bestSemantic = 0, bestRatio = 1;
      for (let x = 0; x < live.length; x++) for (let y = x + 1; y < live.length; y++) {
        if (live[x].length + live[y].length > cap || blocked.has(live[x][0] + ':' + live[y][0])) continue;
        if (sweep.size && live[x].some((i) => sweep.has(i)) !== live[y].some((i) => sweep.has(i))) continue;
        // A small change that mostly talks about what a big one brings in (the two lines that import and
        // call a new module) scores low on likeness alone, so how much of the smaller one the bigger one
        // covers counts too.
        const [sm, bg] = cents[x].size <= cents[y].size ? [cents[x], cents[y]] : [cents[y], cents[x]];
        let inside = 0; for (const [t, w] of sm) if (t[0] === 'I' && bg.has(t)) inside += w * w;
        const history = co(live[x], live[y]);
        const adjacent = near(live[x], live[y]);
        const freshNames = new Set();
        for (const i of live[x]) for (const t of sig[i]?.plus.keys() || []) if (t[0] === "I" && !oldNames.has(t)) freshNames.add(t);
        const sharedFresh = live[y].some((i) => [...(sig[i]?.plus.keys() || [])].some((t) => freshNames.has(t)));
        const indexedOverlap = semanticIndex.mayOverlap(live[x], live[y]);
        const semantic = indexedOverlap ? cosine(cents[x], cents[y]) : 0;
        // Rare terms from the changed code can link a pair even without a shared identifier.
        // The inverted index filters candidates first; the score threshold keeps generic wording out.
        const chunky = live[x].some((i) => files[i].unitOf) || live[y].some((i) => files[i].unitOf);
        if (!sharedFresh && (history < 0.5 || chunky) && !adjacent && semantic < (T.semanticMin ?? 0.42)) continue;
        const alike = Math.max(semantic, (T.inside ?? 0.3) * inside);
        const s = alike + (chunky ? Math.min(alike, (T.co ?? 0.15) * history) : (T.co ?? 0.15) * history) + (adjacent ? (T.near ?? 0.04) : 0);
        // The bigger a commit already is, the surer staged has to be to add to it.
        // Two new files are each a thing of their own; likeness in wording alone shouldn't fuse them.
        const need = MIN * (1 + GROW * Math.log2(live[x].length + live[y].length - 1)) * (bigNew(live[x]) && bigNew(live[y]) ? (T.newnew ?? 2) : 1);
        if (s >= need && s - need > best) { best = s - need; a = x; b = y; bestSemantic = semantic; bestRatio = s / Math.max(need, 0.001); }
      }
      if (a < 0) break;
      const shared = [...cents[a].keys()].filter((t) => t[0] === 'I' && cents[b].has(t)).sort((p, q) => cents[a].get(q) * cents[b].get(q) - cents[a].get(p) * cents[b].get(p))[0];
      const nameOfTie = (t) => { for (const i of live[a]) { const v = sig[i]?.shown.get(t); if (v) return v; } return t.slice(2); };
      const historyScore = co(live[a], live[b]);
      const historyReason = historyScore >= 0.8 ? 'usually change together' : historyScore >= 0.5 ? 'recurring co-change pattern' : '';
      const reason = shared ? `both touch ${nameOfTie(shared)}` : historyReason || (bestSemantic >= (T.semanticMin ?? 0.42) ? 'share rare changed terms' : 'related code');
      const ratio = bestRatio;
      const softConfidence = Math.max(0.62, Math.min(0.94, 0.62 + Math.max(0, ratio - 1) * 0.16));
      // Two files that usually change together say little about which chunk of one goes with which
      // chunk of the other, once both are cut into many: there the likeness has to carry the tie.
      // (Nor once either file is in twenty pieces or more: a script that every feature passes through
      // went out with everything, and that says nothing about any one of its chunks.)
      const many = (i) => files[i].unitOf && files[i].units >= 4;
      const veryMany = (i) => files[i].unitOf && files[i].units >= 20;
      const thinHistory = !live[a].some((i) => live[b].some((j) => files[i].path !== files[j].path && (learn.cochange?.get(keyOf(i, j)) || 0) >= 0.5 && !(many(i) && many(j)) && !veryMany(i) && !veryMany(j)));
      const evidence = thinHistory && historyReason && reason === historyReason ? softConfidence : reason === 'usually change together' ? Math.max(softConfidence, 0.68 + historyScore * 0.28)
        : reason === 'recurring co-change pattern' ? Math.max(softConfidence, 0.60 + historyScore * 0.24)
          : reason.startsWith('both touch ') ? Math.max(softConfidence, shared ? 0.82 : 0.62)
            : reason === 'share rare changed terms' ? 0.58 + Math.min(0.36, bestSemantic * 0.42)
              : softConfidence;
      // The tie is pinned to the two changes that are most alike, not to whichever came first in each
      // group: if a big group is later cut into its features, the newcomer stays with the right one.
      let pa = live[a][0], pb = live[b][0], pbest = -1;
      if (Math.max(live[a].length, live[b].length) >= 8) for (const i of live[a]) if (vecs[i]) for (const j of live[b]) if (vecs[j]) { const c = cosine(vecs[i], vecs[j]); if (c > pbest) { pbest = c; pa = i; pb = j; } }
      union(pa, pb, reason, evidence);
      if (find(live[a][0]) !== find(live[b][0])) { blocked.add(live[a][0] + ':' + live[b][0]); continue; } // kept apart: you split these before
      live[a] = [...live[a], ...live[b]]; cents[a] = centroid(live[a]);
      live.splice(b, 1); cents.splice(b, 1);
    }
  }
  joinHubs();
  // A JS/TS test with no source file of its own name (test/main.ts, runtime-tests/lambda/index.test.ts)
  // still says what it tests: the names its changed lines share with exactly one changed source file.
  // Each test chunk goes with the chunk of that file it shares most names with.
  {
    const JS = /\.(?:[cm]?[jt]sx?)$/i;
    const isTest = (q) => JS.test(q) && !/\.d\.[cm]?ts$/i.test(q) && isTestPath(q);
    const namesOf = (i) => (sig[i] ? new Set([...sig[i].plus.keys(), ...sig[i].minus.keys()].filter((t) => t[0] === 'I')) : new Set());
    const src = files.map((_, i) => i).filter((i) => JS.test(files[i].path) && !isTest(files[i].path) && files[i].status !== 'D' && !/(^|\/)[\w.-]*\.config\.[cm]?[jt]s$/.test(files[i].path));
    const srcNames = new Map(src.map((i) => [i, namesOf(i)]));
    const pathsWith = new Map();
    for (const [i, ns] of srcNames) for (const t of ns) (pathsWith.get(t) || pathsWith.set(t, new Set()).get(t)).add(files[i].path);
    if (src.length) for (let u = 0; u < n; u++) {
      if (!isTest(files[u].path) || files[u].status === 'D') continue;
      const mine = [...namesOf(u)].filter((t) => pathsWith.get(t)?.size === 1);
      if (!mine.length) continue;
      const votes = new Map();
      for (const t of mine) { const q = [...pathsWith.get(t)][0]; votes.set(q, (votes.get(q) || 0) + 1); }
      const ranked = [...votes].sort((a, b) => b[1] - a[1]);
      if (ranked.length > 1 && ranked[1][1] === ranked[0][1]) continue;
      const best = src.filter((i) => files[i].path === ranked[0][0]).map((i) => [i, mine.filter((t) => srcNames.get(i).has(t))]).sort((a, b) => b[1].length - a[1].length)[0];
      if (members(find(u)).some((k) => src.includes(k) && files[k].path !== ranked[0][0])) continue;
      // A test chunk a harder fact already put with the code it checks (the field it asserts on) has its subject.
      if (members(find(u)).some((k) => src.includes(k) && linkEvidence.some((e) => (e.a === u || e.b === u) && e.confidence >= 0.9 && src.includes(e.a === u ? e.b : e.a)))) continue;
      if (best && best[1].length) union(best[0], u, `both touch ${sig[u].shown.get(best[1][0]) || best[1][0].slice(2)}`, 0.86);
    }
  }
  // A script that starts talking to another changed script by name: home-view.js gains
  // querySelector('[data-now-scene]') and cv.nowScene while now-scene.js changes too. The name has to be
  // a telling one (two words or more), new to the lines that mention it, and mentioned by that one file only.
  {
    const SRC = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
    const byStem = new Map();
    for (let j = 0; j < n; j++) {
      if (!SRC.test(files[j].path) || files[j].status !== 'M' || isTestPath(files[j].path)) continue;
      const stem = path.basename(files[j].path).replace(/\.[^.]+$/, '');
      if (!/^[a-z][a-z0-9]+(-[a-z0-9]+)+$/.test(stem) || stem.length < 8) continue;
      (byStem.get(stem) || byStem.set(stem, []).get(stem)).push(j);
    }
    for (const [stem, js] of byStem) {
      if (new Set(js.map((j) => files[j].path)).size !== 1) continue;
      const camel = stem.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
      const re = new RegExp('(^|[^\\w-])(' + stem + '|' + camel + ')([^\\w-]|$)');
      const users = [];
      for (let u = 0; u < n; u++) {
        if (files[u].path === files[js[0]].path || !SRC.test(files[u].path) || files[u].status !== 'M' || isTestPath(files[u].path)) continue;
        const ls = (files[u].diff || '').split('\n');
        if (ls.some((l) => l[0] === '+' && !l.startsWith('+++') && re.test(l) && !/^\+\s*(import\b|\/\/|\*)/.test(l)) && !ls.some((l) => (l[0] === '-' || l[0] === ' ') && re.test(l))) users.push(u);
      }
      if (!users.length || new Set(users.map((u) => files[u].path)).size !== 1) continue;
      const home = js.find((j) => files[j].home) ?? js[0];
      for (const u of users) union(u, home, `both touch ${stem}`, 0.86);
    }
  }
  // A function that gains a parameter in one chunk and reads it in another: day_trips(date, fetch)
  // becomes day_trips(date, fetch, deadline) where it is declared, and further down, in a chunk git
  // heads with that same function, new lines test `deadline`. The body's chunk is the signature's change. (Python, Go and Rust, where
  // the head git prints is the enclosing def.)
  {
    const DEF = /^\s*(?:export\s+)?(?:async\s+)?(?:def|function\*?|func|fn)\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/;
    const paramsOf = (list) => new Set(list.split(',').map((x) => x.trim().replace(/^[*&.]+/, '').split(/[\s:=]/)[0]).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x)));
    for (let d = 0; d < n; d++) {
      if (!files[d].unitOf || files[d].binary || !/\.(py|go|rs)$/i.test(files[d].path)) continue;
      const ls = (files[d].diff || '').split('\n');
      const was = new Map();
      for (const l of ls) if (l[0] === '-') { const m = l.slice(1).match(DEF); if (m) was.set(m[1], paramsOf(m[2])); }
      for (const l of ls) {
        if (l[0] !== '+') continue;
        const m = l.slice(1).match(DEF);
        if (!m || !was.has(m[1])) continue;
        const fresh = [...paramsOf(m[2])].filter((x) => !was.get(m[1]).has(x) && x.length >= 4);
        if (!fresh.length) continue;
        const inFn = new RegExp('(?:def|function\\*?|func|fn)\\s+' + m[1].replace(/[$]/g, '\\$&') + '\\s*\\(');
        for (let u = 0; u < n; u++) {
          if (u === d || files[u].unitOf !== files[d].unitOf) continue;
          const us = (files[u].diff || '').split('\n');
          if (!inFn.test(us[0] || '')) continue;
          if (us.some((x) => x[0] === '+' && fresh.some((t) => new RegExp('(^|[^\\w$.])' + t.replace(/[$]/g, '\\$&') + '([^\\w$]|$)').test(x.slice(1))))) union(d, u, `changes ${m[1]}`);
        }
      }
    }
  }
  // The same words swapped for the same words: a chunk that found no feature of its own, whose one
  // changed line trades "Repo weight" for "Page assets" (an aria-label in the markup), goes with the
  // chunks of other files that make that very trade (the card's heading, the comments about it).
  {
    const swapOf = (i) => {
      const f = files[i];
      if (!f.unitOf || f.binary || f.add !== f.del || f.add > 2) return '';
      const ls = (f.diff || '').split('\n'), minus = ls.filter((l) => l[0] === '-' && !l.startsWith('---')), plus = ls.filter((l) => l[0] === '+' && !l.startsWith('+++'));
      const keys = new Set();
      for (let k = 0; k < minus.length; k++) {
        const a = minus[k].slice(1), b = (plus[k] || '').slice(1);
        let x = 0; while (x < a.length && x < b.length && a[x] === b[x]) x++;
        let y = 0; while (y < a.length - x && y < b.length - x && a[a.length - 1 - y] === b[b.length - 1 - y]) y++;
        while (x > 0 && /[\w’'-]/.test(a[x - 1])) x--;
        while (y > 0 && /[\w’'-]/.test(a[a.length - y])) y--;
        const was = a.slice(x, a.length - y).trim(), now = b.slice(x, b.length - y).trim();
        if (!/^[A-Za-z][\w’' -]{4,40}$/.test(was) || !/^[A-Za-z][\w’' -]{4,40}$/.test(now) || !/\s/.test(was + now)) return '';
        keys.add(was + '\u2192' + now);
      }
      return keys.size === 1 ? [...keys][0] : '';
    };
    const swaps = new Map();
    for (let i = 0; i < n; i++) { const k = swapOf(i); if (k) (swaps.get(k) || swaps.set(k, []).get(k)).push(i); }
    for (const is of swaps.values()) {
      if (new Set(is.map((i) => files[i].path)).size < 2) continue;
      for (const u of is) {
        if (members(find(u)).length !== 1) continue;
        const to = is.find((j) => files[j].path !== files[u].path && members(find(j)).length > 1) ?? is.find((j) => files[j].path !== files[u].path);
        if (to != null) union(u, to, 'same edit');
      }
    }
  }
  // A function taken out in one chunk and its last call taken out in another chunk of the same file
  // (renderFeature deleted, and the line that called it rewritten without it), with the name gone
  // from the code for good: the call's chunk is part of that removal.
  {
    const lineSets = files.map((f) => (f.unitOf && !f.binary ? (f.diff || '').split('\n').filter((l) => !/^(\+\+\+|---|@@)/.test(l)) : null));
    const stays = new Set();
    for (const f of files) if (!f.binary) for (const l of (f.status === 'A' && f.content ? f.content.slice(0, 60000) : f.diff || '').split('\n')) if (l[0] !== '-' && !l.startsWith('@@')) for (const m of l.matchAll(/[A-Za-z_$][\w$]*/g)) stays.add(m[0]);
    for (let d = 0; d < n; d++) {
      if (!lineSets[d] || files[d].add || files[d].del < 3 || /\.(s?css|less|sass|styl|md|json|ya?ml)$/i.test(files[d].path)) continue;
      const gone = new Set();
      for (const l of lineSets[d]) if (l[0] === '-') for (const x of definitionsIn(l.slice(1), false)) if (/[a-z0-9][A-Z]|_/.test(x) && !stays.has(x)) gone.add(x);
      for (const x of gone) {
        const re = new RegExp('(^|[^\\w$])' + x.replace(/[$]/g, '\\$&') + '([^\\w$]|$)');
        const users = [];
        for (let u = 0; u < n; u++) if (u !== d && lineSets[u] && files[u].unitOf === files[d].unitOf && lineSets[u].some((l) => l[0] === '-' && re.test(l))) users.push(u);
        if (users.length !== 1) continue;
        const u = users[0];
        if (files[u].add + files[u].del > 6) continue;
        union(d, u, `both drop ${x}`);
      }
    }
  }
  // Chunks that had no feature signal stay with their file's home chunk.
  const alone = (i) => members(find(i)).length === 1;
  const homeOf = new Map(files.map((f, i) => [f, i]).filter(([f]) => f.unitOf && f.home).map(([f, i]) => [f.unitOf, i]));
  // Unless the file is plainly several jobs at once: its chunks already went three ways or more,
  // and the home chunk to a feature that spans other files (the stylesheet's biggest chunk is the
  // new panel's styles). Then the leftovers are that file's other small edits, not part of the
  // panel, and they stay together as the rest of the file.
  const restOf = new Set(), ownPolish = new Set();
  const selectorNames = (i) => { const out = new Set(); for (const l of (files[i].diff || '').split('\n')) if (/^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)) { const sel = l.slice(1).split('{')[0]; for (const m of sel.matchAll(/\.([a-z][\w-]*-[\w-]+)/gi)) out.add(m[1]); } return out; };
  const polishOf = (idx, featureIdx) => { if (idx.length < 2) return ''; const text = featureIdx.map((k) => files[k].diff || '').join('\n'); const sets = idx.map(selectorNames); return [...sets[0]].find((t) => sets.every((x) => x.has(t)) && !text.includes(t)) || ''; };
  {
    const left = new Map();
    for (let i = 0; i < n; i++) if (files[i].unitOf && !files[i].home && alone(i)) (left.get(files[i].unitOf) || left.set(files[i].unitOf, []).get(files[i].unitOf)).push(i);
    for (const [p, is] of left) {
      const home = homeOf.get(p), mates = members(find(home));
      const spread = new Set(files.map((f, k) => (f.unitOf === p && !is.includes(k) ? find(k) : -1)).filter((r) => r >= 0)).size;
      const busy = (is.length >= 2 && spread >= 3 && mates.some((k) => files[k].path !== p)) || passing.has(home);
      if (busy) { for (const i of is.slice(1)) union(is[0], i, 'same file'); for (const i of is) restOf.add(i); }
      else {
        // Leftover chunks of a stylesheet that restyle the same part (two rules for .cmp-push, far
        // from the new panel's block that is the sheet's biggest chunk) are a round of polish on that
        // part: they go together, and not with the home chunk, which never names it.
        const polish = new Set();
        if (/\.(s?css|less|sass|styl)$/i.test(p) && is.length >= 2 && mates.some((k) => files[k].path !== p)) {
          const homeText = mates.filter((k) => files[k].path === p).map((k) => files[k].diff || '').join('\n');
          const sets = is.map(selectorNames);
          for (let x = 0; x < is.length; x++) for (let y = x + 1; y < is.length; y++) {
            const shared = [...sets[x]].find((t) => sets[y].has(t) && !homeText.includes(t));
            if (!shared) continue;
            union(is[x], is[y], `both touch ${shared}`, 0.86); polish.add(is[x]); polish.add(is[y]);
          }
          for (const i of polish) { restOf.add(i); ownPolish.add(i); }
        }
        for (const i of is) if (!polish.has(i)) union(home, i, 'same file');
      }
    }
  }
  // Do not collect unrelated prose files into a catch-all docs commit. Collections,
  // includes, imports, history and content overlap above can still connect related docs.

  const buckets = new Map();
  files.forEach((f, i) => { const r = find(i); if (!buckets.has(r)) buckets.set(r, []); buckets.get(r).push(i); });
  // The merge process can form a large group through a chain of individually weak
  // semantic links. Keep only components connected by sufficiently strong evidence;
  // this prevents one broad file or common phrase from bridging separate commits.
  const splitWeakBridges = (idx) => {
    const membersInGroup = new Set(idx), localParent = new Map(idx.map((i) => [i, i]));
    const localFind = (i) => { const p = localParent.get(i); if (p === i) return i; const r = localFind(p); localParent.set(i, r); return r; };
    // Chunks of one file are held together only by their own evidence (a shared name, the
    // home-chunk fallback), never by the path alone: that would let style.css glue every feature
    // it touches into one commit.
    for (const edge of [...linkEvidence, ...heldEvidence]) {
      if (edge.confidence < MIN_GROUP_LINK_EVIDENCE || !membersInGroup.has(edge.a) || !membersInGroup.has(edge.b)) continue;
      const a = localFind(edge.a), b = localFind(edge.b);
      if (a !== b) localParent.set(b, a);
    }
    // A chunk left on its own found no feature of its own: it
    // goes back with the rest of that file, the way people mostly commit whole files.
    let pieces = new Map();
    for (const i of idx) { const root = localFind(i); if (!pieces.has(root)) pieces.set(root, []); pieces.get(root).push(i); }
    for (const piece of pieces.values()) {
      const p = files[piece[0]].path;
      if (!piece.every((i) => files[i].path === p) || piece.some((i) => files[i].home) || piece.every((i) => restOf.has(i))) continue;
      const inside = new Set(piece);
      if ([...linkEvidence, ...heldEvidence].some((e) => inside.has(e.a) && inside.has(e.b) && e.confidence >= MIN_GROUP_LINK_EVIDENCE && /^(uses|both add|both drop|both touch|defines|changes|moves|replaced by) |^same edit$/.test(e.reason))) continue;
      const mate = [...pieces.values()].filter((q) => q !== piece && q.some((i) => files[i].path === p && !passing.has(i)))
        .sort((x, y) => Number(y.some((i) => files[i].path === p && files[i].home)) - Number(x.some((i) => files[i].path === p && files[i].home)) || y.length - x.length)[0];
      if (mate) localParent.set(localFind(piece[0]), localFind(mate[0]));
    }
    const parts = new Map();
    for (const i of idx) { const root = localFind(i); if (!parts.has(root)) parts.set(root, []); parts.get(root).push(i); }
    return [...parts.values()];
  };
  // A chunk of a line or two that touches two features (one line calls the new tab, the next the new
  // card) is mixed, and must not be the only thing holding them in one commit. It stays with the side
  // it is tied to most; the other side becomes its own commit.
  const cutThinBridges = (idx, depth = 0) => {
    if (idx.length < 5 || depth > 4) return [idx];
    const inside = new Set(idx);
    const edges = [...linkEvidence, ...heldEvidence].filter((e) => e.confidence >= MIN_GROUP_LINK_EVIDENCE && inside.has(e.a) && inside.has(e.b) && e.a !== e.b);
    for (const u of idx) {
      const lines = files[u].add + files[u].del;
      if (!files[u].unitOf || lines < 2 || lines > 3) continue;
      const mine = edges.filter((e) => e.a === u || e.b === u);
      if (mine.length < 2) continue;
      const par = new Map(idx.filter((i) => i !== u).map((i) => [i, i]));
      const root = (i) => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
      for (const e of edges) if (e.a !== u && e.b !== u) { const a = root(e.a), b = root(e.b); if (a !== b) par.set(b, a); }
      const comps = new Map();
      for (const i of par.keys()) { const r = root(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); }
      const pull = new Map();
      for (const e of mine) { const r = root(e.a === u ? e.b : e.a); pull.set(r, (pull.get(r) || 0) + e.confidence); }
      const sides = [...pull.keys()].filter((r) => comps.get(r).length >= 2);
      if (sides.length < 2) continue;
      // Mixed means different lines of the chunk serve different sides. One line tied to both (a
      // button moved from here to there) is plain wiring, and so is a tie that names nothing.
      const changed = (files[u].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const linesOf = new Map();
      for (const e of mine) {
        const o = e.a === u ? e.b : e.a, r = root(o), x = e.reason === 'imports new file' ? path.basename(files[o].path) : e.reason.match(/^(?:uses|both add|both drop|both touch|defines|changes|moves) (.+)$/)?.[1];
        const at = linesOf.get(r) || linesOf.set(r, new Set()).get(r);
        changed.forEach((l, k) => { if (!x || l.includes(x)) at.add(k); });
      }
      const apartFrom = (a, b) => linesOf.get(a).size && linesOf.get(b).size && ![...linesOf.get(a)].some((k) => linesOf.get(b).has(k));
      // By majority: the side more of its lines serve, then the bigger feature.
      const keep = sides.sort((a, b) => linesOf.get(b).size - linesOf.get(a).size || comps.get(b).length - comps.get(a).length || pull.get(b) - pull.get(a))[0];
      const rest = sides.filter((r) => r !== keep && apartFrom(r, keep));
      if (!rest.length) continue;
      // Whatever hangs on neither side goes where its best tie, however weak, points.
      const off = new Set(rest.flatMap((r) => comps.get(r)));
      for (const [r, m] of comps) {
        if (sides.includes(r)) continue;
        const ties = linkEvidence.filter((e) => inside.has(e.a) && inside.has(e.b) && m.includes(e.a) !== m.includes(e.b) && e.a !== u && e.b !== u).sort((a, b) => b.confidence - a.confidence)[0];
        const to = ties ? root(m.includes(ties.a) ? ties.b : ties.a) : keep;
        if (rest.includes(to)) { comps.get(to).push(...m); for (const i of m) off.add(i); }
      }
      const kept = idx.filter((i) => !off.has(i));
      return [...cutThinBridges(kept, depth + 1), ...rest.flatMap((r) => cutThinBridges(comps.get(r), depth + 1))];
    }
    return [idx];
  };
  // A commit of dozens of pieces that hangs together through one chunk is two commits. Only where
  // the pile plainly holds several jobs: a group of sixty pieces or more, or one of twenty or more
  // that is still under a third of the pile. There, a chunk whose removal leaves two or more
  // features standing on their own, each tied to different lines of it, is shared ground (a long
  // block of styles for several panels, a list of imports, a file of helpers): it stays with the
  // side most of its lines serve and the others go their own way. The widest split is made first,
  // so the result does not hang on the order chunks come in, and the pieces are cut again the same
  // way until none is left to cut. A small pile, or one group that is most of its pile, is more
  // likely one piece of work and is left whole.
  const cutSharedChunks = (idx, depth = 0, on = false) => {
    if ((!on && idx.length < 60 && !(idx.length >= 20 && idx.length <= 0.7 * n)) || idx.length < 5 || depth > 12) return [idx];
    // One file reworked from top to bottom, with a few callers brought along, is one job however
    // many chunks it comes in: the group has to be spread over files, with no one file making up
    // two fifths of it or more.
    if (!on) { const per = new Map(); for (const i of idx) per.set(files[i].path, (per.get(files[i].path) || 0) + 1); if (Math.max(...per.values()) >= idx.length * 0.4) return [idx]; }
    const inside = new Set(idx);
    const edges = [...linkEvidence, ...heldEvidence].filter((e) => e.confidence >= MIN_GROUP_LINK_EVIDENCE && inside.has(e.a) && inside.has(e.b) && e.a !== e.b);
    let bestCut = null;
    for (const u of idx) {
      if (!files[u].unitOf || files[u].add + files[u].del < 2) continue;
      const mine = edges.filter((e) => e.a === u || e.b === u);
      if (mine.length < 2) continue;
      const par = new Map(idx.filter((i) => i !== u).map((i) => [i, i]));
      const root = (i) => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
      for (const e of edges) if (e.a !== u && e.b !== u) { const a = root(e.a), b = root(e.b); if (a !== b) par.set(b, a); }
      const comps = new Map();
      for (const i of par.keys()) { const r = root(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); }
      if (comps.size < 2) continue;
      const changed = (files[u].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const linesOf = new Map(), pull = new Map();
      for (const e of mine) {
        const o = e.a === u ? e.b : e.a, r = root(o), x = /^(imports|includes) new file$/.test(e.reason) ? path.basename(files[o].path) : e.reason.match(/^(?:uses|both add|both drop|both touch|defines|changes|moves|replaced by) (.+)$/)?.[1];
        pull.set(r, (pull.get(r) || 0) + e.confidence);
        const at = linesOf.get(r) || linesOf.set(r, new Set()).get(r);
        const xs = Array.isArray(e.names) ? e.names : null;
        changed.forEach((l, k) => { if (!x || (xs ? xs.some((y) => l.includes(y)) : l.includes(x))) at.add(k); });
      }
      const sides = [...pull.keys()].filter((r) => comps.get(r).length >= 2);
      if (sides.length < 2) continue;
      const apartFrom = (a, b) => linesOf.get(a).size && linesOf.get(b).size && ![...linesOf.get(a)].some((k) => linesOf.get(b).has(k));
      const keep = sides.sort((a, b) => linesOf.get(b).size - linesOf.get(a).size || comps.get(b).length - comps.get(a).length || pull.get(b) - pull.get(a))[0];
      // A side the chunk is bound to by a hard fact (it imports that side's new file, the two bring in
      // a set of names nothing else has) is the same work, whatever else the chunk also touches.
      const shared = new Map();
      for (const e of mine) if (e.reason.startsWith('both add ') && e.confidence >= 0.9) { const r = root(e.a === u ? e.b : e.a); shared.set(r, (shared.get(r) || 0) + (e.names?.length || 2)); }
      const most = Math.max(0, ...shared.values());
      const firm = new Set(mine.filter((e) => /^(imports|includes) new file$/.test(e.reason) || (e.reason.startsWith('both add ') && e.confidence >= 0.9 && shared.get(root(e.a === u ? e.b : e.a)) >= most)).map((e) => root(e.a === u ? e.b : e.a)));
      const rest = sides.filter((r) => r !== keep && apartFrom(r, keep) && !firm.has(r));
      if (!rest.length) continue;
      const gain = rest.reduce((t, r) => t + comps.get(r).length, 0);
      const score = Math.min(gain, idx.length - gain);
      if (!bestCut || score > bestCut.score) bestCut = { score, parts: rest.map((r) => comps.get(r)) };
    }
    if (!bestCut) return [idx];
    const off = new Set(bestCut.parts.flat());
    return [...cutSharedChunks(idx.filter((i) => !off.has(i)), depth + 1, true), ...bestCut.parts.flatMap((m) => cutSharedChunks(m, depth + 1, true))];
  };
  // Several new modules that know nothing of each other, wired in through the same chunks (the
  // imports at the top of app.js, the buttons in index.html, one long block of styles) are several
  // features, however many chunks tie them into one group. Each new module is an anchor. A changed
  // line that names something only one anchor has (what it exports, a class or id only it uses)
  // is that anchor's line, and so is a line that shares a brand-new name with such a line. A chunk
  // goes with the anchor most of its lines serve; a chunk no anchor claims stays with what it is
  // tied to, and pieces tied to no anchor at all (another feature caught in the same chunks) leave
  // together as their own commit.
  const cutByAnchors = (idx) => {
    if (idx.length < 6) return [idx];
    const inside = new Set(idx);
    const SRC = /\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|php|java|kt|swift)$/i;
    // (A module of a few very long lines, a dozen exported drawings, is as much a module as one of twenty short ones.)
    const anchors = idx.filter((i) => isNew[i] && !files[i].unitOf && !files[i].binary && SRC.test(files[i].path) && !isTestPath(files[i].path) && (files[i].add >= 20 || (files[i].add >= 8 && (files[i].bytes || 0) >= 2000)));
    if (anchors.length < ANCHOR_MIN) return [idx];
    const all = [...linkEvidence, ...heldEvidence].filter((e) => inside.has(e.a) && inside.has(e.b) && e.a !== e.b);
    const strong = all.filter((e) => e.confidence >= MIN_GROUP_LINK_EVIDENCE);
    const textOf = (i) => files[i].content || addedText(files[i]);
    // Anchors that touch each other (one imports the other, any tie at all) are one feature.
    const cls = new Map(anchors.map((i) => [i, i]));
    const top = (i) => { while (cls.get(i) !== i) i = cls.get(i); return i; };
    // Unless one of the two is a shared module: a new file that three or more files here import (the
    // drawings every empty state shows) is its own piece of work, not part of whichever new page uses it too.
    const importersOf = (b) => new Set(files.filter((f, k) => k !== b && f.path !== files[b].path && importsIn(addedText(f)).some((spec) => resolveImport(f.path, spec, byPath) === b)).map((f) => f.path)).size;
    const sharedMod = new Set(anchors.filter((b) => importersOf(b) >= 3));
    // (Markup two new modules both spell and nothing else does, the `data-list` of two menus built on
    // one pattern, is a borrowed shape, not a tie: neither module knows the other is there.)
    for (const e of all) if (cls.has(e.a) && cls.has(e.b) && !sharedMod.has(e.a) && !sharedMod.has(e.b) && !e.reason.startsWith('both add ')) cls.set(top(e.b), top(e.a));
    for (const a of anchors) for (const b of anchors) {
      if (a === b || top(a) === top(b) || sharedMod.has(a) || sharedMod.has(b)) continue;
      const stem = path.basename(files[b].path, path.extname(files[b].path));
      if (importsIn(addedText(files[a])).some((spec) => resolveImport(files[a].path, spec, byPath) === b) || (stem.length >= 4 && new RegExp(`(^|[^\\w-])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`).test(textOf(a)))) cls.set(top(b), top(a));
    }
    const classes = [...new Set(anchors.map(top))];
    if (classes.length < ANCHOR_MIN) return [idx];
    // Names: telling ones only (camelCase, kebab-case, snake_case), four letters or more.
    const NAME = /[A-Za-z_$][\w$]*(?:-[A-Za-z0-9_$]+)*/g;
    // (aria-haspopup and its like are the platform's words, never a feature's own.)
    // (Nor is a glyph asked for by name, icon('ArrowDown01', 12): two menus showing the same arrow share only the icon set.)
    const glyphs = new Set();
    for (const i of idx) if (!files[i].binary) for (const m of ((files[i].content || '') + '\n' + (files[i].diff || '')).matchAll(/\b[A-Za-z_$]*[iI]con[A-Za-z_$]*\(\s*['"`]([\w-]+)['"`]/g)) glyphs.add(m[1]);
    const telling = (t) => t.length >= 5 && /[a-z0-9][A-Z]|[A-Za-z0-9][-_][A-Za-z0-9]/.test(t) && !/^(aria|http|utf|iso|no|x)-/i.test(t) && !glyphs.has(t);
    const namesIn = (l) => (l.match(NAME) || []).filter(telling);
    // In a stylesheet only what a selector names counts: every rule spells border-radius.
    const SHEET = /\.(s?css|less|sass|styl)$/i;
    const namesAt = (i, l) => (SHEET.test(files[i].path) ? [...l.matchAll(/[.#\[]([A-Za-z_][\w-]*)/g)].map((m) => m[1]).filter(telling) : namesIn(l));
    const old = new Set();
    for (const f of files) for (const l of (f.diff || '').split('\n')) if ((l[0] === ' ' || l[0] === '-') && !l.startsWith('---')) for (const t of namesIn(l)) old.add(t);
    const vocab = new Map(); // name -> anchor class, or null once two claim it
    // A module's own file name is its own, whoever else spells it (the page that imports the drawings).
    const locked = new Set();
    for (const a of anchors) { const stem = path.basename(files[a].path, path.extname(files[a].path)); if (telling(stem) && !locked.has(stem)) { vocab.set(stem, top(a)); locked.add(stem); } else if (locked.has(stem)) vocab.set(stem, null); }
    const claim = (t, c) => { if (locked.has(t)) return; if (!vocab.has(t)) vocab.set(t, c); else if (vocab.get(t) !== c) vocab.set(t, null); };
    for (const a of anchors) {
      const c = top(a);
      for (const t of namesIn(textOf(a))) if (!old.has(t)) claim(t, c);
      // (what it exports is read from all of it that is shown, not only the opening lines)
      for (const t of exportsOf((files[a].content ? files[a].content + '\n' : '') + addedText(files[a]))) claim(t, c);
    }
    const rest = idx.filter((i) => !cls.has(i));
    const linesOf = new Map(rest.map((i) => [i, (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l))]));
    const label = new Map(rest.map((i) => [i, linesOf.get(i).map(() => null)]));
    const read = () => {
      let moved = false;
      for (const i of rest) linesOf.get(i).forEach((l, k) => {
        if (label.get(i)[k] != null) return;
        const votes = new Map();
        for (const t of namesAt(i, l)) { const c = vocab.get(t); if (c != null) votes.set(c, (votes.get(c) || 0) + 1); }
        const ranked = [...votes].sort((x, y) => y[1] - x[1]);
        if (ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])) { label.get(i)[k] = ranked[0][0]; moved = true; }
      });
      return moved;
    };
    read();
    for (let round = 0; round < 3; round++) {
      // A brand-new name on an anchor's line (the id of the button that opens it) is that anchor's too.
      const seen = new Map();
      // (One stray line in a long chunk, a button that borrows a class the new menu also uses, speaks
      // for nothing: its other names stay nobody's.)
      const thin = new Set(rest.filter((i) => { const ls = label.get(i); return ls.length >= 20 && ls.filter((c) => c != null).length * 20 < ls.length; }));
      for (const i of rest) linesOf.get(i).forEach((l, k) => { if (l[0] !== '+') return; const c = thin.has(i) ? null : label.get(i)[k]; for (const t of namesAt(i, l)) if (!old.has(t) && !vocab.has(t)) { const s = seen.get(t) || seen.set(t, new Set()).get(t); s.add(c == null ? -1 : c); } });
      let grew = false;
      for (const [t, s] of seen) { const cs = [...s].filter((c) => c !== -1); if (cs.length === 1) { vocab.set(t, cs[0]); grew = true; } }
      if (!grew || !read()) break;
    }
    const side = new Map(anchors.map((a) => [a, top(a)]));
    const sharedCls = new Set(classes.filter((c) => anchors.every((a) => top(a) !== c || sharedMod.has(a))));
    const movedFrom = new Set(strong.filter((e) => e.reason.startsWith('moves ') && (sharedMod.has(e.a) || sharedMod.has(e.b))).map((e) => (sharedMod.has(e.a) ? e.b : e.a)));
    const share = new Map(), pure = new Map(); // unit -> how much of it is labelled at all; whether one anchor has most of it
    for (const i of rest) {
      const votes = new Map(), first = new Map(); let got = 0;
      label.get(i).forEach((c, k) => { if (c == null) return; votes.set(c, (votes.get(c) || 0) + 1); if (!first.has(c)) first.set(c, k); got++; });
      share.set(i, got / Math.max(1, linesOf.get(i).length));
      pure.set(i, votes.size === 1 && share.get(i) >= 0.5);
      // A hard tie to the module itself also counts (the route it calls), however few lines name it.
      let held = false;
      // (Not to a shared module: every screen imports the drawings, and the import line alone makes none of them the drawings' own.)
      for (const e of strong) { const o = e.a === i ? e.b : e.b === i ? e.a : -1; if (o >= 0 && cls.has(o) && (!sharedMod.has(o) || e.reason.startsWith('moves '))) { held = true; if (!votes.has(top(o))) { votes.set(top(o), 0.5); first.set(top(o), 1e9); } } }
      // Two stray lines in fifty prove nothing: the chunk is someone else's.
      if (!votes.size || (!held && share.get(i) < 0.2)) continue;
      let ranked = [...votes].sort((x, y) => y[1] - x[1] || first.get(x[0]) - first.get(y[0]));
      // A shared module's own side takes only its roll-out: the chunks that do little but bring it in
      // (the import, the one line that now shows a drawing) and the chunk its code was moved out of.
      // A chunk that builds something else and shows a drawing on the way is that something else's.
      if (sharedCls.has(ranked[0][0]) && !pure.get(i) && !movedFrom.has(i)) { ranked = ranked.filter(([c]) => !sharedCls.has(c)); if (!ranked.length) continue; }
      side.set(i, ranked[0][0]);
    }
    // What no anchor claims: pieces that hold together on their own, each sent where its ties point.
    const free = rest.filter((i) => !side.has(i));
    const par = new Map(free.map((i) => [i, i]));
    const root = (i) => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
    for (const e of strong) if (par.has(e.a) && par.has(e.b)) { const a = root(e.a), b = root(e.b); if (a !== b) par.set(b, a); }
    const comps = new Map();
    for (const i of free) { const r = root(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); }
    const own = [];
    for (const m of comps.values()) {
      const votes = new Map();
      for (const e of all) {
        const mine = m.includes(e.a) ? e.a : m.includes(e.b) ? e.b : -1, o = mine === e.a ? e.b : e.a;
        if (mine < 0 || m.includes(o) || !side.has(o) || (sharedMod.has(o) && !e.reason.startsWith('moves '))) continue;
        // A tie into a chunk that several features share says nothing about which of them it means,
        // unless it names a line one of them owns.
        const x = e.reason.match(/^(?:uses|both add|both drop|both touch|defines|changes|moves) (.+)$/)?.[1];
        let c = null;
        if (cls.has(o) || pure.get(o)) c = side.get(o);
        // (A custom property is a token any rule may spend: the line that spends it owns nothing by it.)
        else if (x && !x.startsWith('--')) { const ls = new Set(linesOf.get(o).map((l, k) => (l.includes(x) ? label.get(o)[k] : null)).filter((v) => v != null)); if (ls.size === 1) c = [...ls][0]; }
        // (Nor does a tie to a shared module's roll-out make a piece part of the roll-out.)
        if (c != null && sharedCls.has(c) && !e.reason.startsWith('moves ')) c = null;
        if (c != null) votes.set(c, (votes.get(c) || 0) + e.confidence);
      }
      const best = [...votes].sort((x, y) => y[1] - x[1])[0];
      if (best) for (const i of m) side.set(i, best[0]);
      else own.push(m);
    }
    const parts = new Map(classes.map((c) => [c, []]));
    for (const i of idx) if (side.has(i)) parts.get(side.get(i)).push(i);
    const stood = classes.filter((c) => parts.get(c).length >= 2);
    if (stood.length < ANCHOR_MIN) return [idx];
    // An anchor nothing else stands with keeps to the biggest part; so does a lone unclaimed chunk.
    const main = stood.slice().sort((x, y) => parts.get(y).length - parts.get(x).length)[0];
    const out = stood.map((c) => parts.get(c));
    for (const c of stood) if (sharedCls.has(c)) for (const i of parts.get(c)) if (files[i].unitOf) passing.add(i);
    const mainPart = parts.get(main);
    for (const c of classes) if (!stood.includes(c)) mainPart.push(...parts.get(c));
    for (const m of own) {
      if (m.length >= 2) { out.push(m); continue; }
      // A lone chunk goes with the rest of its own file when that is here, else it stands alone.
      const tie = all.filter((e) => (e.a === m[0] || e.b === m[0]) && files[e.a].path === files[e.b].path).sort((x, y) => y.confidence - x.confidence)[0];
      const o = tie ? (tie.a === m[0] ? tie.b : tie.a) : -1;
      const home = out.find((p) => p.includes(o));
      // (Not into a shared module's roll-out, which passes through the file like a sweep.)
      if (home && !(side.has(o) && sharedCls.has(side.get(o)))) home.push(m[0]); else out.push(m);
    }
    return out;
  };
  if (typeof learn.debug === 'function') learn.debug({ files, edges: [...linkEvidence, ...heldEvidence.map((e) => ({ ...e, held: true }))] });
  let groups = [...buckets.values()].flatMap((idx) => splitWeakBridges(idx).flatMap((part) => cutThinBridges(part)).flatMap((part) => cutSharedChunks(part)).flatMap((part) => cutByAnchors(part)).map((part) => ({ idx: part })));
  // A hub that joined a feature which was then split in two goes with the side that takes up most of
  // its names (the long block of new styles with the markup that wears them), wherever the one tie
  // that brought it in happens to point.
  for (const d of hubsJoined) {
    if (files[d].add + files[d].del < 120) continue;
    const at = groups.find((g) => g.idx.includes(d)), votes = new Map();
    for (const h of nameHints) if (h.b === d) { const g = groups.find((x) => x.idx.includes(h.a)); if (g && find(h.a) === find(d)) votes.set(g, (votes.get(g) || 0) + 1); }
    const best = [...votes].sort((x, y) => y[1] - x[1])[0];
    if (best && at && best[0] !== at && best[1] >= 3 && best[1] >= 0.6 * [...votes.values()].reduce((t, v) => t + v, 0)) { at.idx = at.idx.filter((i) => i !== d); best[0].idx.push(d); }
  }
  groups = groups.filter((g) => g.idx.length);
  // A file whose chunks tie to nothing outside it stays whole. Splitting one file into several commits
  // needs a witness: another file that one of the pieces belongs with (the script's new call and the
  // style it uses). With none, the pieces are one person's pass over one file, and one commit.
  // Pieces of one file that a hard fact ties to each other are a job of their own, not leftovers of
  // the file's other work: a function whose signature changed and its changed call, or a name one
  // piece defines (a def, a const, a module-level NAME = …) and the other starts using.
  const definesName = (i, x) => definesNameIn(files[i], x);
  const ownJob = (g, callOnly) => g.idx.length >= 2 && linkEvidence.some((e) => { if (e.confidence < 0.86 || !g.idx.includes(e.a) || !g.idx.includes(e.b) || (callOnly && !e.reason.startsWith('changes '))) return false; if (e.reason.startsWith('changes ')) return true; const m = e.reason.match(/^(?:both add|uses) (\S+)$/); return !!m && (definesName(e.a, m[1]) || definesName(e.b, m[1])); });
  if (!learn.noWholeFile) {
    const pathsOf = (g) => new Set(g.idx.map((i) => files[i].path));
    const solo = new Map();
    for (const g of groups) { const ps = pathsOf(g); for (const p of ps) { const s = solo.get(p) || solo.set(p, { own: [], mixed: false }).get(p); if (ps.size === 1 && g.idx.every((i) => files[i].unitOf)) s.own.push(g); else s.mixed = true; } }
    for (const [, s] of solo) if (!s.mixed && s.own.length >= 2) { const [first, ...rest] = s.own; for (const g of rest) { first.idx.push(...g.idx); g.idx = []; } first.broad = first.idx.length >= 8; }
    // One file in just two pieces, one of them tied to other files and one to nothing: the lone
    // piece has no witness of its own, so the file goes whole with the feature it is part of.
    for (const [p, s] of solo) {
      if (!s.mixed || s.own.length !== 1 || !s.own[0].idx.length) continue;
      const others = groups.filter((g) => g !== s.own[0] && g.idx.some((i) => files[i].path === p));
      if (others.length !== 1) continue;
      const mine = others[0].idx.filter((i) => files[i].path === p);
      if (mine.every((i) => passing.has(i))) continue; // a sweep went through the file: no feature of it to join
      if (!mine.some((i) => files[i].home) && s.own[0].idx.length > 2) continue;
      // (In a stylesheet whose biggest chunk is the feature's new block of rules, two pieces or more
      // that restyle one part the feature's own chunks never name are a round of polish on that
      // part, not the feature's leftovers.)
      if (ownJob(s.own[0]) || s.own[0].idx.every((i) => ownPolish.has(i)) || s.own[0].idx.every((i) => cssCleanup.has(i)) || (/\.(s?css|less|sass|styl)$/i.test(p) && mine.some((i) => files[i].home && files[i].add >= 20 && !files[i].del) && polishOf(s.own[0].idx, mine))) continue;
      others[0].idx.push(...s.own[0].idx); s.own[0].idx = [];
    }
    // A short file (eight chunks at most) with two or more of its chunks in one feature and the rest
    // in lone pieces is the same case: none of the pieces has a witness, so the file goes whole.
    for (const [p, s] of solo) {
      const mine = s.own.filter((g) => g.idx.length);
      if (!s.mixed || mine.length < 1 || /\.(s?css|less|sass|styl)$/i.test(p)) continue;
      const all = files.filter((f) => f.path === p).length;
      const others = groups.filter((g) => !mine.includes(g) && g.idx.some((i) => files[i].path === p));
      if (others.length !== 1 || all > 8 || !others[0].idx.some((i) => files[i].path !== p) || others[0].idx.filter((i) => files[i].path === p).length < 2) continue;
      if (others[0].idx.every((i) => files[i].path !== p || passing.has(i))) continue;
      // Two pieces or more that a hard fact already ties to each other (a function and its changed
      // call, a constant and the code that reads it) are a job of their own, not a leftover.
      for (const g of mine) if (!ownJob(g, true)) { others[0].idx.push(...g.idx); g.idx = []; }
    }
    // The same with more pieces: a long file reworked from top to bottom, most of its chunks already
    // in one commit with the files that work came with, and a handful left over that tie only to
    // each other. They have no witness either, so they follow the bulk of their file. Not in a
    // stylesheet: what is left over there is as often a round of polish that stands on its own.
    for (const [p, s] of solo) {
      if (!s.mixed || !s.own.some((g) => g.idx.length) || /\.(s?css|less|sass|styl)$/i.test(p)) continue;
      const all = files.filter((f) => f.path === p).length;
      if (all < 12) continue;
      const host = groups.filter((g) => !s.own.includes(g)).map((g) => [g, g.idx.filter((i) => files[i].path === p).length]).sort((x, y) => y[1] - x[1])[0];
      if (host && host[1] >= all * 0.6) { for (const g of s.own) if (!(g.idx.length >= 3 && ownJob(g))) { host[0].idx.push(...g.idx); g.idx = []; } continue; }
      // Or the other way round: seven chunks in ten of the long file are still in pieces of its own, and only a few
      // chunks left with another file's feature. The pieces that stayed are the one pass over this
      // file that has no witness, and they are one commit.
      const mine = s.own.filter((g) => g.idx.length);
      const kept = mine.reduce((t, g) => t + g.idx.length, 0);
      // (Pieces that only take code out, tied to each other by what they drop, are a removal: that is
      // a job with its own name, not part of the pass.)
      const removal = (g) => g.idx.length >= 2 && g.idx.reduce((t, i) => t + files[i].del, 0) >= 3 * Math.max(1, g.idx.reduce((t, i) => t + files[i].add, 0)) && g.idx.some((i) => files[i].del >= 20 && !files[i].add) && [...linkEvidence, ...heldEvidence].some((e) => g.idx.includes(e.a) && g.idx.includes(e.b) && e.reason.startsWith('both drop '));
      if (mine.length >= 2 && kept >= all * 0.7) { const loose = mine.filter((g) => !removal(g)); if (loose.length >= 2) { const [first, ...rest] = loose; for (const g of rest) { first.idx.push(...g.idx); g.idx = []; } first.broad = first.idx.length >= 8; } }
    }
    // A stylesheet that a motion pass went through from top to bottom (half its chunks or more are
    // the pass) has had its round of polish: the few chunks left over that tie to no other file (a
    // hover shadow taken out beside the hover lift) are the same round, not commits of their own.
    for (const [p, s] of solo) {
      if (!/\.(s?css|less|sass|styl)$/i.test(p)) continue;
      const mine = s.own.filter((g) => g.idx.length);
      const pass = groups.find((g) => g.idx.length && g.idx.every((i) => motionPass.has(i)) && g.idx.some((i) => files[i].path === p));
      const all = files.filter((f) => f.path === p).length;
      if (!pass || pass.idx.filter((i) => files[i].path === p).length < all * 0.5) continue;
      for (const g of mine) if (g !== pass) { for (const i of g.idx) why[i].add('same kind of edit'); pass.idx.push(...g.idx); g.idx = []; }
    }
    groups = groups.filter((g) => g.idx.length);
  }
  if (!Array.isArray(learn.fixed)) {
    const pathsOf = (g) => new Set(g.idx.map((i) => files[i].path));
    const namesOf = (idx) => { const out = new Set(); for (const i of idx) if (sig[i]) for (const m of [sig[i].plus, sig[i].minus]) for (const t of m.keys()) if (t[0] === 'I') out.add(t); return out; };
    const moveInto = (g, to, reason) => { for (const i of g.idx) why[i].add(reason); to.idx.push(...g.idx); g.idx = []; };
    // Left-over pieces of a Go, Rust or Python file. When part of a file went into one commit with
    // other files and the rest tied to nothing outside the file, the rest is the same piece of work:
    // it joins that commit, as long as there is only one such commit to join.
    for (const g of groups) {
      const ps = [...pathsOf(g)];
      if (!g.idx.length || ps.length !== 1 || !/\.(go|rs|py)$/i.test(ps[0]) || !g.idx.every((i) => files[i].unitOf)) continue;
      if (ownJob(g)) continue;
      const mineOf = (h) => h.idx.filter((i) => files[i].path === ps[0]).length;
      const hosts = groups.filter((h) => h !== g && mineOf(h) && pathsOf(h).size >= 2).sort((x, y) => mineOf(y) - mineOf(x));
      if (!hosts.length || (hosts.length > 1 && mineOf(hosts[0]) === mineOf(hosts[1]))) continue;
      if (apart.size && g.idx.some((x) => hosts[0].idx.some((y) => apart.has(keyOf(x, y))))) continue;
      moveInto(g, hosts[0], 'same file');
    }
    groups = groups.filter((g) => g.idx.length);
    // Tests go with the code they test. A commit holding nothing but one test file's changes joins
    // the commit that changes the file it tests (commands_test.go with commands.go, test_types.py
    // with types.py); when that file is split over a few commits, the one sharing the most names.
    for (const g of groups) {
      const ps = [...pathsOf(g)].filter((p) => !CHANGELOG_FILE.test(p));
      if (!g.idx.length || ps.length !== 1) continue;
      const tested = testedBy(ps[0]);
      if (!tested) continue;
      const mine = namesOf(g.idx);
      const cands = groups.filter((h) => h !== g && h.idx.some((i) => tested(files[i].path)))
        .map((h) => ({ h, shared: [...namesOf(h.idx.filter((i) => tested(files[i].path)))].filter((t) => mine.has(t)).length, home: h.idx.some((i) => tested(files[i].path) && whole(i)) }))
        .sort((x, y) => y.shared - x.shared || Number(y.home) - Number(x.home));
      if (!cands.length || (cands.length > 1 && !cands[0].shared)) continue;
      if (apart.size && g.idx.some((x) => cands[0].h.idx.some((y) => apart.has(keyOf(x, y))))) continue;
      moveInto(g, cands[0].h, 'tests for this code');
    }
    groups = groups.filter((g) => g.idx.length);
    // A new test file that landed in a commit without the file it tests pulls that file in, when the
    // tested file is otherwise a commit of its own (tests/gitignore_skip_bom.rs with src/gitignore.rs).
    for (const g of groups) {
      for (const t of [...pathsOf(g)]) {
        const tested = testedBy(t);
        if (!tested || !g.idx.some((i) => files[i].path === t && isNew[i]) || g.idx.some((i) => tested(files[i].path))) continue;
        const src = groups.filter((h) => h !== g && h.idx.length && h.idx.every((i) => tested(files[i].path)));
        if (src.length !== 1 || (apart.size && g.idx.some((x) => src[0].idx.some((y) => apart.has(keyOf(x, y)))))) continue;
        moveInto(src[0], g, 'tests for this code');
      }
    }
    groups = groups.filter((g) => g.idx.length);
    // Go builds a file named x_windows.go only for Windows. Two such files for one platform, side by
    // side and each otherwise on its own, are one platform fix (key_windows.go with tty_windows.go).
    {
      const osOf = (p) => { const m = p.match(/^(.*?)[^/]*_(windows|linux|darwin|unix|freebsd|openbsd|netbsd|solaris|plan9|js|wasm|android|ios)(?:_[a-z0-9]+)?(?:_test)?\.go$/); return m ? m[1] + '\0' + m[2] : null; };
      const first = new Map();
      for (const g of groups) {
        const ps = [...pathsOf(g)], k = ps.length === 1 ? osOf(ps[0]) : null;
        if (!k) continue;
        const to = first.get(k);
        if (!to) { first.set(k, g); continue; }
        if (apart.size && g.idx.some((x) => to.idx.some((y) => apart.has(keyOf(x, y))))) continue;
        moveInto(g, to, 'same platform');
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // A changelog entry goes with the change it describes: the entry cites an issue the code or its
    // test cites too, names something in backticks that the code adds, or talks about the file by name.
    const changedText = (i) => (files[i].status === 'A' && files[i].content ? files[i].content.slice(0, 30000) : (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)).join('\n'));
    const logOnly = (g) => g.idx.length && g.idx.every((i) => CHANGELOG_FILE.test(files[i].path));
    const GENERIC_DIR = /^(src|lib|libs|crates?|tests?|core|main|mod|init|index|utils?|common|internal|pkg|cmd|docs?|examples?)$/;
    const isCodeUnit = (i) => !/\.(md|mdx|txt|rst|adoc)$/i.test(files[i].path) && !/(^|\/)(readme|licen[cs]e)/i.test(files[i].path) && !LOCK_FILE.test(files[i].path) && !isAsset(kinds[i]);
    const moves = [];
    for (const g of groups) {
      if (!logOnly(g)) continue;
      for (const u of g.idx) {
        const entry = (files[u].diff || '').split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++')).join('\n');
        const issues = new Set([...entry.matchAll(/(?:#|issues\/|pull\/|:(?:issue|pr):`)(\d{2,6})\b/g)].map((m) => m[1]));
        const ticks = new Set([...entry.matchAll(/`+([^`\n]{3,60})`+/g)].flatMap((m) => m[1].match(/[A-Za-z_][\w]*(?:-[A-Za-z0-9_]+)*/g) || []).filter((w) => w.length >= 5 || /[_A-Z-]/.test(w.slice(1)) && w.length >= 4));
        const words = new Set((entry.replace(/https?:\S+/g, ' ').toLowerCase().match(/[a-z][a-z0-9_]{4,}/g) || []).filter((w) => !STOPWORDS.has(w)));
        let best = null, bestScore = 0, tie = false;
        for (const h of groups) {
          if (h === g || !h.idx.length || logOnly(h)) continue;
          const code = h.idx.filter(isCodeUnit);
          if (!code.length) continue;
          const text = code.map(changedText).join('\n');
          let score = 0;
          for (const n of issues) if (new RegExp('(?:#|/|\\b[a-z]{1,2}|[-_])' + n + '\\b', 'i').test(text)) score += 3;
          for (const t of ticks) if (new RegExp('(?<![\\w-])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])').test(text)) score += 1;
          const stemsHere = new Set(code.flatMap((i) => { const segs = files[i].path.toLowerCase().replace(/\.[a-z0-9]+$/, '').split('/'); return segs.slice(-2).flatMap((x) => [x.replace(/^_+/, '')]); }).filter((x) => x.length >= 5 && !GENERIC_DIR.test(x)));
          for (const st of stemsHere) if (words.has(st) || words.has(st + 's') || (st.endsWith('s') && words.has(st.slice(0, -1)))) score += 1;
          if (score > bestScore) { bestScore = score; best = h; tie = false; } else if (score && score === bestScore) tie = true;
        }
        // Nothing named, and only one commit in the pile changes source code: the entry is about that one.
        if (!best) { const only = groups.filter((h) => h !== g && h.idx.length && !logOnly(h) && h.idx.some((i) => isCodeUnit(i) && CODE_FILE.test(files[i].path))); if (only.length === 1) best = only[0]; }
        if (best && !tie) moves.push([g, u, best]);
      }
    }
    for (const [g, u, to] of moves) { g.idx = g.idx.filter((i) => i !== u); to.idx.push(u); why[u].add('changelog entry for this change'); }
    groups = groups.filter((g) => g.idx.length);
  }
  // ---- Library habits (round 11): how a published package's history is usually cut. ----
  if (!Array.isArray(learn.fixed)) {
    const pathsOf = (g) => new Set(g.idx.map((i) => files[i].path));
    const blockedPair = (g, h) => apart.size && g.idx.some((x) => h.idx.some((y) => apart.has(keyOf(x, y))));
    const moveInto = (g, to, reason) => { if (g.idx.length && to.idx.length) linkEvidence.push({ a: g.idx[0], b: to.idx[0], confidence: 0.86, reason }); for (const i of g.idx) why[i].add(reason); to.idx.push(...g.idx); g.idx = []; };
    // A file that went through grouping whole can still be cut here: it becomes one unit per chunk,
    // the first in its old place and the rest at the end of the list. Returns the units' places, in
    // chunk order.
    const lateUnits = (i) => {
      const f = files[i], hs = f.hunks;
      const big = hs.reduce((b, h) => (h.add + h.del > b.add + b.del ? h : b), hs[0]);
      return hs.map((h, k) => {
        const u = { ...f, unitOf: f.path, hunk: h.id, at: k, home: h === big, units: hs.length, diff: h.head + '\n' + (h.all || h.lines).join('\n'), add: h.add, del: h.del, hunks: undefined };
        if (k === 0) { files[i] = u; return i; }
        files.push(u); why.push(new Set(why[i])); return files.length - 1;
      });
    };
    // Go modules: one dependency bump is one commit. go.mod and go.sum name the module on every line
    // they change, so their chunks sort themselves: chunks naming the same module are one bump,
    // and chunks with no module in common are separate bumps (x/sys and x/sync, each with its sums).
    // Modules bumped on neighbouring lines share a chunk and stay one commit.
    for (const g of [...groups]) {
      const mods = g.idx.filter((i) => !files[i].unitOf && files[i].status === 'M' && /(^|\/)go\.mod$/.test(files[i].path) && files[i].hunks?.length);
      for (const m of mods) {
        const sum = g.idx.find((i) => !files[i].unitOf && files[i].status === 'M' && files[i].path === files[m].path.replace(/go\.mod$/, 'go.sum') && files[i].hunks?.length);
        const nodes = [...files[m].hunks.map((h, k) => ({ of: m, k, h })), ...(sum != null ? files[sum].hunks.map((h, k) => ({ of: sum, k, h })) : [])];
        if (files[m].hunks.length < 2 || nodes.length > 40) continue;
        const modsOf = (h) => new Set((h.all || h.lines || []).filter((l) => /^[-+]/.test(l)).map((l) => l.slice(1).trim().match(/^(?:require\s+)?([\w.-]+\.[a-z]{2,}\/[^\s]+)\s+v\d/)?.[1]).filter(Boolean));
        const named = nodes.map((x) => modsOf(x.h));
        const par = nodes.map((_, k) => k), root = (k) => (par[k] === k ? k : (par[k] = root(par[k])));
        for (let a = 0; a < nodes.length; a++) for (let b = a + 1; b < nodes.length; b++) if ([...named[a]].some((x) => named[b].has(x))) par[root(b)] = root(a);
        const comps = new Map();
        nodes.forEach((x, k) => { const r = root(k); (comps.get(r) || comps.set(r, []).get(r)).push(x); });
        // A bump is a module the project asks for itself. Lines marked "// indirect" only follow one
        // (glamour moves, and termenv and goldmark move with it), so chunks holding nothing but those,
        // and sums with no go.mod line of their own, stay with the biggest bump.
        const direct = (x) => x.of === m && (x.h.all || x.h.lines || []).some((l) => /^[-+]\s*(?:require\s+)?[\w.-]+\.[a-z]{2,}\/\S+\s+v\d/.test(l) && !/\/\/\s*indirect/.test(l));
        const parts = [...comps.values()].filter((c) => c.some(direct)).sort((a, b) => b.length - a.length);
        const loose = [...comps.values()].filter((c) => !c.some(direct)).flat();
        if (parts.length < 2 || parts.length > 6) continue;
        const at = new Map([[m, lateUnits(m)]]); if (sum != null) at.set(sum, lateUnits(sum));
        const idxOf = (x) => at.get(x.of)[x.k];
        const mine = new Set([...at.values()].flat());
        g.idx = [...g.idx.filter((i) => !mine.has(i)), ...[...parts[0], ...loose].map(idxOf)];
        for (const c of parts.slice(1)) groups.push({ idx: c.map(idxOf) });
      }
    }
    // A release is its own commit. A manifest whose version line changed in one chunk and something
    // else in another (a dependency added, a script renamed) is two changes: the version line goes
    // out on its own, or stays with the changelog it was released with while the rest leaves.
    {
      const VERSION_LINE = /^\s*"version"\s*:\s*"[^"]+",?\s*$|^\s*version\s*=\s*"[^"]+"\s*$/;
      const versionOnly = (h) => { const ch = (h.all || h.lines || []).filter((l) => /^[-+]/.test(l)); return ch.length === 2 && ch.every((l) => VERSION_LINE.test(l.slice(1))) && ch[0][0] !== ch[1][0]; };
      const newVersions = new Set(files.flatMap((f) => (f.diff || '').split('\n').filter((l) => l[0] === '+' && VERSION_LINE.test(l.slice(1))).map((l) => l.match(/"([^"]+)"[,\s]*$/)?.[1])).filter(Boolean));
      for (const g of [...groups]) for (const i of [...g.idx]) {
        const f = files[i];
        if (f.unitOf || f.status !== 'M' || !/^(package\.json|Cargo\.toml|pyproject\.toml)$/.test(path.basename(f.path)) || !f.hunks || f.hunks.length < 2 || f.hunks.length > 40) continue;
        const ver = f.hunks.filter(versionOnly);
        if (ver.length !== 1 || !/^@@ -[1-9]\d?,/.test(ver[0].head)) continue;
        const released = [...why[i]].includes('one release');
        // Not a second change: a chunk that only re-saved whitespace, or (in a release) one that
        // moves a sibling package's range along to the version that package was just given.
        const changedIn = (h) => (h.all || h.lines || []).filter((l) => /^[-+]/.test(l));
        const blank = (h) => { const ch = changedIn(h); return ch.filter((l) => l[0] === '-').map((l) => l.slice(1).trim()).join('\n') === ch.filter((l) => l[0] === '+').map((l) => l.slice(1).trim()).join('\n'); };
        const follows = (h) => { const ch = changedIn(h), key = (l) => l.slice(1).match(/^\s*"([^"]+)"\s*:/)?.[1]; const minus = ch.filter((l) => l[0] === '-'), plus = ch.filter((l) => l[0] === '+'); return released && minus.length === plus.length && plus.every((l, k) => key(l) && key(l) === key(minus[k]) && (/"workspace:/.test(l) || newVersions.has(l.match(/(\d+\.\d+\.\d+[\w.-]*)"/)?.[1]))); };
        if (f.hunks.every((h) => h === ver[0] || blank(h) || follows(h))) continue;
        const unit = (h, at, home) => ({ ...f, unitOf: f.path, hunk: h.id, at, home, units: f.hunks.length, diff: h.head + '\n' + (h.all || h.lines).join('\n'), add: h.add, del: h.del, hunks: undefined });
        const stays = released ? f.hunks.filter((h) => h !== ver[0] && (blank(h) || follows(h))) : [];
        const rest = f.hunks.filter((h) => h !== ver[0] && !stays.includes(h));
        const big = rest.reduce((b, h) => (h.add + h.del > b.add + b.del ? h : b), rest[0]);
        const restIdx = [];
        rest.forEach((h, k) => { const u = unit(h, f.hunks.indexOf(h), h === big); if (k === 0) { files[i] = u; restIdx.push(i); } else { files.push(u); why.push(new Set(why[i])); restIdx.push(files.length - 1); } });
        files.push(unit(ver[0], f.hunks.indexOf(ver[0]), false)); why.push(new Set(released ? why[i] : []));
        const verIdx = files.length - 1;
        for (const h of stays) { files.push(unit(h, f.hunks.indexOf(h), false)); why.push(new Set(why[verIdx])); g.idx.push(files.length - 1); }
        if (released) { g.idx = g.idx.filter((k) => k !== i); g.idx.push(verIdx); for (const k of restIdx) why[k] = new Set(); groups.push({ idx: restIdx }); }
        else { g.idx.push(...restIdx.slice(1)); groups.push({ idx: [verIdx] }); }
      }
    }
    // A new package is wired into the workspace in the same commit: the root manifest gains a build
    // script for it, tsconfig a path, the parent package an export. A commit of nothing but config
    // files whose new lines spell out the new package's folder (or its name) joins the package.
    {
      const CONFIG = /\.(json|ya?ml|toml)$|(^|\/)[\w.-]*\.(config|conf)\.[cm]?[jt]s$/i;
      const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const h of groups) {
        const man = h.idx.find((i) => files[i].status === 'A' && /^(package\.json|Cargo\.toml|pyproject\.toml)$/.test(path.basename(files[i].path)) && files[i].path.split('/').length >= 3);
        if (man == null) continue;
        const dir = path.posix.dirname(files[man].path);
        const name = ((files[man].content || '').match(/^\s*"?name"?\s*[:=]\s*"([^"]{6,})"/m) || [])[1];
        // The folder said as one word, the way scripts name it: packages/preact/utils -> preact-utils.
        const segs = dir.split('/');
        const slugs = [...new Set([segs.at(-1), segs.slice(-2).join('-')])].filter((x) => x.includes('-') && x.length >= 8);
        for (const g of groups) {
          if (g === h || !g.idx.length || !g.idx.every((i) => files[i].status === 'M' && (CONFIG.test(files[i].path) || LOCK_FILE.test(files[i].path)) && !coll[i])) continue;
          if (blockedPair(g, h)) continue;
          // Chunk by chunk: the root manifest may bump a dependency for another commit in the same pile.
          for (const i of [...g.idx]) {
            if (LOCK_FILE.test(files[i].path)) continue;
            const at = path.posix.dirname(files[i].path), base = at === '.' ? '' : at + '/';
            if (!dir.startsWith(base)) continue;
            const rel = dir.slice(base.length);
            const saysIt = (ls) => { const added = ls.filter((l) => l[0] === '+' && !l.startsWith('+++')).join('\n'); return (rel.length >= 5 && new RegExp(`(^|[^\\w-])${esc(rel)}(/|["'\\s]|$)`, 'm').test(added)) || (!!name && added.includes(`"${name}"`)) || slugs.some((x) => new RegExp(`(^|[^\\w-])${esc(x)}([^\\w-]|$)`, 'm').test(added)); };
            const hs = files[i].hunks && !files[i].unitOf ? files[i].hunks : null;
            const votes = hs ? hs.map((x) => saysIt(x.all || x.lines)) : [saysIt((files[i].diff || '').split('\n'))];
            if (!votes.some(Boolean)) continue;
            const move = (k) => { g.idx = g.idx.filter((x) => x !== k); if (h.idx.length) linkEvidence.push({ a: k, b: h.idx[0], confidence: 0.86, reason: 'new package' }); h.idx.push(k); why[k].add('new package'); };
            if (votes.every(Boolean)) move(i);
            else { const at2 = lateUnits(i); g.idx.push(...at2.slice(1)); at2.forEach((k, n2) => { if (votes[n2]) move(k); }); }
          }
        }
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // A Cargo feature and the code behind it are one change: Cargo.toml gains `arbitrary = [...]`,
    // and the Rust that is compiled only under feature = "arbitrary" arrives with it.
    {
      const addedOf = (i) => (files[i].status === 'A' && files[i].content ? files[i].content.split('\n') : (files[i].hunks && !files[i].unitOf ? files[i].hunks.flatMap((x) => x.all || x.lines) : (files[i].diff || '').split('\n')).filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1)));
      const declared = new Map();
      for (const g of groups) for (const i of g.idx) if (/(^|\/)Cargo\.toml$/.test(files[i].path) && files[i].status === 'M') for (const l of addedOf(i)) { const m = l.match(/^([a-z][\w-]{3,})\s*=\s*[[{"]/); if (m) declared.set(m[1], g); }
      if (declared.size) for (const g of groups) {
        if (!g.idx.length || !g.idx.every((i) => /\.rs$/.test(files[i].path))) continue;
        const used = new Set(g.idx.flatMap((i) => addedOf(i).flatMap((l) => [...l.matchAll(/feature\s*=\s*"([\w-]+)"/g)].map((m) => m[1]))));
        const hosts = [...new Set([...used].map((x) => declared.get(x)).filter((h) => h && h !== g && h.idx.length))];
        if (hosts.length === 1 && !blockedPair(g, hosts[0])) moveInto(g, hosts[0], `uses ${[...used].find((x) => declared.get(x) === hosts[0])}`);
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // A workspace lock file left on its own (pnpm-lock.yaml at the root, the manifest beside it
    // untouched) was rewritten because manifests under it changed: it joins the one commit that
    // changes those manifests.
    for (const g of groups) {
      const ps = [...pathsOf(g)];
      if (ps.length !== 1 || !/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|uv\.lock|poetry\.lock)$/.test(ps[0])) continue;
      const root = ps[0].includes('/') ? ps[0].slice(0, ps[0].lastIndexOf('/') + 1) : '';
      const manifest = (q) => q.startsWith(root) && /^(package\.json|Cargo\.toml|pyproject\.toml)$/.test(path.basename(q));
      const count = (h) => new Set(h.idx.filter((i) => files[i].status !== 'D' && manifest(files[i].path)).map((i) => files[i].path)).size;
      const hosts = groups.filter((h) => h !== g && count(h)).sort((x, y) => count(y) - count(x));
      if (!hosts.length || (hosts.length > 1 && count(hosts[0]) < 2 * count(hosts[1])) || blockedPair(g, hosts[0])) continue;
      moveInto(g, hosts[0], 'manifest and lock');
    }
    groups = groups.filter((g) => g.idx.length);
    // Pieces of one Go, Rust or Python file that each ended up a commit of their own, tied to no
    // other file, are one pass over that module: they go out together.
    {
      const lone = new Map();
      for (const g of groups) { const ps = [...pathsOf(g)]; if (ps.length === 1 && /\.(go|rs|py)$/i.test(ps[0]) && g.idx.every((i) => files[i].unitOf)) (lone.get(ps[0]) || lone.set(ps[0], []).get(ps[0])).push(g); }
      for (const gs of lone.values()) { if (gs.length < 2) continue; gs.sort((a, b) => b.idx.length - a.idx.length); for (const g of gs.slice(1)) if (!blockedPair(g, gs[0])) moveInto(g, gs[0], 'same file'); }
      groups = groups.filter((g) => g.idx.length);
    }
    // A tested module is committed whole more often than not. Pieces of one source file left in a
    // commit of their own (alone, or with nothing but that file's tests) join the commit that holds
    // most of the file, when that commit also changes the file's tests: the tests vouch that the
    // file is one unit of work there, which a page script touched by three features never has.
    {
      const testsOf = (q, p_) => { const t = testedBy(q); if (t) return t(p_); if (!isTestPath(q) || !/\.[cm]?[jt]sx?$/.test(q)) return false; const m = q.match(/^(.*?)(?:tests?|__tests__|spec)\//); const b = path.basename(p_).replace(/\.[cm]?[jt]sx?$/, ''); return !!m && p_.startsWith(m[1]) && path.basename(q).replace(/[._-](test|spec)\.[cm]?[jt]sx?$/, '').replace(/\.[cm]?[jt]sx?$/, '') === b; };
      for (const g of groups) {
        if (!g.idx.length) continue;
        const ps = [...pathsOf(g)];
        const srcs = ps.filter((q) => CODE_FILE.test(q) && !isTestPath(q) && !testedBy(q));
        if (srcs.length !== 1 || !g.idx.every((i) => files[i].unitOf || files[i].path !== srcs[0])) continue;
        const p_ = srcs[0];
        if (!ps.every((q) => q === p_ || testsOf(q, p_))) continue;
        const mineOf = (h) => h.idx.filter((i) => files[i].path === p_).length;
        const hosts = groups.filter((h) => h !== g && mineOf(h) && h.idx.some((i) => files[i].path !== p_ && testsOf(files[i].path, p_))).sort((x, y) => mineOf(y) - mineOf(x));
        if (!hosts.length || (hosts.length > 1 && mineOf(hosts[0]) === mineOf(hosts[1])) || blockedPair(g, hosts[0])) continue;
        // Only when the host is about this file too: its other code would make this a different job.
        if (hosts[0].idx.some((i) => files[i].path !== p_ && CODE_FILE.test(files[i].path) && !testsOf(files[i].path, p_) && !isTestPath(files[i].path))) continue;
        moveInto(g, hosts[0], 'same file');
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // Spelling fixes are one sweep. A commit whose every changed line swaps one misspelt word for
    // its correction (inteded -> intended, in a comment, a string or prose) or drops a doubled word
    // ("to to") is a typo fix, and the typo fixes of a pile go out together.
    {
      const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, x) => [x]); for (let y = 1; y <= b.length; y++) d[0][y] = y; for (let x = 1; x <= a.length; x++) for (let y = 1; y <= b.length; y++) d[x][y] = Math.min(d[x - 1][y] + 1, d[x][y - 1] + 1, d[x - 1][y - 1] + (a[x - 1] === b[y - 1] ? 0 : 1), x > 1 && y > 1 && a[x - 1] === b[y - 2] && a[x - 2] === b[y - 1] ? d[x - 2][y - 2] + 1 : 99); return d[a.length][b.length]; };
      const typoPair = (minus, plus, proseFile) => {
        const a = minus.trim().split(/\s+/), b = plus.trim().split(/\s+/);
        if (a.length === b.length + 1) { const k = a.findIndex((w, x) => w !== b[x]); return k > 0 && a[k] === a[k - 1] && a.slice(k + 1).join(' ') === b.slice(k).join(' '); } // a doubled word
        if (a.length !== b.length) return false;
        const diff = a.map((w, x) => x).filter((x) => a[x] !== b[x]);
        if (diff.length !== 1) return false;
        const core = (w) => w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
        const x = core(a[diff[0]]), y = core(b[diff[0]]);
        if (!/^[A-Za-z]{5,}$/.test(x) || !/^[A-Za-z]{5,}$/.test(y) || x.toLowerCase() === y.toLowerCase() || a[diff[0]].replace(x, '') !== b[diff[0]].replace(y, '')) return false;
        // Not a plural or a tense changing, and not a name: a word in running text.
        if (x + 's' === y || y + 's' === x || /[a-z][A-Z]|_/.test(x) || lev(x.toLowerCase(), y.toLowerCase()) > 2 || x[0].toLowerCase() !== y[0].toLowerCase()) return false;
        const inComment = /^\s*(\/\/|\/\*|\*|#|<!--|--\s|;;|"""|''')/.test(minus);
        const before = a.slice(0, diff[0]).join(' ');
        const inString = ((before.match(/['"`]/g) || []).length % 2) === 1;
        return proseFile || inComment || inString ? [x, y] : false;
      };
      const fixed = [];
      const typoUnit = (i) => {
        const f = files[i];
        if (f.status !== 'M' || f.binary || coll[i] || LOCK_FILE.test(f.path) || isAsset(kinds[i] ?? kindOf(f.path))) return false;
        const proseFile = /\.(md|mdx|markdown|rst|adoc|txt)$/i.test(f.path);
        const blocks = f.hunks && !f.unitOf ? f.hunks.map((h) => h.all || h.lines) : [(f.diff || '').split('\n')];
        let pairs = 0;
        for (const ls of blocks) {
          const minus = ls.filter((l) => l[0] === '-' && !l.startsWith('---')).map((l) => l.slice(1)), plus = ls.filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
          if (!minus.length || minus.length !== plus.length || minus.length > 4) return false;
          for (let k = 0; k < minus.length; k++) { const t = typoPair(minus[k], plus[k], proseFile); if (!t) return false; if (Array.isArray(t)) fixed.push(t); pairs++; }
        }
        return pairs > 0;
      };
      const typos = groups.filter((g) => g.idx.length && g.idx.every(typoUnit));
      if (typos.length >= 2) {
        const [first, ...rest] = typos;
        for (const g of rest) if (!blockedPair(g, first)) moveInto(g, first, 'spelling fixes');
        for (const i of first.idx) why[i].add('spelling fixes');
        first.typos = [...new Map(fixed.map(([x, y]) => [x.toLowerCase() + '>' + y.toLowerCase(), [x, y]])).values()];
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // One word swapped for another across the code is one change, however it is spelt in each place:
    // 'Hono is cool' -> 'Hono is hot', HONOISCOOL -> HONOISHOT, hono-is-cool -> hono-is-hot. Each
    // changed line is cut down to the letters that differ; the same swap in three files or more is
    // a sweep, and the commits made mostly of it go out as one.
    {
      const swapsIn = (i) => {
        const f = files[i], out = new Map();
        if (f.status !== 'M' || f.binary || coll[i] || LOCK_FILE.test(f.path)) return { out, lines: 0 };
        const blocks = f.hunks && !f.unitOf ? f.hunks.map((h) => h.all || h.lines) : [(f.diff || '').split('\n')];
        let lines = 0;
        for (const ls of blocks) {
          const minus = ls.filter((l) => l[0] === '-' && !l.startsWith('---')).map((l) => l.slice(1)), plus = ls.filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
          lines += Math.max(minus.length, plus.length);
          if (minus.length !== plus.length) continue;
          for (let k = 0; k < minus.length; k++) {
            const a = minus[k], b = plus[k];
            let p_ = 0; while (p_ < a.length && p_ < b.length && a[p_] === b[p_]) p_++;
            let q = 0; while (q < a.length - p_ && q < b.length - p_ && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
            const x = a.slice(p_, a.length - q).toLowerCase(), y = b.slice(p_, b.length - q).toLowerCase();
            if (/^[a-z]{2,24}$/.test(x) && /^[a-z]{2,24}$/.test(y) && x.length + y.length >= 6) out.set(x + '>' + y, (out.get(x + '>' + y) || 0) + 1);
          }
        }
        return { out, lines };
      };
      const per = new Map(), seenIn = new Map();
      for (const g of groups) for (const i of g.idx) { const s = swapsIn(i); per.set(i, s); for (const [k, c] of s.out) { const e = seenIn.get(k) || seenIn.set(k, { paths: new Set(), n: 0 }).get(k); e.paths.add(files[i].path); e.n += c; } }
      for (const [k, e] of seenIn) {
        if (e.paths.size < 3 || e.n < 4) continue;
        const swept = (i) => { const s = per.get(i), c = s ? s.out.get(k) || 0 : 0; return c > 0 && c * 3 >= s.lines; };
        const hit = groups.filter((g) => g.idx.length && g.idx.filter(swept).length * 2 >= g.idx.length);
        if (hit.length < 2) continue;
        const [first, ...rest] = hit.sort((a, b) => b.idx.length - a.idx.length);
        for (const g of rest) if (!blockedPair(g, first)) moveInto(g, first, 'same edit');
        first.swap = first.swap || k.split('>');
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // A lint pass is one change. Lines that gain, lose or reword a linter's own marker (//nolint:gosec,
    // eslint-disable-next-line, # noqa, @ts-expect-error, #[allow(..)]) were written for the linter;
    // when three files or more carry such lines, the commits built around them are one clean-up.
    {
      const LINT = /\/\/\s?nolint\b|\beslint-(?:disable|enable)\b|\bbiome-ignore\b|#\s*noqa\b|#\s*type:\s*ignore\b|@ts-(?:ignore|expect-error|nocheck)\b|#!?\[(?:allow|expect)\(|\brubocop:(?:disable|enable)\b|\bpylint:\s*disable\b|\bNOLINT\b|\bprettier-ignore\b|\bstylelint-disable\b/;
      const marked = (i) => {
        const f = files[i];
        if (f.status !== 'M' || f.binary || coll[i] || LOCK_FILE.test(f.path) || !CODE_FILE.test(f.path)) return false;
        const ls = (f.hunks && !f.unitOf ? f.hunks.flatMap((h) => h.all || h.lines) : (f.diff || '').split('\n')).filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
        const hits = ls.filter((l) => LINT.test(l));
        if (!hits.length) return false;
        // The marker itself must be what changed: a line that only moved with its marker says nothing.
        const minus = new Set(ls.filter((l) => l[0] === '-').map((l) => l.slice(1).trim())), plus = new Set(ls.filter((l) => l[0] === '+').map((l) => l.slice(1).trim()));
        return hits.some((l) => !(l[0] === '-' ? plus : minus).has(l.slice(1).trim()));
      };
      const flagged = new Set(groups.flatMap((g) => g.idx.filter(marked)));
      if (new Set([...flagged].map((i) => files[i].path)).size >= 3) {
        const hit = groups.filter((g) => g.idx.length && g.idx.filter((i) => flagged.has(i)).length * 4 >= g.idx.length).sort((a, b) => b.idx.length - a.idx.length);
        if (hit.length >= 2) {
          for (const g of hit.slice(1)) if (!blockedPair(g, hit[0])) moveInto(g, hit[0], 'lint pass');
          hit[0].lint = true;
          // The other pieces of the files it went through are the same pass.
          const mine = pathsOf(hit[0]);
          for (const g of groups) if (g !== hit[0] && g.idx.length && g.idx.every((i) => files[i].unitOf && mine.has(files[i].path)) && !blockedPair(g, hit[0])) moveInto(g, hit[0], 'lint pass');
        }
        groups = groups.filter((g) => g.idx.length);
      }
    }
    // One call taken up everywhere is one change: every bare `return err` becoming
    // fmt.Errorf("...: %w", err), every message wrapped in _( ). A call that edits in five files or
    // more each gain, and that sits on at least half of the lines those edits add, is the point of
    // them; the commits made mostly of such edits go out as one.
    {
      const KEYWORD = /^(if|for|while|switch|catch|return|function|typeof|await|new|def|class|elif|with|print|super|func|fn|match|assert|range|len|require|import)$/;
      const callsOn = (ls) => { const c = new Map(); for (const l of ls) for (const m of new Set([...l.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\.)?[A-Za-z_$][\w$]*)\(/g)].map((x) => x[1]))) if (!KEYWORD.test(m)) c.set(m, (c.get(m) || 0) + 1); return c; };
      const gains = new Map(), per = new Map();
      for (const g of groups) for (const i of g.idx) {
        const f = files[i];
        if (f.status !== 'M' || f.binary || coll[i] || !CODE_FILE.test(f.path) || /\.(html?|liquid)$/i.test(f.path)) continue;
        const ls = (f.hunks && !f.unitOf ? f.hunks.flatMap((h) => h.all || h.lines) : (f.diff || '').split('\n')).filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
        const plus = ls.filter((l) => l[0] === '+').map((l) => l.slice(1)).filter((l) => l.trim()), minus = ls.filter((l) => l[0] === '-').map((l) => l.slice(1));
        if (!plus.length || !minus.length) continue;
        const pc = callsOn(plus), mc = callsOn(minus), mine = new Set();
        for (const [c, k] of pc) if (k > (mc.get(c) || 0) && k * 2 >= plus.length) { mine.add(c); (gains.get(c) || gains.set(c, new Set()).get(c)).add(f.path); }
        per.set(i, mine);
      }
      for (const [c, paths] of [...gains].sort((a, b) => b[1].size - a[1].size)) {
        if (paths.size < 5) continue;
        const hit = groups.filter((g) => g.idx.length && g.idx.filter((i) => per.get(i)?.has(c)).length * 2 >= g.idx.length).sort((a, b) => b.idx.length - a.idx.length);
        if (!hit.length) continue;
        if (!hit[0].call) hit[0].call = c;
        for (const g of hit.slice(1)) if (!blockedPair(g, hit[0])) moveInto(g, hit[0], `uses ${c}`);
        const mine = pathsOf(hit[0]);
        // The line that brings the call into a file is part of taking it up there: a chunk of one or
        // two new import lines, one of them for this call, goes with the sweep and not with whatever
        // else its other line serves.
        if (/^[A-Za-z_$][\w$]*$/.test(c)) {
          const named = new RegExp('^\\+\\s*(?:import\\b[^\'"]*|(?:const|let|var)\\s*\\{[^}]*)(?<![\\w$.])' + c.replace(/\$/g, '\\$') + '(?![\\w$])');
          for (const g of groups) {
            if (g === hit[0] || !g.idx.length) continue;
            const take = g.idx.filter((i) => {
              if (!files[i].unitOf || !mine.has(files[i].path) || files[i].del || files[i].add > 2) return false;
              const ls = (files[i].diff || '').split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++'));
              return ls.length && ls.every((l) => /^\+\s*(import\b|(?:const|let|var)\s.*=\s*require\()/.test(l)) && ls.some((l) => named.test(l));
            });
            if (!take.length || blockedPair({ idx: take }, hit[0])) continue;
            g.idx = g.idx.filter((i) => !take.includes(i));
            for (const i of take) { why[i].add(`uses ${c}`); hit[0].idx.push(i); }
          }
        }
        for (const i of hit[0].idx) passing.add(i);
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // The same setting changed in each sibling is one change: every package's package.json gets a
    // new "types" path, both skins a new $table-header-border. Config and variable files of one
    // name (or side by side with one extension), each still a commit of its own, that give a new
    // value to the same key go out together.
    {
      const KEYED = /\.(json|ya?ml|toml|ini|properties|s[ac]ss|less|css)$/i;
      const keysOf = (i) => {
        const f = files[i], minus = new Set(), plus = new Set();
        const styles = /\.(s[ac]ss|less|css)$/i.test(f.path);
        const ls = f.hunks && !f.unitOf ? f.hunks.flatMap((h) => h.all || h.lines) : (f.diff || '').split('\n');
        for (const l of ls) {
          if (!/^[-+]/.test(l) || /^(\+\+\+|---)/.test(l)) continue;
          const k = styles ? l.slice(1).match(/^\s*(\$[\w-]{6,}|--[\w-]{6,})\s*:/)?.[1] : l.slice(1).match(/^\s*"?([A-Za-z_@][\w.@/-]{3,})"?\s*[:=]\s*\S/)?.[1];
          if (k && !/^(version|name|description|integrity|resolved|checksum)$/.test(k)) (l[0] === '-' ? minus : plus).add(k.replace(/^\$|^--/, ''));
        }
        return new Set([...minus].filter((k) => plus.has(k)));
      };
      const solo = groups.filter((g) => g.idx.length && g.idx.every((i) => KEYED.test(files[i].path) && !LOCK_FILE.test(files[i].path) && files[i].status === 'M' && !coll[i]) && new Set(g.idx.map((i) => path.extname(files[i].path))).size === 1);
      const keys = new Map(solo.map((g) => [g, new Set(g.idx.flatMap((i) => [...keysOf(i)]))]));
      const pathOf = new Map(solo.map((g) => [g, [...pathsOf(g)]]));
      // A setting that leaves one config file and lands, letter for letter, in another of its kind
      // (a dependency moved from one package to the one that uses it) was moved, not dropped and added.
      const linesOf = (g, sign) => new Set(g.idx.flatMap((i) => (files[i].hunks && !files[i].unitOf ? files[i].hunks.flatMap((h) => h.all || h.lines) : (files[i].diff || '').split('\n')).filter((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1).trim().replace(/,$/, '')).filter((l) => l.length >= 16 && /^"?[\w.@/$-]{3,}"?\s*[:=]\s*\S/.test(l))));
      const gone = new Map(solo.map((g) => [g, linesOf(g, '-')])), came = new Map(solo.map((g) => [g, linesOf(g, '+')]));
      const movedBetween = (a, b) => [...gone.get(a)].some((l) => came.get(b).has(l) && !came.get(a).has(l) && !gone.get(b).has(l));
      const alike = (a, b) => [...a].some((x) => b.has(x) || [...b].some((y) => (x.length >= 10 && y.endsWith('-' + x)) || (y.length >= 10 && x.endsWith('-' + y))));
      for (let a = 0; a < solo.length; a++) for (let b = a + 1; b < solo.length; b++) {
        let ga = solo[a], gb = solo[b];
        const pa = pathOf.get(ga)[0], pb = pathOf.get(gb)[0];
        const siblings = pathOf.get(ga).some((x) => pathOf.get(gb).some((y) => x !== y && (path.basename(x) === path.basename(y) || (path.dirname(x) === path.dirname(y) && path.extname(x) === path.extname(y)))));
        const moved = path.extname(pa) === path.extname(pb) && !/\.(s[ac]ss|less|css)$/i.test(pa) && (movedBetween(ga, gb) || movedBetween(gb, ga));
        if (!(siblings && alike(keys.get(ga), keys.get(gb))) && !moved) continue;
        while (ga.into) ga = ga.into; while (gb.into) gb = gb.into;
        if (ga === gb || blockedPair(ga, gb)) continue;
        moveInto(gb, ga, 'same edit'); gb.into = ga;
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // The same sentence written twice is one change: an option explained in the README and again,
    // word for word, in the doc comment above its type. A long line of prose (not code) added in
    // two commits, and in no third, joins them.
    {
      const sentences = (i) => {
        const out = new Set();
        const text = files[i].status === 'A' && files[i].content ? files[i].content.slice(0, 30000).split('\n') : (files[i].diff || '').split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
        for (const l of text) {
          const t = l.replace(/^\s*(?:\/\/+|\/\*+|\*+|#+|<!--|>|-)\s?/, '').replace(/\s*(?:\*\/|-->|\\)\s*$/, '').trim();
          if (t.length < 48 || t.split(/\s+/).length < 8) continue;
          const letters = t.replace(/[^A-Za-z ]/g, '').length;
          if (letters < t.length * 0.8 || /[;{}=]|^\s*(import|export|const|let|var|return|if|for)\b/.test(t)) continue;
          out.add(t);
        }
        return out;
      };
      const where = new Map();
      groups.forEach((g, k) => { if (g.idx.some((i) => coll[i] || LOCK_FILE.test(files[i].path) || CHANGELOG_FILE.test(files[i].path))) return; for (const i of g.idx) for (const t of sentences(i)) (where.get(t) || where.set(t, new Set()).get(t)).add(k); });
      const pairs = new Map();
      for (const ks of where.values()) if (ks.size === 2) { const [a, b] = [...ks].sort((x, y) => x - y); pairs.set(a + ':' + b, [a, b]); }
      for (const [a, b] of pairs.values()) {
        let ga = groups[a], gb = groups[b];
        while (ga.into) ga = ga.into; while (gb.into) gb = gb.into;
        if (ga === gb || blockedPair(ga, gb)) continue;
        const [to, from] = ga.idx.length >= gb.idx.length ? [ga, gb] : [gb, ga];
        moveInto(from, to, 'same sentence'); from.into = to;
      }
      groups = groups.filter((g) => g.idx.length);
    }
    // Tests and docs go with the code they are about. A commit holding only tests, or only one
    // docs page, that found no code of its own is read once more for the names its changed lines
    // use: a name that the changed code of exactly one other commit uses too (and no third) says
    // which change it tests or documents. Test files vote one by one, a docs page chunk by chunk
    // (the README gains a section for one feature and an option for another).
    {
      const DOC = /\.(md|mdx|markdown|rst|adoc|txt)$/i;
      const isDoc = (q) => DOC.test(q) && !CHANGELOG_FILE.test(q) && !collectionOf(q) && !/(^|\/)\.changeset\//.test(q);
      const isTestFile = (q) => isTestPath(q) || /_test\.go$|(^|\/)tests?\/[^/]+\.(rs|py|go|rb)$|(^|\/)test_[\w]+\.py$|(^|\/)__snapshots__\/|\.snap$/i.test(q);
      const idNames = (text) => { const s = signalsOf({ status: 'M', path: 'x', diff: text }); return new Set(s ? [...s.plus.keys(), ...s.minus.keys()].filter((t) => t[0] === 'I') : []); };
      const unitText = (i) => (files[i].status === 'A' && files[i].content ? files[i].content.slice(0, 30000).split('\n').map((l) => '+' + l).join('\n') : files[i].diff || '');
      const isCode = (i) => CODE_FILE.test(files[i].path) && !isTestFile(files[i].path) && !/\.(html?|liquid)$/i.test(files[i].path) && files[i].status !== 'D';
      const codeNames = new Map();
      const namesOfGroup = (h) => { if (!codeNames.has(h)) { const s = new Set(); for (const i of h.idx) if (isCode(i)) for (const t of idNames(unitText(i))) s.add(t); codeNames.set(h, s); } return codeNames.get(h); };
      // A docs page only counts names the code brings in new: prose mentions old names all the time.
      const plusNames = (text) => { const s = signalsOf({ status: 'M', path: 'x', diff: text }); return new Set(s ? [...s.plus.keys()].filter((t) => t[0] === 'I' && !oldNames.has(t)) : []); };
      const hostFor = (names, self) => {
        const hosts = groups.filter((h) => h !== self && h.idx.length && h.idx.some(isCode));
        const score = new Map();
        for (const t of names) { const hs = hosts.filter((h) => namesOfGroup(h).has(t)); if (hs.length === 1) score.set(hs[0], (score.get(hs[0]) || 0) + 1); }
        const ranked = [...score].sort((a, b) => b[1] - a[1]);
        return ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : null;
      };
      // With no name pointing at one commit alone, a name the pile brings in new still points
      // somewhere: at the commit where most of the chunks using it sit (a field added to the app's
      // state shows up in every snapshot, and in the dozen chunks of the feature that reads it).
      // Names are read raw here (fromSelection, lock_id), as written, whatever words they are made of.
      const RAW = /[A-Za-z_$][\w$]*/g, shaped_ = (x) => x.length >= 6 && /[a-z0-9][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/.test(x);
      let seenBefore = null;
      const wasThere = (x) => {
        if (!seenBefore) { seenBefore = new Set(); for (const f of input) { if (f.status === 'A') continue; const ls = f.hunks ? f.hunks.flatMap((h) => h.all || h.lines) : (f.diff || '').split('\n'); for (const l of ls) if (l[0] !== '+' && !l.startsWith('@@')) for (const m of l.matchAll(RAW)) seenBefore.add(m[0]); } }
        return seenBefore.has(x);
      };
      const rawNames = (text) => { const out = new Set(); for (const l of text.split('\n')) if (l[0] === '+' && !l.startsWith('+++')) for (const m of l.matchAll(RAW)) if (shaped_(m[0])) out.add(m[0]); return out; };
      const unitNames = new Map();
      const namesOfUnit = (i) => { if (!unitNames.has(i)) unitNames.set(i, rawNames(unitText(i))); return unitNames.get(i); };
      const leanFor = (mine, self) => {
        const fresh = [...new Set(mine.flatMap((i) => [...namesOfUnit(i)]))].filter((x) => !wasThere(x));
        if (!fresh.length) return null;
        const hosts = groups.filter((h) => h !== self && h.idx.length && h.idx.some(isCode));
        const ranked = hosts.map((h) => [h, h.idx.filter((i) => isCode(i) && fresh.some((t) => namesOfUnit(i).has(t))).length]).filter(([, c]) => c).sort((a, b) => b[1] - a[1]);
        return ranked.length && (ranked.length === 1 || ranked[0][1] >= 2 * ranked[1][1]) ? ranked[0][0] : null;
      };
      const partNames = new Map();
      const partsOfUnit = (i) => { if (!partNames.has(i)) partNames.set(i, idNames(unitText(i))); return partNames.get(i); };
      const leanParts = (names, self) => {
        const fresh = [...names].filter((t) => !oldNames.has(t));
        if (!fresh.length) return null;
        const hosts = groups.filter((h) => h !== self && h.idx.length && h.idx.some(isCode));
        const ranked = hosts.map((h) => [h, h.idx.filter((i) => isCode(i) && fresh.some((t) => partsOfUnit(i).has(t))).length]).filter(([, c]) => c).sort((a, b) => b[1] - a[1]);
        return ranked.length && (ranked.length === 1 || ranked[0][1] >= 2 * ranked[1][1]) ? ranked[0][0] : null;
      };
      const plans = [];
      for (const g of groups) {
        const ps = [...pathsOf(g)];
        if (!g.idx.length || g.idx.some((i) => files[i].status === 'D')) continue;
        if (ps.every(isTestFile)) {
          for (const p_ of ps) {
            const mine = g.idx.filter((i) => files[i].path === p_);
            const names = new Set(mine.flatMap((i) => [...idNames(unitText(i))]));
            const to = hostFor(names, g) || leanFor(mine, g) || leanParts(names, g);
            if (to && !blockedPair(g, to)) plans.push({ g, mine, to, reason: 'tests for this code' });
          }
        } else if (ps.length === 1 && isDoc(ps[0]) && g.idx.length === 1 && !files[g.idx[0]].unitOf && files[g.idx[0]].status === 'M') {
          const i = g.idx[0], f = files[i], hs = f.hunks && f.hunks.length >= 2 && f.hunks.length <= 40 ? f.hunks : null;
          if (!hs) { const to = hostFor(plusNames(unitText(i)), g); if (to && !blockedPair(g, to)) plans.push({ g, mine: [i], to, reason: 'documents it' }); continue; }
          const votes = hs.map((h) => hostFor(plusNames(h.head + '\n' + (h.all || h.lines).join('\n')), g));
          if (!votes.some(Boolean)) continue;
          if (votes.every((v) => v === votes[0])) { if (!blockedPair(g, votes[0])) plans.push({ g, mine: [i], to: votes[0], reason: 'documents it' }); continue; }
          plans.push({ g, split: i, votes });
        }
      }
      // A package's own README (packages/core/README.md), changed with code of that package in just
      // one other commit, documents that change.
      for (const g of groups) {
        const ps = [...pathsOf(g)];
        if (ps.length !== 1 || !/(^|\/)readme(\.(md|markdown|mdx|rst|txt|adoc))?$/i.test(ps[0]) || !ps[0].includes('/') || plans.some((pl) => pl.g === g) || g.idx.some((i) => files[i].status === 'D')) continue;
        const root = ps[0].slice(0, ps[0].lastIndexOf('/') + 1);
        const under = (h) => h.idx.filter((i) => isCode(i) && files[i].path.startsWith(root)).length;
        const hosts = groups.filter((h) => h !== g && under(h)).sort((x, y) => under(y) - under(x));
        if (hosts.length && (hosts.length === 1 || under(hosts[0]) > under(hosts[1])) && !blockedPair(g, hosts[0])) plans.push({ g, mine: [...g.idx], to: hosts[0], reason: 'documents it' });
      }
      for (const pl of plans) {
        if (pl.split == null) { pl.g.idx = pl.g.idx.filter((i) => !pl.mine.includes(i)); if (pl.to.idx.length) linkEvidence.push({ a: pl.mine[0], b: pl.to.idx[0], confidence: 0.86, reason: pl.reason }); pl.to.idx.push(...pl.mine); for (const i of pl.mine) why[i].add(pl.reason); continue; }
        // The page's chunks go separate ways: each to the change it names, the rest stays the page's own edit.
        const i = pl.split, f = files[i], hs = f.hunks;
        const stay = hs.filter((_, k) => !pl.votes[k]);
        const big = (stay.length ? stay : hs).reduce((b, h) => (h.add + h.del > b.add + b.del ? h : b), (stay.length ? stay : hs)[0]);
        pl.g.idx = [];
        hs.forEach((h, k) => {
          const u = { ...f, unitOf: f.path, hunk: h.id, at: k, home: h === big, units: hs.length, diff: h.head + '\n' + (h.all || h.lines).join('\n'), add: h.add, del: h.del, hunks: undefined };
          let at = i; if (k === 0) files[i] = u; else { files.push(u); why.push(new Set()); at = files.length - 1; }
          if (pl.votes[k]) { if (pl.votes[k].idx.length) linkEvidence.push({ a: at, b: pl.votes[k].idx[0], confidence: 0.86, reason: 'documents it' }); pl.votes[k].idx.push(at); why[at] = new Set(['documents it']); } else pl.g.idx.push(at);
        });
      }
      groups = groups.filter((g) => g.idx.length);
    }
  }
  // ---- Round 17: whole-pile shapes read after everything else has had its say. ----
  const mergeGroups17 = (to, from, reason) => {
    if (to === from || !from.idx.length) return;
    if (to.idx.length) linkEvidence.push({ a: from.idx[0], b: to.idx[0], confidence: 0.9, reason });
    for (const i of from.idx) why[i].add(reason);
    to.idx.push(...from.idx); from.idx = [];
  };
  // A project's first commit: nothing in the pile was there before (every file is new), the pile
  // sets a project up (a manifest, a README or ignore rules at the top), and the code hangs together
  // (most of the new source already sits in one group, tied by imports). The manifest, the notes,
  // the server and the fonts are then not six small additions but the one initial commit.
  if (!Array.isArray(learn.fixed) && groups.length >= 2 && input.length >= 4 && input.every((f) => f.status === 'A' && !f.from)) {
    const setup = (p) => !p.includes('/') && (/^(package\.json|Cargo\.toml|go\.mod|pyproject\.toml|Gemfile|composer\.json|setup\.py|requirements\.txt)$/.test(p) || /^readme(\.\w+)?$/i.test(p) || p === '.gitignore');
    const code = (p) => /\.(m?[jt]sx?|cjs|py|go|rs|rb|php|swift|kt|java|c|cc|cpp|h|cs|html?|s?css|sass|less|vue|svelte)$/i.test(p);
    const big = groups.reduce((b, g) => (g.idx.length > b.idx.length ? g : b), groups[0]);
    const codeAll = new Set(input.filter((f) => code(f.path)).map((f) => f.path));
    const codeBig = new Set(big.idx.map((i) => files[i].path).filter((p) => codeAll.has(p)));
    if (input.filter((f) => setup(f.path)).length >= 2 && codeAll.size >= 2 && codeBig.size >= 2 && codeBig.size >= codeAll.size * 0.6) {
      for (const g of groups) if (g !== big) mergeGroups17(big, g, 'first commit');
      groups = groups.filter((g) => g.idx.length);
    }
  }
  // Self-contained copies side by side: several new folders under one parent, each with a page of its
  // own to open (prototypes/flip-book/index.html, prototypes/book-3d/index.html) and each carrying
  // its own copy of files the others carry too (sound.js, audio/land-1.mp3, vendor/three.module.min.js).
  // The same name in two of them is a copy, not a tie: each folder is one piece of work with the
  // code, sounds and notes inside it, however alike the copies read. Only folders that are wholly
  // new in this pile, three files or more each, sharing two paths or more with a sibling.
  const folderUnit = new Map();
  if (!Array.isArray(learn.fixed) && groups.length >= 2) {
    const fresh = (f) => f.status === 'A' && !f.from && !f.unitOf;
    const under = new Map(); // folder -> every unit index under it
    files.forEach((f, i) => { const parts = f.path.split('/'); for (let d = 1; d < parts.length; d++) { const dir = parts.slice(0, d).join('/'); if (!under.has(dir)) under.set(dir, []); under.get(dir).push(i); } });
    const kids = new Map(); // parent -> child folders
    for (const dir of under.keys()) { const cut = dir.lastIndexOf('/'); const parent = cut < 0 ? '' : dir.slice(0, cut); if (!kids.has(parent)) kids.set(parent, []); kids.get(parent).push(dir); }
    const taken = new Set();
    for (const [, dirs] of [...kids].sort((a, b) => a[0].split('/').length - b[0].split('/').length)) {
      const whole = dirs.filter((d) => { const ix = under.get(d); return ix.length >= 3 && ix.every((i) => fresh(files[i]) && !taken.has(i)) && ix.some((i) => files[i].path === `${d}/index.html`); });
      if (whole.length < 2) continue;
      const rel = new Map(whole.map((d) => [d, new Set(under.get(d).map((i) => files[i].path.slice(d.length + 1)))]));
      const units = whole.filter((d) => whole.some((o) => o !== d && [...rel.get(d)].filter((p) => p !== 'index.html' && rel.get(o).has(p)).length >= 2));
      if (units.length < 2) continue;
      for (const d of units) {
        const ix = new Set(under.get(d));
        for (const g of groups) g.idx = g.idx.filter((i) => !ix.has(i));
        const idx = [...ix];
        for (const i of idx) { taken.add(i); why[i].add('one folder'); folderUnit.set(i, d); }
        for (let k = 1; k < idx.length; k++) linkEvidence.push({ a: idx[0], b: idx[k], confidence: 0.9, reason: 'one folder' });
        groups.push({ idx });
      }
      groups = groups.filter((g) => g.idx.length);
    }
  }
  // Pictures and icons taken out with nothing else to say why (no line stops pointing at them, no
  // entry leaves with them) are one clear-out, wherever they sat: four icons from one folder, a
  // card image from another, a PNG beside the re-saved photos. Only groups made of nothing but
  // media give their deleted files up; a removal that travels with code or an entry stays there.
  if (!Array.isArray(learn.fixed)) {
    const media = (f) => !f.unitOf && /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|webm|mov)$/i.test(f.path);
    const from = groups.filter((g) => g.idx.every((i) => media(files[i])) && g.idx.some((i) => files[i].status === 'D'));
    const gone = from.flatMap((g) => g.idx.filter((i) => files[i].status === 'D'));
    if (from.length >= 2 && gone.length >= 3) {
      const to = from.reduce((b, g) => (g.idx.filter((i) => files[i].status === 'D').length > b.idx.filter((i) => files[i].status === 'D').length ? g : b), from[0]);
      const keep = to.idx.filter((i) => files[i].status !== 'D');
      if (!keep.length) {
        for (const g of from) if (g !== to) { const d = g.idx.filter((i) => files[i].status === 'D'); g.idx = g.idx.filter((i) => files[i].status !== 'D'); if (d.length) { linkEvidence.push({ a: d[0], b: to.idx[0], confidence: 0.86, reason: 'removed together' }); to.idx.push(...d); for (const i of d) why[i].add('removed together'); } }
        groups = groups.filter((g) => g.idx.length);
      }
    }
  }
  // A data file that keeps facts about a picture or a clip (its size, a version stamp) and changes
  // them in the same sitting the file itself is saved again: the few lines sit under the media's
  // own path. Left alone so far, the data file goes with that media.
  if (!Array.isArray(learn.fixed)) {
    for (const g of groups) {
      if (g.idx.length !== 1) continue;
      const f = files[g.idx[0]];
      if (f.unitOf || f.status !== 'M' || !/\.(json|ya?ml|toml)$/i.test(f.path) || f.add + f.del > 12 || !f.diff) continue;
      const homes = groups.filter((h) => h !== g && h.idx.some((i) => { const m = files[i]; return !m.unitOf && m.status === 'M' && m.binary && /\.(png|jpe?g|gif|webp|avif|mp4|webm|mov)$/i.test(m.path) && new RegExp(`["'\\s/]${m.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\\s]`).test(f.diff); }));
      if (homes.length === 1) mergeGroups17(homes[0], g, 'describes the saved media');
    }
    groups = groups.filter((g) => g.idx.length);
  }
  // One script cut into several: the big file goes, and the line that pulled it in (a <script src>,
  // an import) now pulls three new files or more in its place. The deleted file, the new files that
  // line names and the line itself are the split. Another new file that rode along in the same
  // commit without being pulled in there (a checking script that merely mentions one of the split's
  // functions) is its own work, with whatever ties to it and to nothing of the split: its data
  // file, the manifest script that runs it.
  if (!Array.isArray(learn.fixed)) {
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pulls = (line, p) => new RegExp(`['"\`(/]${esc(path.basename(p))}['"\`)?#]`).test(line) || new RegExp(`['"\`]${esc(p)}['"\`]`).test(line);
    const codeFile = (f) => !f.binary && /\.(m?[jt]sx?|cjs|py|rb|go|rs|php|s?css|less|sass)$/i.test(f.path);
    for (let d = 0; d < files.length; d++) {
      const D = files[d];
      if (D.unitOf || D.status !== 'D' || !codeFile(D) || D.del < 100) continue;
      const G = groups.find((g) => g.idx.includes(d));
      if (!G || G.idx.length < 6) continue;
      const fresh = G.idx.filter((i) => !files[i].unitOf && files[i].status === 'A' && codeFile(files[i]));
      // Every chunk that stops naming the deleted file is part of the split (the page's script
      // tags, each test that read the old file), and so is each new file such a chunk names instead.
      let core = null, wide = false;
      const mine = new Set([d]);
      for (const m of G.idx) {
        if (m === d || files[m].status !== 'M' || files[m].binary) continue;
        const ls = (files[m].diff || '').split('\n');
        if (!ls.some((l) => l[0] === '-' && !l.startsWith('---') && pulls(l, D.path))) continue;
        const added = ls.filter((l) => l[0] === '+' && !l.startsWith('+++'));
        const named = fresh.filter((i) => added.some((l) => pulls(l, files[i].path)));
        if (named.length >= 3) wide = true;
        mine.add(m); for (const i of named) mine.add(i);
      }
      if (wide) core = mine;
      if (!core) continue;
      // A new file that arrives with a new test of its own name (recap.js with recap.test.js, while
      // the split's other tests only change the path they load) was written in this sitting, not
      // cut from the old file: it is new work that the same line happens to pull in.
      const written = new Set([...core].filter((i) => i !== d && files[i].status === 'A' && files.some((t, k) => k !== i && t.status === 'A' && !t.unitOf && testedBy(t.path)?.(files[i].path))));
      if (written.size && written.size * 3 <= fresh.length) for (const i of written) core.delete(i); else written.clear();
      const inG = new Set(G.idx);
      const edges = [...linkEvidence, ...heldEvidence].filter((e) => inG.has(e.a) && inG.has(e.b) && e.confidence >= MIN_GROUP_LINK_EVIDENCE);
      const near = (i) => edges.filter((e) => e.a === i || e.b === i).map((e) => ({ k: e.a === i ? e.b : e.a, reason: e.reason }));
      // A test or a namesake of one of the split's files stays with it.
      const seeds = fresh.filter((i) => !core.has(i) && (written.has(i) || !near(i).some(({ k, reason }) => core.has(k) && /^(tests it|same name|imports new file|includes new file)$/.test(reason))));
      const taken = new Set();
      for (const s0 of seeds) {
        if (taken.has(s0)) continue;
        const part = new Set([s0]), queue = [s0];
        while (queue.length) {
          const i = queue.pop();
          for (const { k } of near(i)) {
            if (part.has(k) || core.has(k) || taken.has(k)) continue;
            // Tied to the split as well (and not itself a new file that rode along): it stays.
            if (!seeds.includes(k) && near(k).some(({ k: o }) => core.has(o))) continue;
            part.add(k); queue.push(k);
          }
        }
        for (const i of part) taken.add(i);
        if (part.size < G.idx.length) { G.idx = G.idx.filter((i) => !part.has(i)); groups.push({ idx: [...part] }); }
      }
      for (const i of core) why[i].add('one file split up');
    }
  }
  // A style rule whose own comment says which script it works with ("the slide out runs from
  // paintPanel (commit-view.js)", "tree.js keeps the rows") belongs with that script's change, not
  // with the round of polish going through the sheet. One changed script named, by its file name,
  // in a comment the chunk adds; the chunk goes to the commit holding most of that script.
  if (!Array.isArray(learn.fixed)) {
    const scripts = [...new Set(files.filter((f) => f.status === 'M' && /\.(m?[jt]sx?|cjs)$/i.test(f.path)).map((f) => f.path))];
    for (const g of [...groups]) for (const i of [...g.idx]) {
      const f = files[i];
      if (!f.unitOf || !/\.(s?css|less|sass)$/i.test(f.path) || g.idx.length < 2) continue;
      const notes = (f.diff || '').split('\n').filter((l) => l[0] === '+' && /\/\*|\*\/|^\+\s*\*|^\+\s*\/\//.test(l)).join('\n');
      if (!notes) continue;
      const named = scripts.filter((p) => new RegExp(`(^|[^\\w./-])${path.basename(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`).test(notes));
      if (named.length !== 1 || g.idx.some((k) => files[k].path === named[0])) continue;
      const host = groups.filter((h) => h !== g).map((h) => [h, h.idx.filter((k) => files[k].path === named[0]).length]).sort((a, b) => b[1] - a[1])[0];
      if (!host || !host[1]) continue;
      g.idx = g.idx.filter((k) => k !== i); host[0].idx.push(i); why[i].add('named in its comment');
      linkEvidence.push({ a: i, b: host[0].idx[0], confidence: 0.86, reason: 'named in its comment' });
    }
    groups = groups.filter((g) => g.idx.length);
  }
  // A state a script now puts on an element, and the rule that styles it: the sheet gains
  // `.toast.is-in { … }` while a new line of one script says both `toast` and `is-in`. State names are
  // as plain as names get, so the pair has to match, in one commit only, and the style chunk has
  // to be sitting with nothing but other stylesheet chunks (a pass through the sheet) so far.
  // The script's line has to be code: a comment that mentions the pair (notes on a rule like this
  // one) puts no state on anything.
  if (!Array.isArray(learn.fixed)) {
    const isSheet = (f) => /\.(s?css|less|sass)$/i.test(f.path);
    const addedOf = (i) => (files[i].diff || '').split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
    const word = (x) => new RegExp(`(^|[^\\w-])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`);
    for (const g of [...groups]) {
      if (g.idx.length < 2 || !g.idx.every((i) => files[i].unitOf && isSheet(files[i]))) continue;
      for (const i of [...g.idx]) {
        const pairs = [];
        const was = (files[i].diff || '').split('\n').filter((l) => l[0] === '-').join('\n');
        for (const l of addedOf(i)) for (const m of l.matchAll(/\.([a-z][\w-]{2,})(?:\.|:not\(\.)((?:is|has)-[a-z][\w-]*)/g)) if (!was.includes(m[0])) pairs.push([m[1], m[2]]);
        // The same for a custom property: the rule starts reading var(--sx) and one script starts
        // setting it (style.setProperty('--sx', …)). However short the name, that pair is one change.
        const reads = [...new Set(addedOf(i).flatMap((l) => [...l.matchAll(/var\(\s*(--[a-z][\w-]*)/gi)].map((m) => m[1])))].filter((t) => !new RegExp(t + '(?![\\w-])').test(was));
        if (reads.length) {
          const sets = (k, t) => !isSheet(files[k]) && !files[k].binary && files[k].status !== 'D' && addedOf(k).some((x) => new RegExp('setProperty\\(\\s*[\'"`]' + t + '[\'"`]').test(x));
          const declared = (t) => files.some((f, k) => isSheet(f) && addedOf(k).concat((f.diff || '').split('\n').filter((l) => l[0] === '-' || l[0] === ' ')).some((x) => new RegExp('(^|[^\\w-(])' + t + '\\s*:').test(x)));
          const mine = reads.filter((t) => !declared(t));
          const setters = groups.filter((h) => h !== g && h.idx.some((k) => mine.some((t) => sets(k, t))));
          if (mine.length && setters.length === 1) {
            g.idx = g.idx.filter((k) => k !== i); setters[0].idx.push(i); why[i].add('reads what the script sets');
            linkEvidence.push({ a: i, b: setters[0].idx[0], confidence: 0.86, reason: 'reads what the script sets' });
            continue;
          }
        }
        // A leftover rule for one family of classes (.pal-wrap, where the palette's classes all begin
        // pal-) goes with the one commit whose script lines name two or more classes of that family
        // (.pal-list, .pal-input): the part that script draws. (A change of hundreds of lines names
        // every family there is, and counts for none.) Not a chunk of a pass through the sheet,
        // nor one of an edit repeated across it.
        if (!motionPass.has(i) && !recoloured.has(i) && !cssCleanup.has(i) && !sassMove.has(i) && !a11yPass.has(i) && !sweep.has(i) && !why[i].has('same edit')) {
          const sels = (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)).map((l) => (l.includes('{') ? l.slice(1, l.indexOf('{')) : /,\s*$/.test(l) ? l.slice(1) : ''));
          const fams = new Set(sels.flatMap((x) => [...x.matchAll(/\.([a-z][a-z0-9]*)(?:-[a-z0-9-]+)?(?![\w-])/gi)].map((m) => m[1].toLowerCase())).filter((x) => !/^(is|has|no|js)$/.test(x)));
          if (fams.size === 1) {
            const fam = [...fams][0], re = new RegExp(`(?:^|[^\\w-])(${fam}(?:-[a-z0-9]+)+)(?![\\w-])`, 'gi');
            const named = (h) => new Set(h.idx.filter((k) => !isSheet(files[k]) && !files[k].binary && files[k].add + files[k].del <= 150 && /\.(m?[jt]sx?|cjs|vue|svelte|html?|liquid)$/i.test(files[k].path)).flatMap((k) => (files[k].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)).flatMap((l) => [...l.matchAll(re)].map((m) => m[1].toLowerCase())))).size;
            // (A commit whose script starts naming the rule's very class has the better claim; two of
            // those, and nobody does. A class the scripts only keep using, on lines changed for
            // something else, is an element that was already there being touched up: no tie.)
            const own = new Set(sels.flatMap((x) => [...x.matchAll(/\.([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?![\w-])/gi)].map((m) => m[1].toLowerCase())).filter((x) => !/^(is|has|no|js)-/.test(x)));
            const says = (h, sign) => h.idx.some((k) => !isSheet(files[k]) && !files[k].binary && (files[k].diff || '').split('\n').some((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l) && [...own].some((x) => word(x).test(l))));
            const exact = groups.filter((h) => h !== g && says(h, '+') && !says(h, '-'));
            const kept = groups.some((h) => h !== g && says(h, '+') && says(h, '-'));
            const hostsF = exact.length ? (exact.length === 1 ? exact : []) : kept ? [] : groups.filter((h) => h !== g && named(h) >= 2);
            if (hostsF.length === 1) {
              g.idx = g.idx.filter((k) => k !== i); hostsF[0].idx.push(i); why[i].add(`styles ${fam}`);
              linkEvidence.push({ a: i, b: hostsF[0].idx[0], confidence: 0.84, reason: `styles ${fam}` });
              continue;
            }
          }
        }
        if (!pairs.length) continue;
        const hosts = groups.filter((h) => h !== g && h.idx.some((k) => !isSheet(files[k]) && !files[k].binary && files[k].status !== 'D' && pairs.some(([b, st]) => addedOf(k).some((x) => !/^\s*(\/\/|\/\*|\*\s)/.test(x) && word(st).test(x) && word(b).test(x)))));
        if (hosts.length !== 1) continue;
        g.idx = g.idx.filter((k) => k !== i); hosts[0].idx.push(i); why[i].add('styles its new state');
        linkEvidence.push({ a: i, b: hosts[0].idx[0], confidence: 0.86, reason: 'styles its new state' });
      }
    }
    groups = groups.filter((g) => g.idx.length);
  }
  // A piece of machinery built into one long file: one chunk writes it (thirty new lines or more:
  // a patcher, a cache, a queue) and the chunks around the file take it up, each adding a function
  // that chunk declares, a marker it brings in (a data- attribute, an underscored field), a field
  // it starts keeping, or a call to a function whose parameters it changed. Eight chunks or more
  // tied that way, three in ten of the file's, are a job with its own witness inside the file.
  // When four chunks or more use none of it, one of them a piece of work in its own right (fifteen
  // new lines), they are the file's other work, and the two are separate commits. A file where
  // everything left over is a line here and there stays whole: that is one rework and its fallout.
  if (!Array.isArray(learn.fixed) && !learn.noWholeFile) {
    for (let g of [...groups]) {
      if (g.idx.length < 10) continue;
      const tally = new Map(); for (const i of g.idx) if (files[i].unitOf) tally.set(files[i].path, (tally.get(files[i].path) || 0) + 1);
      const [p, mineN] = [...tally].sort((x, y) => y[1] - x[1])[0] || [];
      if (!p || mineN < 10 || g.idx.length - mineN > 2 || !CODE_FILE.test(p) || /\.(html?|liquid)$/i.test(p)) continue;
      const all = g.idx; g = { idx: all.filter((i) => files[i].path === p), whole: g };
      const linesOf = (i, re) => (files[i].diff || '').split('\n').slice(1).filter((l) => re.test(l) && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1));
      const tokensOf = (ls) => new Set(ls.flatMap((l) => l.match(/[A-Za-z_$][\w$]*(?:-[A-Za-z_][\w$]*)*/g) || []));
      const old = tokensOf(files.flatMap((f, i) => (f.unitOf === p ? linesOf(i, /^[- ]/) : [])));
      const added = new Map(g.idx.map((i) => [i, linesOf(i, /^\+/)]));
      const oldText = files.flatMap((f, i) => (f.unitOf === p ? linesOf(i, /^[- ]/) : [])).join('\n');
      const marker = (t) => /^data-[a-z]/.test(t) || /^_{1,2}[a-z]/.test(t);
      const par = new Map(g.idx.map((i) => [i, i]));
      const top = (i) => (par.get(i) === i ? i : (par.set(i, top(par.get(i))), par.get(i)));
      const makers = g.idx.filter((i) => files[i].add >= 30);
      for (const d of makers) {
        const mine = added.get(d), count = new Map();
        for (const l of mine) for (const t of l.match(/[A-Za-z_$][\w$]*(?:-[A-Za-z_][\w$]*)*/g) || []) count.set(t, (count.get(t) || 0) + 1);
        const names = new Set(mine.flatMap((l) => [...l.matchAll(/\b(?:function\*?|def|fn|func)\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/g)].map((m) => m[1] || m[2])).filter((t) => !old.has(t) && t.length >= 4));
        const gone = (i) => tokensOf(linesOf(i, /^-/));
        { const was = gone(d); for (const [t, c] of count) if (marker(t) && c >= 2 && !was.has(t)) names.add(t); }
        // A field it starts keeping (cs.flip, set and read in the new code, spelled nowhere in the old) is its
        // own too, and so is a function whose parameters it changes: a call that changes with it follows.
        const fields = new Set(); { const c2 = new Map(); for (const l of mine) for (const m of l.matchAll(/\b[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\b(?!\s*\()/g)) c2.set(m[0], (c2.get(m[0]) || 0) + 1); for (const [t, c] of c2) if (c >= 2 && !oldText.includes(t) && mine.some((l) => { const at = l.indexOf(t + ' = '); return at >= 0 && l[at + t.length + 3] !== '='; })) fields.add(t); }
        const resigned = new Set(); { const sigs = (ls) => new Map(ls.flatMap((l) => [...l.matchAll(/\bfunction\*?\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\))/g)].map((m) => [m[1], m[2]]))); const was = sigs(linesOf(d, /^-/)); for (const [x, ps] of sigs(mine)) if (was.has(x) && was.get(x) !== ps) resigned.add(x); }
        if (!names.size && !fields.size && !resigned.size) continue;
        for (const u of g.idx) {
          if (u === d) continue;
          const toks = tokensOf(added.get(u)), was = gone(u);
          // (a plain word counts only where it is called: patch(…), not "patch" in a sentence)
          if ([...names].some((t) => toks.has(t) && !was.has(t) && (/[^a-z]/.test(t) || added.get(u).some((l) => new RegExp('(^|[^.\\w$])' + t.replace(/\$/g, '\\$') + '\\(').test(l))))) par.set(top(u), top(d));
          else if ([...fields].some((t) => added.get(u).some((l) => l.includes(t))) || [...resigned].some((x) => { const re = new RegExp('(^|[^.\\w$])' + x.replace(/\$/g, '\\$') + '\\('); return added.get(u).some((l) => re.test(l)) && linesOf(u, /^-/).some((l) => re.test(l)); })) par.set(top(u), top(d));
        }
      }
      const comps = new Map();
      for (const i of g.idx) (comps.get(top(i)) || comps.set(top(i), []).get(top(i))).push(i);
      const jobs = [...comps.values()].filter((c) => c.length >= 8 && c.length * 10 >= g.idx.length * 3 && c.some((i) => makers.includes(i)));
      const rest = g.idx.length - jobs.reduce((t, c) => t + c.length, 0);
      const inJob = new Set(jobs.flat());
      if (!jobs.length || rest < 4 || !g.idx.some((i) => !inJob.has(i) && files[i].add >= 15)) continue;
      for (const c of jobs) { const part = new Set(c); g.whole.idx = g.whole.idx.filter((i) => !part.has(i)); for (const i of c) why[i].add('built and used together'); groups.push({ idx: c }); }
    }
  }
  // A redesign takes the old styles out with the markup that wore them. When one commit spread over
  // other files holds most of what leaves a stylesheet (half of its removed lines or more, forty at
  // least), the sheet's leftover chunks that only take lines away are the tail of the same clear-out:
  // rules for the same parts that no line elsewhere happened to name.
  if (!Array.isArray(learn.fixed)) {
    const SHEET = /\.(s?css|less|sass|styl)$/i;
    for (const p of new Set(files.filter((f) => f.unitOf && SHEET.test(f.path)).map((f) => f.path))) {
      const total = files.reduce((t, f) => t + (f.path === p ? f.del : 0), 0);
      const held = (g) => g.idx.reduce((t, i) => t + (files[i].path === p && files[i].add * 3 <= files[i].add + files[i].del ? files[i].del : 0), 0);
      const host = groups.filter((g) => g.idx.some((i) => files[i].path !== p)).sort((x, y) => held(y) - held(x))[0];
      if (!host || held(host) < 40 || held(host) * 2 < total) continue;
      for (const g of groups) {
        if (g === host || !g.idx.every((i) => files[i].path === p && restOf.has(i))) continue;
        const tail = g.idx.filter((i) => files[i].del && files[i].add * 3 <= files[i].add + files[i].del);
        if (!tail.length) continue;
        g.idx = g.idx.filter((i) => !tail.includes(i)); host.idx.push(...tail);
        for (const i of tail) why[i].add('same clear-out');
      }
    }
  }
  groups = groups.filter((g) => g.idx.length);
  // A mode taken out of the app: the lines that switched on a setting of the reader's (a media
  // query on prefers-color-scheme, a [data-theme="dark"] selector) leave in chunk after chunk, and
  // no line anywhere puts that switch back. Four chunks or more that take such lines out, and add
  // no more than they remove, are one removal wherever they sit: the block of dark tokens at the
  // top of the sheet, a one-line override far below, the meta tag in the page's head. The blank
  // lines left behind in the same file, taken out in chunks of their own, go with it. Read last,
  // and chunk by chunk: a feature that lost its dark rules keeps everything else it had.
  const retiredMode = new Set(); let retiredSaid = '';
  if (!Array.isArray(learn.fixed)) {
    const switchesIn = (l) => {
      const out = new Set();
      if (/@media|\bmedia\s*=/.test(l)) for (const m of l.matchAll(/\(\s*(prefers-[a-z-]+)\s*:/g)) out.add(m[1]);
      for (const m of l.matchAll(/\[(data-[a-z][\w-]*)(?:[~|^$*]?=[^\]]*)?\]/g)) out.add(m[1]);
      return out;
    };
    const linesOf = (f, sign) => (f.diff || '').split('\n').filter((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1));
    const units = groups.flatMap((g) => g.idx).filter((i) => !files[i].binary && files[i].diff);
    const dropped = new Map(), kept = new Set();
    for (const i of units) {
      for (const l of linesOf(files[i], '+')) { for (const m of l.matchAll(/\b(prefers-[a-z-]+|data-[a-z][\w-]*)\b/g)) kept.add(m[1]); for (const m of l.matchAll(/\bdataset\.([A-Za-z]\w*)/g)) kept.add('data-' + m[1].replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())); }
      if (files[i].status !== 'M' || files[i].add > files[i].del) continue;
      // What the chunk takes out has to be mostly the switch's own: the line that names it and the
      // block that line opens, down to its closing brace. A long rework that drops a dark block in
      // passing is the rework's.
      const out = linesOf(files[i], '-').filter((l) => l.trim());
      const inside = new Map(); let open = null, depth = 0;
      for (const l of out) {
        const here = switchesIn(l);
        if (here.size) { if (open) for (const x of here) open.add(x); else { open = here; depth = 0; } }
        if (!open) continue;
        for (const x of open) inside.set(x, (inside.get(x) || 0) + 1);
        depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
        if (depth <= 0) open = null;
      }
      const mine = new Set([...inside].filter(([, k]) => k * 2 >= out.length).map(([x]) => x));
      for (const x of mine) (dropped.get(x) || dropped.set(x, []).get(x)).push(i);
    }
    const gone = [...dropped].filter(([x, is]) => !kept.has(x) && is.length >= 4);
    const all = [...new Set(gone.flatMap(([, is]) => is))];
    if (all.length >= 4 && all.length < units.length) {
      const sheets = new Set(all.map((i) => files[i].unitOf).filter(Boolean));
      for (const i of units) if (!all.includes(i) && sheets.has(files[i].unitOf) && files[i].add === 0 && files[i].del > 0 && linesOf(files[i], '-').every((l) => !l.trim())) all.push(i);
      const take = new Set(all);
      for (const g of groups) g.idx = g.idx.filter((i) => !take.has(i));
      for (const i of all) why[i].add('takes one mode out');
      for (const i of all.slice(1)) linkEvidence.push({ a: all[0], b: i, confidence: 0.9, reason: 'takes one mode out' });
      groups.push({ idx: all });
      // Its name: the value most of the dropped lines switched on ("dark"), or the setting itself.
      const names = new Set(gone.map(([x]) => x)), tally = new Map();
      for (const i of all) for (const l of linesOf(files[i], '-')) for (const m of l.matchAll(/\(\s*(prefers-[a-z-]+)\s*:\s*([a-z-]+)\s*\)|\[(data-[a-z][\w-]*)[~|^$*]?=["']?([\w-]+)["']?\]/g)) { const k = m[1] || m[3], v = m[2] || m[4]; if (names.has(k)) tally.set(v, (tally.get(v) || 0) + (m[1] ? 2 : 1)); }
      const top = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      const setting = gone.slice().sort((a, b) => b[1].length - a[1].length)[0][0];
      retiredSaid = /(scheme|theme|mode)$/.test(setting) && /^[a-z]+$/.test(top) ? `Removed ${top} mode` : `Removed the ${setting.replace(/^(prefers|data)-/, '').replace(/-/g, ' ')} styles`;
      for (const i of all) retiredMode.add(i);
      groups = groups.filter((g) => g.idx.length);
    }
  }
  // When the files were saved (sittings.mjs): soft evidence, read last and only where the rules above were unsure.
  if (learn.sittings && !Array.isArray(learn.fixed)) groups = applySittings({ groups, files, edges: linkEvidence, why, sittings: learn.sittings, target: CONFIDENCE_TARGET, apart, keyOf });
  // Groups decided elsewhere (you moved a file, or a test replays real commits): keep them as given
  // and only write their messages. Each group lists paths, or "path#chunk" for single chunks.
  if (Array.isArray(learn.fixed)) {
    const keyOf_ = (f) => (f.unitOf ? f.path + '#' + f.hunk : f.path);
    groups = learn.fixed.map((keys) => ({ idx: files.map((f, i) => (keys.includes(keyOf_(f)) || keys.includes(f.path) || (!f.unitOf && keys.some((k) => k.startsWith(f.path + '#'))) ? i : -1)).filter((i) => i >= 0) }));
    groups.forEach((g, k) => { g.at = k; });
    groups = groups.filter((g) => g.idx.length);
  }

  // Leave unrelated small edits separate. They only share a commit when another signal connects them.

  const build = (g, k) => {
    const byP = new Map();
    for (const i of g.idx) {
      const f = files[i], c = byP.get(f.path);
      if (!c) byP.set(f.path, { ...f, ids: f.unitOf ? [f.hunk] : null });
      else { c.diff += '\n' + f.diff; c.add += f.add; c.del += f.del; c.ids.push(f.hunk); }
    }
    const fs_ = [...byP.values()];
    const hunks = {};
    for (const f of fs_) if (f.ids && f.ids.length < f.units) hunks[f.path] = f.ids;
    const reasons = new Set(g.idx.flatMap((i) => [...why[i]]));
    // The names this commit's changes share across files (new ones first): what it's about, in the code's own words.
    const seenIn = new Map(), shownAs = new Map();
    const onePath = new Set(g.idx.map((i) => files[i].path)).size === 1;
    for (const i of g.idx) if (sig[i]) for (const t of new Set([...sig[i].plus.keys(), ...sig[i].minus.keys()])) if (t[0] === 'I') { if (!seenIn.has(t)) { seenIn.set(t, new Set()); shownAs.set(t, sig[i].shown.get(t) || t.slice(2)); } seenIn.get(t).add(onePath ? i : files[i].path); }
    const isFresh = (t) => !oldNames.has(t);
    const ties = [...seenIn]
      .filter(([t, ps]) => ps.size >= 2 && (isFresh(t) || /[-_]/.test(t)) && !/^I:(z-index|prefers-|min-|max-|data-theme$)/.test(t))
      .sort((a, b) => (isFresh(b[0]) - isFresh(a[0])) || (b[1].size - a[1].size) || (b[0].length - a[0].length))
      .slice(0, 5).map(([t]) => shownAs.get(t));
    const label = labelFor(fs_);
    const msg = messageFor(fs_, label, false, learn.verbs, learn.tense, learn.emojiForType);
    // What the group's shape says outright comes first; the guesses below leave it alone.
    let shaped = Array.isArray(learn.fixed) ? null : shapeSubject(fs_, { label, reasons, unused: (p) => !pointedAt.has(p) && !files.some((f) => f.status === 'A' && isAsset(kindOf(f.path)) && path.dirname(f.path) === path.dirname(p)) });
    // A toolchain move names the tool the manifest brings in, and says the code was brought along:
    // "Moved to Jekyll 4.4 and updated the Sass for it".
    if (!shaped && !Array.isArray(learn.fixed) && toolchain?.joined && g.idx.includes(toolchain.at)) {
      const proper = (w) => ({ typescript: 'TypeScript', coffeescript: 'CoffeeScript', mdx: 'MDX' })[w] || (/^[a-z]+$/.test(w) ? w[0].toUpperCase() + w.slice(1) : w);
      const lead = toolchain.lead, lang = proper(toolchain.said);
      if (lead) shaped = { type: 'build', emoji: '⬆️', gitmoji: `${lead.bumped ? 'Upgraded' : 'Moved'} to ${proper(lead.name)}${lead.version ? ' ' + lead.version : ''} and updated the ${proper(lead.name) === lang ? 'code' : lang} for it` };
    }
    // A self-contained folder beside its siblings is named for itself and for what the folder
    // above holds: prototypes/flip-book is "the flip book prototype", examples/todo-app "the todo app example".
    if (!shaped && !Array.isArray(learn.fixed) && folderUnit.has(g.idx[0]) && g.idx.every((i) => folderUnit.get(i) === folderUnit.get(g.idx[0]))) {
      const parts = folderUnit.get(g.idx[0]).split('/'), own = parts.pop(), above = (parts.pop() || '').toLowerCase();
      const said = own.split(/[-_.\s]+/).filter(Boolean).map((w) => (/^\d+[a-z]$/i.test(w) ? w.toUpperCase() : w.toLowerCase())).join(' ');
      const kind = /^[a-z]{3,}s$/.test(above) && !/ss$/.test(above) ? above.replace(/ies$/, 'y').replace(/s$/, '') : '';
      if (said) shaped = { type: 'feat', emoji: '✨', gitmoji: kind && !said.split(' ').includes(kind) ? `Added the ${said} ${kind}` : `Added ${said}` };
    }
    // A mode taken out says so: "Removed dark mode".
    if (!shaped && !Array.isArray(learn.fixed) && retiredSaid && g.idx.every((i) => retiredMode.has(i))) shaped = { type: 'refactor', emoji: '🔥', gitmoji: retiredSaid };
    // A recolouring says itself, the way any edit made in many places does.
    if (!shaped && !Array.isArray(learn.fixed)) {
      const mine = g.idx.filter((i) => recoloured.has(i));
      if (mine.length >= 3 && mine.length >= 0.75 * g.idx.length) shaped = { type: 'style', emoji: '💄', gitmoji: `Changed colours${mine.length >= 8 ? ' to a new palette' : ''} in ${g.idx.length} places` };
    }
    // And an accessibility pass, with what it worked on: "Improved accessibility: skip link, headings, labels and keyboard focus".
    if (!shaped && !Array.isArray(learn.fixed)) {
      const mine = g.idx.filter((i) => a11yPass.has(i));
      if (mine.length >= 4 && mine.length >= 0.75 * g.idx.length) {
        const d = mine.map((i) => (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l)).join('\n')).join('\n');
        const parts = [/skip-link|skip to (?:main )?content/i.test(d) && 'skip link', /^[-+].*(?:<\/?h[1-6]\b|^[-+]\s*h[1-6]\s*[{,])/m.test(d) && 'headings', /aria-|role=|\balt=|\.alt\b|visually-hidden|sr-only/.test(d) && 'labels', /tabindex|\.focus\(/.test(d) && 'keyboard focus'].filter(Boolean);
        const gm = parts.length >= 2 ? `Improved accessibility: ${list(parts)}` : `Improved accessibility in ${g.idx.length} places`;
        shaped = { type: 'fix', emoji: '♿️', gitmoji: gm.length <= 72 ? gm : `Improved accessibility in ${g.idx.length} places` };
      }
    }
    // So does a motion pass: "Refined transitions and animations in 31 places", or "Removed …" when
    // nearly every chunk only takes motion out.
    if (!shaped && !Array.isArray(learn.fixed)) {
      const mine = g.idx.filter((i) => motionPass.has(i));
      if (mine.length >= 6 && mine.length >= 0.75 * g.idx.length) {
        const count = { animations: 0, transitions: 0, transforms: 0 };
        for (const i of mine) { const d = (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l)).join('\n'); if (/\btransition/.test(d)) count.transitions++; if (/\banimation|@keyframes/.test(d)) count.animations++; if (/\btransform\s*:/.test(d)) count.transforms++; }
        const said = ['animations', 'transitions', 'transforms'].filter((w) => count[w] >= 3).slice(0, 2);
        const gone = mine.filter((i) => !files[i].add).length >= 0.8 * mine.length;
        shaped = { type: 'style', emoji: '💫', gitmoji: `${gone ? 'Removed' : 'Refined'} ${said.length ? list(said) : 'motion'} in ${g.idx.length} places` };
      }
    }
    // A part taken out: two code files or more deleted, none added, and the rest of the commit
    // mostly deletions too (the markup, the styles, the calls that went with them). The deleted
    // files say what left: "Removed note reader and note fold motion".
    if (!shaped && !Array.isArray(learn.fixed)) {
      const gone = fs_.filter((f) => f.status === 'D' && !f.binary && CODE_FILE.test(f.path));
      const add = fs_.reduce((t, f) => t + (f.add || 0), 0), del = fs_.reduce((t, f) => t + (f.del || 0), 0);
      if (gone.length >= 2 && !fs_.some((f) => f.status === 'A') && del >= 3 * add && del >= 40) {
        const stems = [...new Set(gone.sort((x, y) => (y.del || 0) - (x.del || 0)).map((f) => stemOf(f.path).replace(/[-_]+/g, ' ')))].filter((w) => w.length >= 3);
        if (stems.length) shaped = { type: 'refactor', emoji: '🔥', gitmoji: `Removed ${list(stems.slice(0, 2))}${stems.length > 2 ? ' and more' : ''}` };
      }
    }
    // A helper rolled out: the file that now exports it, and the short edits elsewhere that switch
    // to it. "Moved commit view, run and ui to the shared MS, EASE and leave in motion".
    if (!shaped && !Array.isArray(learn.fixed)) {
      const d = g.idx.find((i) => adopted.has(i)), rec = d != null && adopted.get(d);
      const takers = rec ? g.idx.filter((i) => rec.takers.has(i)) : [];
      const where = [...new Set(takers.map((i) => files[i].path))].filter((q) => q !== files[d]?.path);
      if (rec && where.length >= 2 && takers.length >= 0.5 * g.idx.length) {
        const say = (q) => stemOf(q).replace(/[-_]+/g, ' ');
        const gm = `Moved ${list(where.slice(0, 3).map(say))}${where.length > 3 ? ' and more' : ''} to the shared ${list([...rec.names].slice(0, 3))} in ${say(files[d].path)}`;
        if (gm.length <= 78) shaped = { type: 'refactor', emoji: '♻️', gitmoji: gm };
      }
    }
    if (shaped) Object.assign(msg, shaped, { conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + toImperative(shaped.gitmoji).replace(/^\w/, (c) => c.toLowerCase()) });
    const distinctPaths = new Set(fs_.map((f) => f.path)).size;
    // Score the weakest edge needed to connect the group. A pile of strong links must not hide
    // one speculative attachment; singleton files have no grouping decision to score.
    const confidence = distinctPaths <= 1 ? 1 : (() => {
      const nodes = new Map([...new Set(fs_.map((f) => f.path))].map((p) => [p, p]));
      const root = (p) => { while (nodes.get(p) !== p) { nodes.set(p, nodes.get(nodes.get(p))); p = nodes.get(p); } return p; };
      const edges = linkEvidence.filter((edge) => g.idx.includes(edge.a) && g.idx.includes(edge.b) && files[edge.a].path !== files[edge.b].path)
        .sort((a, b) => b.confidence - a.confidence);
      let used = 0, weakest = 1;
      for (const edge of edges) {
        const a = files[edge.a].path, b = files[edge.b].path, ra = root(a), rb = root(b);
        if (ra === rb) continue;
        nodes.set(rb, ra); weakest = Math.min(weakest, edge.confidence); used++;
        if (used === distinctPaths - 1) break;
      }
      return used === distinctPaths - 1 ? weakest : 0.52;
    })();
    const review0 = distinctPaths > 1 && confidence < CONFIDENCE_TARGET;
    const timeSays = learn.sittings && !Array.isArray(learn.fixed) ? timeDoubt(learn.sittings, [...new Set(fs_.map((f) => f.path))], review0) : { review: review0, say: '' };
    const review = timeSays.review;
    // The hubs left on their own, and notes on their own, get a message that says what they are.
    const names = list([...new Set(fs_.map((f) => (/index\.html?$/.test(f.path) ? 'the page' : nameOf(f.path).toLowerCase())))].slice(0, 3)) + (fs_.length > 3 ? ' and more' : '');
    if (shaped) { /* said already */ }
    else if (g.idx.every((i) => hub[i])) Object.assign(msg, { type: 'feat', emoji: '✨', gitmoji: `Wired the new parts into ${names}`, conventional: `wire the new parts into ${names}` });
    else if (g.idx.length > 1 && g.idx.every((i) => prose(files[i].path)) && !g.idx.some((i) => coll[i])) { // entries of a collection keep their own wording (Updated 2 book notes)
      const verb = g.idx.every((i) => isNew[i]) ? 'Added' : 'Updated';
      Object.assign(msg, { type: 'docs', emoji: '📝', gitmoji: `${verb} ${names}`, conventional: `${verb === 'Added' ? 'add' : 'update'} ${names}` });
    }
    // What the group is built around: the new name its chunks are tied together by (scroll-fade used
    // in nine places, a modal-handle added to markup and wired up). That is what a person would name.
    const plain = !['fix', 'perf', 'docs', 'test', 'ci', 'chore', 'build'].includes(msg.type) && !/^Updated [^:]+: /.test(msg.gitmoji) && !msg.fromHeader && !shaped;
    if (plain && g.idx.length >= 2 && !g.broad) {
      const inside = new Set(g.idx), count = new Map();
      for (const pass of [linkEvidence, nameHints]) {
        if ([...count].some(([x, c]) => featureName(x) && (c >= 2 || featureName(x).includes(' ')))) break;
        for (const e of pass) {
          if (!inside.has(e.a) || !inside.has(e.b)) continue;
          const m = e.reason.match(/^(?:uses|both add|defines|replaced by) (.+)$/);
          if (m) count.set(m[1], (count.get(m[1]) || 0) + 1);
        }
      }
      // A name scores by how many ties it makes, plus the ties of names sharing a word with it
      // (initMotionSystem next to --motion-fast-duration), and a name of several parts beats one word.
      const wordsOf_ = (x) => new Set(featureName(x).split(' ').filter((w) => w.length >= 4));
      const scored = [...count].map(([x, c]) => {
        const ws = wordsOf_(x);
        let bonus = 0;
        for (const [y, d] of count) if (y !== x && [...wordsOf_(y)].some((w) => ws.has(w))) bonus += d;
        return [x, c + bonus * 0.5 + (ws.size >= 2 ? 0.75 : 0), c];
      }).filter(([x, , c]) => featureName(x) && !parserHelper(x, g.idx.map((i) => files[i])) && !localValue(x, g.idx.map((i) => files[i])) && !plainField(x, g.idx.map((i) => files[i])) && (c >= 2 || g.idx.length <= 3 || featureName(x).includes(' ')));
      // Every tie was plumbing: try the other new functions, defined in one chunk and called in another.
      if (!scored.length && [...count].length) {
        const units = g.idx.map((i) => files[i]);
        for (const u of units) for (const m of (u.diff || '').matchAll(/^\+\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
          const x = m[1], call = new RegExp(`(^|[^\\w$.])${x.replace(/[$]/g, '\\$')}\\s*\\(`);
          if (featureName(x) && !parserHelper(x, units) && units.some((v) => v !== u && (v.diff || '').split('\n').some((l) => l[0] === '+' && call.test(l.slice(1))))) scored.push([x, 1, 1]);
        }
      }
      const multi = (x) => (featureName(x).includes(' ') ? 1 : 0);
      // Between two names that tie as many chunks, the one the change makes (a function it defines
      // and calls: rememberDone) says more than one it only mentions (a folder name in a path).
      const groupAdded = scored.length > 1 ? g.idx.map((i) => addedText(files[i])).join('\n') : '';
      const made = (x) => (/^[A-Za-z_$][\w$]*$/.test(x) && new RegExp(`\\bfunction\\*?\\s+${x.replace(/[$]/g, '\\$')}\\s*\\(|\\b${x.replace(/[$]/g, '\\$')}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>)`).test(groupAdded) ? 1 : 0);
      const top = scored.sort((a, b) => multi(b[0]) - multi(a[0]) || b[1] - a[1] || made(b[0]) - made(a[0]) || featureName(b[0]).split(/[ -]/).length - featureName(a[0]).split(/[ -]/).length || a[0].length - b[0].length)[0];
      // A comment that titles what it sits on ("// The side panel: reviewing a batch ...") names the group;
      // one that is a sentence ("// The header should agree: ...") does not.
      // Several such comments in one change (a long file written section by section, each part with
      // its own title) title its parts, not the change: then none of them is the name.
      const titled = (() => {
        const seen = new Set();
        for (const i of g.idx) { const ls = (files[i].diff || '').split('\n');
          for (let k = 0; k < ls.length - 1; k++) { const m = (files[i].add < 60 || (/^\+(?:\/\/|\/\*|#)/.test(ls[k]) && ls.slice(0, k).filter((l) => l[0] === '+').length < 10)) && ls[k].match(/^\+\s*(?:\/\/+|\/\*+|#)\s*(the|a|an)\s+([a-z][a-z-]*(?: [a-z][a-z-]*){0,2}):\s+\S/i);
            if (m && /^\+\s*(?:export\s+)?(?:async\s+)?(?:function\b|class\b|const\b|let\b|[\w$]+\s*[:=(])/.test(ls[k + 1]) && !NOT_A_THING.test(m[2]) && !/\b(should|must|can|will|is|are|was|does|has)\b/.test(m[2]) && !/^(name|value|thing|item|case|way|note|result|number|word|line|file)$/i.test(m[2])) seen.add(`${m[1].toLowerCase() === 'the' ? 'the' : 'a'} ${m[2].toLowerCase()}`); } }
        return seen.size === 1 ? [...seen][0] : '';
      })();
      // A section divider written with the change (// ---------- incoming: notice commits on the remote,
      // and pull them in safely ----------) titles it better than a bare code name does.
      const divider = () => {
        const found = [];
        for (const i of g.idx) for (const l of (files[i].diff || '').split('\n')) {
          const m = l.match(/^\+\s*(?:\/\/+|\/\*+|#+|<!--)\s*[-=*~]{3,}\s*([A-Za-z].*?)\s*[-=*~]{3,}\s*(?:\*+\/|-->)?\s*$/);
          const t = m && m[1].replace(/\s*\([^)]*\)/g, '').trim();
          if (t && !/[`(){}=<>\[\]]/.test(t)) found.push(t);
        }
        // Several dividers (a long file rewritten section by section): the one that names the file
        // most of the change is in titles the whole ("update, whole window" for update.js).
        if (found.length > 1) {
          const lines = new Map(); for (const i of g.idx) lines.set(files[i].path, (lines.get(files[i].path) || 0) + files[i].add + files[i].del);
          const main = stemOf([...lines].sort((x, y) => y[1] - x[1])[0][0]);
          const hits = main.length >= 4 ? [...new Set(found)].filter((t) => new RegExp(`(^|[^a-z])${main.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?([^a-z]|$)`, 'i').test(t) && t.toLowerCase() !== main) : [];
          if (hits.length !== 1) return '';
          found.length = 0; found.push(hits[0]);
        }
        // "update, whole window" reads as "whole window update".
        if (found.length === 1) { const m = found[0].match(/^([a-z][a-z-]*), ([a-z][a-z -]*)$/); if (m) found[0] = `${m[2]} ${m[1]}`; }
        if (found.length !== 1) return '';
        const [head, ...rest] = found[0].split(/:\s+/);
        const said = rest.join(': ').split(/[,;—]/)[0].trim();
        const out = !rest.length || head.includes(' ') ? head : said ? `${head}: ${said}` : '';
        return out.length >= 8 && out.length <= 52 ? out : '';
      };
      let thing = titled || top && (scored.slice(0, 3).map(([x]) => commentPhrase(x, g.idx.map((i) => files[i])) || labelPhrase(x, g.idx.map((i) => files[i]))).find(Boolean) || commentPhrase(null, g.idx.map((i) => files[i]).sort((a, b) => (g.idx.some((i) => !isTestPath(files[i].path)) ? isTestPath(a.path) - isTestPath(b.path) : 0) || b.add - a.add).slice(0, 1)) || divider() || featureName(top[0]));
      // One bare code name ("sfx error") may be one of a family the change brings in together
      // (sfxError, sfxKey, sfxOpen, sfxCopy): then the family is the subject, "sfx error, key, open and copy".
      const family = (() => {
        if (titled || !top || thing !== featureName(top[0])) return '';
        const split = (x) => x.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        const mine = split(top[0]);
        if (mine.length !== 2) return '';
        const text = g.idx.map((i) => files[i].diff || '').join('\n');
        const made = new Set([...text.matchAll(/^\+\s*(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
        const was = new Set([...text.matchAll(/^-\s*(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
        for (const at of [0, 1]) {
          // Shorthand (sel, btn, cfg) names code, not a thing. Verbs in front of one noun (openLightbox,
          // closeLightbox) are what one thing does, not a family.
          const kin = [...made].filter((x) => !was.has(x)).map(split).filter((w) => w.length === 2 && w[at] === mine[at] && w[1 - at].length >= 3 && !/^(sel|eng|btn|cfg|pkg|msg|img|src|ctx|evt|err|str|num|obj|arr|tmp|idx|cnt|val|req|res|elem|util|utils|impl|dlg|hdr|ftr|cmp|get|set|init|all|one|new|old)$/.test(w[1 - at]));
          const rest = [...new Set([mine[1 - at], ...kin.map((w) => w[1 - at])])];
          if (at === 1 && rest.some((w) => TWO_VERBS.test(w) || w in NOUN_OF)) continue;
          if (rest.length >= 3 && rest.length <= 6) return at === 0 ? `${mine[0]} ${list(rest)}` : `${list(rest)} ${mine[1]}`;
        }
        return '';
      })();
      if (family) thing = family;
      if (thing) {
        const spots = [...new Set(fs_.map((f) => (/index\.html?$/.test(f.path) ? 'the page' : nameOf(f.path).toLowerCase())))];
        const place = spots.length >= 4 && !/\bacross\b/.test(thing) ? ` across ${spots.length} files` : '';
        const add = fs_.reduce((s2, f) => s2 + f.add, 0), del = fs_.reduce((s2, f) => s2 + f.del, 0);
        const verb = del > add * 1.5 && del >= 8 ? 'Simplified' : del >= add * 0.6 && add >= 20 ? 'Reworked' : 'Added';
        // A function named for adding (addAllMissing) reads "Added add all missing": say it once.
        if (verb === 'Added' && /^add [a-z]+ [a-z]/.test(thing)) thing = thing.slice(4);
        const gm = (`${verb} ${thing}${place}`.length <= 72 ? `${verb} ${thing}${place}` : `${verb} ${thing}`).replace(/^Added (a|an|one) (?=[a-z])/i, (m, art) => m);
        const conv = msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '';
        Object.assign(msg, { type: msg.type === 'style' ? 'style' : 'feat', gitmoji: gm, conventional: conv + (gm[0].toLowerCase() + gm.slice(1)).replace(/^added /, 'add ').replace(/^simplified /, 'simplify ').replace(/^reworked /, 'rework ') });
        msg.emoji = verb === 'Simplified' || verb === 'Reworked' ? '♻️' : msg.type === 'style' ? '💄' : '✨';
        if (!titled && (family || thing === featureName(top?.[0] || ''))) msg.fromIdent = true;
        if (verb === 'Simplified' || verb === 'Reworked') msg.type = 'refactor';
      }
    }
    // The same edit in many places says itself: "Changed border from 1px --line to .5px --line-strong in 24 places".
    // So does one the group was gathered by another way (every chunk uses the new --hairline): when
    // nearly all of its chunks make one edit, that edit is the subject.
    const oneEdit = (() => {
      if (shaped || g.idx.length < 2) return '';
      if (reasons.has('same edit')) { const known = [...editSigs].find(([, is]) => g.idx.every((i) => is.includes(i)) || is.filter((i) => g.idx.includes(i)).length >= g.idx.length * 0.8)?.[0]; if (known) return known; }
      if (g.idx.length < 3) return '';
      const c = new Map();
      for (const i of g.idx) { const e = files[i].unitOf || files[i].status === 'M' ? mainEditOf(files[i]) : ''; if (e) c.set(e, (c.get(e) || 0) + 1); }
      const top = [...c].sort((a, b) => b[1] - a[1])[0];
      return top && top[1] >= g.idx.length * 0.8 ? top[0] : '';
    })();
    // A fixed value swapped for a custom property everywhere: Replaced 1px borders with the --hairline variable.
    const toVar = oneEdit.match(/^-([\w.#%]+) \| \+var \+\( \+(--[\w-]+) \+\)$/);
    if (toVar) {
      const heads = new Map();
      for (const i of g.idx) for (const l of (files[i].diff || '').split('\n')) if (l[0] === '+' && l.includes(`var(${toVar[2]})`)) { const p = l.match(/^\+\s*(?:[^{]*\{\s*)?([a-z]+)[a-z-]*\s*:/)?.[1]; if (p) heads.set(p, (heads.get(p) || 0) + 1); }
      const [head, hits] = [...heads].sort((a, b) => b[1] - a[1])[0] || ['', 0];
      const all = [...heads.values()].reduce((a, b) => a + b, 0);
      const gm = head && hits >= all * 0.6 ? `Replaced ${toVar[1]} ${head}s with the ${toVar[2]} variable` : `Replaced ${toVar[1]} with the ${toVar[2]} variable in ${g.idx.length} places`;
      Object.assign(msg, { type: 'refactor', emoji: '♻️', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'replace' + gm.slice(8) });
    } else if (/^-[^]* \| $/.test(oneEdit)) {
      // The same lines taken out everywhere: said once, the way one place alone would say it.
      const one = messageFor(fs_.slice(0, 1), labelFor(fs_.slice(0, 1)), false, learn.verbs, 'past', learn.emojiForType);
      const m = one.gitmoji.match(/^(Removed .+?) (?:from|in) [\w .-]+$/);
      if (m) { const gm = `${m[1]} in ${g.idx.length} places`; Object.assign(msg, { type: one.type, emoji: one.emoji, gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'remove' + gm.slice(7) }); }
    } else if (oneEdit) {
      const sig = oneEdit;
      if (sig) {
        const [out, inn] = sig.split(' | ').map((side) => side.split(' ').filter(Boolean).map((t) => t.slice(1).replace(/^--/, '')).filter((t) => !/^[^\w-]$/.test(t)).join(' '));
        const props = new Map();
        for (const i of g.idx) for (const l of (files[i].diff || '').split('\n')) if (l[0] === '+') for (const m of l.matchAll(/([a-z-]+)\s*:[^;:]*?(?=;|}|$)/g)) if (inn.split(' ').some((t) => t && new RegExp(`(^|[\\s:(,'"])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s;,)'"]|$)`).test(m[0]))) props.set(m[1], (props.get(m[1]) || 0) + 1);
        const most = Math.max(0, ...props.values());
        const names = [...props].filter(([, c]) => c >= most * 0.3).map(([x]) => x);
        let prop = names.length === 1 ? names[0] : '';
        if (names.length > 1) { const head = names.map((x) => x.split('-')[0]); if (head.every((x) => x === head[0])) prop = head[0]; }
        if (out && inn && out.length <= 32 && inn.length <= 32) {
          // A custom property reads as words: --font-body -> body font.
          // A property reads as words too (font-weight -> font weight), and a number says which way it went:
          // "Increased font weight from 500 to 600 in 25 places".
          const said = prop.startsWith('--') ? (([a, ...b]) => (/^(font|color|colour|space|spacing|radius|shadow|size|weight|line)$/.test(a) && b.length ? [...b, a] : [a, ...b]).join(' '))(prop.slice(2).split('-')) : prop.replace(/-/g, ' ');
          const num = (v) => (/^-?\d*\.?\d+(px|rem|em|%)?$/.test(v) ? parseFloat(v) : null);
          const way = said && num(out) != null && num(inn) != null && num(out) !== num(inn) ? (num(inn) > num(out) ? 'Increased' : 'Reduced') : 'Changed';
          // Words in quotes that changed everywhere are a rename, said in their own order:
          // 'Commit Compass' -> 'staged engine' is Renamed “Commit Compass” to “staged engine”.
          const quoted = (sign, toks) => {
            const want = toks.split(' ').sort().join(' ');
            for (const i of g.idx) for (const l of (files[i].diff || '').split('\n')) if (l[0] === sign) for (const m of l.matchAll(/(["'`])([A-Za-z][\w ]{2,40}?)\1/g)) if (m[2].split(/\s+/).sort().join(' ') === want) return m[2];
            return '';
          };
          const qa = !g.idx.some((i) => /\.(s?css|less|sass|styl)$/i.test(files[i].path)) && /[a-z]{3}/i.test(out) && /[a-z]{3}/i.test(inn) && num(out) == null ? quoted('-', out) : '', qb = qa ? quoted('+', inn) : '';
          const gm = qa && qb ? `Renamed “${qa}” to “${qb}”${g.idx.length > 2 ? ` in ${g.idx.length} places` : ''}` : `${way} ${said ? said + ' ' : ''}from ${out} to ${inn} in ${g.idx.length} places`;
          Object.assign(msg, { type: 'style', emoji: '💄', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + gm[0].toLowerCase() + gm.slice(1).replace(/^renamed /, 'rename ').replace(/^changed /, 'change ').replace(/^increased /, 'increase ').replace(/^reduced /, 'reduce ') });
        }
      }
    }
    // A function that gained options: toast(msg) -> toast(msg, { action, onAction, ms }).
    if (plain && fs_.length === 1 && /^(Updated|Refined|Tidied) /.test(msg.gitmoji)) {
      const d = fs_[0].diff || '', sigRe = /^([-+])\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/gm;
      const before = new Map(), after = new Map();
      for (const m of d.matchAll(sigRe)) (m[1] === '-' ? before : after).set(m[2], m[3]);
      for (const [fn, args] of after) {
        if (!before.has(fn)) continue;
        const names = (s2) => new Set([...s2.matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]));
        const was = names(before.get(fn)), gained = [...names(args)].filter((x) => !was.has(x) && !/^(true|false|null|undefined)$/.test(x));
        if (!gained.length || !featureName(fn)) continue; // "a timeout option to bounded" names no function
        const what = featureName(gained[0]) || gained[0];
        // (A lone letter is said by its name: "an x option", not "a x option".)
        const gm = `Added ${/^[aeiou]/.test(what) || /^[aefhilmnorsx]$/i.test(what) ? 'an' : 'a'} ${what} option to ${featureName(fn) || fn}`;
        Object.assign(msg, { type: 'feat', emoji: '✨', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'add ' + gm.slice(6) });
        break;
      }
    }
    // Mostly taking things out: the section heading you wrote over what left says what it was
    // ("/* ---- Settings › AI: engine picker and its panel ---- */" -> "Removed the AI engine picker and its panel").
    {
      const add = fs_.reduce((s2, f) => s2 + f.add, 0), del = fs_.reduce((s2, f) => s2 + f.del, 0);
      if (!shaped && del >= 20 && del >= add * 3) {
        const heads = [];
        for (const f of fs_) for (const l of (f.diff || '').split('\n')) {
          const m = l.match(/^-\s*(?:\/\/+|\/\*+|#+|<!--)\s*[-=*#~]{3,}\s*(.+?)\s*[-=*#~]{3,}\s*(?:\*+\/|-->)?\s*$/);
          if (m) heads.push(m[1].replace(/^.*\s[›»>]\s/, '').replace(/:\s+/, ' ').replace(/[.:]$/, ''));
        }
        const head = heads.filter((h) => h.split(' ').length >= 2 && h.length <= 56 && !/[`(){}=<>\[\]]/.test(h)).sort((a, b) => b.length - a.length)[0];
        if (head) {
          const gm = `Removed ${/^(a|an|the|its|our|my)\s/i.test(head) ? '' : 'the '}${head}`;
          // Conventional commits have no "remove" type: taking a feature out is a refactor, shown with 🔥.
          Object.assign(msg, { type: 'refactor', emoji: learn.emojiForType?.remove || '🔥', gitmoji: gm, conventional: 'remove ' + gm.slice(8) });
        }
      }
    }
    // A subject built only from a code name or a function's name ("Simplified closed repos", "Updated
    // updater") gives way to what the diff itself says it does.
    if (!shaped && (msg.fromIdent || weakSubject(msg.gitmoji) || /^(Handled errors in|Updated) [\w .-]+$/.test(msg.gitmoji) && msg.gitmoji !== 'Updated dependencies')) {
      const said = storyOf(fs_);
      if (said) Object.assign(msg, { gitmoji: said, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + toImperative(said).replace(/^\w/, (c) => c.toLowerCase()) });
    }
    // Still only function names ("Updated week label and html"): the words that changed on the page say more.
    if (!shaped && fs_.length >= 2 && /^Updated [\w .-]+$/.test(msg.gitmoji) && msg.gitmoji !== 'Updated dependencies') {
      const copy = fs_.filter((f) => kindOf(f.path) === 'markup').map(visibleCopy).find(Boolean);
      if (copy) Object.assign(msg, { gitmoji: copy, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + toImperative(copy).replace(/^\w/, (c) => c.toLowerCase()) });
    }
    // A bare function name still standing ("Added paint pending") at least says where it went: the
    // one file, already there, that now defines it. "Added paint pending to release".
    if (!shaped && msg.fromIdent && /^Added [a-z][a-z0-9 ]+$/.test(msg.gitmoji || '') && msg.gitmoji.split(' ').length <= 4) {
      const thing = msg.gitmoji.slice(6), homes = new Set();
      for (const f of fs_) if (f.status === 'M') for (const m of (f.diff || '').matchAll(/^\+\s*(?:export\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\()/gm)) if (featureName(m[1] || m[2]) === thing) homes.add(f.path);
      const place = homes.size === 1 ? nameOf([...homes][0]).toLowerCase() : '';
      // A function that was there already and comes back with a new signature (function paintHost(html) ->
      // function paintHost(html, renew = false)) was reworked, not added.
      const was = place && fs_.some((f) => [...(f.diff || '').matchAll(/^-\s*(?:export\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\()/gm)].some((m) => featureName(m[1] || m[2]) === thing));
      if (place && !thing.split(' ').some((w) => place.split(' ').includes(w))) { const gm = was ? `Reworked ${thing} in ${place}` : `${msg.gitmoji} to ${place}`; Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + (was ? 'rework ' + gm.slice(9) : 'add ' + gm.slice(6)) }); }
    }
    // "Added release" for a release.js that was already there adds no release: the subject took the
    // file's own name. What the file gained is the new function another file here calls ("Added
    // paint pending to release").
    if (!shaped && /^Added [a-z]+$/.test(msg.gitmoji || '')) {
      const thing = msg.gitmoji.slice(6);
      const home = fs_.find((f) => f.status === 'M' && nameOf(f.path).toLowerCase() === thing);
      if (home && !fs_.some((f) => f.status === 'A' && nameOf(f.path).toLowerCase().includes(thing))) {
        const made = [...(fs_.filter((f) => f.path === home.path).map((f) => f.diff || '').join('\n')).matchAll(/^\+\s*(?:export\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*\(/gm)].map((m) => m[1]).filter((x) => !fs_.some((f) => f.path === home.path && new RegExp(`^-.*function\\*?\\s+${x.replace(/[$]/g, '\\$')}\\s*\\(`, 'm').test(f.diff || '')));
        const called = made.filter((x) => featureName(x) && fs_.some((f) => f.path !== home.path && new RegExp(`(^|[^\\w$])${x.replace(/[$]/g, '\\$')}(?![\\w$])`).test(addedText(f))));
        const shown = [...(fs_.filter((f) => f.path === home.path).map((f) => f.diff || '').join('\n')).matchAll(/^\+\s*export\s+(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*\(/gm)].map((m) => m[1]).filter((x) => featureName(x) && !fs_.some((f) => f.path === home.path && new RegExp(`^-.*function\\*?\\s+${x.replace(/[$]/g, '\\$')}\\s*\\(`, 'm').test(f.diff || '')));
        const pick = called[0] || (shown.length === 1 ? shown[0] : made.length === 1 && featureName(made[0]) ? made[0] : '');
        if (pick && !featureName(pick).split(' ').includes(thing)) { const gm = `Added ${featureName(pick)} to ${thing}`; Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'add ' + gm.slice(6) }); }
      }
    }
    if (!shaped) { const gm = thinAddedWhy(msg.gitmoji || '', fs_); if (gm) Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'add ' + gm.slice(6) }); }
    // "Reworked the grid" across receipt.js and receipt-image.js: when every script in the commit
    // carries one name and the subject does not, the subject says where ("Reworked the grid in receipt").
    if (!shaped && /^(Reworked|Updated|Refined|Simplified) (the )?[a-z]+( [a-z]+)?$/.test(msg.gitmoji || '')) {
      const scripts = [...new Set(fs_.filter((f) => CODE_FILE.test(f.path) && !isTestPath(f.path)).map((f) => f.path))];
      const first = (p) => path.basename(p, path.extname(p)).toLowerCase().split(/[-_.]/)[0];
      const word = scripts.length >= 2 && scripts.every((p) => first(p) === first(scripts[0])) ? first(scripts[0]) : '';
      if (word.length >= 5 && !WEAK_STEMS.has(word) && !msg.gitmoji.toLowerCase().includes(word)) { const gm = `${msg.gitmoji} in ${word}`; Object.assign(msg, { gitmoji: gm, conventional: msg.conventional ? `${msg.conventional} in ${word}` : msg.conventional }); }
    }
    delete msg.fromIdent;
    // A subject that is one bare code name ("Added fill bar", "Added the list across 6 files") gives way
    // to what the group's one new file says it is, in the comment it opens with.
    if (!shaped && !Array.isArray(learn.fixed) && /^(Added|Updated) (the )?(?:[\w-]+ ){0,2}[\w-]+( across \d+ files)?$/.test(msg.gitmoji || '')) {
      const fresh = [...new Map(fs_.filter((f) => (f.status === 'A' || f.untracked) && f.content && !f.binary && !isAsset(kindOf(f.path)) && CODE_FILE.test(f.path) && !isTestPath(f.path)).map((f) => [f.path, f])).values()];
      const said = fresh.length === 1 ? newFileTitle(fresh[0]) : '';
      if (said) Object.assign(msg, { gitmoji: said, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + said[0].toLowerCase() + said.slice(1) });
    }
    // In-house intent reader for subjects that still say little. No model: it reads what the change
    // itself says, a new file's opening comment or the request fields a handler starts accepting.
    if (!shaped && weakSubject(msg.gitmoji)) {
      const said = readIntent(fs_) || routeSubject(fs_) || recordsSubject(fs_) || recordFieldSubject(fs_) || configSubject(fs_) || jsonKeysSubject(fs_) || (fs_.some((f) => f.status === 'A' && !isAsset(kindOf(f.path))) ? '' : metaSubject(fs_)); // a new page's own meta tags are not its story
      if (said) Object.assign(msg, { gitmoji: said, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + said[0].toLowerCase() + said.slice(1) });
    }
    // A data file that gained whole records, with nothing else in the commit but the media they
    // name (six new posts in portfolio-data.json and their videos): the records are the story.
    if (/^(Updated|Added) [\w ]+$/.test(msg.gitmoji || '')) {
      const said = jsonRecordsSubject(fs_);
      if (said) Object.assign(msg, { type: 'feat', emoji: learn.emojiForType?.feat || '✨', gitmoji: said, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + said[0].toLowerCase() + said.slice(1) });
    }
    // A weak subject borrows the user's own words for this part of the code: past commits that
    // touched the same files, when two of them agree on a phrase ("repo list", "sheet").
    if (!shaped && Array.isArray(learn.history) && learn.history.length && weakSubject(msg.gitmoji)) {
      const changed = fs_.map((f) => (f.diff || '').split('\n').filter((l) => /^[-+@]/.test(l)).join('\n')).join('\n').toLowerCase();
      const phrase = pastPhrase(learn.history, [...new Set(fs_.map((f) => f.path))], (w) => changed.includes(w.slice(0, Math.max(4, w.length - 2))));
      if (phrase) {
        const gm = `Updated ${phrase}`;
        Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'update ' + phrase });
      }
    }
    // A bare name says what kind of thing it is, read from where its file lives: pages/now.md is the now
    // page, _includes/about/desk.html a section, vercel.json a config: "Updated now" -> "Updated the now page".
    {
      const m = msg.gitmoji.match(/^(Added|Updated|Removed|Simplified) ([\w.-]+)$/);
      const kindAt = (p) => (/(^|\/)_?pages?\/[^/]+\.(html?|md|markdown)$/i.test(p) || /^[^/]+\.html?$/i.test(p)) && !/^index$/i.test(m[2]) ? ' page'
        : /(^|\/)_layouts\//.test(p) ? ' layout' : /(^|\/)_?(includes|partials|components)\//.test(p) ? ' section'
        : ['config', 'data'].includes(kindOf(p)) && !/\//.test(p) ? ' config' : '';
      const named = m ? fs_.filter((x) => stemOf(x.path) === m[2].toLowerCase()) : [];
      const kind = named.length && !/^(dependencies|package)$/.test(m[2]) ? (named.map((x) => kindAt(x.path)).find(Boolean) || '').replace(new RegExp(`^ ${m[2]}$`, 'i'), '') : '';
      if (kind) {
        const gm = `${m[1]} the ${m[2].toLowerCase()}${kind}`;
        Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + (TO_IMP[m[1]] || m[1]).toLowerCase() + gm.slice(m[1].length) });
      }
    }
    // A dependency bump says which: "Bumped golang.org/x/sys from 0.32.0 to 0.33.0". Read from the
    // manifest's own lines (go.mod's direct requirements first); a lock on its own is just dependencies.
    if (!shaped && fs_.every((f) => /(^|\/)(package\.json|Cargo\.toml|go\.mod|pyproject\.toml|Gemfile)$/.test(f.path) || LOCK_FILE.test(f.path)) && /^Updated [\w .,-]+$/.test(msg.gitmoji) && fs_.every((f) => f.status === 'M')) {
      const depOf = (l) => { const m = l.match(/^\s*"(@?[\w./-]+)"\s*:\s*"[~^>=<\s]*v?(\d[^"\s]*)"/) || l.match(/^\s*(?:require\s+)?([\w.-]+\.[a-z]{2,}\/\S+)\s+v(\d\S*)/) || l.match(/^\s*([A-Za-z][\w.-]*)\s*=\s*(?:\{[^}]*version\s*=\s*)?"[~^>=<\s]*v?(\d[^"\s]*)"/) || l.match(/^\s*gem\s+['"]([\w.-]+)['"]\s*,\s*['"][~^>=<\s]*(\d[^'"\s]*)['"]/); return m && !/^(version|rust-version|edition|go|toolchain)$/.test(m[1]) ? [m[1], m[2]] : null; };
      const manifests = fs_.filter((f) => !LOCK_FILE.test(f.path) || /go\.mod$/.test(f.path));
      const read = (keep) => { const from = new Map(), to = new Map(); for (const f of manifests) for (const l of (f.diff || '').split('\n')) { if (!/^[-+]/.test(l) || /^(\+\+\+|---)/.test(l) || !keep(l)) continue; const d = depOf(l.slice(1)); if (d) (l[0] === '-' ? from : to).set(d[0], d[1]); } return [...to].filter(([d, v]) => from.has(d) && from.get(d) !== v).map(([d, v]) => [d, from.get(d), v]); };
      let bumps = read((l) => !/\/\/\s*indirect/.test(l));
      if (!bumps.length) bumps = read(() => true);
      const versionOnly = manifests.length && manifests.every((f) => (f.diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)).every((l) => /^.\s*"?version"?\s*[:=]/.test(l)));
      const gm = versionOnly ? '' : bumps.length === 1 ? `Bumped ${bumps[0][0]} from ${bumps[0][1]} to ${bumps[0][2]}` : bumps.length >= 2 && bumps.length <= 3 ? `Bumped ${list(bumps.map((b) => b[0].split('/').slice(-2).join('/')))}` : !/^Updated dependencies/.test(msg.gitmoji) && (bumps.length || !manifests.length) ? 'Updated dependencies' : '';
      if (gm && gm.length <= 72) Object.assign(msg, { type: 'build', emoji: '⬆️', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + (gm.startsWith('Bumped') ? 'bump' + gm.slice(6) : 'update dependencies') });
    }
    // A lint pass says so.
    if (g.lint && !shaped) {
      const gm = `Fixed lint issues across ${fs_.length} files`;
      Object.assign(msg, { type: 'style', emoji: '🚨', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'fix' + gm.slice(5) });
    }
    // One word swapped for another everywhere says both words.
    if (Array.isArray(g.swap) && !shaped && !/^(Changed|Renamed) .* (to|from) /.test(msg.gitmoji)) {
      const gm = `Changed “${g.swap[0]}” to “${g.swap[1]}” across ${fs_.length} files`;
      Object.assign(msg, { type: msg.type === 'test' ? 'chore' : msg.type, gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'change' + gm.slice(7) });
    }
    // A sweep says what it did and how far it went: the option every call gained, the helper every
    // file took up. "Updated notes and regroup" names two of the fifteen places and not the change.
    {
      const nFiles = new Set(fs_.map((f) => f.path)).size;
      const arg = !shaped && argSweeps.find((a) => a.callee && a.word && g.idx.filter((i) => a.is.includes(i)).length >= g.idx.length * 0.8);
      const gm = arg ? `Added ${/^[aeiou]/i.test(arg.word) ? 'an' : 'a'} ${arg.word} to ${arg.callee} calls across ${nFiles} files`
        : g.call && !shaped && nFiles >= 3 && /^(Updated|Refined|Changed|Reworked|Tidied) /.test(msg.gitmoji || '') ? `Wired ${g.call} into ${nFiles} files` : '';
      if (gm) Object.assign(msg, { gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + gm[0].toLowerCase() + gm.slice(1) });
    }
    // Styles that were only taken out (no chunk adds a line) are a removal, named for the property
    // most of the chunks drop: "Removed backdrop filter and glass blur", not "Refined colours in button".
    if (!shaped && g.idx.length >= 3 && /^(Refined|Updated|Simplified|Reworked|Changed) /.test(msg.gitmoji || '') && g.idx.every((i) => /\.(s?css|less|sass|styl)$/i.test(files[i].path) && !files[i].add && files[i].del)) {
      const per = new Map();
      for (const i of g.idx) { const seen = new Set(); for (const l of (files[i].diff || '').split('\n')) { const m = l[0] === '-' && !l.startsWith('---') && l.slice(1).match(/^\s*(?:-(?:webkit|moz|ms|o)-)?(--[a-z][\w-]*|[a-z][a-z-]+)\s*:\s*[^;{}]+;?\s*$/); if (m) seen.add(m[1]); } for (const x of seen) per.set(x, (per.get(x) || 0) + 1); }
      const ranked = [...per].sort((a, b) => b[1] - a[1]);
      const say = (x) => x.replace(/^--/, '').replace(/-/g, ' ');
      if (ranked.length && ranked[0][1] >= g.idx.length * 0.5) {
        const also = ranked.slice(1).find(([x, c]) => c >= 2 && !say(x).includes(say(ranked[0][0])) && !say(ranked[0][0]).includes(say(x)));
        const gm = `Removed ${say(ranked[0][0])}${also ? ` and ${say(also[0])}` : ''}`;
        Object.assign(msg, { emoji: learn.emojiForType?.remove || '🔥', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'remove' + gm.slice(7) });
      }
    }
    // A sweep of spelling fixes says so, with the word when there was just one.
    if (Array.isArray(g.typos) && !shaped) {
      const gm = g.typos.length === 1 ? `Fixed typo “${g.typos[0][0]}”${fs_.length > 1 ? ` in ${fs_.length} files` : ''}` : `Fixed typos in ${fs_.length > 3 ? fs_.length + ' files' : names}`;
      Object.assign(msg, { type: 'docs', emoji: '✏️', gitmoji: gm, conventional: (msg.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + 'fix' + gm.slice(5) });
    }
    // Conventional subjects are imperative whatever path wrote them: "change border", "turn Today into Home".
    if (msg.conventional) msg.conventional = msg.conventional.replace(/^((?:[a-z]+(?:\([^)]*\))?!?: )?)([a-z]+)\b/, (m, pre, w) => { const imp = TO_IMP[w[0].toUpperCase() + w.slice(1)]; return pre + (imp ? imp.toLowerCase() : w); });
    // "Added Akt font for fonts" says the same thing twice.
    msg.gitmoji = msg.gitmoji.replace(/\b(\w{3,}) for (?:the )?\1s$/i, '$1');
    // Taking something out is 🔥 whatever it was: a button, a page, a folder of images.
    if (/^Removed /.test(msg.gitmoji) && !/ and (added|updated|changed) /.test(msg.gitmoji) && msg.type !== 'style' && ['✨', '🍱'].includes(msg.emoji)) msg.emoji = learn.emojiForType?.remove || '🔥';
    // "Added The branch switcher": a phrase lifted from the start of a comment keeps its capital; mid-subject it reads as a slip.
    if (msg.gitmoji) msg.gitmoji = msg.gitmoji.replace(/^([A-Z][a-z]+) (The|An?) (?=[a-z])/, (m, v, art) => `${v} ${art.toLowerCase()} `);
    // "Added Link preview card (Open Graph / Twitter card), 1200×630": a title lifted whole from a file's
    // opening comment keeps its aside and its measurements. The subject is the thing: "Added a link preview card".
    if (msg.gitmoji) msg.gitmoji = msg.gitmoji.replace(/^(Added|Updated|Reworked) ([A-Z][a-z]+)((?: [a-z][a-z-]*){1,4}) \([^)]*\)(?:,.*)?$/, (m, v, w, rest) => `${v} ${v === 'Added' ? (/^[aeiou]/i.test(w) ? 'an ' : 'a ') : ''}${w.toLowerCase()}${rest}`);
    // "Updated file row in commit view" reads as "updated file" at a glance; the article sets the noun apart.
    if (msg.gitmoji) msg.gitmoji = msg.gitmoji.replace(/^(Updated|Changed|Refined|Reworked) (file|files|app|code) (?!in |for |of |and |to |on |from |with )(?=[a-z]+ )/, '$1 the $2 ');
    if (learn.tense === 'imperative') msg.gitmoji = toImperative(msg.gitmoji);
    return {
      id: 'g' + (k + 1), ...(g.at != null ? { fixedAt: g.at } : {}),
      title: label,
      files: fs_.map((f) => f.path),
      ...(Object.keys(hunks).length ? { hunks } : {}),
      size: fs_.reduce((s, f) => s + f.add + f.del, 0),
      why: ([...reasons].filter((x) => !/^saved /.test(x)).slice(0, 3).join('·') || 'one file') + (review ? '· weak links; check this grouping' : '') + (timeSays.say ? '·' + timeSays.say : ''),
      confidence,
      review,
      ...(ties.length ? { ties } : {}),
      ...msg,
    };
  };
  let out = groups.map(build);
  // Pieces of one file that read the same ("Refined colours and shadows" three times in styles.css)
  // found nothing to tell them apart: people commit those as one change, so they become one.
  if (!Array.isArray(learn.fixed)) {
    // Nameless style touch-ups in one stylesheet ("Refined spacing and layout") count as the same too.
    const nameless = (o) => /\.(s?css|less)$/i.test(o.files[0]) && /^Refined (styles|((colours|spacing|layout|type|animations|corners|shadows)( and |, )?)+)$/.test(o.gitmoji);
    const key = (o) => (new Set(o.files).size === 1 ? o.files[0] + '\0' + (nameless(o) ? 'refined' : o.gitmoji) : '');
    const seen = new Map();
    groups.forEach((g, k) => { const s = key(out[k]); if (!s) return; if (!seen.has(s)) seen.set(s, []); seen.get(s).push(k); });
    const twins = [...seen.values()].filter((ks) => ks.length > 1);
    if (twins.length) {
      const drop = new Set(twins.flatMap((ks) => ks.slice(1)));
      for (const ks of twins) groups[ks[0]] = { ...groups[ks[0]], idx: ks.flatMap((k) => groups[k].idx) };
      groups = groups.filter((_, k) => !drop.has(k));
      out = groups.map(build);
    }
  }
  // Names are read once more when the groups are final (see plainerSubject): only the words change.
  out.forEach((o, k) => {
    const better = plainerSubject(o.gitmoji || '', groups[k].idx.map((i) => files[i]));
    if (better && better.gitmoji && better.gitmoji !== o.gitmoji) Object.assign(o, better, { conventional: (o.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + toImperative(better.gitmoji).replace(/^\w/, (c) => c.toLowerCase()) });
  });
  // ---- The author's voice (voice.mjs), last of all: their usual verb for this kind of change, their own
  // name for the place, what they typed over a suggestion before. Only the words change, never the groups.
  if (learn.voice) out.forEach((o, k) => {
    const said = applyVoice(o.gitmoji || '', { files: groups[k].idx.map((i) => files[i]) }, learn.voice.profile, learn.voice.fixes);
    if (said && said !== o.gitmoji) Object.assign(o, { gitmoji: said, conventional: (o.conventional?.match(/^([a-z]+(?:\([^)]*\))?!?: )/)?.[1] || '') + bareVerb(said, toImperative).replace(/^\w/, (c) => c.toLowerCase()) });
  });
  // Which suggestions can't be pushed without another one.
  {
    const groupOf = new Array(n).fill(null);
    groups.forEach((g, k) => { for (const i of g.idx) groupOf[i] = k; });
    const needs = pushNeeds(files, groupOf);
    for (const [key, whys] of needs) {
      const [a, b] = key.split('>').map(Number);
      (out[a].needs || (out[a].needs = [])).push({ id: out[b].id, title: out[b].gitmoji || out[b].title, why: [...whys].slice(0, 3) });
    }
    for (const o of out) o.safe = !o.needs;
  }
  return out.sort((a, b) => b.size - a.size);
}

export { suggestGroups };
