// Save times: sittings from times, the recorder, and the engine's three uses of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sittingsOf, applySittings, timeDoubt, makeRecorder, SIT } from '../sittings.mjs';
import { suggestGroups } from '../commit.mjs';
// The grouping uses ship switched off until real save times show they help; the tests exercise them switched on.
Object.assign(SIT, { join: true, brake: true });

const MIN = 60_000, T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
const at = (m) => T0 + m * MIN;

test('saves less than the gap apart are one sitting; each file gets the sittings it was saved in', () => {
  const s = sittingsOf({ 'a.js': [at(0), at(5)], 'b.css': [at(8)], 'c.md': [at(120), at(125)], 'a2.js': [at(0), at(121)] });
  assert.equal(s.count, 2);
  assert.deepEqual(Object.keys(s.byPath['a.js'].in), ['0']);
  assert.deepEqual(Object.keys(s.byPath['b.css'].in), ['0']);
  assert.deepEqual(Object.keys(s.byPath['c.md'].in), ['1']);
  assert.deepEqual(s.byPath['a2.js'].in, { 0: 0.5, 1: 0.5 });
  assert.deepEqual(s.spans, [[at(0), at(8)], [at(120), at(125)]]);
  assert.equal(sittingsOf({ 'a.js': [at(0)], 'b.js': [at(11)] }).count, 1, 'under 12 minutes is the same sitting');
  assert.equal(sittingsOf({ 'a.js': [at(0)], 'b.js': [at(13)] }).count, 2);
  assert.equal(sittingsOf({ 'a.js': [at(0)], 'b.js': [at(13)] }, { gapMin: 20 }).count, 1, 'the gap is a setting');
});

test('a burst of many files at once is not a person and carries no signal', () => {
  const times = { 'real.js': [at(0)], 'later.js': [at(60)] };
  for (let i = 0; i < 40; i++) times[`gen/f${i}.js`] = [at(30) + i * 10];
  const s = sittingsOf(times);
  assert.equal(s.byPath['gen/f0.js'], undefined);
  assert.equal(s.count, 2);
  assert.ok(s.byPath['real.js'] && s.byPath['later.js']);
  const few = { 'x.js': [at(30)] }; for (let i = 0; i < 10; i++) few[`g${i}.js`] = [at(30) + i];
  assert.ok(sittingsOf(few).byPath['g0.js'], 'ten files in a second is still a person (a save-all)');
});

test('a file saved in most sittings is a hub and says nothing; a time read off the disk is marked weak', () => {
  const s = sittingsOf({ 'app.js': [at(0), at(60), at(120), at(180)], 'a.js': [at(1)], 'b.js': [at(61)], 'c.js': [at(121)], 'd.js': [at(181)] }, { weak: { 'old.md': at(62) } });
  assert.equal(s.count, 4);
  assert.equal(s.byPath['app.js'].hub, true);
  assert.equal(s.byPath['a.js'].hub, undefined);
  assert.equal(s.byPath['old.md'].weak, true);
  assert.equal(s.byPath['a.js'].weak, undefined);
});

// ---- the engine's use, on bare units -----------------------------------------------------------------
const unit = (p) => ({ path: p });
const setup = (paths, groupsOf, times, edges = []) => {
  const files = paths.map(unit), ix = (p) => paths.indexOf(p);
  const groups = groupsOf.map((ps) => ({ idx: ps.map(ix) }));
  const why = files.map(() => new Set());
  const e = edges.map(([a, b, confidence]) => ({ a: ix(a), b: ix(b), confidence, reason: 'x' }));
  return { files, groups, why, edges: e, sittings: sittingsOf(times), show: (gs) => gs.map((g) => g.idx.map((i) => paths[i]).sort().join(',')).sort() };
};

test('use 1, the tiebreak: a file on its own joins the one commit saved in its sitting', () => {
  const paths = ['glance.js', 'app.js', 'tips.md', 'zeta.py', 'zeta_test.py'];
  const times = { 'glance.js': [at(0), at(6)], 'app.js': [at(2), at(7)], 'tips.md': [at(4)], 'zeta.py': [at(200)], 'zeta_test.py': [at(203)] };
  const s = setup(paths, [['glance.js', 'app.js'], ['tips.md'], ['zeta.py', 'zeta_test.py']], times);
  const out = applySittings({ ...s, target: 0.9 });
  assert.deepEqual(s.show(out), ['app.js,glance.js,tips.md', 'zeta.py,zeta_test.py']);
  assert.ok(s.why[2].has('saved in the same sitting'));
});

