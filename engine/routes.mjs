// The HTTP routes of the Commit page (commitRoutes), what is learned from moves, and the kept answers.
// Moved verbatim from commit.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { diffHunks } from '../safety.mjs';
import { voiceFor } from '../voice.mjs';
import { readCorrections } from '../corrections.mjs';
import { indexHistory, cochangeFor, historyStyle, styleAcrossRepos, repoIdForPath, CONFIDENCE_TARGET } from '../feature-index.mjs';
import { makeChangesCache, fingerprint, statTag, etagOf } from '../changes-cache.mjs';
import { readChanges, parseStatus } from './read.mjs';
import { discardChanges, restoreDiscard, commitWithTempIndex, gitDir, fixupInMemory } from './git.mjs';
import { applyNeeds, cardNeeds, outgoingCommits, pushNeeds, lastFixup, pushRisksCache } from './push.mjs';
import { suggestGroups } from './group.mjs';

// ---------- indexed history (no AI) ----------
async function historyFor(git, dir, indexDir, priorStyle) {
  const indexed = await indexHistory({ git, dir, indexDir });
  return { ...indexed, ...historyStyle(indexed.commits, priorStyle) };
}

function loadLearned(store) { try { return JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return {}; } }
function saveLearned(store, data) { try { fs.writeFileSync(store, JSON.stringify(data, null, 2)); } catch {} }

function correctionFeedback(groups, files, learned) {
  const current = new Set(files.map((f) => f.path));
  const memberships = new Map();
  for (let i = 0; i < groups.length; i++) for (const file of groups[i].files) {
    if (!memberships.has(file)) memberships.set(file, new Set());
    memberships.get(file).add(i);
  }
  const labels = new Map();
  for (const key of learned.together || []) labels.set(key, true);
  for (const key of learned.apart || []) labels.set(key, false);
  let known = 0, matched = 0;
  for (const [key, expected] of labels) {
    const [a, b] = key.split('\0');
    if (!a || !b || a === b || !current.has(a) || !current.has(b)) continue;
    known++;
    const left = memberships.get(a) || new Set(), right = memberships.get(b) || new Set();
    const actual = [...left].some((i) => right.has(i));
    if (actual === expected) matched++;
  }
  return { known, matched, accuracy: known ? matched / known : null };
}

