// Parts of a chunk: where a chunk is cut, where it is not, and that every part can be committed or
// discarded alone, in any order, in a real git repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { partsOf, splitHunk, splitFiles, patchFor, atomize } from '../subhunk.mjs';
import { parseHunks, suggestGroups } from '../commit.mjs';

const hunk = (text) => text.replace(/^\n/, '').replace(/\n$/, '').split('\n');
const count = (p, text) => partsOf(p, hunk(text))?.count || 1;

test('a sheet is cut at blank lines between blocks of rules, and a comment stays with its rule', () => {
  const lines = hunk(`
 .old { color: red; }
+
+/* card */
+.card { padding: 4px; }
+.card b { margin: 0; }
+/* its note */
+.card .note { color: grey; }
+.card .note b { color: black; }
+
+/* rows */
+.row { display: flex; }
+.row + .row { border-top: 1px solid; }
+.row b { margin: 0; }
+.row i { margin: 0; }
`);
  const P = partsOf('a.css', lines);
  assert.equal(P.count, 2);
  assert.deepEqual(P.part.filter((n) => n >= 0), [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
});

test('rules inside one @media are cut the same way', () => {
  assert.equal(count('a.scss', `
 @media (max-width: 600px) {
   .a { color: red; }
+  .b { color: red; }
+  .b i { color: red; }
+  .b u { color: red; }
+  .b s { color: red; }
+  .b a { color: red; }
+
+  .c { color: blue; }
+  .c i { color: blue; }
+  .c u { color: blue; }
+  .c s { color: blue; }
+  .c a { color: blue; }
 }
`), 2);
});

test('code is cut at top-level functions; one-line statements in a row stay together', () => {
  const lines = hunk(`
 const A = 1;
+const B = 2;
+const C = 3;
+const D = 4;
+const E = 5;
+const F = 6;
+// what it does
+function one(x) {
+  const y = x + 1;
+  return y;
+}
 function kept() {
   return 1;
 }
+export function two() {
+  const z = 2;
+  const w = 3;
+  return z + w;
+}
`);
  const P = partsOf('a.js', lines);
  assert.equal(P.count, 3);
  assert.deepEqual(P.part.filter((n) => n >= 0), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
});

test('never cut inside a function body, a rule, a small chunk, or a file kind it cannot read', () => {
  // everything sits inside one function: the indented statements are not seams
  assert.equal(count('a.js', `
 function big() {
+  const a = 1;
+  const b = 2;
+  const c = 3;
+  const d = 4;
+
+  const e = 5;
+  const f = 6;
+  const g = 7;
+  const h = 8;
   return a;
 }
`), 1);
  // one rule over several lines
  assert.equal(count('a.css', `
 .a {
+  color: red;
+  margin: 0;
+  padding: 0;
+  border: 0;
+
+  display: flex;
+  gap: 4px;
+  width: 0;
+  height: 0;
 }
`), 1);
  // two functions, but one of the two parts would be a single line
  assert.equal(count('a.js', `
 function a() {
-  return 1;
+  return 2;
 }
 function b() {
-  return 1;
+  return 2;
 }
`), 1);
  // a template's lines at the left edge are not statements
  assert.equal(count('a.js', `
 function page() {
   return \`
+<div class="a">
+<b>one</b>
+<b>two</b>
+</div>
+<div class="b">
+<b>one</b>
+<b>two</b>
+</div>
\`;
 }
`), 1);
  assert.equal(partsOf('a.md', hunk('+# a\n+one\n+one\n+one\n+\n+# b\n+two\n+two\n+two')), null);
  assert.equal(partsOf('a.css', hunk('+.a { }\n+.b { }\n+.c { }\n+.d { }\n+\n+.e { }\n+.f { }\n+.g { }\n+.h { }\n\\ No newline at end of file')), null);
});

test('a new line that replaces the old line above it is not a seam', () => {
  assert.equal(atomize('a.js', hunk(`
-export async function open() {
+// last: show last week
+export function open(last = false) {
   return 1;
 }
`)).atoms.length, 1);
});

test('lines moved from one place to another are not cut', () => {
  const block = ['function one() {', '  return 1;', '  // a', '  // b', '}', 'function two() {', '  return 2;', '  // a', '  // b', '}'];
  const mk = (sign) => ({ id: sign, head: '@@ -1,3 +1,13 @@', all: [' const top = 1;', ...block.map((l) => sign + l), ' const end = 1;'], add: sign === '+' ? 10 : 0, del: sign === '-' ? 10 : 0 });
  const files = splitFiles([{ path: 'a.js', status: 'M', hunks: [mk('-'), mk('+')] }]);
  assert.equal(files[0].hunks.length, 2);
  // the same lines only added are cut
  assert.equal(splitFiles([{ path: 'a.js', status: 'M', hunks: [mk('+')] }])[0].hunks.length, 2);
});

// ---------- a real repo ----------
const git = (dir, args, input) => execFileSync('git', args, { cwd: dir, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const BASE = {
  'style.css': ['.top { color: red; }', '.mid { color: red; }', '@media (max-width: 9px) {', '  .x { color: red; }', '}', ''].join('\n'),
  'app.js': ['const A = 1;', '', 'function first(x) {', '  const y = x + 1;', '  return y;', '}', '', 'function gone() {', '  const a = 1;', '  const b = 2;', '  return a + b;', '}', '', 'function last() {', '  return 9;', '}', ''].join('\n'),
};
const WORK = {
  'style.css': ['.top { color: red; }', '.mid { color: red; }', '@media (max-width: 9px) {', '  .x { color: red; }', '}', '',
    '/* card */', '.card { padding: 4px; }', '.card b { margin: 0; }', '.card i { margin: 0; }', '.card u { margin: 0; }', '',
    '/* rows */', '.row { display: flex; }', '.row + .row { border-top: 1px solid; }', '.row b { margin: 0; }', '.row i { margin: 0; }', '',
    '/* label */', '.label { height: 22px; }', '.label input { font-size: 12px; }', '.label svg { flex: none; }', '.label b { flex: none; }', ''].join('\n'),
  'app.js': ['const A = 1;', '', 'function first(x, z) {', '  const y = x + z;', '  const w = y * 2;', '  return w;', '}', '', '// a new one', 'function added() {', '  const q = 1;', '  return q;', '}', '', 'function last() {', '  const n = 9;', '  const m = 1;', '  const k = 2;', '  return n + m + k;', '}', ''].join('\n'),
};
function repo() {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'tmp-repos');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'r-'));
  git(dir, ['init', '-q']);
  for (const [p, t] of Object.entries(BASE)) fs.writeFileSync(path.join(dir, p), t);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base']);
  for (const [p, t] of Object.entries(WORK)) fs.writeFileSync(path.join(dir, p), t);
  return dir;
}
const read = (dir, p) => { const parsed = parseHunks(git(dir, ['diff', 'HEAD', '--no-color', '-U3', '--', p])); const f = { path: p, status: 'M', hunks: parsed.hunks.map((h) => ({ id: h.id, head: h.head, add: h.add, del: h.del, lines: h.lines, all: h.lines })) }; splitFiles([f]); return { parsed, hunks: f.hunks }; };
const perms = (xs) => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

for (const p of ['style.css', 'app.js']) {
  test(`${p}: every part commits alone and in any order, and keeps its id on the way`, () => {
    const first = repo();
    const ids = read(first, p).hunks.map((h) => h.id);
    assert.equal(read(first, p).parsed.hunks.length, 1, 'git sees one chunk');
    assert.equal(ids.length, 3, 'cut into three parts');
    assert.equal(new Set(ids).size, 3);
    fs.rmSync(first, { recursive: true, force: true });
    for (const order of perms(ids)) {
      const dir = repo();
      const seen = [];
      for (const id of order) {
        const now = read(dir, p);
        assert.ok(now.hunks.some((h) => h.id === id), `part ${id} is still listed under its id after ${seen.length} commits`);
        const { patch, missing } = patchFor(p, now.parsed, [id]);
        assert.deepEqual(missing, []);
        git(dir, ['apply', '--cached', '--recount', '-'], patch);
        const staged = git(dir, ['diff', '--cached', '--numstat']).trim().split('\t');
        const part = now.hunks.find((h) => h.id === id);
        assert.deepEqual([+staged[0], +staged[1]], [part.add, part.del], 'exactly that part is staged');
        git(dir, ['commit', '-q', '-m', 'part']);
        seen.push(id);
      }
      assert.equal(git(dir, ['show', `HEAD:${p}`]), WORK[p], `all parts in order ${order.join(',')} add up to the file on disk`);
      assert.equal(git(dir, ['status', '--porcelain', '--', p]).trim(), '');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${p}: two parts asked for together go in as one patch; a part can be discarded alone`, () => {
    const dir = repo();
    const { parsed, hunks } = read(dir, p);
    const { patch } = patchFor(p, parsed, [hunks[0].id, hunks[2].id]);
    git(dir, ['apply', '--cached', '--recount', '-'], patch);
    git(dir, ['commit', '-q', '-m', 'two parts']);
    const left = read(dir, p);
    assert.deepEqual(left.hunks.map((h) => h.id), [hunks[1].id], 'what is left is the middle part, under the same id');
    // discard it: the file on disk becomes what was just committed
    const back = patchFor(p, left.parsed, [hunks[1].id], { reverse: true });
    git(dir, ['apply', '-R', '--recount', '-'], back.patch);
    assert.equal(fs.readFileSync(path.join(dir, p), 'utf8'), git(dir, ['show', `HEAD:${p}`]));
    fs.rmSync(dir, { recursive: true, force: true });
    // discard one part first, from the untouched pile: the file on disk is then exactly the other two
    const d2 = repo();
    const r2 = read(d2, p);
    git(d2, ['apply', '-R', '--recount', '-'], patchFor(p, r2.parsed, [r2.hunks[1].id], { reverse: true }).patch);
    const d3 = repo();
    const r3 = read(d3, p);
    git(d3, ['apply', '--cached', '--recount', '-'], patchFor(p, r3.parsed, [r3.hunks[0].id, r3.hunks[2].id]).patch);
    assert.equal(fs.readFileSync(path.join(d2, p), 'utf8'), git(d3, ['show', `:${p}`]));
    // (a part next to a discarded one can get a new id: its surrounding lines changed. Its changes did not.)
    assert.equal(read(d2, p).hunks.reduce((n, h) => n + h.add + h.del, 0), r2.hunks[0].add + r2.hunks[0].del + r2.hunks[2].add + r2.hunks[2].del);
    fs.rmSync(d2, { recursive: true, force: true }); fs.rmSync(d3, { recursive: true, force: true });
  });
}

test('whole chunks still go in as the diff\'s own text', () => {
  const dir = repo();
  const parsed = parseHunks(git(dir, ['diff', 'HEAD', '--no-color', '-U3', '--', 'app.js']));
  const { patch } = patchFor('app.js', parsed, [parsed.hunks[0].id]);
  assert.equal(patch, [...parsed.header, parsed.hunks[0].head, ...parsed.hunks[0].lines].join('\n') + '\n');
  assert.deepEqual(patchFor('app.js', parsed, ['nope']).missing, ['nope']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('grouping starts from whole chunks: parts with no proof stay where their chunk went', () => {
  const mk = (p, lines) => { const parsed = { hunks: [{ id: 'h1', head: `@@ -1,1 +1,${lines.length} @@`, lines, all: lines, add: lines.filter((l) => l[0] === '+').length, del: 0 }] }; return { path: p, status: 'M', add: parsed.hunks[0].add, del: 0, area: 'App', diff: lines.join('\n'), hunks: parsed.hunks }; };
  const sheet = () => mk('public/style.css', hunk(`
 .old { color: red; }
+
+.zeta-card { padding: 4px; }
+.zeta-card b { margin: 0; }
+.zeta-card i { margin: 0; }
+.zeta-card u { margin: 0; }
+.zeta-card a { margin: 0; }
+
+.omega-row { display: flex; }
+.omega-row b { margin: 0; }
+.omega-row i { margin: 0; }
+.omega-row u { margin: 0; }
+.omega-row a { margin: 0; }
`));
  const whole = suggestGroups([sheet()], { tense: 'past' });
  const cut = suggestGroups(splitFiles([sheet()]), { tense: 'past' });
  assert.equal(cut.length, whole.length);
  assert.deepEqual(cut.map((g) => g.gitmoji), whole.map((g) => g.gitmoji));
});