test('use 1 holds back: one sitting for everything, two candidates, a save after the others stopped, or two lone files', () => {
  const paths = ['glance.js', 'app.js', 'tips.md', 'zeta.py', 'zeta_test.py'];
  const g = [['glance.js', 'app.js'], ['tips.md'], ['zeta.py', 'zeta_test.py']];
  const same = (s, out) => assert.deepEqual(s.show(out), s.show(s.groups));
  // everything in one sitting: no contrast, so time says nothing
  let s = setup(paths, g, { 'glance.js': [at(0), at(6)], 'app.js': [at(2)], 'tips.md': [at(4)], 'zeta.py': [at(5)], 'zeta_test.py': [at(7)] });
  same(s, applySittings({ ...s, target: 0.9 }));
  // two commits saved in its sitting, a third elsewhere: not "exactly one"
  s = setup([...paths, 'far.js', 'far2.js'], [...g, ['far.js', 'far2.js']], { 'glance.js': [at(0), at(6)], 'app.js': [at(2)], 'tips.md': [at(4)], 'zeta.py': [at(5)], 'zeta_test.py': [at(7)], 'far.js': [at(300)], 'far2.js': [at(301)] });
  same(s, applySittings({ ...s, target: 0.9 }));
  // same sitting, but saved minutes after the commit's last save: one thing done after another
  s = setup(paths, g, { 'glance.js': [at(0), at(3)], 'app.js': [at(2)], 'tips.md': [at(9)], 'zeta.py': [at(200)], 'zeta_test.py': [at(203)] });
  same(s, applySittings({ ...s, target: 0.9 }));
  // two lone files saved together are not yet a commit
  s = setup(['a.md', 'b.md', 'zeta.py', 'zeta_test.py'], [['a.md'], ['b.md'], ['zeta.py', 'zeta_test.py']], { 'a.md': [at(0)], 'b.md': [at(1)], 'zeta.py': [at(200)], 'zeta_test.py': [at(203)] });
  same(s, applySittings({ ...s, target: 0.9 }));
  // a file saved in two sittings can't say which it belongs to
  s = setup(paths, g, { 'glance.js': [at(0), at(6)], 'app.js': [at(2)], 'tips.md': [at(4), at(202)], 'zeta.py': [at(200)], 'zeta_test.py': [at(203)] });
  same(s, applySittings({ ...s, target: 0.9 }));
});

test('use 1b: two commits the rules linked weakly and cut apart rejoin when saved together, never without that link', () => {
  const paths = ['a.js', 'a.css', 'b.js', 'b.css', 'z.py', 'z_test.py'];
  const times = { 'a.js': [at(0), at(6)], 'a.css': [at(2)], 'b.js': [at(3)], 'b.css': [at(5)], 'z.py': [at(200)], 'z_test.py': [at(203)] };
  const g = [['a.js', 'a.css'], ['b.js', 'b.css'], ['z.py', 'z_test.py']];
  let s = setup(paths, g, times, [['a.js', 'b.js', 0.6]]);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), ['a.css,a.js,b.css,b.js', 'z.py,z_test.py']);
  s = setup(paths, g, times);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), s.show(s.groups), 'time alone never merges two commits');
});

test('use 2, the brake: a commit held by weak links whose sides were saved hours apart is two commits', () => {
  const paths = ['a.js', 'a.css', 'b.js', 'b.css'];
  const edges = [['a.js', 'a.css', 0.95], ['b.js', 'b.css', 0.95], ['a.js', 'b.js', 0.6]];
  let s = setup(paths, [paths], { 'a.js': [at(0)], 'a.css': [at(2)], 'b.js': [at(300)], 'b.css': [at(305)] }, edges);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), ['a.css,a.js', 'b.css,b.js']);
  assert.ok(s.why[2].has('saved hours apart'));
  // a strong link holds whatever the clock says
  s = setup(paths, [paths], { 'a.js': [at(0)], 'a.css': [at(2)], 'b.js': [at(300)], 'b.css': [at(305)] }, [...edges, ['a.css', 'b.css', 0.95]]);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), s.show(s.groups));
  // 30 minutes is not hours
  s = setup(paths, [paths], { 'a.js': [at(0)], 'a.css': [at(2)], 'b.js': [at(30)], 'b.css': [at(33)] }, edges);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), s.show(s.groups));
  // one file on the far side is not enough
  s = setup(['a.js', 'a.css', 'b.js'], [['a.js', 'a.css', 'b.js']], { 'a.js': [at(0)], 'a.css': [at(2)], 'b.js': [at(300)] }, [['a.js', 'a.css', 0.95], ['a.js', 'b.js', 0.6]]);
  assert.deepEqual(s.show(applySittings({ ...s, target: 0.9 })), s.show(s.groups));
});