export function commitRoutes({ git, makeAreaFn, repoDir, listRepos, onCommitted, store, sittings }) {
  const lastCommitByTool = new Map(); // repo -> sha this tool created most recently
  const lastDiscard = new Map(); // repo -> what the last discard threw away
  let styleCache = { at: 0, profile: null };
  const tagOf = (v) => { try { return crypto.createHash('sha1').update(JSON.stringify(v, (_, x) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : x)) || '').digest('hex'); } catch { return String(Date.now()); } };
  let stylePromise = null;
  async function userStyle() {
    if (styleCache.profile && Date.now() - styleCache.at < 5 * 60_000) return styleCache.profile;
    if (!stylePromise) stylePromise = (async () => {
      const repos = listRepos ? await listRepos().catch(() => []) : [];
      const profile = await styleAcrossRepos({ git, repos, indexDir: path.join(path.dirname(store), 'group-index') });
      styleCache = { at: Date.now(), profile, id: tagOf(profile) };
      return profile;
    })().finally(() => { stylePromise = null; });
    return stylePromise;
  }

  const readJson = (req) => new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });

  // The author's voice for one repo: its indexed history, and what they typed over suggestions
  // (corrections.jsonl, beside learned.json). Reading it can never stop a suggestion.
  const voiceOf = (name, hist) => { try { return voiceFor(hist.commits, readCorrections(path.join(path.dirname(store), 'corrections.jsonl')), name); } catch { return null; } };
  async function analyseRepo(name, dir, priorStyle, allLearned = loadLearned(store)) {
    const files = await readChanges(git, dir, makeAreaFn(dir));
    try { sittings?.note(name, dir, files.map((f) => f.path)); } catch {}
    const hist = await historyFor(git, dir, path.join(path.dirname(store), 'group-index'), priorStyle);
    const learned = allLearned[hist.repoId] || allLearned[name] || {};
    const cochange = cochangeFor(hist, files.map((f) => f.path), priorStyle.crossRepoPairs);
    const apart = new Set(learned.apart || []);
    const groups = suggestGroups(files, {
      cochange,
      together: new Set(learned.together || []),
      apart,
      verbs: hist.verbs, tense: hist.tense, history: hist.commits,
      emojiForType: { ...hist.emojiForType, ...(learned.emojiByType || {}) },
      voice: voiceOf(name, hist),
      sittings: (() => { try { return sittings?.forRepo(name, files.map((f) => f.path)) || undefined; } catch { return undefined; } })(),
    });
    try { applyNeeds(groups, await cardNeeds(git, dir, files, groups)); } catch {}
    const emojiForType = { ...hist.emojiForType, ...(learned.emojiByType || {}) };
    return { files, hist, learned, groups };
  }

  // ---- The last answer per repo (changes-cache.mjs): kept while a fresh fingerprint of the repo, and of
  // everything else the answer is made from, is the same as the one it was made under. Beyond the repo
  // itself that is: the style learned across repos, what you taught it (learned.json), what you typed
  // over its names (corrections.jsonl), when the files were saved, and what Undo would act on here.
  const kept = makeChangesCache();
  const correctionsFile = path.join(path.dirname(store), 'corrections.jsonl');
  const sitTag = (name, paths) => { try { const s = sittings?.forRepo(name, paths); return s ? tagOf(s) : '-'; } catch { return '!'; } };
  const keyFor = (name, fp) => (fp ? [fp.key, styleCache.id, statTag(store), statTag(correctionsFile), sitTag(name, fp.paths), lastCommitByTool.get(name)?.sha || '', lastDiscard.has(name) ? 1 : 0].join('|') : null);
  async function changesAnswer(name, dir, seen) {
    const priorStyle = await userStyle();
    const fp = seen || await fingerprint(git, dir);
    return kept.get(name, keyFor(name, fp), async () => {
      const allLearned = loadLearned(store);
      const { files, hist, learned, groups } = await analyseRepo(name, dir, priorStyle, allLearned);
      const branch = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
      const body = JSON.stringify({
        repo: name, branch,
        files: files.map(({ content, ...f }) => (f.hunks ? { ...f, hunks: f.hunks.map(({ all, ...h }) => h) } : f)),
        groups,
        grouping: { engine: 'commit-compass', confidenceTarget: CONFIDENCE_TARGET, index: { schema: hist.schema, status: hist.status, commits: hist.commits.length, files: hist.indexedFiles, updatedAt: hist.indexedAt }, style: hist.style, feedback: correctionFeedback(groups, files, learned) },
        canUndo: lastCommitByTool.has(name),
        outgoing: await outgoingCommits(git, dir, lastCommitByTool.get(name)?.sha),
        canUndoDiscard: lastDiscard.has(name),
        verbs: hist.verbs, tense: hist.tense,
      });
      // Saving the files' times is part of a real read, and can add to what the save times say: the key
      // is taken again now. The first read after HEAD moves reports the history index as just rebuilt,
      // which the next read would not, so that one answer is given and not kept.
      const key = keyFor(name, fp), fresh = hist.status === 'cached';
      return { body, key, keep: fresh, meta: { ready: groups.length, files: files.length, etag: key && fresh ? etagOf(key) : null } };
    });
  }

  return async function handle(req, res, url, send) {
    if (!url.pathname.startsWith('/api/changes')) return false;
    if (url.pathname === '/api/changes/counts' && req.method === 'GET') {
      // How many commits each repo's changes would make, for the sidebar. Every repo's status is looked
      // at side by side (cheap); the sorting is done one repo at a time, and not at all for a repo with
      // nothing changed.
      const counts = {};
      const repos = listRepos ? await listRepos().catch(() => []) : [];
      const fps = await Promise.all(repos.map((repo) => fingerprint(git, repo.dir).catch(() => null)));
      for (const [i, repo] of repos.entries()) {
        const rname = repo.name || path.basename(repo.dir || '');
        if (!fps[i] || !fps[i].paths.length) continue;
        try { const m = (await changesAnswer(rname, repo.dir, fps[i])).meta; counts[rname] = { ready: m.ready, files: m.files }; } catch {}
      }
      send(res, 200, JSON.stringify({ counts }));
      return true;
    }
    if (url.pathname === '/api/changes/pushes' && req.method === 'GET') {
      // Every push since a date, across all repos, read from git's own record: each time you push,
      // git moves the remote-tracking branch and writes "update by push" in that branch's reflog.
      const since = Math.floor((+url.searchParams.get('since') || Date.now() - 7 * 864e5) / 1000);
      const repos = listRepos ? await listRepos().catch(() => []) : [];
      const pushes = [];
      await Promise.all(repos.map(async (repo) => {
        const name = repo.name || path.basename(repo.dir || '');
        const refs = (await git(repo.dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes']).catch(() => '')).split('\n').filter((r) => r && !r.endsWith('/HEAD'));
        const logs = new Map();
        for (const ref of refs) {
          const log = (await git(repo.dir, ['reflog', 'show', '--date=unix', '--format=%H%x1f%gd%x1f%gs', ref, '--']).catch(() => '')).split('\n').filter(Boolean).map((l) => {
            const [sha, gd, gs] = l.split('\x1f');
            return { sha, at: +((gd.match(/@\{(\d+)\}/) || [])[1] || 0), what: gs || '' };
          });
          // The oldest entry doesn't show what the branch was before it, but git's log file does
          // (all zeros when the branch was new).
          if (log.length) {
            const file = (await git(repo.dir, ['rev-parse', '--git-path', `logs/${ref}`]).catch(() => '')).trim();
            const was = file ? (await fs.promises.readFile(path.resolve(repo.dir, file), 'utf8').catch(() => '')).split(' ')[0] : '';
            if (!/^0*$/.test(was)) log.push({ sha: was, at: 0, what: '' });
          } else log.push({ sha: (await git(repo.dir, ['rev-parse', ref]).catch(() => '')).trim(), at: 0, what: '' });
          logs.set(ref, log);
        }
        for (const [ref, log] of logs) {
          for (let i = 0; i < log.length; i++) {
            const e = log[i];
            if (e.at < since || !/update by push/.test(e.what)) continue;
            const prev = log[i + 1]?.sha;
            // New to the remote: not on this branch before, nor on any other branch at that moment.
            // Branches pushed together share a second, so the first by name gets the commits they share.
            const others = [...logs].filter(([r]) => r !== ref).map(([r, l]) => l.find((x) => x.at < e.at || (x.at === e.at && r < ref))?.sha).filter(Boolean);
            const n = +(await git(repo.dir, ['rev-list', '--count', e.sha, '--not', ...(prev ? [prev] : []), ...others]).catch(() => '0')).trim() || 0;
            // A new branch is measured from where it left the others, or from nothing in a new repo.
            const base = prev || (others.length && (await git(repo.dir, ['merge-base', e.sha, ...others]).catch(() => '')).trim()) || '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
            const stat = await git(repo.dir, ['diff', '--shortstat', base, e.sha]).catch(() => '');
            const num = (re) => +((stat.match(re) || [])[1] || 0);
            pushes.push({ at: e.at * 1000, repo: name, branch: ref.replace(/^refs\/remotes\//, ''), n, files: num(/(\d+) files? changed/), add: num(/(\d+) insertions?/), del: num(/(\d+) deletions?/), sha: e.sha });
          }
        }
      }));
      pushes.sort((a, b) => a.at - b.at);
      send(res, 200, JSON.stringify({ pushes }));
      return true;
    }
    const name = url.searchParams.get('repo') || '';
    const dir = await repoDir(name);
    if (!dir) { send(res, 404, JSON.stringify({ error: 'No such repo' })); return true; }

    // Writes must come from our own page: a custom header forces a CORS preflight that we never approve.
    if (req.method !== 'GET' && req.headers['x-changes'] !== '1') { send(res, 403, JSON.stringify({ error: 'Forbidden' })); return true; }

    const sub = url.pathname.slice('/api/changes'.length) || '/';
    // Anything that can change the repo or what was learned lets go of its kept answer, before and after.
    if (req.method !== 'GET' && sub !== '/needs' && sub !== '/name') { kept.drop(name); res.on('finish', () => kept.drop(name)); }
    const ok = (obj) => send(res, 200, JSON.stringify(obj));
    const fail = (e, code = 500) => send(res, code, JSON.stringify({ error: String(e && e.message || e) }));

    try {
      if ((sub === '/' || sub === '/count') && req.method === 'GET') {
        const a = await changesAnswer(name, dir);
        if (sub === '/count') return ok({ ready: a.meta.ready, files: a.meta.files }), true;
        if (a.meta.etag) {
          res.setHeader('etag', a.meta.etag);
          if (req.headers['if-none-match'] === a.meta.etag) { res.writeHead(304, { 'cache-control': 'no-store' }); res.end(); return true; }
        }
        return send(res, 200, a.body), true;
      }
      if (sub === '/needs' && req.method === 'POST') {
        // Safe to push, worked out again for the commits as they are now: after you move files or
        // chunks between cards, or come back to a plan you left, the sorter's own answer is out of date.
        const body = await readJson(req);
        const groups = Array.isArray(body.groups) ? body.groups : [];
        const input = await readChanges(git, dir, makeAreaFn(dir));
        try {
          const out = groups.map((g) => ({ id: g.id, title: g.title || '', safe: true }));
          applyNeeds(out, await cardNeeds(git, dir, input, groups), (g) => g.title);
          return ok({ groups: out.map((o) => ({ id: o.id, safe: o.safe, needs: o.needs || [] })) }), true;
        } catch {}
        const units = [], groupOf = [];
        const owner = (p, hunk) => groups.findIndex((g) => (g.files || []).includes(p) && (!g.hunks?.[p] || hunk == null || g.hunks[p].includes(hunk)));
        for (const f of input) {
          const split = groups.some((g) => g.hunks?.[f.path]) && f.hunks?.length;
          if (!split) { const k = owner(f.path); if (k >= 0) { units.push(f); groupOf.push(k); } continue; }
          for (const h of f.hunks) { const k = owner(f.path, h.id); if (k < 0) continue; units.push({ ...f, unitOf: f.path, hunk: h.id, diff: h.head + '\n' + (h.all || h.lines).join('\n'), add: h.add, del: h.del, hunks: undefined }); groupOf.push(k); }
        }
        const out = groups.map((g) => ({ id: g.id, safe: true, needs: [] }));
        for (const [key, whys] of pushNeeds(units, groupOf)) {
          const [a, b] = key.split('>').map(Number);
          out[a].safe = false;
          out[a].needs.push({ id: groups[b].id, title: groups[b].title || '', why: [...whys].slice(0, 3) });
        }
        return ok({ groups: out }), true;
      }
      if (sub === '/name' && req.method === 'POST') {
        // Write fresh messages for commits you reshaped (moved a file in or out): the groups stay
        // exactly as you left them, only their names are worked out again from what's in them now.
        const body = await readJson(req);
        const want = (Array.isArray(body.groups) ? body.groups : []).filter((g) => Array.isArray(g.files) && g.files.length);
        if (!want.length) return ok({ groups: [] }), true;
        const priorStyle = await userStyle();
        const allLearned = loadLearned(store);
        const input = await readChanges(git, dir, makeAreaFn(dir));
        const hist = await historyFor(git, dir, path.join(path.dirname(store), 'group-index'), priorStyle);
        const learned = allLearned[hist.repoId] || allLearned[name] || {};
        const fixed = want.map((g) => g.files.flatMap((p) => (Array.isArray(g.hunks?.[p]) ? g.hunks[p].map((h) => p + '#' + h) : [p])));
        const named = suggestGroups(input, {
          fixed, verbs: hist.verbs, tense: hist.tense, history: hist.commits,
          voice: voiceOf(name, hist),
          emojiForType: { ...hist.emojiForType, ...(learned.emojiByType || {}) },
        });
        const out = [];
        for (const o of named) {
          const g = want[o.fixedAt];
          if (!g) continue;
          const { title, why, type, scope, emoji, emojiSuggestions, conventional, gitmoji, body: msgBody } = o;
          out.push({ id: g.id, title, why, type, scope, emoji, emojiSuggestions, conventional, gitmoji, body: msgBody });
        }
        return ok({ groups: out }), true;
      }
      if (sub === '/outgoing' && req.method === 'GET') {
        // Just what the push panel needs, so it can follow you to every view of a repo.
        const branch = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
        return ok({ repo: name, branch, canUndo: lastCommitByTool.has(name), outgoing: await outgoingCommits(git, dir, lastCommitByTool.get(name)?.sha) }), true;
      }
      if (sub === '/discard' && req.method === 'POST') {
        const body = await readJson(req);
        const current = parseStatus(await git(dir, ['status', '--porcelain=v1', '-z', '-uall']));
        const byPath = new Map(current.map((f) => [f.path, f]));
        const files = (body.files || []).filter((p) => byPath.has(p));
        const partial = body.partial || {};
        if (!files.length && !Object.keys(partial).length) return fail('Those files have no changes any more.', 409), true;
        const d = await discardChanges(dir, byPath, files, partial);
        lastDiscard.set(name, d);
        onCommitted && onCommitted(name);
        return ok({ discarded: d.entries.length, id: d.id }), true;
      }
      if (sub === '/discard-undo' && req.method === 'POST') {
        const d = lastDiscard.get(name);
        if (!d || !fs.existsSync(d.trash)) return fail('Nothing to bring back.', 409), true;
        restoreDiscard(dir, d);
        lastDiscard.delete(name);
        onCommitted && onCommitted(name);
        return ok({ restored: d.entries.length }), true;
      }
      if (sub === '/learn-style' && req.method === 'POST') {
        const body = await readJson(req);
        const type = String(body.type || ''), emoji = String(body.emoji || '');
        const types = ['feat', 'fix', 'style', 'perf', 'refactor', 'docs', 'chore', 'build', 'test', 'ci'];
        if (!types.includes(type) || emoji.length > 12 || !/\p{Extended_Pictographic}/u.test(emoji)) return fail('Choose a valid commit type and emoji', 400), true;
        const root = (await git(dir, ['rev-parse', '--show-toplevel']).catch(() => dir)).trim() || dir;
        const repoId = repoIdForPath(root), all = loadLearned(store);
        const learned = (all[repoId] ||= {});
        learned.emojiByType ||= {};
        learned.emojiByType[type] = emoji;
        saveLearned(store, all);
        return ok({ saved: true }), true;
      }
      if (sub === '/learn' && req.method === 'POST') {
        // Single-file moves and explicit merge/dismiss decisions both teach path pairs.
        const body = await readJson(req);
        const all = loadLearned(store);
        const root = (await git(dir, ['rev-parse', '--show-toplevel']).catch(() => dir)).trim() || dir;
        const repoId = repoIdForPath(root), old = all[name] || {};
        const r = (all[repoId] ||= { together: [...(old.together || [])], apart: [...(old.apart || [])] });
        const k = (a, b) => (a < b ? a + '\0' + b : b + '\0' + a);
        const tog = new Set(r.together), ap = new Set(r.apart);
        for (const [a, b] of body.togetherPairs || []) { const key = k(a, b); tog.add(key); ap.delete(key); }
        for (const [a, b] of body.apartPairs || []) { const key = k(a, b); ap.add(key); tog.delete(key); }
        for (const o of body.from || []) { const key = k(body.file, o); ap.add(key); tog.delete(key); }
        for (const o of body.to || []) { const key = k(body.file, o); tog.add(key); ap.delete(key); }
        r.together = [...tog].slice(-2000); r.apart = [...ap].slice(-2000);
        saveLearned(store, all);
        return ok({ saved: true }), true;
      }
      if (sub === '/commit' && req.method === 'POST') {
        const body = await readJson(req);
        const message = String(body.message || '').trim();
        if (!message) return fail('Write a commit message first', 400), true;
        const current = parseStatus(await git(dir, ['status', '--porcelain=v1', '-z', '-uall']));
        const byPath = new Map(current.map((f) => [f.path, f]));
        const partial = body.partial || {}; // { path: [hunk ids] }
        const picked = [...new Set([...(body.files || []), ...Object.keys(partial)])].filter((p) => byPath.has(p));
        if (!picked.length) return fail('Those files have no changes any more. Refresh and try again.', 409), true;
        const sha = await commitWithTempIndex(dir, picked, byPath, partial, message);
        const paths = picked.flatMap((p) => [p, ...(byPath.get(p).from ? [byPath.get(p).from] : [])]);
        lastCommitByTool.set(name, { sha, paths });
        styleCache.at = 0;
        onCommitted && onCommitted(name);
        return ok({ sha, files: picked.length }), true;
      }
      // Rename the newest commit, as long as it hasn't been pushed: only the first line changes,
      // the description, the files and the author stay as they were.
      if (sub === '/head' && req.method === 'GET') {
        const head = (await git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim();
        if (!head) return ok({ sha: '' }), true;
        const subject = (await git(dir, ['log', '-1', '--format=%s', head])).trim();
        const pushed = !!(await git(dir, ['branch', '-r', '--contains', head]).catch(() => '')).trim();
        const upSha = pushed ? (await git(dir, ['rev-parse', '@{u}']).catch(() => '')).trim() : '';
        return ok({ sha: head, subject, pushed, renamable: !pushed || upSha === head }), true;
      }
      if (sub === '/rename' && req.method === 'POST') {
        const body = await readJson(req);
        const subject = String(body.message || '').split('\n')[0].trim();
        if (!subject) return fail('Write a commit message first', 400), true;
        const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        if (body.sha && body.sha !== head) return fail('That isn’t the newest commit any more. Refresh and try again.', 409), true;
        const onRemote = (await git(dir, ['branch', '-r', '--contains', head]).catch(() => '')).trim();
        // Already pushed: only the newest commit on the branch it was pushed to, and only when asked.
        // The remote is then updated with --force-with-lease, which refuses if anyone pushed since.
        let up = null;
        if (onRemote) {
          const upstream = (await git(dir, ['rev-parse', '--abbrev-ref', '@{u}']).catch(() => '')).trim();
          const upSha = upstream ? (await git(dir, ['rev-parse', '@{u}']).catch(() => '')).trim() : '';
          if (!upstream || upSha !== head) return fail('Only the newest pushed commit can be renamed.', 409), true;
          if (!body.pushed) return fail('That commit is already pushed. Renaming it rewrites it on the remote.', 409), true;
          const remote = upstream.slice(0, upstream.indexOf('/')), rbranch = upstream.slice(upstream.indexOf('/') + 1);
          up = { remote, rbranch };
        }
        const old = await git(dir, ['log', '-1', '--format=%B', head]);
        const rest = old.replace(/^[^\n]*\n?/, '').replace(/\s+$/, '');
        await git(dir, ['commit', '--amend', '--only', '--allow-empty', '--no-verify', '-m', rest ? `${subject}\n${rest}` : subject]);
        const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        if (up) {
          try {
            await git(dir, ['push', `--force-with-lease=refs/heads/${up.rbranch}:${head}`, up.remote, `HEAD:refs/heads/${up.rbranch}`]);
          } catch (e) {
            await git(dir, ['reset', '--soft', head]).catch(() => {}); // put the old commit back so nothing is out of step
            return fail('Couldn’t update the remote, so the name is unchanged: ' + String(e.stderr || e.message || '').trim().split('\n').slice(-2).join(' '), 409), true;
          }
        }
        const last = lastCommitByTool.get(name);
        if (last && last.sha === head) last.sha = sha; // Undo still works on the renamed commit
        onCommitted && onCommitted(name);
        return ok({ sha }), true;
      }
      if (sub === '/fixup' && req.method === 'POST') {
        // Put a file you haven't committed (or just the chunk of it that's needed) into a commit you
        // made earlier and haven't pushed: git commits it as a fixup and replays the later commits
        // on top. If a later commit changes the same lines and the replay would clash, nothing changes.
        const body = await readJson(req);
        const sha = String(body.sha || ''), p = String(body.path || '');
        if (!/^[0-9a-f]{7,40}$/.test(sha) || !p || p.startsWith('-')) return fail('Pick a commit and a file.', 400), true;
        const gitDir = (await git(dir, ['rev-parse', '--git-dir'])).trim();
        if (['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some((x) => fs.existsSync(path.resolve(dir, gitDir, x)))) return fail('Git is in the middle of something else. Finish that first.', 409), true;
        const full = (await git(dir, ['rev-parse', '--verify', sha + '^{commit}'])).trim();
        const orig = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        if (!(await git(dir, ['merge-base', '--is-ancestor', full, 'HEAD']).then(() => true, () => false))) return fail('That commit isn’t on this branch.', 409), true;
        if ((await git(dir, ['branch', '-r', '--contains', full]).catch(() => '')).trim()) return fail('That commit is already pushed, so it can’t change. Commit the file on its own instead.', 409), true;
        if ((await git(dir, ['diff', '--cached', '--name-only']).catch(() => '')).trim()) return fail('Some changes are staged outside Staged. Unstage them first.', 409), true;
        // What's asked, as a patch on top of HEAD (just one chunk, or the whole file as it is now).
        let patch = null;
        if (body.hunk) {
          const h = diffHunks(await git(dir, ['diff', '-U3', '--no-color', '--no-ext-diff', 'HEAD', '--', p])).find((x) => x.id === body.hunk);
          if (!h) return fail('That part of the file changed since. Look again.', 409), true;
          patch = `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n${h.head}\n${h.all.join('\n')}\n`;
        }
        const subject = (await git(dir, ['log', '-1', '--format=%s', full])).trim();
        const clash = () => fail(`A later commit changes the same lines, so it can’t go into “${subject}”. Commit it on its own instead.`, 409);
        // First try without touching a single file on disk: the new commits are built in a scratch
        // index and git's in-memory merge, then the branch just points at them. Nothing in the folder
        // changes, so watchers (dev servers, Staged's own reload) never see a thing.
        const quiet = await fixupInMemory(dir, { full, orig, p, patch }).catch((e) => ({ error: e }));
        if (quiet.clash) return clash(), true;
        if (!quiet.head) {
          // Older git without in-memory merges: commit a fixup and let rebase replay the rest.
          if (patch) {
            const tmp = path.join(os.tmpdir(), `staged-fixup-${process.pid}-${Date.now()}.patch`);
            fs.writeFileSync(tmp, patch);
            try { await git(dir, ['apply', '--cached', '--recount', tmp]); } finally { fs.rmSync(tmp, { force: true }); }
          } else await git(dir, ['add', '-A', '--', p]);
          try {
            await git(dir, ['commit', '--no-verify', '-q', '--fixup=' + full]);
          } catch (e) { await git(dir, ['reset', '-q', '--', p]).catch(() => {}); throw e; }
          const parent = (await git(dir, ['rev-parse', '--verify', '-q', full + '^']).catch(() => '')).trim();
          try {
            await git(dir, ['-c', 'sequence.editor=:', '-c', 'core.editor=:', 'rebase', '-q', '-i', '--autosquash', '--autostash', '--no-verify', ...(parent ? [parent] : ['--root'])]);
          } catch (e) {
            await git(dir, ['rebase', '--abort']).catch(() => {});
            await git(dir, ['reset', '-q', '--mixed', orig]).catch(() => {});
            return clash(), true;
          }
        }
        const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        lastFixup.set(name, { orig, head });
        const last = lastCommitByTool.get(name); if (last && last.sha === orig) lastCommitByTool.set(name, { ...last, sha: head });
        pushRisksCache.clear();
        onCommitted && onCommitted(name);
        return ok({ subject, head }), true;
      }
      if (sub === '/fixup-undo' && req.method === 'POST') {
        const f = lastFixup.get(name);
        const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        if (!f || f.head !== head) return fail('Commits changed since, so it’s left alone.', 409), true;
        await git(dir, ['reset', '-q', '--mixed', f.orig]); // the commits as they were, the file uncommitted again
        lastFixup.delete(name);
        pushRisksCache.clear();
        onCommitted && onCommitted(name);
        return ok({}), true;
      }
      if (sub === '/undo' && req.method === 'POST') {
        const last = lastCommitByTool.get(name);
        const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
        if (!last || last.sha !== head) return fail('The last commit wasn’t made here, so it’s left alone.', 409), true;
        await git(dir, ['reset', '--soft', 'HEAD~1']);
        await git(dir, ['reset', '-q', '--', ...last.paths]).catch(() => {}); // back to unstaged, as before
        lastCommitByTool.delete(name);
        styleCache.at = 0;
        onCommitted && onCommitted(name);
        return ok({ undone: last.sha }), true;
      }
      return fail('Not found', 404), true;
    } catch (e) {
      return fail(e), true;
    }
  };
}
