import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordCorrection, readCorrections, cleanCorrection } from '../corrections.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'staged-corr-')), 'nested', 'corrections.jsonl');
const move = (n = 0) => ({ kind: 'move', repo: 'demo', units: [`a${n}.js`], from: { subject: 'Added a', units: [`a${n}.js`, 'b.js#h1'] }, to: { subject: 'Added c', units: ['c.js'] } });

test('a correction is appended as one JSON line, creating the folder', () => {
  const f = tmp();
  assert.equal(recordCorrection(f, move()), true);
  assert.equal(recordCorrection(f, { kind: 'rename', repo: 'demo', units: ['a.js'], engineSubject: 'Updated a', subject: 'Fixed the login redirect' }), true);
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const [a, b] = lines.map((l) => JSON.parse(l));
  assert.equal(a.kind, 'move');
  assert.deepEqual(a.from, { subject: 'Added a', units: ['a0.js', 'b.js#h1'] });
  assert.ok(!Number.isNaN(Date.parse(a.at)));
  assert.equal(b.subject, 'Fixed the login redirect');
  assert.equal(readCorrections(f).length, 2);
});

test('only known fields are kept, and unknown kinds are refused', () => {
  const e = cleanCorrection({ kind: 'commit', repo: 'demo', units: ['a.js'], subject: 'One\nTwo', engineSubject: 'One', touched: 1, review: 0, diff: '+secret', content: 'x' });
  assert.deepEqual(Object.keys(e).sort(), ['at', 'engineSubject', 'kind', 'originSubject', 'renamed', 'repo', 'review', 'subject', 'touched', 'units']);
  assert.equal(e.subject, 'One Two');
  assert.equal(e.touched, true);
  assert.equal(cleanCorrection({ kind: 'delete', repo: 'demo' }), null);
  assert.equal(cleanCorrection({ kind: 'move' }), null);
  assert.equal(cleanCorrection(null), null);
});

test('the oldest lines are dropped past the cap', () => {
  const f = tmp();
  for (let i = 0; i < 2005; i++) recordCorrection(f, move(i));
  const all = readCorrections(f);
  assert.equal(all.length, 2000);
  assert.deepEqual(all[0].units, ['a5.js']);
  assert.deepEqual(all.at(-1).units, ['a2004.js']);
});

test('a path that cannot be written is ignored, not thrown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-corr-'));
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, 'x');
  assert.equal(recordCorrection(path.join(blocker, 'corrections.jsonl'), move()), false);
  assert.deepEqual(readCorrections(path.join(dir, 'missing.jsonl')), []);
});
