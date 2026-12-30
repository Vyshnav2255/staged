// Git that writes: the temporary-index commit, the in-memory fixup, discard and its undo. Moved verbatim from commit.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { patchFor } from '../subhunk.mjs';
import { parseHunks } from './read.mjs';

// git with env and stdin, for the temporary-index commit
function run(dir, args, { env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `git ${args[0]} failed`))));
    // git can exit before reading stdin (EPIPE); without this handler that error would crash the server
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

// Fold a change into an earlier commit without touching the working folder. Builds F = HEAD + the
// change in a scratch index, moves that change onto `full` with an in-memory three-way merge, then
// replays each later commit the same way (like cherry-pick, but with merge-tree --write-tree).
// Returns { head } when done, { clash: true } when a later commit fights it, or throws when this git
// can't merge in memory (then the caller falls back to rebase).
async function fixupInMemory(dir, { full, orig, p, patch }) {
  const idx = path.join(os.tmpdir(), `staged-fixup-idx-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: idx };
  try {
    if ((await run(dir, ['rev-list', '--merges', `${full}..${orig}`])).trim()) throw new Error('merges in range');
    await run(dir, ['read-tree', orig], { env });
    if (patch) await run(dir, ['apply', '--cached', '--recount', '-'], { env, input: patch });
    else await run(dir, ['add', '-A', '--', p], { env });
    const fTree = (await run(dir, ['write-tree'], { env })).trim();
    const F = (await run(dir, ['commit-tree', fTree, '-p', orig, '-m', 'fixup'])).trim();
    const mergeTree = async (base, ours, theirs) => {
      try { return { tree: (await run(dir, ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${base}`, ours, theirs])).trim().split('\n')[0] }; }
      catch (e) { if (/usage|unknown option|not a valid/i.test(e.message)) throw e; return { clash: true }; }
    };
    // a commit object with a new tree and parent, everything else (author, date, message) kept
    const rewrite = async (c, tree, parent) => {
      const raw = await run(dir, ['cat-file', 'commit', c]);
      const cut = raw.indexOf('\n\n'), head = raw.slice(0, cut), msg = raw.slice(cut);
      const lines = []; let skip = false;
      for (const l of head.split('\n')) {
        if (skip && l.startsWith(' ')) continue;
        skip = false;
        if (l.startsWith('tree ') || l.startsWith('parent ')) continue;
        if (l.startsWith('gpgsig')) { skip = true; continue; } // the old signature no longer matches
        lines.push(l);
      }
      const body = [`tree ${tree}`, ...(parent ? [`parent ${parent}`] : []), ...lines].join('\n') + msg;
      return (await run(dir, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: body })).trim();
    };
    const first = await mergeTree(orig, full, F);
    if (first.clash) return { clash: true };
    const parent = (await run(dir, ['rev-parse', '--verify', '-q', full + '^']).catch(() => '')).trim();
    let prev = await rewrite(full, first.tree, parent);
    for (const c of (await run(dir, ['rev-list', '--reverse', `${full}..${orig}`])).trim().split('\n').filter(Boolean)) {
      const m = await mergeTree(c + '^', prev, c);
      if (m.clash) return { clash: true };
      prev = await rewrite(c, m.tree, prev);
    }
    await run(dir, ['update-ref', '-m', 'staged: add to commit', 'HEAD', prev, orig]);
    await run(dir, ['reset', '-q', '--mixed', prev]); // the index only; files on disk stay as they are
    return { head: prev };
  } finally { fs.rmSync(idx, { force: true }); }
}

