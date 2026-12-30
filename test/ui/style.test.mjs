// The stylesheets, read as text. No browser needed, so these always run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from './harness.mjs';
import { topLevel } from './css.mjs';

const PUBLIC = path.join(APP, 'public');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('every brace in every stylesheet has its partner', () => {
  for (const f of walk(PUBLIC).filter((f) => f.endsWith('.css'))) {
    const { depth, low } = topLevel(fs.readFileSync(f, 'utf8'));
    assert.equal(low, 0, `${path.relative(APP, f)} closes a block it never opened: a stray } makes the browser drop the rule after it`);
    assert.equal(depth, 0, `${path.relative(APP, f)} leaves ${depth} block(s) open`);
  }
});

test('staged is light only: no dark styles anywhere in the app', () => {
  for (const f of walk(PUBLIC).filter((f) => /\.(css|js|html)$/.test(f))) {
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(!/prefers-color-scheme\s*:\s*dark/.test(text), `${path.relative(APP, f)} has a dark colour scheme rule`);
    assert.ok(!/\[data-theme/.test(text), `${path.relative(APP, f)} has a [data-theme] rule`);
  }
});
