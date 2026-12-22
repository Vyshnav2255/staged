// How pushes are counted: n is the number of commits a push made new to the remote.
// Real repos with a bare remote each, built in a temp folder; git's own config is never read.
// Run with: node --test test/pushes.test.mjs
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { commitRoutes } from '../commit.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-pushes-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

// Git with no user config, the author set, and the clock we say it is (whole seconds).
const run = (cwd, args, at) => new Promise((ok, no) => execFile('git', args, {
  cwd, maxBuffer: 1e9,
  env: {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_AUTHOR_DATE: `${at} +0000`, GIT_COMMITTER_DATE: `${at} +0000`,
  },
}, (e, out, err) => (e ? no(new Error(`git ${args.join(' ')}: ${err}`)) : ok(out))));

let counter = 0;
const T0 = 1_790_000_000;

// One working repo with a bare remote. Every step moves the clock on a minute, so pushes happen in a known order.
async function repo(name = 'r' + ++counter) {
  const remote = path.join(root, name + '.git'), dir = path.join(root, name);
  fs.mkdirSync(dir);
  await run(root, ['init', '-q', '--bare', '-b', 'main', remote], T0);
  await run(dir, ['init', '-q', '-b', 'main'], T0);
  await run(dir, ['remote', 'add', 'origin', remote], T0);
  return rig(name, dir, remote);
}
function rig(name, dir, remote, start = T0) {
  let t = start;
  const g = (...args) => run(dir, ['-c', 'commit.gpgsign=false', ...args], t);
  const r = {
    name, dir, remote,
    get t() { return t; },
    tick() { t += 60; return t; },
    git: (...args) => g(...args),
    // A commit that adds a file of exactly `lines` lines.
    async commit(file, lines, tag = file) {
      r.tick();
      fs.writeFileSync(path.join(dir, file), Array.from({ length: lines }, (_, i) => `${tag} ${i}`).join('\n') + '\n');
      await g('add', '-A'); await g('commit', '-q', '-m', file);
    },
    async commits(prefix, ...sizes) { for (const [i, s] of sizes.entries()) await r.commit(`${prefix}${i + 1}.txt`, s); },
    // The push happens at the clock's next minute, which is what git writes in the reflog.
    async push(...args) { r.tick(); await g('push', '-q', ...args); return t; },
  };
  return r;
}

// Calls the route directly, with a fake request and no server.
async function pushesOf(rg) {
  const handle = commitRoutes({
    git: (d, a) => run(d, a, 0), listRepos: async () => [{ name: rg.name, dir: rg.dir }],
    repoDir: async () => null, makeAreaFn: () => () => '', store: path.join(root, 'store.json'),
  });
  let out;
  await handle({ method: 'GET', headers: {} }, {}, new URL('http://x/api/changes/pushes?since=1'), (res, code, body) => { out = JSON.parse(body); });
  return out.pushes;
}
const on = (pushes, branch) => pushes.filter((p) => p.branch === 'origin/' + branch);

test('a push is dated by the time git wrote in the remote branch log, so tests can order pushes without sleeping', async () => {
  const a = await repo();
  await a.commits('a', 1);
  const first = await a.push('origin', 'main');
  await a.commits('b', 1);
  const second = await a.push('origin', 'main');
  assert.equal(second - first, 120);
  const log = await a.git('reflog', 'show', '--date=unix', '--format=%gd', 'refs/remotes/origin/main', '--');
  assert.deepEqual(log.trim().split('\n'), [`origin/main@{${second}}`, `origin/main@{${first}}`]);
  const pushes = await pushesOf(a);
  assert.deepEqual(pushes.map((p) => p.at), [first * 1000, second * 1000]);
});

test('the first push of a new repo counts every commit, with real line counts', async () => {
  const a = await repo();
  await a.commits('f', 2, 3, 4);
  await a.push('origin', 'main');
  const [p, ...rest] = await pushesOf(a);
  assert.equal(rest.length, 0);
  assert.equal(p.n, 3);
  assert.equal(p.files, 3);
  assert.equal(p.add, 9);
  assert.equal(p.del, 0);
});

test('a feature branch with two commits off a pushed main counts only those two, and only their lines', async () => {
  const a = await repo();
  await a.commits('m', 5, 5, 5);
  await a.push('origin', 'main');
  await a.git('checkout', '-q', '-b', 'feat');
  await a.commits('f', 7, 11);
  await a.push('origin', 'feat');
  const pushes = await pushesOf(a);
  assert.equal(on(pushes, 'main')[0].n, 3);
  const [f, ...rest] = on(pushes, 'feat');
  assert.equal(rest.length, 0);
  assert.equal(f.n, 2);
  assert.equal(f.files, 2);
  assert.equal(f.add, 18);
  assert.equal(f.del, 0);
});

