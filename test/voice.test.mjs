// The author's voice: what is learned from history and from corrections, and what it may change in a subject.
import test from 'node:test';
import assert from 'node:assert/strict';
import { learnVoice, learnFixes, applyVoice, voiceFor, kindOf } from '../voice.mjs';
import { suggestGroups } from '../commit.mjs';

const history = [
  ...['✨ Introduced the share menu', '✨ Introduced a branch switcher', '✨ Introduced weekly recap', '✨ Introduced sounds for Run', '✨ Added a toast'].map((subject) => ({ subject, files: ['public/app.js', 'public/style.css', 'public/ui.js', 'public/x.js'] })),
  ...['💄 Tweaked the headline on Home', '✨ Introduced folds on Home', '🐛 Fixed the streak on Home', '💄 Tweaked spacing on Home', '⚡ Kept Home still while it loads'].map((subject) => ({ subject, files: ['public/today.js'] })),
  ...['💄 Tweaked the gradient', '💄 Tweaked the gradient again', '💄 Tweaked gradient stops', '🐛 Fixed gradient banding'].map((subject) => ({ subject, files: ['public/nav.css'] })),
  { subject: 'Merge branch main', files: [] }, { subject: '🔖 Released 1.2.0', files: ['package.json'] }, { subject: '⏪ Revert "x"', files: [] },
  ...['💄 Tweaked the cart rows', '💄 Tweaked the empty cart', '💄 Tweaked button colours', '♻️ Rewrote the plan store'].map((subject) => ({ subject, files: ['public/a.js', 'public/b.js', 'public/c.js', 'public/d.js'] })),
];

test('a profile holds the form, the length, the verbs by kind and the names of places', () => {
  const p = learnVoice(history);
  assert.equal(p.count, 18, 'merges, reverts and releases are left out');
  assert.equal(p.style, 'gitmoji'); assert.equal(p.tense, 'past'); assert.equal(p.capital, true); assert.equal(p.period, false);
  assert.ok(p.length.median > 15 && p.length.p90 >= p.length.median);
  assert.equal(p.verbs.add.Introduced, 5); assert.equal(p.verbs.add.Added, 1);
  assert.equal(p.usual.add, 'Introduced', 'five of six');
  assert.equal(p.usual.change, 'Tweaked');
  assert.equal(p.places['public/today.js'].noun, 'Home'); assert.equal(p.places['public/today.js'].lead, 'on');
  assert.equal(p.places['public/nav.css'], undefined, 'what the commits were about is not the name of a place');
});

test('the plain verb gives way to the author’s usual word of the same kind; a verb that says more stays', () => {
  const p = learnVoice(history);
  assert.equal(applyVoice('✨ Added a link preview card', { files: [] }, p), '✨ Introduced a link preview card');
  assert.equal(applyVoice('💄 Updated the stash card', { files: [] }, p), '💄 Tweaked the stash card');
  assert.equal(applyVoice('♻️ Simplified the stash card', { files: [] }, p), '♻️ Simplified the stash card');
  assert.equal(applyVoice('Changed “Weeks” to “Overview”', { files: [] }, p), 'Changed “Weeks” to “Overview”');
  assert.equal(applyVoice('🔥 Removed dark mode', { files: [] }, p), '🔥 Removed dark mode', 'no usual word learned for removing');
  assert.equal(kindOf('Introduced'), 'add'); assert.equal(kindOf('Kept'), 'change');
});

test('a tail that only reads the file name out becomes the author’s name for that file', () => {
  const p = learnVoice(history);
  const g = { files: [{ path: 'public/today.js', status: 'M' }] };
  assert.equal(applyVoice('Fixed activity and click in today', g, p), 'Fixed activity and click on Home');
  assert.equal(applyVoice('Fixed activity and click in today', { files: [{ path: 'public/other.js', status: 'M' }] }, p), 'Fixed activity and click in today', 'only for a commit that touches that file');
  assert.equal(applyVoice('Fixed the Home headline in today', g, p), 'Fixed the Home headline in today', 'not said twice');
});

