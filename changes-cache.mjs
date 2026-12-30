// The last answer for each repo's changes, kept in memory until something it was made from moves.
//
// Sorting a pile into commits takes about a second for a big one and its answer runs to hundreds of
// kilobytes, and the same answer is asked for again and again: by the Commit page, by Home, and by the
// sidebar, which only wants to know how many commits there are. So the answer is kept with a fingerprint
// of everything it was read from, and given again only while a fresh fingerprint is the same:
//
//   boot      one value per server start, so a restarted server (a changed engine) never repeats an old answer
//   head      the commit the changes are measured against, and the history the names are learned from
//   branch    shown in the answer
//   status    git's own list of what changed, with folders opened up (-uall): a new file in a new folder
//             changes nothing in the short form. It also carries what is staged, so a `git add` made
//             outside the app shows here.
//   stats     size and last-written time (in nanoseconds) of every path in that list: a second edit to a
//             file that was already changed leaves the list as it was
//   refs      every branch and remote branch with where it points and what it follows: what "to push" is read
//             from. With the repo's config (its remotes), by size and time.
//   extra     whatever else the caller's answer depends on (what it learned, the save times, its undo state)
//
// Nothing is written to disk. A hit costs the git calls that make the fingerprint (about 20 ms) and no more.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BOOT = crypto.randomBytes(6).toString('hex');
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

// Size and time of one file that sits outside the repo's own list (learned.json, .git/config): "-" when absent.
export function statTag(file) {
  try { const s = fs.statSync(file, { bigint: true }); return s.size + ':' + s.mtimeNs; } catch { return '-'; }
}

// Paths out of `git status --porcelain=v1 -z`: "XY path\0", and for a rename or copy "XY new\0old\0".
function statusPaths(raw) {
  const out = [], parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    out.push(e.slice(3));
    if (e[0] === 'R' || e[0] === 'C' || e[1] === 'R' || e[1] === 'C') { i++; if (parts[i]) out.push(parts[i]); }
  }
  return out;
}

// What the repo looks like right now, or null when it can't be read (not a repo): then nothing is kept and
// the caller works the answer out as it always did. Two git calls, side by side: the status list, and every
// branch with where it points. The branch that is checked out is marked in that second list, so HEAD's
// commit and name come from it; only a detached HEAD or a repo with no commit yet needs a third call.
export async function fingerprint(git, dir) {
  let status, refs;
  try {
    [status, refs] = await Promise.all([
      git(dir, ['status', '--porcelain=v1', '-z', '-uall']),
      git(dir, ['for-each-ref', '--format=%(HEAD) %(refname) %(objectname) %(upstream)', 'refs/heads', 'refs/remotes']),
    ]);
  } catch { return null; }
  let head = '', branch = '';
  const on = refs.split('\n').find((l) => l[0] === '*');
  if (on) { const [, ref, oid] = on.split(' '); head = oid; branch = ref.replace(/^refs\/heads\//, ''); }
  else {
    try { [head, branch] = (await git(dir, ['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'])).split('\n'); }
    catch { head = '(none)'; branch = (await git(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim(); } // no commit yet
  }
  const paths = statusPaths(status);
  let stats = '';
  for (const p of paths) {
    try { const s = fs.lstatSync(path.join(dir, p), { bigint: true }); stats += s.size + ':' + s.mtimeNs + ';'; } catch { stats += '-;'; }
  }
  // Remotes and what each branch follows live in the repo's config (the shared one, for a linked worktree);
  // the areas file names the files' areas.
  let gitDir = path.join(dir, '.git');
  try {
    if (fs.statSync(gitDir).isFile()) {
      gitDir = path.resolve(dir, fs.readFileSync(gitDir, 'utf8').replace(/^gitdir:\s*/, '').trim());
      try { gitDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch {}
    }
  } catch {}
  const config = statTag(path.join(gitDir, 'config')), areas = statTag(path.join(dir, '.changes.json'));
  return { head, branch: branch || '', paths, key: [BOOT, head, branch, sha(status), sha(stats), sha(refs), config, areas].join('|') };
}

export function makeChangesCache({ max = 12, maxBytes = 48 * 1024 * 1024 } = {}) {
  const kept = new Map();     // repo -> { key, body, meta, bytes }   (insertion order is age: oldest first)
  const flying = new Map();   // repo -> { key, p }                   one piece of work per repo and fingerprint
  const stats = { hits: 0, misses: 0, shared: 0, skipped: 0 };
  let bytes = 0;
  const drop = (repo) => { const e = kept.get(repo); if (e) { bytes -= e.bytes; kept.delete(repo); } };
  function keep(repo, entry) {
    drop(repo);
    kept.set(repo, entry); bytes += entry.bytes;
    while (kept.size > max || (bytes > maxBytes && kept.size > 1)) drop(kept.keys().next().value);
    if (bytes > maxBytes) drop(repo); // one answer bigger than the whole allowance is not kept at all
  }
  // The kept answer for this key, or the one `make` builds now. `make` returns { body, meta, keep?, key? }:
  // keep === false means "right, but don't hold on to it"; key replaces the key it is held under (for a
  // part of the key that only settles while the answer is being made).
  async function get(repo, key, make) {
    if (key == null) { stats.skipped++; return make(); }
    const e = kept.get(repo);
    if (e && e.key === key) { stats.hits++; kept.delete(repo); kept.set(repo, e); return e; }
    const f = flying.get(repo);
    if (f && f.key === key) { stats.shared++; return f.p; }
    stats.misses++;
    const p = (async () => {
      const made = await make();
      const entry = { key: made.key ?? key, body: made.body, meta: made.meta, bytes: Buffer.byteLength(made.body) };
      if (made.keep !== false) keep(repo, entry);
      return entry;
    })();
    flying.set(repo, { key, p });
    try { return await p; } finally { if (flying.get(repo)?.p === p) flying.delete(repo); }
  }
  return {
    get, drop, stats,
    clear() { kept.clear(); bytes = 0; },
    peek: (repo) => kept.get(repo) || null,
    get size() { return kept.size; },
    get bytes() { return bytes; },
  };
}

export const etagOf = (key) => '"' + sha(key).slice(0, 27) + '"';
