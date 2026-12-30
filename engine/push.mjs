// Safe to push: what a commit needs from the others, the push check and what is going out. Moved verbatim from commit.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { groupNeeds, readSafetyContext, pushSafety } from '../safety.mjs';
import { CODE_FILE } from './shared.mjs';
import { NAME_TOKEN, definitionsIn, specificName } from './links.mjs';
import { titleOf } from './name.mjs';
function changedLines(f) {
  const lines = f.status === 'A' && f.content ? f.content.slice(0, 60000).split('\n').map((l) => '+' + l) : (f.diff || '').split('\n');
  const plus = [], minus = [], kept = [];
  let inComment = false;
  for (const l of lines) {
    if (/^(@@|\+\+\+|---|diff |index )/.test(l)) continue;
    let body = l.slice(1);
    if (inComment) { const end = body.indexOf('*/'); if (end < 0) body = ''; else { body = body.slice(end + 2); inComment = false; } }
    body = body.replace(/\/\*.*?\*\//g, ' ');
    if (body.includes('/*')) { body = body.slice(0, body.indexOf('/*')); inComment = true; }
    body = body.replace(/(^|[\s;{}(),])(\/\/|#(?![{!\w])).*$/, '$1');
    if (/^\s*\*/.test(body)) body = '';
    (l[0] === '+' ? plus : l[0] === '-' ? minus : kept).push(body);
  }
  return { plus, minus, kept };
}
// The relative files a line pulls in: import/require/export-from, <script src>, @import, {% include %}.
function pushImportsIn(line) {
  const out = [];
  for (const m of line.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*|@import\s+(?:url\()?|\bsrc=)["'`](\.{1,2}\/[^"'`?#]+|\/[^"'`?#]+\.(?:m?js|css))["'`]/g)) out.push(m[1]);
  for (const m of line.matchAll(/\{%-?\s*include\s+([\w./-]+\.\w+)/g)) out.push('_includes/' + m[1]);
  return out;
}
function pushResolve(from, spec, has) {
  const base = spec.startsWith('_includes/') ? spec : spec.startsWith('/') ? spec.slice(1) : path.posix.join(path.posix.dirname(from), spec);
  for (const c of [base, base + '.js', base + '.mjs', base + '.ts', base + '.tsx', base + '.jsx', base + '/index.js', base + '/index.ts']) if (has(c)) return c;
  return null;
}
function pushNeeds(files, groupOf) {
  const n = files.length, info = files.map((f) => (CODE_FILE.test(f.path) || /\.s?css$/i.test(f.path) ? changedLines(f) : { plus: [], minus: [], kept: [] }));
  const tok = (ls) => { const s = new Set(); for (const l of ls) for (const m of l.matchAll(NAME_TOKEN)) s.add(m[0]); return s; };
  const plusT = info.map((x) => tok(x.plus)), minusT = info.map((x) => tok(x.minus)), keptT = info.map((x) => tok(x.kept));
  const code = (i) => CODE_FILE.test(files[i].path) && !/\.(html?|liquid)$/i.test(files[i].path);
  const defsOf = (ls) => new Set(ls.flatMap((l) => definitionsIn(l, false)).filter((x) => !x.startsWith('--') && x[0] !== '~'));
  const added = info.map((x, i) => (code(i) ? defsOf(x.plus) : new Set())), dropped = info.map((x, i) => (code(i) ? defsOf(x.minus) : new Set()));
  const seenElse = (x, skip) => keptT.some((k, i) => i !== skip && k.has(x));
  const needs = new Map(); // "a>b" -> reasons: group a can't go out without group b
  const need = (a, b, why) => { if (a === b || a == null || b == null) return; const k = a + '>' + b; if (!needs.has(k)) needs.set(k, new Set()); needs.get(k).add(why); };
  // 1. Uses a name only the other commit brings in.
  const definers = new Map();
  const codeName = (x) => /[a-z0-9][A-Z]|[A-Za-z0-9][-_][A-Za-z0-9]/.test(x);
  for (let i = 0; i < n; i++) for (const x of added[i]) if (specificName(x) && codeName(x) && !minusT.some((m) => m.has(x)) && !seenElse(x, -1)) (definers.get(x) || definers.set(x, new Set()).get(x)).add(groupOf[i]);
  for (const [x, gs] of definers) for (let u = 0; u < n; u++) {
    if (!CODE_FILE.test(files[u].path) || !plusT[u].has(x) || gs.has(groupOf[u])) continue;
    for (const g of gs) need(groupOf[u], g, `uses ${x}`);
  }
  // 2. Imports a file only the other commit adds; 3. deletes a file the other commit stops importing.
  const byPath = new Map();
  for (let i = 0; i < n; i++) (byPath.get(files[i].path) || byPath.set(files[i].path, []).get(files[i].path)).push(i);
  const has = (p) => byPath.has(p);
  for (let i = 0; i < n; i++) {
    for (const l of info[i].plus) for (const spec of pushImportsIn(l)) {
      const p = pushResolve(files[i].path, spec, has), j = p && byPath.get(p)[0];
      if (j != null && files[j].status === 'A') need(groupOf[i], groupOf[j], `imports ${path.posix.basename(p)}`);
    }
    for (const l of info[i].minus) for (const spec of pushImportsIn(l)) {
      const p = pushResolve(files[i].path, spec, has), j = p && byPath.get(p)[0];
      if (j != null && files[j].status === 'D') need(groupOf[j], groupOf[i], `deletes ${path.posix.basename(p)}`);
    }
  }
  // 4. Takes out a name the other commit is the one to stop using.
  for (let d = 0; d < n; d++) for (const x of dropped[d]) {
    if (!specificName(x) || !codeName(x) || added.some((a) => a.has(x)) || plusT.some((p) => p.has(x))) continue;
    for (let u = 0; u < n; u++) if (u !== d && groupOf[u] !== groupOf[d] && minusT[u].has(x)) need(groupOf[d], groupOf[u], `removes ${x}`);
  }
  return needs;
}

// ---------- routes ----------
// Safe to push for the suggested commits, read the way each file's language and framework would
// (safety.mjs). The word-matching pushNeeds stays as the fallback if reading the files fails.
async function cardNeeds(git, dir, files, groups) {
  const ctx = await readSafetyContext(git, dir, files, (p) => { try { return fs.readFileSync(path.join(dir, p), 'utf8'); } catch { return null; } });
  return groupNeeds(ctx, groups);
}
function applyNeeds(out, needs, titleOf = (g) => g.gitmoji || g.title || '') {
  for (const o of out) { o.needs = undefined; o.safe = true; }
  for (const [key, whys] of needs) {
    const [a, b] = key.split('>').map(Number);
    if (!out[a] || !out[b]) continue;
    (out[a].needs || (out[a].needs = [])).push({ id: out[b].id, title: titleOf(out[b]), why: [...whys].slice(0, 3) });
    out[a].safe = false;
  }
}

// Commits that are here but not on the remote yet, newest first: what the next push sends.
// The cart's check, read from git itself: would the code you're about to push still work without
// what isn't committed yet? A pushed commit that imports a file you haven't committed, calls a
// function only your uncommitted work defines, or deletes something code at HEAD still uses.
const pushCheckCache = new Map();
const pushShowCache = new Map(); // sha -> the commit's own lines (a commit never changes)
async function pushCheck(git, dir, commits) {
  if (!commits.length) return new Map();
  const [headOut, status] = await Promise.all([git(dir, ['rev-parse', 'HEAD']).catch(() => ''), git(dir, ['status', '--porcelain=v1', '-uall']).catch(() => '')]);
  const head = headOut.trim();
  const key = dir + '\0' + head + '\0' + status;
  if (pushCheckCache.has(key)) return pushCheckCache.get(key);
  const [treeOut, diffOut, ...shows] = await Promise.all([
    git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']).catch(() => ''),
    git(dir, ['diff', 'HEAD', '-U0', '--no-color', '--no-ext-diff']).catch(() => ''),
    ...commits.map((c) => (pushShowCache.has(c.sha) ? null : git(dir, ['show', '--format=', '-U0', '--no-color', '--no-ext-diff', c.sha]).catch(() => ''))),
  ]);
  const tree = new Set(treeOut.split('\n').filter(Boolean));
  const untracked = status.split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  const working = new Set([...tree, ...untracked]);
  // What only the uncommitted work defines.
  const parse = (txt) => {
    const out = new Map(); let cur = null;
    for (const l of txt.split('\n')) {
      const m = l.match(/^\+\+\+ b\/(.*)$/); if (m) { cur = m[1]; if (!out.has(cur)) out.set(cur, { plus: [], minus: [] }); continue; }
      if (l.startsWith('---') || !cur) continue;
      if (l[0] === '+') out.get(cur).plus.push(l.slice(1)); else if (l[0] === '-') out.get(cur).minus.push(l.slice(1));
    }
    return out;
  };
  const strip = (l) => l.replace(/\/\*.*?\*\//g, ' ').replace(/(^|[\s;{}(),])(\/\/|#(?![{!\w])).*$/, '$1');
  // CSS custom properties are left out: they're set in stylesheets this check doesn't read, and a
  // missing one falls back quietly instead of breaking anything.
  const codeName = (x) => !x.startsWith('--') && x[0] !== '~' && specificName(x) && /[a-z0-9][A-Z]|[A-Za-z0-9][-_][A-Za-z0-9]/.test(x);
  const isCode = (p) => CODE_FILE.test(p) && !/\.(html?|liquid)$/i.test(p);
  const pending = parse(diffOut);
  for (const p of untracked) if (isCode(p)) { try { pending.set(p, { plus: fs.readFileSync(path.join(dir, p), 'utf8').slice(0, 60000).split('\n'), minus: [] }); } catch {} }
  const pendingDefs = new Map();
  for (const [p, d] of pending) if (isCode(p)) for (const l of d.plus) for (const x of definitionsIn(strip(l), false)) if (codeName(x)) pendingDefs.set(x, p);
  const pendingDropsUse = new Set();
  for (const [, d] of pending) for (const l of d.minus) for (const m of strip(l).matchAll(NAME_TOKEN)) pendingDropsUse.add(m[0]);
  // Each outgoing commit's own lines.
  const per = commits.map((c, i) => {
    if (!pushShowCache.has(c.sha)) { if (pushShowCache.size > 400) pushShowCache.clear(); pushShowCache.set(c.sha, parse(shows[i] || '')); }
    return { sha: c.sha, files: pushShowCache.get(c.sha) };
  });
  const ask = new Set();
  for (const { files } of per) for (const [p, d] of files) {
    if (!CODE_FILE.test(p)) continue;
    for (const l of d.plus) for (const m of strip(l).matchAll(NAME_TOKEN)) if (pendingDefs.has(m[0]) && codeName(m[0])) ask.add(m[0]);
    if (isCode(p)) for (const l of d.minus) for (const x of definitionsIn(strip(l), false)) if (codeName(x)) ask.add(x);
  }
  // Where each of those names stands at HEAD: defined somewhere, or only used.
  const atHead = new Map();
  if (ask.size) {
    const args = ['grep', '-n', '-w', '-F', '-I'];
    for (const x of ask) args.push('-e', x);
    const out = await git(dir, [...args, 'HEAD', '--']).catch(() => '');
    for (const line of out.split('\n')) {
      const m = line.match(/^HEAD:(.+?):(\d+):(.*)$/); if (!m || !CODE_FILE.test(m[1])) continue;
      const body = strip(m[3]), defs = new Set(definitionsIn(body, false));
      // One pass over the line's own words, not one regex per name (a big delete asks about hundreds).
      const here = new Set(); for (const w of body.matchAll(/[A-Za-z_$][\w$]*/g)) if (ask.has(w[0])) here.add(w[0]);
      for (const x of here) {
        const s = atHead.get(x) || atHead.set(x, { defined: false, usedIn: new Set() }).get(x);
        if (defs.has(x)) s.defined = true; else s.usedIn.add(m[1]);
      }
    }
  }
  const result = new Map();
  for (const { sha, files } of per) {
    const issues = [], seen = new Set();
    const add = (o) => { const k = o.kind + o.name; if (!seen.has(k)) { seen.add(k); issues.push(o); } };
    for (const [p, d] of files) {
      if (!CODE_FILE.test(p) && !/\.s?css$/i.test(p)) continue;
      // comment lines can quote an import as an example; only real code counts
      for (const l of d.plus) for (const spec of /^\s*(\/\/|\/\*|\*|#)/.test(l) ? [] : pushImportsIn(l)) {
        const at = pushResolve(p, spec, (x) => working.has(x)) || pushResolve(p, spec, (x) => tree.has(x));
        if (!at) { if (!/^_includes\//.test(spec)) add({ kind: 'missing', soft: true, name: spec, file: p, why: `imports ${spec}, which isn’t in the repo` }); continue; }
        if (!tree.has(at)) add({ kind: 'file', name: at, file: p, why: `imports ${at}, which isn’t committed yet` });
      }
      if (!CODE_FILE.test(p)) continue;
      for (const l of d.plus) for (const m of strip(l).matchAll(NAME_TOKEN)) {
        const x = m[0], s = atHead.get(x);
        if (pendingDefs.has(x) && codeName(x) && s && !s.defined && s.usedIn.size) add({ kind: 'name', name: x, file: pendingDefs.get(x), why: `uses ${x}, which only your uncommitted ${pendingDefs.get(x)} adds` });
      }
      if (isCode(p)) for (const l of d.minus) for (const x of definitionsIn(strip(l), false)) {
        const s = atHead.get(x);
        if (!codeName(x) || !s || s.defined || !s.usedIn.size) continue;
        const where = [...s.usedIn][0];
        // Only a fix waiting in your uncommitted work makes this about pushing; otherwise it's a heads-up.
        add(pendingDropsUse.has(x) ? { kind: 'removed', name: x, file: where, why: `removes ${x}; the change that stops ${where} using it isn’t committed yet` } : { kind: 'removed', soft: true, name: x, file: where, why: `removes ${x}, but ${where} still uses it` });
      }
    }
    const viaFile = new Set(issues.filter((o) => o.kind === 'file').map((o) => o.name));
    const kept = issues.filter((o) => !(o.kind === 'name' && viaFile.has(o.file)));
    if (kept.length) result.set(sha, kept.slice(0, 4));
  }
  pushCheckCache.clear(); pushCheckCache.set(key, result);
  return result;
}
const pushRisksCache = new Map();
const lastFixup = new Map(); // repo -> { orig, head } so Undo can put the commits back
async function pushRisks(git, dir, commits, base) {
  if (!commits.length) return new Map();
  const status = await git(dir, ['status', '--porcelain=v1', '-uall']).catch(() => '');
  // a file you keep editing stays "M" in status, so its last change time goes in the key too
  const times = status.split('\n').filter(Boolean).map((l) => { try { return fs.statSync(path.join(dir, l.slice(3).replace(/^"|"$/g, ''))).mtimeMs; } catch { return 0; } });
  const key = dir + '\0' + commits[0].sha + '\0' + base + '\0' + status + times.join(',');
  if (pushRisksCache.has(key)) return pushRisksCache.get(key);
  const r = await pushSafety(git, dir, commits, (p) => { try { return fs.readFileSync(path.join(dir, p), 'utf8'); } catch { return null; } }, { base });
  if (pushRisksCache.size > 20) pushRisksCache.clear();
  pushRisksCache.set(key, r);
  return r;
}
async function outgoingCommits(git, dir, undoSha) {
  const remotes = (await git(dir, ['remote']).catch(() => '')).trim();
  if (!remotes) return { remote: false, commits: [] };
  const upstream = (await git(dir, ['rev-parse', '--abbrev-ref', '@{u}']).catch(() => '')).trim();
  const range = upstream ? ['@{u}..HEAD'] : ['HEAD', '--not', '--remotes'];
  const raw = await git(dir, ['log', ...range, '-n', '40', '--format=%x1e%H%x1f%s%x1f%ct', '--shortstat']).catch(() => '');
  const commits = raw.split('\x1e').filter((x) => x.trim()).map((block) => {
    const [head, ...rest] = block.split('\n');
    const [sha, subject, at] = head.split('\x1f');
    const stat = rest.join(' ');
    const num = (re) => +((stat.match(re) || [])[1] || 0);
    return { sha, subject, at: +at * 1000, files: num(/(\d+) files? changed/), add: num(/(\d+) insertions?/), del: num(/(\d+) deletions?/), undo: sha === undoSha };
  });
  // where the remote was before this push, so a receipt can link to the whole range of changes
  const base = upstream ? (await git(dir, ['rev-parse', '@{u}']).catch(() => '')).trim() : '';
  // Safe to push: each commit is checked against what the push leaves behind.
  const risks = await pushRisks(git, dir, commits, base).catch(() => pushCheck(git, dir, commits)).catch(() => new Map());
  // Not safe only when the push leaves out something you have here; anything else is a heads-up.
  for (const c of commits) { const r = risks.get(c.sha); c.safe = !r || r.every((x) => x.soft); if (r) c.risks = [...r].sort((a, b) => !!a.soft - !!b.soft); }
  return { remote: true, upstream, base, commits, safe: commits.every((c) => c.safe) };
}

export { pushResolve, pushNeeds, applyNeeds, cardNeeds, outgoingCommits, lastFixup, pushRisksCache };