test('it never puts in a word that is in neither the subject nor the profile nor a correction', () => {
  const p = learnVoice(history), fixes = learnFixes(events, 'staged');
  const known = new Set(JSON.stringify([p.usual, p.places, fixes.verbs, fixes.words]).toLowerCase().split(/[^a-z0-9’']+/));
  for (const s of ['✨ Added set share menu to app', 'Updated activity and click in today', '🐛 Fixed toast spin', 'Added tests for safety: a plain include is checked', 'Updated commit view: the list replaces the loading rows']) {
    const out = applyVoice(s, { files: [{ path: 'public/today.js', status: 'M' }] }, p, fixes);
    for (const w of out.toLowerCase().split(/[^a-z0-9’']+/).filter(Boolean)) assert.ok(s.toLowerCase().includes(w) || known.has(w), `${w} came from nowhere in “${out}”`);
  }
});

const ev = (kind, repo, engineSubject, subject, more = {}) => ({ at: '2026-12-30T00:00:00Z', repo, kind, units: ['a.js'], engineSubject, subject, ...more });
const events = [
  ev('rename', 'staged', '✨ Added toggle release to app', '✨ Reworked toggle release to app'),
  ev('commit', 'staged', '✨ Added fold rows to app', '✨ Reworked fold rows to app', { renamed: true, touched: false, sha: 'r1' }),
  ev('rename', 'staged', '💄 Updated rows in commit view', '💄 Updated rows in the cart'),
  ev('rename', 'staged', '🐛 Fixed badge in commit view', '🐛 Fixed badge in the cart'),
  ev('rename', 'staged', '✨ Added the weekly card', '✨ Added the statement card'), // seen once: not a habit
  ev('commit', 'staged', '✨ Added port rows', '✨ Added port rows', { renamed: false, touched: false, sha: 'acc1' }),
  ev('rename', 'other', '✨ Added x to y', '✨ Shipped x to y'), ev('rename', 'other', '✨ Added p to q', '✨ Shipped p to q'),
];

test('a correction becomes a habit the second time it is seen, and only in its own repo', () => {
  const f = learnFixes(events, 'staged');
  assert.deepEqual(f.verbs, { Added: 'Reworked' });
  assert.deepEqual(f.words, { 'commit view': 'the cart' });
  assert.equal(applyVoice('✨ Added stop external to run', { files: [] }, null, f), '✨ Reworked stop external to run');
  assert.equal(applyVoice('💄 Refined spacing in commit view', { files: [] }, null, f), '💄 Refined spacing in the cart');
  assert.equal(applyVoice('✨ Added the weekly card', { files: [] }, null, f), '✨ Reworked the weekly card', 'the noun swap seen once is not applied');
  assert.deepEqual(learnFixes(events.slice(0, 1), 'staged').verbs, {}, 'once is not a habit');
  assert.deepEqual(learnFixes(events, 'elsewhere').verbs, {}, 'another repo’s words stay there');
  assert.deepEqual(learnFixes(events, 'staged', { need: 3 }).verbs, {});
});

test('form habits: a tail the author always cuts is cut, and they may come from any repo', () => {
  const cut = [ev('rename', 'a', 'Updated run: every running command in every repo', 'Updated run'), ev('rename', 'b', 'Updated ui: fixed panels keep the wheel', 'Updated the ui wheel')];
  const f = learnFixes(cut, 'staged');
  assert.equal(f.cutTail, true);
  assert.equal(applyVoice('Updated tree: a new search scrolls to its first match', { files: [] }, null, f), 'Updated tree');
  assert.equal(learnFixes([...cut, ev('rename', 'a', 'Updated x: keeps the wheel still', 'Updated x so it keeps the wheel still')], 'staged').cutTail, false, 'kept once, so not always');
});

test('subjects the engine wrote and the author took untouched are not learned from', () => {
  const hist = [{ sha: 'acc1', subject: '✨ Added port rows', files: ['a.js'] }, ...history];
  const v = voiceFor(hist, events, 'staged');
  assert.equal(v.profile.count, 18);
  assert.equal(voiceFor(hist, [], 'staged2').profile.count, 19);
});

test('small letters are the author’s habit only when they write without a prefix', () => {
  const small = Array.from({ length: 10 }, (_, i) => ({ subject: `added thing ${i}`, files: ['a.js'] }));
  const conv = Array.from({ length: 10 }, (_, i) => ({ subject: `feat: add thing ${i}`, files: ['a.js'] }));
  assert.equal(applyVoice('Added a toast', { files: [] }, learnVoice(small)), 'added a toast');
  assert.equal(applyVoice('Added a toast', { files: [] }, learnVoice(conv)), 'Added a toast');
});

test('with nothing learned a subject comes back as it was, and the engine names as before', () => {
  for (const s of ['✨ Added a toast', 'Updated run: servers staged didn’t start.', 'fix: thing']) {
    assert.equal(applyVoice(s, { files: [] }, null, null), s);
    assert.equal(applyVoice(s, { files: [] }, learnVoice([]), learnFixes([], 'x')), s);
  }
  const file = (p, body) => ({ path: p, status: 'M', add: 3, del: 1, binary: false, diff: `--- a/${p}\n+++ b/${p}\n@@ -1,3 +1,5 @@\n ${body}\n-old\n+new one\n+new two\n+new three\n` });
  const files = () => [file('public/today.js', 'function headline() {'), file('public/style.css', '.headline {')];
  const plain = suggestGroups(files(), {}).map((g) => g.gitmoji);
  assert.deepEqual(suggestGroups(files(), { voice: voiceFor([], [], 'none') }).map((g) => g.gitmoji), plain);
  const voiced = suggestGroups(files(), { voice: voiceFor(history, events, 'staged') });
  assert.equal(voiced.length, plain.length, 'the groups are the same; only words change');
});
