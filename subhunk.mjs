// Parts of a chunk. git cuts a diff into chunks by distance alone, so one chunk can hold several jobs:
// four features' styles added at the end of a sheet, or three functions that sit next to each other.
// This cuts a chunk further, at seams a person would also see: a blank line between blocks of rules
// in a stylesheet, the start of a top-level function in code. It never cuts inside a rule or a function.
// Every part is a real chunk of its own (head, lines, id): it can be committed or discarded alone, in
// any order, because its patch is the parent chunk with the other parts' lines left as they are.
// No network, no AI: only the lines of the diff.
import crypto from 'node:crypto';
import { readDiff, langOf, SYNTAX } from './syntax.mjs';

const hid = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
// minPart: a part with fewer changed lines than this joins its neighbour, so a chunk needs twice as many
// to be cut at all. maxParts: a chunk that would fall into more pieces than this is left whole.
// There is no rule that looks at the chunk as a whole on purpose: once one part is committed, what is
// left must fall into the same parts with the same ids, or the cart would lose track of them.
export const SPLIT = { on: true, minPart: 5, maxParts: 12, context: 3, css: true, code: true };
// bench only: STAGED_SPLIT='{"minPart":6}' tries other settings without editing this file
if (process.env.STAGED_SPLIT) { try { Object.assign(SPLIT, JSON.parse(process.env.STAGED_SPLIT)); } catch {} }
const CSS = /\.(s?css|less)$/i;
const CODE = /\.(m?[jt]sx?|cjs|py|go|rs)$/i;
export const splittable = (p) => CSS.test(p) || CODE.test(p);

const sign = (l) => (l[0] === '+' || l[0] === '-' ? l[0] : ' ');
const text = (l) => l.slice(1);
const indent = (t) => t.match(/^[ \t]*/)[0].length;
const isChanged = (l) => l[0] === '+' || l[0] === '-';