test('a fresh clone that pushes a feature of two commits and then one commit on main counts 2 and 1, not the whole history', async () => {
  const a = await repo();
  await a.commits('h', 3, 3, 3, 3);
  await a.push('origin', 'main');
  const clone = rig('clone' + ++counter, path.join(root, 'clone' + counter), a.remote, a.t);
  await run(root, ['clone', '-q', a.remote, clone.dir], a.t);
  await clone.git('checkout', '-q', '-b', 'feat');
  await clone.commits('f', 2, 5);
  await clone.push('origin', 'feat');
  await clone.git('checkout', '-q', 'main');
  await clone.commits('m', 6);
  await clone.push('origin', 'main');
  const pushes = await pushesOf(clone);
  const [f] = on(pushes, 'feat'), [m] = on(pushes, 'main');
  assert.equal(f.n, 2);
  assert.equal(f.add, 7);
  assert.equal(m.n, 1);
  assert.equal(m.add, 6);
  assert.ok(f.at < m.at, 'the feature was pushed first');
});

test('main and a feature pushed together in a new repo add up to the number of distinct commits', async () => {
  const a = await repo();
  await a.commits('a', 1, 1, 1);
  await a.git('checkout', '-q', '-b', 'feat');
  await a.commits('f', 1, 1);
  await a.git('branch', '-f', 'main', 'feat~1');
  await a.git('checkout', '-q', 'main');
  // main has 4 commits, feat has those 4 plus 1 more: 5 distinct in all.
  await a.push('origin', 'main', 'feat');
  const pushes = await pushesOf(a);
  assert.equal(pushes.length, 2);
  assert.equal(pushes.reduce((s, p) => s + p.n, 0), 5);
});

test('main and a feature pushed together on an existing remote, sharing new commits, add up to the distinct commits', async () => {
  const a = await repo();
  await a.commits('a', 2, 2, 2);
  await a.push('origin', 'main');
  await a.commits('s', 3, 3); // two commits both branches will carry
  await a.git('checkout', '-q', '-b', 'feat');
  await a.commits('f', 4);
  await a.push('origin', 'main', 'feat');
  const pushes = await pushesOf(a);
  const together = pushes.filter((p) => p.at === a.t * 1000);
  assert.equal(together.length, 2);
  assert.equal(together.reduce((s, p) => s + p.n, 0), 3);
});

test('an amended commit that is force pushed counts as one new commit', async () => {
  const a = await repo();
  await a.commits('a', 2, 2, 4);
  await a.push('origin', 'main');
  a.tick();
  fs.writeFileSync(path.join(a.dir, 'a3.txt'), Array.from({ length: 6 }, (_, i) => `changed ${i}`).join('\n') + '\n');
  await a.git('commit', '-q', '-a', '--amend', '-m', 'amended');
  await a.push('--force', 'origin', 'main');
  const [first, second, ...rest] = await pushesOf(a);
  assert.equal(rest.length, 0);
  assert.equal(first.n, 3);
  assert.equal(second.n, 1);
  assert.equal(second.add, 6);
  assert.equal(second.del, 4);
});

test('main pushed after a feature that holds the same commits counts none', async () => {
  const a = await repo();
  await a.commits('a', 2, 2);
  await a.push('origin', 'main');
  await a.git('checkout', '-q', '-b', 'feat');
  await a.commits('f', 3, 3);
  await a.push('origin', 'feat');
  await a.git('checkout', '-q', 'main');
  await a.git('merge', '-q', '--ff-only', 'feat');
  await a.push('origin', 'main');
  const pushes = await pushesOf(a);
  assert.equal(on(pushes, 'feat')[0].n, 2);
  const mains = on(pushes, 'main');
  assert.equal(mains.length, 2);
  assert.equal(mains[1].n, 0);
});

test('main pushed after a feature in a new remote also counts none for the commits the feature already took', async () => {
  const a = await repo();
  await a.commits('a', 2, 2, 2);
  await a.push('origin', 'HEAD:refs/heads/feat');
  await a.push('origin', 'main');
  const pushes = await pushesOf(a);
  assert.equal(on(pushes, 'feat')[0].n, 3);
  assert.equal(on(pushes, 'main')[0].n, 0);
});
