// The kept answer for a repo's changes (changes-cache.mjs): the same bytes as working it out again, and
// let go of the moment anything it was made from moves. Real git repos in a temp folder, the routes
// called directly with a stand-in request.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { commitRoutes } from '../commit.mjs';
import { makeChangesCache, fingerprint } from '../changes-cache.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-cache-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (cwd, args) => new Promise((ok, no) => execFile('git', args, {
  cwd, maxBuffer: 1e9,
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
}, (e, out, err) => (e ? no(new Error(`git ${args.join(' ')}: ${err}`)) : ok(out))));

let n = 0;
// A repo with two commits and a pile: an edited script, an edited sheet, and a new folder with one file.
async function repo() {
  const name = 'r' + ++n, dir = path.join(root, name);
  fs.mkdirSync(dir);
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  await run(dir, ['init', '-q', '-b', 'main']);
  w('app.js', 'export function start() {\n  return 1;\n}\n'); w('style.css', 'body { margin: 0; }\n'); w('README.md', '# Demo\n');
  await run(dir, ['add', '-A']); await run(dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'First']);
  w('notes.md', 'Notes\n'); await run(dir, ['add', '-A']); await run(dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Notes']);
  w('app.js', 'export function start() {\n  return 2;\n}\nexport function stop() {\n  return 0;\n}\n');
  w('style.css', 'body { margin: 0; }\n.card { padding: 8px; }\n');
  w('extra/one.txt', 'one\n');
  return { name, dir, w };
}
// One server's worth of routes over a store of its own. `reads` counts real sortings (each reads numstat once).
function server(repos, store = path.join(root, 'store-' + ++n, 'learned.json')) {
  fs.mkdirSync(path.dirname(store), { recursive: true });
  const s = { reads: 0, store };
  const git = (d, a) => { if (a.includes('--numstat')) s.reads++; return run(d, a); };
  const handle = commitRoutes({ git, listRepos: async () => repos.map((r) => ({ name: r.name, dir: r.dir })), repoDir: async (name) => repos.find((r) => r.name === name)?.dir || null, makeAreaFn: () => () => '', store });
  s.call = async (method, url, body, headers = {}) => {
    const req = Object.assign(body == null ? Readable.from([]) : Readable.from([JSON.stringify(body)]), { method, headers: { 'x-changes': '1', ...headers } });
    const res = Object.assign(new EventEmitter(), { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(code) { out.code = code; }, end() { this.emit('finish'); } });
    const out = { code: 0, body: '', headers: res.headers };
    await handle(req, res, new URL('http://x' + url), (r, code, b) => { out.code = code; out.body = b; r.emit('finish'); });
    return out;
  };
  s.get = (r, sub = '') => s.call('GET', `/api/changes${sub}?repo=${r.name}`);
  return s;
}
// Reads the repo twice so the history index has settled (its first read after HEAD moves is not kept).
async function warm(s, r) { await s.get(r); return s.get(r); }

test('a second ask is the kept answer: no sorting, and the same bytes as working it out afresh', async () => {
  const r = await repo(), s = server([r]);
  const first = await warm(s, r), was = s.reads;
  const again = await s.get(r);
  assert.equal(s.reads, was, 'nothing was read again');
  assert.equal(again.body, first.body);
  const cold = await warm(server([r], s.store), r);
  assert.equal(again.body, cold.body, 'another server over the same store, with nothing kept, says the same');
  assert.equal(JSON.parse(again.body).files.length, 3);
});

