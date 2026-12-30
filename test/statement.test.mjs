// What the weekly statement says and draws: its numbers, order and pixels, for fixed weeks and small hand-made pushes.
// Run with: node --test test/statement.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

// receipt.js pulls in ui.js, which expects a browser: give it just enough of one.
const quiet = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : quiet()), set: () => true, apply: () => quiet(), construct: () => quiet() });
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
globalThis.document ??= quiet();
globalThis.window ??= globalThis;
globalThis.addEventListener ??= () => {};
globalThis.MutationObserver ??= class { observe() {} disconnect() {} };
globalThis.IntersectionObserver ??= globalThis.MutationObserver;
globalThis.ResizeObserver ??= globalThis.MutationObserver;
const { statementSpec, weekOf, bestWeek } = await import('../public/receipt.js');
const { barEnds, shades, weekPixels, UNLIT, COLS } = await import('../public/statement-image.js');

// Local dates, so the weeks are the same wherever the tests run. Week 51 of 2026 is 14 to 20 December.
const NOW = +new Date(2026, 11, 20, 12, 28);
const day = (d, h = 10) => +new Date(2026, 11, d, h);
const push = (repo, n, add = 0, del = 0, at = day(16)) => ({ at, repo, n, files: 1, add, del });
const MINUS = '−';
const share = (pushes, at = NOW, now = NOW) => statementSpec(pushes, at, now).share;
const names = (s) => s.rows.map((r) => r.name);

test('a week adds up every push, one line per project', () => {
  const s = share([push('alpha', 10, 1000, 30), push('alpha', 5, 50, 11, day(18)), push('beta', 9, 120, 1800), push('gamma', 4, 56, 30)]);
  assert.deepEqual([s.n, s.add, s.del, s.dates], [28, '+1.2k', `${MINUS}1.9k`, '14–20 Dec']);
  assert.deepEqual(s.rows.map((r) => [r.name, r.n, r.add, r.del]), [['alpha', 15, '+1.1k', `${MINUS}41`], ['beta', 9, '+120', `${MINUS}1.8k`], ['gamma', 4, '+56', `${MINUS}30`]]);
});

test('projects run from the most lines added to the fewest, however many commits they have', () => {
  assert.deepEqual(names(share([push('busy', 26, 2789, 1837), push('big', 2, 97089, 41), push('tiny', 6, 56, 30), push('mid', 20, 5867, 6065)])), ['big', 'mid', 'busy', 'tiny']);
  // the same lines added: lines removed, then commits, then the name
  assert.deepEqual(names(share([push('b', 1, 5, 1), push('a', 1, 5, 1), push('c', 2, 5, 1), push('d', 1, 5, 9)])), ['d', 'c', 'a', 'b']);
});

test('an empty week, and one with nothing new, say so', () => {
  const zero = [push('alpha', 0, 500, 500)], later = +new Date(2026, 11, 28);
  assert.deepEqual([share([]).n, share([]).rows, share([]).note], [0, [], 'No pushes yet this week.']);
  assert.equal(share([], day(10)).note, 'No pushes that week.');
  assert.equal(share(zero).note, 'No new commits this week.');
  assert.equal(share(zero, day(16), later).note, 'No new commits that week.');
  assert.deepEqual(share(zero).rows, []);
});

test('pushes with no new commits are ignored, lines included', () => {
  const s = share([push('ghost', 0, 5000, 5000), push('alpha', 2, 10, 2)]);
  assert.deepEqual([names(s), s.n, s.add, s.del], [['alpha'], 2, '+10', `${MINUS}2`]);
});

test('line counts round at the edges', () => {
  const cases = [
    [999, '999'], [1000, '1k'], [1050, '1.1k'], [99949, '99.9k'], [99950, '100k'],
    [999499, '999k'], [999500, '1M'], [9949999, '9.9M'], [9950000, '10M'],
  ];
  for (const [n, want] of cases) { const r = share([push('p', 1, n, n)]).rows[0]; assert.deepEqual([r.add, r.del], [`+${want}`, MINUS + want]); }
  const none = share([push('p', 1, 0, 0)]).rows[0];
  assert.deepEqual([none.add, none.del], ['0', '0']);
});

test('the totals add the exact numbers first and round after', () => {
  const s = share([push('a', 1, 600, 600), push('b', 1, 600, 600)]);
  assert.deepEqual([s.add, s.del], ['+1.2k', `${MINUS}1.2k`]);
});

test('8 projects are 8 lines; from 9 the smallest fold into one, and still add up', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => push(`proj-${i}`, 20 - i, 1000 - i, 10));
  assert.equal(names(share(many(8))).at(-1), 'proj-7');
  const s = share(many(9));
  assert.deepEqual(names(s), [...Array.from({ length: 7 }, (_, i) => `proj-${i}`), '+ 2 more projects']);
  assert.deepEqual(s.rows[7], { name: '+ 2 more projects', n: 25, lines: 1985, add: '+2k', del: `${MINUS}20` });
  assert.equal(s.rows.reduce((t, r) => t + r.n, 0), s.n);
});

