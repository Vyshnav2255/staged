// The pure parts of the weekly engine check (logs/bench/weekly.mjs): what counts as worse, and what your
// fixes add up to. The bench folder is not part of the published package, so these skip where it is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'bench', 'weekly.mjs');
const skip = fs.existsSync(file) ? false : 'logs/bench/weekly.mjs is not here';
const w = skip ? {} : await import(pathToFileURL(file).href);

const good = { historyF1: 0.8616, historyMacro: 0.7167, keysF1: 0.9132, keysMacro: 0.8375, junk: 6, tests: { pass: 90, fail: 0 } };
const ev = (kind, at, more = {}) => ({ at, repo: 'staged', kind, ...more });

test('the score lines are read from what score.mjs prints', { skip }, () => {
  const text = ['real history                   cases 152  P 0.93 R 0.80 F1 0.86  macro 0.72  groups 741 vs 544',
    'exact: real history F1 0.8616 P 0.9310 R 0.8017 macro 0.7167 groups 741',
    'exact: answer keys F1 0.9132 P 0.9084 R 0.9180 macro 0.8375 groups 370',
    'names: junk 6/1111, key overlap 0.252 over 370 groups'].join('\n');
  assert.deepEqual(w.parseScore(text), { historyF1: 0.8616, historyMacro: 0.7167, historyGroups: 741, keysF1: 0.9132, keysMacro: 0.8375, keysGroups: 370, junk: 6, named: 1111, overlap: 0.252, macroLine: 0.72 });
  assert.deepEqual(w.parseTests('ℹ tests 90\nℹ pass 89\nℹ fail 1\n'), { pass: 89, fail: 1 });
  assert.equal(w.parseTests('npm error'), null);
});

test('nothing is worse when the numbers hold, the first time or against last week', { skip }, () => {
  assert.deepEqual(w.compare(good, null), []);
  assert.deepEqual(w.compare(good, good), []);
  assert.deepEqual(w.compare({ ...good, historyF1: 0.8590 }, good), [], 'a slip inside the allowance says nothing');
  assert.match(w.headline({ ...good, fixes: { all: { events: 4 }, recent: { events: 1 } } }), /^history 0\.862 \/ 0\.717, keys 0\.913, junk 6, tests 90\/90, fixes 4 \(1 new\)$/);
});

test('a number under its floor, a real fall, more junk or a failing test is worse, and says by how much', { skip }, () => {
  assert.deepEqual(w.compare({ ...good, keysF1: 0.9 }, good), ['answer keys F1 0.900 is under the floor 0.910']);
  assert.deepEqual(w.compare({ ...good, historyF1: 0.852 }, good), ['history F1 fell 0.862 to 0.852']);
  assert.deepEqual(w.compare({ ...good, keysMacro: 0.82 }, good), ['answer keys macro fell 0.838 to 0.820']);
  assert.deepEqual(w.compare({ ...good, junk: 7 }, good), ['junk names 7 is over the limit 6']);
  assert.deepEqual(w.compare({ ...good, junk: 5 }, { ...good, junk: 4 }), ['junk names rose 4 to 5']);
  assert.deepEqual(w.compare({ ...good, tests: { pass: 88, fail: 2 } }, good), ['2 tests failing']);
  assert.deepEqual(w.compare({ ...good, tests: null }, good), ['the tests did not run']);
  assert.deepEqual(w.compare({ ...good, publicMacro: 0.70 }, good), ['public macro 0.700 is under the floor 0.730']);
});

test('your fixes are counted, and the doubt badge is judged by which commits you changed', { skip }, () => {
  const events = [
    ev('move', '2026-12-20T10:00:00Z', { repo: 'MyWebsite' }),
    ev('commit', '2026-12-21T10:00:00Z', { subject: 'Added a', engineSubject: 'Added a', touched: false, renamed: false, review: false }),
    ev('commit', '2026-12-22T10:00:00Z', { subject: 'Added b', engineSubject: 'Added b', touched: true, renamed: false, review: true }),
    ev('rename', '2026-12-28T09:00:00Z', { engineSubject: 'Added c', subject: 'Reworked c' }),
    ev('commit', '2026-12-28T10:00:00Z', { subject: 'Reworked c', engineSubject: 'Added c', touched: false, renamed: true, review: true }),
    ev('commit', '2026-12-29T10:00:00Z', { subject: 'Added d', engineSubject: 'Added d', touched: false, renamed: false, review: true }),
    ev('split', '2026-12-29T11:00:00Z'),
  ];
  const all = w.corrStats(events);
  assert.equal(all.events, 7); assert.equal(all.commits, 4); assert.equal(all.accepted, 2); assert.equal(all.touched, 1); assert.equal(all.renamed, 1);
  assert.equal(all.moves, 1); assert.equal(all.splits, 1); assert.equal(all.merges, 0);
  assert.deepEqual(all.repos.MyWebsite, { move: 1, merge: 0, split: 0, rename: 0, commit: 0 });
  assert.deepEqual(all.doubt, { flagged: 3, flaggedChanged: 2 / 3, plain: 1, plainChanged: 0 });
  // The rename and the renamed commit are one rewrite, newest first.
  assert.deepEqual(all.renames.map((r) => `${r.from} → ${r.to}`), ['Added c → Reworked c']);
  const recent = w.corrStats(events, Date.parse('2026-12-27T00:00:00Z'));
  assert.equal(recent.events, 4); assert.equal(recent.commits, 2);
});

test('no fixes file, or one event, still adds up', { skip }, () => {
  const none = w.corrStats([]);
  assert.equal(none.events, 0); assert.deepEqual(none.doubt, { flagged: 0, flaggedChanged: null, plain: 0, plainChanged: null }); assert.deepEqual(none.renames, []);
  const one = w.corrStats([ev('merge', '2026-12-29T10:00:00Z', { repo: 'MyWebsite' })]);
  assert.equal(one.events, 1); assert.equal(one.merges, 1); assert.equal(one.commits, 0);
  assert.ok(w.report({ at: '2026-12-30T00:00:00.000Z', ...good, fixes: { all: one, recent: none } }, null, []).includes('**OK:** nothing got worse.'));
  assert.ok(w.report({ at: '2026-12-30T00:00:00.000Z', ...good, fixes: { all: one, recent: none } }, good, ['2 tests failing']).includes('**WORSE:** 2 tests failing'));
});