// ---------- committing ----------
// Builds the commit in a temporary index, so whatever you staged elsewhere stays exactly as it was,
// and single chunks of a file can be committed while the rest stays in your working copy.
async function commitWithTempIndex(dir, picked, byPath, partial, message) {
  const tmp = path.join(os.tmpdir(), `changes-index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: tmp };
  let parent = '';
  try { parent = (await run(dir, ['rev-parse', '--verify', 'HEAD'])).trim(); } catch {}
  try {
    await run(dir, parent ? ['read-tree', parent] : ['read-tree', '--empty'], { env });
    const whole = [], parts = [];
    for (const p of picked) (partial[p] && partial[p].length ? parts : whole).push(p);
    const wholePaths = whole.flatMap((p) => [p, ...(byPath.get(p).from ? [byPath.get(p).from] : [])]);
    if (wholePaths.length) await run(dir, ['add', '-A', '--', ...wholePaths], { env });
    for (const p of parts) {
      const diff = await run(dir, ['diff', 'HEAD', '--no-color', '-U3', '--', p]);
      // whole chunks, or parts of one (a block of rules, a function): see subhunk.mjs
      const { patch, missing } = patchFor(p, parseHunks(diff), partial[p]);
      if (missing.length) throw new Error(`${p} changed since you picked its chunks. Refresh and pick again.`);
      await run(dir, ['apply', '--cached', '--recount', '-'], { env, input: patch });
    }
    const tree = (await run(dir, ['write-tree'], { env })).trim();
    if (parent) {
      const parentTree = (await run(dir, ['rev-parse', `${parent}^{tree}`])).trim();
      if (parentTree === tree) throw new Error('Nothing to commit in that selection.');
    }
    const sha = (await run(dir, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { input: message + '\n' })).trim();
    await run(dir, ['update-ref', '-m', `commit: ${message.split('\n')[0]}`, 'HEAD', sha, ...(parent ? [parent] : [])]);
    // Point your real index at the new commit for these paths; the rest of your staging is untouched.
    const allPaths = picked.flatMap((p) => [p, ...(byPath.get(p).from ? [byPath.get(p).from] : [])]);
    await run(dir, ['reset', '-q', '--', ...allPaths]).catch(() => {});
    return sha;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// ---------- discarding ----------
// Throwing changes away, safely: every file is copied to .git/staged-trash/<id>/ first, so the last
// discard can be undone (and the last few are still there by hand if you need them).
const TRASH_KEEP = 12;
async function gitDir(dir) {
  const g = (await run(dir, ['rev-parse', '--git-dir'])).trim();
  return path.isAbsolute(g) ? g : path.join(dir, g);
}
async function discardChanges(dir, byPath, files, partial) {
  const root = path.join(await gitDir(dir), 'staged-trash');
  const id = Date.now().toString(36);
  const trash = path.join(root, id);
  const entries = [];
  const keep = (p) => {
    const full = path.join(dir, p);
    const exists = fs.existsSync(full) && fs.statSync(full).isFile();
    if (exists) { fs.mkdirSync(path.dirname(path.join(trash, p)), { recursive: true }); fs.copyFileSync(full, path.join(trash, p)); }
    entries.push({ path: p, exists });
  };
  let hasHead = true;
  try { await run(dir, ['rev-parse', '--verify', 'HEAD']); } catch { hasHead = false; }
  for (const p of files) {
    const f = byPath.get(p);
    if (!f) continue;
    if (f.status === 'U') throw new Error(`${p} has a merge conflict. Sort that out in your editor first.`);
    keep(p);
    if (f.from) keep(f.from);
    const inHead = hasHead && !f.untracked && f.status !== 'A' && !f.from;
    if (inHead) {
      await run(dir, ['checkout', 'HEAD', '--', p]);
    } else {
      await run(dir, ['rm', '--cached', '-q', '--ignore-unmatch', '--', p]).catch(() => {});
      fs.rmSync(path.join(dir, p), { force: true });
      if (f.from && hasHead) await run(dir, ['checkout', 'HEAD', '--', f.from]).catch(() => {});
    }
  }
  for (const [p, ids] of Object.entries(partial || {})) {
    if (!byPath.has(p) || !ids.length) continue;
    const diff = await run(dir, ['diff', 'HEAD', '--no-color', '-U3', '--', p]);
    const { patch, missing } = patchFor(p, parseHunks(diff), ids, { reverse: true });
    if (missing.length) throw new Error(`${p} changed since you looked. Refresh and try again.`);
    keep(p);
    await run(dir, ['apply', '-R', '--recount', '-'], { input: patch });
  }
  // Only the newest few discards are kept.
  try {
    const old = fs.readdirSync(root).sort().reverse().slice(TRASH_KEEP);
    for (const o of old) fs.rmSync(path.join(root, o), { recursive: true, force: true });
  } catch {}
  return { id, trash, entries };
}
function restoreDiscard(dir, d) {
  for (const e of d.entries) {
    const full = path.join(dir, e.path);
    if (e.exists) { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.copyFileSync(path.join(d.trash, e.path), full); }
    else fs.rmSync(full, { force: true });
  }
  fs.rmSync(d.trash, { recursive: true, force: true });
}

export { discardChanges, restoreDiscard, commitWithTempIndex, gitDir, fixupInMemory };