test('pushes from other weeks are left out', () => {
  assert.deepEqual(names(share([
    push('inside', 3, 10, 1), push('before', 9, 0, 0, +new Date(2026, 11, 13, 23, 59)), push('after', 9, 0, 0, +new Date(2026, 11, 21, 0, 0)),
  ])), ['inside']);
});

test('with no git record the statement reads the pushes saved in the browser', () => {
  store.set('staged-receipts', JSON.stringify([
    { at: day(17), repo: 'saved-one', n: 4, files: 2, add: 40, del: 5, no: 1 },
    { at: +new Date(2026, 10, 2), repo: 'old-one', n: 9, files: 1, add: 1, del: 1, no: 2 },
  ]));
  assert.deepEqual(names(share(null)), ['saved-one']);
  assert.equal(bestWeek(null, NOW), 9);
  store.clear();
  assert.equal(share(null).note, 'No pushes yet this week.');
});

test('the dates read right across months and years', () => {
  const on = (...d) => share([], +new Date(...d)).dates;
  assert.equal(on(2026, 11, 2), '30 Nov – 6 Dec');
  assert.equal(on(2026, 11, 30), '28 Dec – 3 Jan');
});

test('a week runs from Monday 00:00 to the next Monday 00:00', () => {
  for (const t of [NOW, day(14, 0), day(20, 23), day(21, 0)]) {
    const { start, end } = weekOf(t);
    const s = new Date(start), e = new Date(end);
    assert.equal(s.getDay(), 1);
    assert.equal(e.getDay(), 1);
    assert.deepEqual([s.getHours(), s.getMinutes(), e.getHours(), e.getMinutes()], [0, 0, 0, 0]);
    assert.ok(start <= t && t < end);
  }
});

test('where clocks change at midnight, the week before is still the week before', async () => {
  const { execFileSync } = await import('node:child_process');
  const prelude = [quiet, store, 'globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };',
    'globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} }); globalThis.document ??= quiet(); globalThis.window ??= globalThis;',
    'globalThis.addEventListener ??= () => {}; globalThis.MutationObserver ??= class { observe() {} disconnect() {} };',
    'globalThis.IntersectionObserver ??= globalThis.MutationObserver; globalThis.ResizeObserver ??= globalThis.MutationObserver;'].filter((x) => typeof x === 'string');
  const code = `const quiet = ${quiet};\n${prelude.join('\n')}
    const { weekOf } = await import(${JSON.stringify(new URL('../public/receipt.js', import.meta.url).href)});
    const t = +new Date(2026, 8, 6, 12);
    console.log(JSON.stringify([weekOf(weekOf(t).start - 1).week, weekOf(t).week]));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: 'America/Santiago' }, encoding: 'utf8' });
  const [last, cur] = JSON.parse(out.trim().split('\n').pop());
  assert.equal(last, cur - 1);
});

test('the best week so far never looks past the week shown', () => {
  const at = (d, n) => ({ at: +new Date(2026, 11, d, 12), repo: 'a', n, add: 0, del: 0 });
  const pushes = [at(1, 50), at(2, 43), at(9, 42), at(16, 117)];
  assert.equal(bestWeek(pushes, +new Date(2026, 11, 9)), 93);
  assert.equal(bestWeek(pushes, NOW), 117);
  assert.equal(bestWeek([], NOW), 0);
});

test('the bar is full in the best week, and its widths never go up', () => {
  for (const [lines, n, best] of [[[1], 1, 1], [[97089, 14258, 5867, 3224, 2789, 56], 117, 117], [[16000, 6100, 4600, 2600, 395, 178, 0], 42, 93],
    [[1e6, 1, 1, 1, 1, 1, 1, 1], 5007, 5007], [[5, 5, 5, 5, 5, 5, 5, 5], 8, 4000], [[0, 0, 0], 3, 3], [[100, 90, 80, 70, 60, 50, 40, 5000], 60, 60]]) {
    const ends = barEnds(lines, n, best), wide = ends.map((e, i) => e - (ends[i - 1] || 0));
    assert.ok(wide.every((w, i) => w >= 1 && (!i || w <= wide[i - 1])), `${lines}: ${wide}`);
    assert.equal(ends.at(-1), Math.max(lines.length, Math.round(COLS * n / best)));
  }
  assert.deepEqual(barEnds([], 0, 10), []);
  assert.equal(new Set(shades(8).map(String)).size, 8, 'no two projects share a shade');
});

test('a full bar has no unlit pixel, an empty week has nothing else', () => {
  const full = weekPixels(share([push('a', 5, 900), push('b', 4, 90)]), 9, 29).at.flat();
  assert.equal(full.length, COLS * 29);
  assert.ok(!full.includes(UNLIT));
  assert.ok(weekPixels(share([]), 9, 29).at.flat().every((f) => f === UNLIT));
});
