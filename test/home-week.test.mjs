// Which week Home shows, how fresh pushes merge in, and when a card would look the same.
// Run with: node --test test/home-week.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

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
const { pickWeek, mergePushes, sameWeek, mountWeek } = await import('../public/home-week.js');
const { statementSpec, bestWeek } = await import('../public/receipt.js');

// Local dates. 20 Dec 2026 is a Sunday: this week is 14 to 20 Dec, last week 7 to 13 Dec.
const NOW = +new Date(2026, 11, 20, 12, 28);
const day = (d, h = 10) => +new Date(2026, 11, d, h);
const push = (n, at, repo = 'alpha') => ({ at, repo, n, files: 1, add: 10, del: 2 });

test('pickWeek: this week with commits shows this week', () => {
  assert.equal(pickWeek([push(3, day(16)), push(5, day(9))], NOW), false);
});
test('pickWeek: only last week has commits, so last week opens', () => {
  assert.equal(pickWeek([push(5, day(9))], NOW), true);
});
test('pickWeek: neither week has any, nothing to switch to', () => {
  assert.equal(pickWeek([push(5, day(1))], NOW), false);
});
test('pickWeek: a push of 0 commits this week does not count', () => {
  assert.equal(pickWeek([push(0, day(16)), push(5, day(9))], NOW), true);
});

test('mergePushes: fresh replaces everything from since on, keeps older', () => {
  const old = [{ at: 1, n: 1 }, { at: 5, n: 2 }, { at: 9, n: 3 }], fresh = [{ at: 6, n: 7 }];
  assert.deepEqual(mergePushes(old, fresh, 5), [{ at: 1, n: 1 }, { at: 6, n: 7 }]);
});
test('mergePushes: either side missing', () => {
  const a = [{ at: 1 }];
  assert.equal(mergePushes(null, null, 5), null);
  assert.equal(mergePushes(a, null, 5), a);
  assert.equal(mergePushes(null, a, 5), a);
});
test('mergePushes: a push exactly at since comes from fresh only, once', () => {
  const merged = mergePushes([{ at: 5, n: 1 }, { at: 4, n: 1 }], [{ at: 5, n: 1 }], 5);
  assert.equal(merged.filter((p) => p.at === 5).length, 1);
  assert.equal(merged.length, 2);
});

const view = (pushes, at = NOW) => ({ spec: statementSpec(pushes, at, NOW), best: bestWeek(pushes, at) });
test('sameWeek: the same pushes draw the same card', () => {
  assert.equal(sameWeek(view([push(3, day(16))]), view([push(3, day(16))])), true);
});
test('sameWeek: a different count is a different card', () => {
  assert.equal(sameWeek(view([push(3, day(16))]), view([push(4, day(16))])), false);
});
test('sameWeek: a different best is a different card', () => {
  const a = view([push(3, day(16)), push(3, day(9))]), b = view([push(3, day(16)), push(9, day(9))]);
  assert.equal(JSON.stringify(a.spec), JSON.stringify(b.spec));
  assert.equal(sameWeek(a, b), false);
});

test('mountWeek is exported; driving it needs a DOM, so it is not tested here', () => {
  assert.equal(typeof mountWeek, 'function');
});
