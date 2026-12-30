// syntax.mjs: the scanner that reads JavaScript and CSS as written, and what subhunk.mjs does with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanJs, scanJsPiece, outlineJs, scanCss, scanCssPiece, readDiff, langOf } from '../syntax.mjs';
import { partsOf } from '../subhunk.mjs';

const L = (s) => s.split('\n');

test('a template literal with nested braces and backticks is text, its ${} holes are code', () => {
  const r = scanJs(L('const a = `<b class="${on ? `x${n}` : \'y\'}">{ not code }</b>`;\nconst b = 1;'));
  assert.equal(r[1].depth, 0);
  assert.equal(r[1].starts, 'code');
  assert.match(r[0].bare, /\$\{on \? ` \$\{n\}` : ' '\}/);
  assert.ok(!r[0].bare.includes('not code'));
  assert.equal(r.odd, 0);
});

test('a template that runs over lines: every line inside starts in the template', () => {
  const r = scanJs(L('const html = `\n<div>\n  function fake() {\n</div>`;\nfunction real() {\n  return 1;\n}'));
  assert.deepEqual(r.map((x) => x.starts), ['code', 'template', 'template', 'template', 'code', 'code', 'code']);
  assert.deepEqual(r.map((x) => x.depth), [0, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(outlineJs(L('const html = `\n<div>\n  function fake() {\n</div>`;\nfunction real() {\n  return 1;\n}')).map((d) => d.name), ['html', 'real']);
});

test('a regular expression is not a division, and a division is not a regular expression', () => {
  const r = scanJs(L('const re = /[/{]\\/*x{/g;\nconst q = a / b / c; // {\nconst t = x.replace(/"/g, "{").split(/\\//);\nif (ok) /}/.test(s);'));
  assert.deepEqual(r.map((x) => x.depth), [0, 0, 0, 0]);
  assert.match(r[1].bare, /a \/ b \/ c;/);
  assert.ok(!r[0].bare.includes('{'));
  assert.equal(r.endsIn, 'code');
});

test('comment marks inside strings are not comments; real comments are blanked', () => {
  const r = scanJs(L("const glob = 'src/**/*.js'; const u = \"http://x.test/a\";\nconst n = 1; /* gone { */ const m = 2; // also gone }\n/* open\n still { open\n*/ const k = 3;"));
  assert.equal(r[1].starts, 'code');
  assert.match(r[0].code, /src\/\*\*\/\*\.js/);
  assert.match(r[0].code, /http:\/\/x\.test/);
  assert.ok(!r[1].code.includes('gone'));
  assert.match(r[1].code, /const m = 2;/);
  assert.deepEqual(r.map((x) => x.starts), ['code', 'code', 'code', 'comment', 'comment']);
  assert.match(r[4].code, /const k = 3;/);
  assert.equal(r[4].depth, 0);
});

test('JSX text with an apostrophe does not open a string that eats a brace', () => {
  const r = scanJs(L("function A() {\n  return <p>don't {count} stop</p>;\n}\nconst after = 1;"));
  assert.equal(r[3].depth, 0);
});

test('outline of a module: imports, functions, classes, methods, object members, exports', () => {
  const src = L(`import { a, b as c } from './x.js';
export const row = (j) => \`<i>\${j}</i>\`;
export async function load(repo, { deep = false } = {}) {
  const local = 1;
  if (deep) { return { a: 1 }; }
  return local;
}
class Box extends Base {
  static make() { return new Box(); }
  get size() { return 1; }
  onClick = (e) => { e.stop(); };
}
const api = {
  start() { return 1; },
  stop: function () {},
  flip: async (x) => x,
  n: 3,
};
export { load as default, api };
let z = 5
var w = [
  1,
];`);
  const o = outlineJs(src);
  const by = (n) => o.find((d) => d.name === n);
  assert.deepEqual(o.filter((d) => d.kind === 'import')[0].names, ['a', 'c']);
  assert.equal(o.find((d) => d.kind === 'import').from, './x.js');
  assert.deepEqual([by('row').kind, by('row').exported, by('row').line, by('row').end], ['function', true, 1, 1]);
  assert.deepEqual([by('load').kind, by('load').line, by('load').end, by('load').depth], ['function', 2, 6, 0]);
  assert.deepEqual([by('local').kind, by('local').depth], ['const', 1]);
  assert.deepEqual([by('Box').kind, by('Box').line, by('Box').end], ['class', 7, 11]);
  assert.deepEqual(['make', 'size', 'onClick', 'start', 'stop', 'flip'].map((n) => by(n).kind), new Array(6).fill('method'));
  assert.equal(by('n'), undefined);
  assert.deepEqual([by('api').line, by('api').end], [12, 17]);
  assert.deepEqual(o.find((d) => d.kind === 'export').names, ['load', 'api']);
  assert.deepEqual([by('z').end, by('w').line, by('w').end], [19, 20, 22]);
});

test('a piece that starts inside a function: depth goes below zero, and what follows is still read', () => {
  const piece = L('    total += n;\n  }\n  return total;\n}\n\nexport function next(a) {\n  return a + 1;\n}');
  const r = scanJsPiece(piece);
  assert.equal(r.known, true);
  assert.equal(r.minDepth, -2);
  assert.equal(r[5].depth, -2);
  const o = outlineJs(piece, r);
  assert.deepEqual(o.map((d) => [d.name, d.line, d.end]), [['next', 5, 7]]);
});

test('a piece that starts inside a template literal is read as one', () => {
  const piece = L('  <p class="${cls}">${esc(name)}</p>\n</div>`;\n}\nfunction other() {\n  return 2;\n}');
  const r = scanJsPiece(piece);
  assert.equal(r.start, 'template');
  assert.equal(r.known, true);
  assert.deepEqual(r.map((x) => x.starts), ['template', 'template', 'code', 'code', 'code', 'code']);
});

test('a piece that could be read either way says so', () => {
  const r = scanJsPiece(L('some words and a tick ` here\nmore words'));
  assert.equal(r.known, false);
});

test('a piece that starts inside a comment', () => {
  const r = scanJsPiece(L(' * the rest of a note { with a brace\n */\nfunction f() {\n  return 1;\n}'));
  assert.equal(r.start, 'comment');
  assert.deepEqual(r.map((x) => x.depth), [0, 0, 0, 1, 1]);
});

test('CSS: rules, nested at-rules, declarations, a comment kept with its rule', () => {
  const src = L(`/* the card */
.card, .card:hover { padding: 8px; color: red; }
@media (min-width: 600px) {
  @supports (display: grid) {
    .card { display: grid; }
  }
}
@keyframes spin { from { rotate: 0; } to { rotate: 1turn; } }
.x {
  transition: opacity .2s,
    transform .2s;
  --gap: 4px;
}`);
  const r = scanCss(src);
  assert.deepEqual(r.map((x) => x.kind), ['comment', 'selector', 'at', 'at', 'selector', 'close', 'close', 'at', 'selector', 'decl', 'decl', 'decl', 'close']);
  assert.deepEqual(r.map((x) => x.depth), [0, 0, 0, 1, 2, 2, 1, 0, 0, 1, 1, 1, 1]);
  const card = r.rules[0];
  assert.deepEqual(card.selectors, ['.card', '.card:hover']);
  assert.deepEqual(card.comment, [0, 0]);
  assert.deepEqual(card.decls.map((d) => d.prop), ['padding', 'color']);
  assert.deepEqual(r.rules.filter((x) => x.at).map((x) => x.at), ['media', 'supports', 'keyframes']);
  assert.equal(r.rules.find((x) => x.at === 'keyframes').name, 'spin');
  const inner = r.rules.find((x) => x.depth === 2 && !x.at);
  assert.deepEqual([inner.selectors, inner.parent.at, inner.line, inner.end], [['.card'], 'supports', 4, 4]);
  const x = r.rules.find((y) => y.selectors[0] === '.x');
  assert.deepEqual(x.decls.map((d) => [d.prop, d.value.replace(/\s+/g, ' ')]), [['transition', 'opacity .2s, transform .2s'], ['--gap', '4px']]);
  assert.equal(r[r.length - 1].depth, 1);
});

test('CSS: every rule that opens on one line is seen', () => {
  const r = scanCss(L('@media (hover: hover) { .a:hover { color: red; } .b .c { color: blue; } }\n.d { top: 0; } .e { top: 1px; }'));
  assert.deepEqual(r[0].heads, ['.a:hover', '.b .c']);
  assert.deepEqual(r[1].heads, ['.d', '.e']);
  assert.equal(r[0].kind, 'at');
});

test('CSS: braces and semicolons inside strings, url() and comments are not structure', () => {
  const r = scanCss(L('.a { background: url(data:image/svg+xml;utf8,<svg>{}</svg>); content: "}{;"; } /* } */\n.b { color: red; }'));
  assert.deepEqual(r.map((x) => x.depth), [0, 0]);
  assert.equal(r.rules.length, 2);
  assert.deepEqual(r.rules[0].decls.map((d) => d.prop), ['background', 'content']);
});

test('SCSS: nesting, & rules, interpolation, // comments, a mixin with a block', () => {
  const r = scanCss(L(`// a note with a brace {
.nav {
  $gap: 4px;
  &-item { margin: $gap; }
  .is-#{$state} { color: red; }
  @include mq(md) { padding: 0; }
  a:hover { color: blue; }
}`), { scss: true });
  assert.equal(r[0].kind, 'comment');
  assert.equal(r[r.length - 1].kind, 'close');
  assert.equal(r.minDepth, 0);
  assert.deepEqual(r.rules.filter((x) => !x.at).map((x) => x.selectors[0]), ['.nav', '&-item', '.is-#{$state}', 'a:hover']);
  assert.equal(r.rules.find((x) => x.at === 'include').depth, 1);
  assert.equal(r[2].kind, 'decl');
});

test('a piece of a sheet that starts inside a rule', () => {
  const r = scanCssPiece(L('  color: red;\n}\n.next { top: 0; }'));
  assert.deepEqual(r.map((x) => x.kind), ['decl', 'close', 'selector']);
  assert.equal(r.minDepth, -1);
});

test('a diff is read per side: removed lines as the old file had them', () => {
  const diff = ['@@ -1,4 +1,4 @@', ' const a = 1;', '-const s = `old', '+const s = "new";', ' text`;', ' function f() {}'];
  const r = readDiff(diff, 'js');
  assert.equal(r[0], null);
  assert.equal(r[2].starts, 'code');
  assert.equal(r[3].starts, 'code');
  // the two sides disagree about where line 4 sits, so neither is trusted
  assert.ok(r.every((x) => !x || typeof x.known === 'boolean'));
  assert.equal(langOf('a/b.tsx'), 'js');
  assert.equal(langOf('a/b.scss'), 'scss');
  assert.equal(langOf('a/b.py'), null);
});

test('ten thousand lines are read in linear time', () => {
  const unit = L('export function f(a) {\n  const s = `x${a}y`; // note\n  return /re/.test(s) ? { a } : null;\n}\n');
  const big = []; for (let i = 0; i < 2000; i++) big.push(...unit);
  const t = performance.now(); const r = scanJs(big); const o = outlineJs(big, r); const ms = performance.now() - t;
  assert.equal(r[r.length - 1].depth, 0);
  assert.equal(o.filter((d) => d.kind === 'function').length, 2000);
  assert.ok(ms < 1500, `took ${ms.toFixed(0)} ms`);
  const sheet = []; for (let i = 0; i < 3334; i++) sheet.push(`.c${i} { color: red; }`, `@media (min-width: ${i}px) { .d${i} { top: 0; } }`, '');
  const t2 = performance.now(); const c = scanCss(sheet); const ms2 = performance.now() - t2;
  assert.equal(c.rules.length, 3334 * 3);
  assert.ok(ms2 < 1500, `took ${ms2.toFixed(0)} ms`);
});

// ---- what the old seams got wrong (both shapes are from the bench: Bookcrumbs test/server.test.js, ky type-guards.ts)
const plus = (s) => s.split('\n').map((l) => '+' + l);
test('a chunk is not cut inside a template literal whose text sits at the left edge', () => {
  const lines = [' const before = 1;', ...plus("test('reads the notes', () => {\n  const md = parse(`\n# What's new\n\nMark: 3\n\n## First entry\n\nLine one\ncontinues here.\n\n## Second entry\n\nAnother description.\n`);\n  assert.equal(md.length, 2);\n});"), ' const after = 2;'];
  assert.equal(partsOf('test/server.test.js', lines), null);
});
test('a chunk is not cut inside a comment that the old side closed and the new side keeps open', () => {
  const lines = [' /**', ...'- * Checks the value.\n- *\n- * @example\n- * import x from "x";\n- * try {\n- *   run();\n- * } catch (e) {}\n- */'.split('\n'), ...plus('Checks the value.\n\n@example\nimport x from "x";\ntry {\n\trun();\n} catch (e) {\n\tlog(e);\n}\n\nconst y = 2;\nexport function z() {}\n*/'), ' export function isIt(v) {', ' \treturn !!v;', ' }'];
  assert.equal(partsOf('source/guards.ts', lines), null);
});
test('a chunk of two real functions is still cut in two', () => {
  const lines = [' const a = 1;', ...plus('export function one(x) {\n  const s = `<b>${x}</b>`;\n  if (!x) return null;\n  return s;\n}'), ...plus('export function two(y) {\n  const re = /[{]/;\n  if (!y) return null;\n  return re.test(y);\n}'), ' const z = 2;'];
  assert.equal(partsOf('public/a.js', lines)?.count, 2);
});