test('use 3, doubt: lifted when every file was saved in one sitting, explained when they were saved hours apart', () => {
  const s = sittingsOf({ 'a.js': [at(0)], 'a.css': [at(3)], 'b.js': [at(300)], 'old.md': [at(1)] }, { weak: { 'weak.md': at(2) } });
  assert.deepEqual(timeDoubt(s, ['a.js', 'a.css'], true), { review: false, say: 'saved in the same sitting' });
  assert.deepEqual(timeDoubt(s, ['a.js', 'b.js'], true), { review: true, say: 'saved hours apart' });
  assert.deepEqual(timeDoubt(s, ['a.js', 'b.js'], false), { review: false, say: '' }, 'time never raises doubt the rules did not have');
  assert.deepEqual(timeDoubt(s, ['a.js', 'weak.md'], true), { review: true, say: '' }, 'a time read off the disk cannot lift doubt');
  assert.deepEqual(timeDoubt(s, ['a.js', 'untimed.js'], true), { review: true, say: '' });
  assert.deepEqual(timeDoubt(sittingsOf({ 'a.js': [at(0)], 'a.css': [at(3)] }), ['a.js', 'a.css'], true), { review: true, say: '' }, 'one sitting for the whole pile says nothing');
  assert.deepEqual(timeDoubt(null, ['a.js', 'a.css'], true), { review: true, say: '' });
});

test('the engine answers exactly as before when it is given no save times', () => {
  const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/staged-history.json', import.meta.url)));
  for (const c of cases.slice(0, 3)) {
    const a = suggestGroups(structuredClone(c.files), { history: c.history, tense: 'past' });
    const b = suggestGroups(structuredClone(c.files), { history: c.history, tense: 'past', sittings: undefined });
    const d = suggestGroups(structuredClone(c.files), { history: c.history, tense: 'past', sittings: sittingsOf({}) });
    assert.deepEqual(b, a); assert.deepEqual(d, a);
  }
});