// The smallest honest pieces of a chunk: one per top-level rule or statement, a comment kept with what
// it sits on. Returns null when the chunk can't be read safely, else
// { atom: [atom index per line], atoms: [{ from, blankBefore, comment, single, changed }] }.
export function atomize(p, lines) {
  if (!splittable(p) || lines.some((l) => l[0] === '\\')) return null;
  const css = CSS.test(p);
  const ts = lines.map(text);
  const filled = ts.map((t) => t.trim() !== '');
  let base = 0;
  // a sheet: the level of the changed lines, so rules inside one @media are cut like rules at the top
  if (css) { base = Infinity; ts.forEach((t, i) => { if (filled[i] && isChanged(lines[i])) base = Math.min(base, indent(t)); }); if (!Number.isFinite(base)) return null; }
  const commentLine = (t) => (css ? /^\s*\/\*/.test(t) : /^\s*(\/\/|\/\*|\*|#(?!\[)|@[A-Za-z])/.test(t) || /^\s*#\[/.test(t));
  // lines inside a /* … */ that runs over several lines are never a start
  const inBlock = []; let open = false;
  for (let i = 0; i < ts.length; i++) {
    inBlock[i] = open;
    const t = ts[i]; let k = 0;
    while (k < t.length) { if (!open) { const a = t.indexOf('/*', k); if (a < 0) break; open = true; k = a + 2; } else { const b = t.indexOf('*/', k); if (b < 0) break; open = false; k = b + 2; } }
  }
  // What each line really is (syntax.mjs), where the piece can be read with confidence: a line inside a
  // `template` or a comment is never a start, and in a sheet neither is more of a value.
  let syn = null;
  if (SYNTAX.seams && langOf(p)) { try { syn = readDiff(lines, langOf(p)); } catch { syn = null; } }
  const inside = (i) => { const r = syn && syn[i]; if (!r || !r.known) return false; return css ? r.kind === 'decl' : r.starts !== 'code'; };
  const startChar = css ? /^[^}\])\s]/ : /^[A-Za-z_$@#/]/;
  const carries = (t) => /[,(\[+\-*=&|?<>\\]$/.test(t.trimEnd()) && !/\*\/\s*$/.test(t);
  const isStart = (i) => {
    if (!filled[i] || inBlock[i] || indent(ts[i]) !== base) return false;
    if (inside(i)) return false;
    const t = ts[i].slice(base);
    if (!startChar.test(t)) return false;
    if (!css && /^(else|elif|except|finally|catch)\b/.test(t)) return false;
    if (commentLine(ts[i])) return true;
    // in a sheet only a rule opens a block: `color: red;` and `@include x;` are the inside of one
    if (css && !/\{/.test(t) && !/,\s*$/.test(t)) return false;
    // a line that only carries on the one before (a list of selectors, an argument list) is not a start
    for (let j = i - 1; j >= 0; j--) {
      if (!filled[j]) break;
      if (sign(lines[j]) !== ' ' && sign(lines[i]) !== ' ' && sign(lines[j]) !== sign(lines[i])) continue;
      if (!commentLine(ts[j]) && !inBlock[j] && indent(ts[j]) === base && carries(ts[j])) return false;
      break;
    }
    return true;
  };
  const atom = new Array(lines.length).fill(0);
  const atoms = [{ from: 0, blankBefore: false, comment: false }];
  // pend: the atom so far is only a comment, so the rule or function right under it joins it
  let blank = false, pend = false;
  for (let i = 0; i < lines.length; i++) {
    if (!filled[i]) { blank = true; pend = false; atom[i] = atoms.length - 1; continue; }
    const start = isStart(i), isCom = commentLine(ts[i]) || inBlock[i];
    // not a seam: a new line that replaces the old line right above it
    let r = i - 1; while (r >= 0 && sign(lines[r]) === '+') r--;
    const replaces = sign(lines[i]) === '+' && r >= 0 && r < i && sign(lines[r]) === '-' && lines.slice(r + 1, i).every((l) => l[0] === '+');
    // (further down the new lines, a comment or a blank line still opens a new block)
    const opens = replaces && r < i - 1 && (isCom || blank);
    if (i > 0 && start && !pend && (!replaces || opens)) { atoms.push({ from: i, blankBefore: blank, comment: isCom }); pend = isCom; }
    else pend = i === 0 ? start && isCom : pend && isCom;
    atom[i] = atoms.length - 1;
    blank = false;
  }
  for (const [k, a] of atoms.entries()) {
    const to = k + 1 < atoms.length ? atoms[k + 1].from : lines.length;
    let body = 0, changed = 0;
    // a part's size is counted on the new side when it has one, so a one-line statement that replaced
    // another one-line statement still counts as one line
    const hasPlus = lines.slice(a.from, to).some((l) => l[0] === '+');
    for (let i = a.from; i < to; i++) {
      if (isChanged(lines[i])) changed++;
      if (filled[i] && !(inBlock[i] || commentLine(ts[i])) && (sign(lines[i]) === ' ' || sign(lines[i]) === (hasPlus ? '+' : '-'))) body++;
    }
    a.to = to; a.single = body <= 1; a.changed = changed;
  }
  return { atom, atoms, css };
}

// Which part each changed line belongs to, or null when the chunk stays whole.
export function partsOf(p, lines, opt = SPLIT) {
  const A = atomize(p, lines);
  if (!A || (A.css ? !opt.css : !opt.code)) return null;
  const live = A.atoms.map((a, k) => k).filter((k) => A.atoms[k].changed);
  if (live.length < 2) return null;
  // a blank line anywhere between two changed atoms
  const gap = (x, y) => { for (let k = x + 1; k <= y; k++) if (A.atoms[k].blankBefore) return true; return false; };
  // A seam is judged by the two blocks on either side of it and nothing else.
  // A sheet is read in blocks set apart by blank lines. In code each top-level function or block is its
  // own part, and one-line statements in a row stay together until a blank line or a comment.
  const seam = (x, y) => (A.css ? gap(x, y) : !A.atoms[x].single || !A.atoms[y].single || gap(x, y) || A.atoms[y].comment || y - x > 1);
  let groups = [[live[0]]];
  for (let n = 1; n < live.length; n++) { if (seam(live[n - 1], live[n])) groups.push([live[n]]); else groups[groups.length - 1].push(live[n]); }
  const size = (g) => g.reduce((s, k) => s + A.atoms[k].changed, 0);
  // Small blocks that touch (no unchanged block between them) are gathered, left to right, until
  // together they are big enough to stand alone.
  {
    const out = []; let run = null;
    for (const g of groups) {
      const touches = run && g[0] - run[run.length - 1] === 1;
      if (run && touches && size(run) < opt.minPart && size(g) < opt.minPart) { run.push(...g); continue; }
      run = size(g) < opt.minPart ? g.slice() : null;
      out.push(run || g);
    }
    groups = out;
  }
  // a part still too small to stand alone joins the one before it (the first joins the next)
  for (let n = 0; n < groups.length && groups.length > 1;) {
    if (size(groups[n]) >= opt.minPart) { n++; continue; }
    if (n === 0) { groups[1] = [...groups[0], ...groups[1]]; groups.shift(); } else { groups[n - 1].push(...groups[n]); groups.splice(n, 1); }
  }
  if (groups.length < 2 || groups.length > opt.maxParts) return null;
  const partOfAtom = new Map(); groups.forEach((g, n) => g.forEach((k) => partOfAtom.set(k, n)));
  return { count: groups.length, part: lines.map((l, i) => (isChanged(l) ? partOfAtom.get(A.atom[i]) : -1)) };
}

const HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
// One chunk holding only the picked lines of `lines`. forward: a patch on top of what's committed (the
// other changes are not there yet: their added lines are left out, their removed lines stay as they
// are). reverse: a patch whose result is the file on disk, to take the picked lines back out with
// `git apply -R` (the other changes are there: their added lines stay, their removed lines are gone).
export function buildHunk(head, lines, picked, { reverse = false, context = SPLIT.context } = {}) {
  const m = head.match(HEAD); if (!m) return null;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], s = sign(l), t = l.slice(1);
    if (l[0] === '\\') { if (out.length && out[out.length - 1].src === i - 1) out.push({ l, src: i, note: true }); continue; }
    if (s === ' ') out.push({ l: ' ' + t, src: i });
    else if (picked(i)) out.push({ l, src: i, ch: true });
    else if ((s === '-') !== reverse) out.push({ l: ' ' + t, src: i });
  }
  const first = out.findIndex((x) => x.ch); if (first < 0) return null;
  let last = out.length - 1; while (!out[last].ch) last--;
  let from = first, need = context; while (from > 0 && need > 0) { from--; if (!out[from].note) need--; }
  let to = last; need = context; while (to + 1 < out.length && (need > 0 || out[to + 1].note)) { to++; if (!out[to].note) need--; }
  // where the kept lines start: counted on the side that is known exactly (old side forward, new side reverse)
  let skipOld = 0, skipNew = 0;
  for (let i = 0; i < from; i++) { const c = out[i].l[0]; if (out[i].note) continue; if (c !== '+') skipOld++; if (c !== '-') skipNew++; }
  const body = out.slice(from, to + 1).map((x) => x.l);
  const oc = body.filter((l) => l[0] === ' ' || l[0] === '-').length, nc = body.filter((l) => l[0] === ' ' || l[0] === '+').length;
  const os = +m[1] + (m[2] === '0' ? 0 : skipOld), ns = +m[3] + (m[4] === '0' ? 0 : skipNew);
  return { os, oc, ns, nc, tail: m[5], lines: body, add: body.filter((l) => l[0] === '+').length, del: body.filter((l) => l[0] === '-').length, exact: reverse ? 'new' : 'old' };
}
const headOf = (b) => `@@ -${b.os}${b.oc === 1 ? '' : ',' + b.oc} +${b.ns}${b.nc === 1 ? '' : ',' + b.nc} @@${b.tail}`;

// Lines one file's chunks move rather than change: taken out in one place, put back in another.
function movedLines(files) {
  const plus = new Map(), minus = new Map();
  const note = (map, t) => { t = t.trim(); if (t.length >= 4) map.set(t, (map.get(t) || 0) + 1); };
  for (const f of files) {
    if (f.binary) continue;
    const ls = f.hunks ? f.hunks.flatMap((h) => h.all || h.lines) : (f.diff || '').split('\n');
    for (const l of ls) { if (/^(\+\+\+|---)/.test(l)) continue; if (l[0] === '+') note(plus, l.slice(1)); else if (l[0] === '-') note(minus, l.slice(1)); }
  }
  return { plus, minus };
}
// a chunk that only adds (or only removes) lines the same pile removes (or adds) elsewhere is a move
function isMove(lines, moved) {
  const ch = lines.filter(isChanged).filter((l) => l.slice(1).trim().length >= 4);
  if (ch.length < 6) return false;
  const s = ch[0][0]; if (ch.some((l) => l[0] !== s)) return false;
  const other = s === '+' ? moved.minus : moved.plus;
  return ch.filter((l) => other.has(l.slice(1).trim())).length >= 0.8 * ch.length;
}

const baseId = (lines) => hid(lines.join('\n'));
// The parts of one chunk as chunks of their own, or null when it stays whole.
// A part is shown the way git would show it once every other part is committed: its own changes, in
// the file as it is on disk. Its id is the id that chunk would have, so a part keeps its id when its
// neighbours are committed first, and even when it is the last one left and git lists it by itself.
// `seen` counts twins the way parseHunks does.
export function splitHunk(p, h, opt = SPLIT, seen = new Map()) {
  const lines = h.all || h.lines;
  const P = partsOf(p, lines, opt); if (!P) return null;
  const subs = [];
  for (let n = 0; n < P.count; n++) {
    const b = buildHunk(h.head, lines, (i) => P.part[i] === n, { reverse: true, context: opt.context }); if (!b) return null;
    b.os = b.ns;
    const base = baseId(b.lines);
    const k = seen.get(base) || 0; seen.set(base, k + 1);
    subs.push({ id: k ? hid(base + ':' + k) : base, head: headOf(b), add: b.add, del: b.del, lines: b.lines.slice(0, 80), all: b.lines, parent: h.id, part: n, parts: P.count });
  }
  // the first part carries the chunk as it was, so grouping can still start from whole chunks
  subs[0].whole = h;
  return subs;
}
// one file's chunks with the cut ones replaced by their parts; `skip(h)` leaves a chunk whole
function cutHunks(p, hunks, opt, skip) {
  const seen = new Map(), out = [];
  for (const h of hunks) {
    const subs = h.parent || (skip && skip(h)) ? null : splitHunk(p, h, opt, seen);
    if (subs) { out.push(...subs); continue; }
    const base = baseId(h.all || h.lines); seen.set(base, (seen.get(base) || 0) + 1);
    out.push(h);
  }
  return out;
}

// Every file's chunks, cut into parts where they hold more than one thing. Files are changed in place.
export function splitFiles(files, opt = SPLIT) {
  if (!opt.on) return files;
  const moved = movedLines(files);
  for (const f of files) {
    if (!f.hunks?.length || f.status !== 'M' || f.binary || !splittable(f.path)) continue;
    const out = cutHunks(f.path, f.hunks, opt, (h) => isMove(h.all || h.lines, moved));
    if (out.length !== f.hunks.length) f.hunks = out;
  }
  return files;
}

// ---------- staging ----------
// The patch for the chunks and parts asked for by id, out of one file's `git diff HEAD -U3`
// (parsed: { header, hunks: [{ id, head, lines }] }). Returns { patch, missing: [ids not found] }.
// Parts of one chunk that are asked for together go in as one chunk.
export function patchFor(p, parsed, ids, { reverse = false, opt = SPLIT } = {}) {
  const { header, hunks } = parsed;
  const want = new Set(ids), found = new Set();
  const plan = hunks.map(() => null); // per chunk: 'all' or a Set of line indexes
  for (const [n, h] of hunks.entries()) if (want.has(h.id)) { plan[n] = 'all'; found.add(h.id); }
  if (found.size < want.size && opt.on) {
    // every chunk is cut here, moved ones too: an id is only ever one the app was given
    const seen = new Map();
    for (const [n, h] of hunks.entries()) {
      const subs = splitHunk(p, h, opt, seen);
      if (!subs) { const base = baseId(h.lines); seen.set(base, (seen.get(base) || 0) + 1); continue; }
      const P = partsOf(p, h.lines, opt);
      for (const s of subs) {
        if (!want.has(s.id) || found.has(s.id) || plan[n] === 'all') continue;
        (plan[n] ||= new Set()); h.lines.forEach((_, i) => { if (P.part[i] === s.part) plan[n].add(i); }); found.add(s.id);
      }
    }
  }
  const missing = [...want].filter((id) => !found.has(id));
  if (missing.length) return { patch: '', missing };
  // nothing but whole chunks: the patch is the diff's own text, as it always was
  if (plan.every((x) => x === null || x === 'all')) return { patch: [...header, ...hunks.filter((_, n) => plan[n]).flatMap((h) => [h.head, ...h.lines])].join('\n') + '\n', missing };
  const out = [...header]; let delta = 0;
  for (const [n, h] of hunks.entries()) {
    if (!plan[n]) continue;
    const b = buildHunk(h.head, h.lines, plan[n] === 'all' ? (i) => isChanged(h.lines[i]) : (i) => plan[n].has(i), { reverse, context: opt.context });
    if (!b) continue;
    if (reverse) b.os = b.ns - delta; else b.ns = b.os + delta;
    delta += b.nc - b.oc;
    out.push(headOf(b), ...b.lines);
  }
  return { patch: out.join('\n') + '\n', missing };
}
