// The npm package must carry every file the server imports. 1.3.0 and 1.3.1 went out without
// safety.mjs, so `npx staged-app` stopped at once with "Cannot find module". This keeps that from
// shipping again: the publish workflow runs the tests before it publishes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('../', import.meta.url);
const pkg = JSON.parse(fs.readFileSync(new URL('package.json', root)));
const shipped = (f) => pkg.files.some((x) => x === f || (x.endsWith('/') && f.startsWith(x)));

test('every server file that gets imported is in the npm package', () => {
  const seen = new Set(), todo = [pkg.bin.staged];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    assert.ok(shipped(f), `${f} is imported but missing from "files" in package.json`);
    const src = fs.readFileSync(new URL(f, root), 'utf8');
    // an import is read from the folder of the file that holds it (engine/group.mjs pulls ./links.mjs and ../safety.mjs)
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.\.?\/[\w./-]+\.mjs)['"]/g)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])));
    // files started as their own process, like app-server.mjs from server.mjs
    for (const m of src.matchAll(/['"]([\w-]+\.mjs)['"]/g)) if (fs.existsSync(new URL(m[1], root))) todo.push(m[1]);
  }
});