test('in the engine: a lone note saved while a feature was being written goes with it, and says why', () => {
  const add = (p, lines) => ({ path: p, from: null, status: 'A', untracked: true, staged: false, area: '', add: lines.length, del: 0, binary: false, diff: `@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => '+' + l).join('\n') });
  const files = [
    add('src/glance.js', ['export function glanceCard(repo) {', '  return `<div class="glance">${repo.name}</div>`;', '}']),
    add('src/glance.css', ['.glance { padding: 12px; border-radius: 8px; }', '.glance b { font-weight: 500; }']),
    add('docs/tips.md', ['# Tips', '', 'Hold the row to peek at a repo.']),
    add('tools/zeta.py', ['def zeta(n):', '    return sum(1 / k ** 2 for k in range(1, n))']),
    add('tools/test_zeta.py', ['from zeta import zeta', '', 'def test_zeta():', '    assert zeta(10) > 1.5']),
  ];
  const where = (gs, p) => gs.find((g) => g.files.includes(p));
  const plain = suggestGroups(structuredClone(files), { tense: 'past' });
  assert.equal(where(plain, 'docs/tips.md').files.length, 1, 'alone without times');
  assert.ok(where(plain, 'src/glance.js').files.includes('src/glance.css'));
  const sittings = sittingsOf({ 'src/glance.js': [at(0), at(8)], 'src/glance.css': [at(3)], 'docs/tips.md': [at(5)], 'tools/zeta.py': [at(240)], 'tools/test_zeta.py': [at(244)] });
  const timed = suggestGroups(structuredClone(files), { tense: 'past', sittings });
  const g = where(timed, 'docs/tips.md');
  assert.ok(g.files.includes('src/glance.js'), 'joined the commit saved in its sitting');
  assert.match(g.why, /saved in the same sitting/);
  assert.ok(!where(timed, 'tools/zeta.py').files.includes('docs/tips.md'));
});

// ---- the recorder -----------------------------------------------------------------------------------
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'staged-sit-'));
const write = (dir, rel, ms) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(ms)); fs.utimesSync(f, ms / 1000, ms / 1000); };

test('the recorder keeps each new save time of the files staged lists as changed, and writes paths and times only', () => {
  const repo = tmp(), store = tmp(); let clock = at(0);
  const rec = makeRecorder({ dir: store, now: () => clock, watch: false, tickMs: 0 });
  write(repo, 'a.js', at(-300)); write(repo, 'sub/b.css', at(-1));
  rec.note('demo', repo, ['a.js', 'sub/b.css', 'gone.js']);
  let s = rec.forRepo('demo');
  assert.equal(s.byPath['a.js'].weak, true, 'saved before staged was looking: a weak time');
  assert.equal(s.byPath['sub/b.css'].weak, true, 'the first look at a repo cannot tell a fresh save from an old one');
  assert.equal(s.byPath['gone.js'], undefined, 'a deleted file has no save to time');
  clock = at(5); write(repo, 'a.js', at(4)); write(repo, 'c.js', at(5) - 1000);
  rec.note('demo', repo, ['a.js', 'sub/b.css', 'c.js']);
  s = rec.forRepo('demo');
  assert.deepEqual(s.byPath['a.js'].t, [at(-300), at(4)], 'the old time and the new save');
  assert.equal(s.byPath['a.js'].weak, undefined);
  assert.equal(s.byPath['c.js'].weak, undefined, 'seen as it was saved');
  clock = at(6); rec.note('demo', repo, ['a.js', 'sub/b.css', 'c.js']);
  assert.deepEqual(rec.forRepo('demo').byPath['a.js'].t, [at(-300), at(4)], 'no new save, no new time');
  rec.flushAll();
  const raw = fs.readFileSync(path.join(store, 'demo.json'), 'utf8'), j = JSON.parse(raw);
  assert.deepEqual(Object.keys(j).sort(), ['gone', 'times', 'v', 'weak']);
  assert.deepEqual(j.times['a.js'], [at(-300), at(4)]);
  assert.ok(Object.values(j.times).flat().every((x) => typeof x === 'number') && Object.values(j.weak).every((x) => typeof x === 'number'), 'paths and times, nothing else');
  rec.close();
  // a new process picks the times up again
  const rec2 = makeRecorder({ dir: store, now: () => clock, watch: false, tickMs: 0 });
  rec2.note('demo', repo, ['a.js', 'sub/b.css', 'c.js']);
  assert.deepEqual(rec2.forRepo('demo').byPath['a.js'].t, [at(-300), at(4)]);
  rec2.close();
});

test('the recorder forgets a file once it is no longer changed, after a grace period, and anything older than 14 days', () => {
  const repo = tmp(), store = tmp(); let clock = at(0);
  const rec = makeRecorder({ dir: store, now: () => clock, watch: false, tickMs: 0 });
  write(repo, 'a.js', at(0)); write(repo, 'b.js', at(0));
  rec.note('demo', repo, ['a.js', 'b.js']);
  clock = at(1); write(repo, 'a.js', at(1)); write(repo, 'b.js', at(1)); rec.note('demo', repo, ['a.js', 'b.js']);
  clock = at(2); rec.note('demo', repo, ['a.js']); // b.js was committed
  assert.ok(rec.forRepo('demo').byPath['b.js'], 'still there inside the grace period');
  clock = at(2) + SIT.graceMs + 1000; rec.note('demo', repo, ['a.js']);
  assert.equal(rec.forRepo('demo').byPath['b.js'], undefined);
  assert.ok(rec.forRepo('demo').byPath['a.js']);
  clock = at(0) + 15 * 86_400_000; rec.note('demo', repo, ['a.js']);
  assert.equal(rec.forRepo('demo'), null, 'fourteen days on, the old times are dropped');
  rec.close();
});

test('the recorder caps what it keeps, and a store it cannot write never breaks anything', () => {
  const repo = tmp(); let clock = at(0);
  const blocked = path.join(tmp(), 'file'); fs.writeFileSync(blocked, 'x'); // a file where the folder should be
  const rec = makeRecorder({ dir: path.join(blocked, 'sittings'), now: () => clock, watch: false, tickMs: 0, opts: { maxFiles: 3, maxPerFile: 4 } });
  write(repo, 'a.js', at(0));
  assert.deepEqual(rec.note('demo', repo, ['a.js']), { recorded: true });
  for (let i = 1; i <= 8; i++) { clock = at(i); write(repo, 'a.js', at(i)); rec.note('demo', repo, ['a.js']); }
  assert.equal(rec.forRepo('demo').byPath['a.js'].t.length, 4, 'at most maxPerFile times a file');
  assert.doesNotThrow(() => rec.flushAll());
  assert.equal(rec.note('demo', repo, ['a.js', 'b.js', 'c.js', 'd.js']).recorded, false, 'too many changed files: record nothing');
  assert.equal(rec.forRepo('demo'), null);
  rec.close();
});

test('between reads, the tick looks again at files already known to be changed', () => {
  const repo = tmp(), store = tmp(); let clock = at(0);
  const rec = makeRecorder({ dir: store, now: () => clock, watch: false, tickMs: 0 });
  write(repo, 'a.js', at(0)); rec.note('demo', repo, ['a.js']);
  write(repo, 'a.js', at(3)); clock = at(3); rec.tick();
  write(repo, 'a.js', at(20)); clock = at(20); rec.tick();
  assert.deepEqual(rec.forRepo('demo').byPath['a.js'].t, [at(0), at(3), at(20)]);
  rec.close();
});