test('the first read after HEAD moves is given but not kept, since it reports the history index as just rebuilt', async () => {
  const r = await repo(), s = server([r]);
  await warm(s, r);
  await run(r.dir, ['add', 'style.css']); await run(r.dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sheet']);
  const was = s.reads;
  const a = await s.get(r); const b = await s.get(r); const c = await s.get(r);
  assert.equal(s.reads, was + 2);
  assert.notEqual(JSON.parse(a.body).grouping.index.status, 'cached');
  assert.equal(JSON.parse(b.body).grouping.index.status, 'cached');
  assert.equal(c.body, b.body); assert.equal(a.headers.etag, undefined); assert.ok(b.headers.etag);
});

const moves = {
  'a second edit to a file that was already changed (the status list stays the same)': async (r) => { r.w('app.js', 'export function start() {\n  return 3;\n}\nexport function stop() {\n  return 0;\n}\n'); },
  'a file of the same size written again': async (r) => { await new Promise((ok) => setTimeout(ok, 5)); r.w('style.css', 'body { margin: 0; }\n.card { padding: 9px; }\n'); },
  'a new file inside a folder that was already new': async (r) => { r.w('extra/two.txt', 'two\n'); },
  'git add outside the app': async (r) => { await run(r.dir, ['add', 'app.js']); },
  'a commit outside the app': async (r) => { await run(r.dir, ['add', 'style.css']); await run(r.dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sheet']); },
  'a switch to another branch at the same commit': async (r) => { await run(r.dir, ['checkout', '-q', '-b', 'other']); },
  'a remote branch arriving (what there is to push)': async (r) => { await run(r.dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']); },
  'the areas file changing': async (r) => { r.w('.changes.json', '{"areas":{}}'); },
};
for (const [what, move] of Object.entries(moves)) {
  test(`let go after ${what}`, async () => {
    const r = await repo(), s = server([r]);
    const before = await warm(s, r), was = s.reads;
    await move(r);
    const after1 = await s.get(r);
    assert.equal(s.reads, was + 1, 'sorted again');
    const fresh = await server([r], s.store).get(r);
    // (a server keeps the style it learned across repos for five minutes, with or without this; a fresh one has read it anew)
    const strip = (b) => { const d = JSON.parse(b); delete d.grouping.index; delete d.grouping.style; return d; };
    assert.deepEqual(strip(after1.body), strip(fresh.body), 'and it says what a fresh server says');
    if (!/another branch|remote branch|areas file/.test(what)) assert.notEqual(after1.body, before.body);
    if (/another branch/.test(what)) assert.equal(JSON.parse(after1.body).branch, 'other');
  });
}

test('let go after a commit, an undo, a discard and its undo made through the app', async () => {
  const r = await repo(), s = server([r]);
  await warm(s, r);
  const steps = [
    ['commit', { files: ['style.css'], message: 'Sheet' }, (d) => d.files.length === 2 && d.canUndo === true],
    ['undo', {}, (d) => d.files.length === 3 && d.canUndo === false],
    ['discard', { files: ['extra/one.txt'] }, (d) => d.files.length === 2 && d.canUndoDiscard === true],
    ['discard-undo', {}, (d) => d.files.length === 3 && d.canUndoDiscard === false],
  ];
  for (const [route, body, right] of steps) {
    const was = s.reads;
    const done = await s.call('POST', `/api/changes/${route}?repo=${r.name}`, body);
    assert.equal(done.code, 200, route + ': ' + done.body);
    const now = JSON.parse((await s.get(r)).body);
    assert.ok(s.reads > was, route + ': sorted again');
    assert.ok(right(now), route + ': the answer is the new state');
  }
});

test('let go when what was learned changes: a move taught through the app, or learned.json written from outside', async () => {
  const r = await repo(), s = server([r]);
  await warm(s, r); let was = s.reads;
  assert.equal((await s.call('POST', `/api/changes/learn?repo=${r.name}`, { file: 'app.js', from: ['style.css'], to: [] })).code, 200);
  await s.get(r); assert.equal(s.reads, was + 1);
  await s.get(r); assert.equal(s.reads, was + 1, 'and kept again after');
  was = s.reads;
  await new Promise((ok) => setTimeout(ok, 5));
  fs.writeFileSync(s.store, JSON.stringify({ ...JSON.parse(fs.readFileSync(s.store, 'utf8')), touched: {} }));
  await s.get(r); assert.equal(s.reads, was + 1);
  was = s.reads;
  fs.writeFileSync(path.join(path.dirname(s.store), 'corrections.jsonl'), JSON.stringify({ at: 'x', repo: r.name, kind: 'rename', units: ['app.js'], engineSubject: 'Added stop', subject: 'Reworked stop' }) + '\n');
  await s.get(r); assert.equal(s.reads, was + 1, 'a correction written since counts too');
});

test('a restarted server never reuses an answer: its fingerprint of the same repo is another one', async () => {
  const r = await repo();
  const here = await fingerprint(run, r.dir), again = await fingerprint(run, r.dir);
  assert.equal(here.key, again.key);
  const restarted = await import('../changes-cache.mjs?restarted=1');
  assert.notEqual((await restarted.fingerprint(run, r.dir)).key, here.key);
  // and an ETag from before is answered in full by a server that has nothing kept under it
  const s = server([r]); const a = await warm(s, r);
  const same = await s.call('GET', `/api/changes?repo=${r.name}`, null, { 'if-none-match': a.headers.etag });
  assert.equal(same.code, 304); assert.equal(same.body, '');
  const other = await s.call('GET', `/api/changes?repo=${r.name}`, null, { 'if-none-match': '"0000"' });
  assert.equal(other.code, 200); assert.equal(other.body, a.body);
});

test('asks that arrive together share one sorting', async () => {
  const r = await repo(), s = server([r]);
  await warm(s, r); r.w('app.js', 'export function start() {\n  return 9;\n}\n');
  const was = s.reads;
  const all = await Promise.all([s.get(r), s.get(r), s.get(r), s.get(r, '/count')]);
  assert.equal(s.reads, was + 1);
  assert.equal(all[0].body, all[1].body); assert.equal(all[1].body, all[2].body);
});

test('the count for the sidebar agrees with the full answer, and the batch leaves clean repos alone', async () => {
  const r = await repo(), clean = await repo();
  await run(clean.dir, ['add', '-A']); await run(clean.dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'All']);
  const s = server([r, clean]);
  const full = JSON.parse((await warm(s, r)).body), was = s.reads;
  const one = JSON.parse((await s.get(r, '/count')).body);
  assert.deepEqual(one, { ready: full.groups.length, files: full.files.length });
  assert.equal(s.reads, was, 'from the kept answer');
  const batch = JSON.parse((await s.call('GET', '/api/changes/counts')).body);
  assert.deepEqual(batch, { counts: { [r.name]: { ready: full.groups.length, files: full.files.length } } });
  assert.equal(s.reads, was, 'the clean repo was never sorted');
});

test('a repo with no commit yet is kept too, and let go when a file in it changes', async () => {
  const name = 'fresh' + ++n, dir = path.join(root, name);
  fs.mkdirSync(dir); await run(dir, ['init', '-q', '-b', 'main']); fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  assert.equal((await fingerprint(run, dir)).head, '(none)');
  assert.equal(await fingerprint(run, path.join(root, 'nowhere')), null);
  const s = server([{ name, dir }]);
  const a = await warm(s, { name }), b = await s.get({ name });
  assert.equal(a.code, 200); assert.equal(JSON.parse(a.body).files.length, 1); assert.equal(b.body, a.body);
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  assert.equal(JSON.parse((await s.get({ name })).body).files.length, 2);
});

test('a detached HEAD and a linked worktree are read like any other', async () => {
  const r = await repo();
  const on = await fingerprint(run, r.dir);
  await run(r.dir, ['checkout', '-q', '--detach']);
  const off = await fingerprint(run, r.dir);
  assert.equal(off.head, on.head); assert.equal(off.branch, 'HEAD'); assert.notEqual(off.key, on.key);
  const wt = path.join(root, r.name + '-wt');
  await run(r.dir, ['worktree', 'add', '-q', '-b', 'side', wt]);
  const w1 = await fingerprint(run, wt);
  assert.equal(w1.branch, 'side'); assert.equal(w1.head, on.head);
  await run(r.dir, ['remote', 'add', 'origin', path.join(root, 'none.git')]);
  assert.notEqual((await fingerprint(run, wt)).key, w1.key, 'a remote added in the main checkout shows in the worktree');
});

test('the store holds a bounded number of repos and bytes, oldest out first', async () => {
  const c = makeChangesCache({ max: 3, maxBytes: 100 });
  const put = (repo, size = 10) => c.get(repo, 'k', async () => ({ body: 'x'.repeat(size), meta: {} }));
  await put('a'); await put('b'); await put('c'); await put('a'); await put('d');
  assert.deepEqual(['a', 'b', 'c', 'd'].map((r) => !!c.peek(r)), [true, false, true, true], 'b was the one used longest ago');
  await put('e', 85);
  assert.ok(c.bytes <= 100 && c.peek('e') && c.size < 4);
  await put('f', 500);
  assert.equal(c.peek('f'), null, 'an answer bigger than the allowance is given but not kept');
  assert.equal((await c.get('g', null, async () => ({ body: 'y', meta: {} }))).body, 'y');
  assert.equal(c.peek('g'), null, 'no fingerprint, nothing kept');
  let made = 0; await c.get('h', 'k', async () => (made++, { body: 'z', meta: {}, keep: false })); await c.get('h', 'k', async () => (made++, { body: 'z', meta: {}, keep: false }));
  assert.equal(made, 2);
});
