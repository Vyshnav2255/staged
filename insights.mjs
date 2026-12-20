// Read-mostly insights: git tree, repo state (ahead/behind, branches, stashes), Today,
// releases (tags), push, changelog export.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

const IMG = /\.(png|jpe?g|gif|webp|avif|svg|heic|bmp|tiff?)$/i;
const MODERN_IMG = /\.(webp|avif|svg)$/i;
const VID = /\.(mp4|m4v|mov|webm)$/i;
const BOT_BRANCH = /(^|\/)(dependabot|renovate|imgbot|snyk|greenkeeper)(\/|$)/i;

function githubRepo(remote) {
  const m = remote.match(/github[\w.-]*[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  return m ? m[1] : '';
}
// gh lives in Homebrew's folder, which apps started by launchd don't always have on PATH.
function ghRelease(cwd, tag, notes) {
  const tries = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh'];
  return new Promise((resolve) => {
    const next = () => {
      const bin = tries.shift();
      if (!bin) return resolve('');
      execFile(bin, ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes', notes || tag], { cwd, timeout: 30000 }, (err, out) => {
        if (err && err.code === 'ENOENT') return next();
        resolve(err ? '' : String(out).trim().split('\n').pop());
      });
    };
    next();
  });
}

// Whether a tag already has a GitHub Release: gh when it's signed in, else GitHub's public API
// (which answers for public repos). Unknown counts as yes, so nothing is offered by mistake.
const releaseSeen = new Map();
async function hasRelease(cwd, gh, tag) {
  const k = gh + '@' + tag;
  if (releaseSeen.get(k)) return true;
  const viaGh = await new Promise((resolve) => {
    const tries = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh'];
    const next = () => {
      const bin = tries.shift();
      if (!bin) return resolve(null);
      execFile(bin, ['release', 'view', tag, '--json', 'tagName'], { cwd, timeout: 15000 }, (err, out, er) => {
        if (err && err.code === 'ENOENT') return next();
        if (!err) return resolve(true);
        resolve(/not found|could not find/i.test(String(er)) ? false : null);
      });
    };
    next();
  });
  let seen = viaGh;
  if (seen == null) {
    try {
      const r = await fetch(`https://api.github.com/repos/${gh}/releases/tags/${encodeURIComponent(tag)}`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
      // a 404 only means "no release" when the repo itself answers (private repos 404 everything)
      seen = r.status !== 404 ? true : !(await fetch(`https://api.github.com/repos/${gh}`, { signal: AbortSignal.timeout(8000) }).then((x) => x.ok, () => false));
    } catch { seen = true; }
  }
  if (seen) releaseSeen.set(k, true);
  return seen;
}

export function insightRoutes({ git, listRepos, repoDir, onIncoming }) {
  const weightCache = new Map(); // sha -> totals (Health: site weight)

  // ---------- incoming: notice commits on the remote, and pull them in safely ----------
  // Fetch only downloads; it never touches your files. It runs with no prompts (an SSH key
  // that needs a passphrase, or a password, just makes it skip quietly) and a time limit.
  const fetchedAt = new Map(), lastBehind = new Map();
  const FETCH_EVERY = 5 * 60 * 1000;
  function fetchRemote(dir) {
    return new Promise((resolve) => {
      execFile('git', ['fetch', '--quiet', '--no-recurse-submodules', '--prune'], {
        cwd: dir, timeout: 30000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
      }, (err, _o, stderr) => resolve(err ? String(stderr || err.message).trim().split('\n').pop() : ''));
    });
  }
  async function incoming(dir, limit = 50) {
    const raw = await git(dir, ['log', `-${limit}`, '--format=%H%x1f%h%x1f%an%x1f%cI%x1f%s', 'HEAD..@{u}']).catch(() => '');
    return raw.split('\n').filter(Boolean).map((l) => { const [sha, short, author, date, subject] = l.split('\x1f'); return { sha, short, author, date, subject }; });
  }
  async function refresh(name, dir, force = false) {
    if (!force && Date.now() - (fetchedAt.get(dir) || 0) < FETCH_EVERY - 5000) return null;
    const up0 = await upstreamCounts(dir);
    if (!up0.upstream) return null;
    const error = await fetchRemote(dir);
    fetchedAt.set(dir, Date.now());
    const up = await upstreamCounts(dir);
    if (up.behind !== lastBehind.get(dir)) { lastBehind.set(dir, up.behind); onIncoming && onIncoming({ repo: name, behind: up.behind, ahead: up.ahead }); }
    return { ...up, error, fetchedAt: fetchedAt.get(dir) };
  }
  // Look every few minutes, one repo at a time, so a slow remote never holds the others up.
  let sweeping = false;
  async function sweep() {
    if (sweeping) return; sweeping = true;
    try { for (const r of await listRepos()) await refresh(r.name, r.dir).catch(() => {}); } finally { sweeping = false; }
  }
  setTimeout(sweep, 8000).unref?.();
  setInterval(sweep, FETCH_EVERY).unref?.();

  const conflicted = async (dir) => (await git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
  async function busy(dir) {
    const g = path.resolve(dir, (await git(dir, ['rev-parse', '--git-dir'])).trim());
    return ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some((f) => fs.existsSync(path.join(g, f)));
  }
  // Pull: set uncommitted work aside, bring the new commits in (fast-forward, or replay your
  // unpushed commits on top), then put the work back. If anything clashes, undo all of it.
  async function pull(dir) {
    const up = await upstreamCounts(dir);
    if (!up.upstream) throw Object.assign(new Error('This branch isn’t linked to a remote branch yet.'), { code: 'no-upstream' });
    if (await busy(dir)) throw Object.assign(new Error('Git is in the middle of a merge or rebase here. Finish it in a terminal first.'), { code: 'busy' });
    if (!up.behind) return { pulled: 0, commits: [] };
    const commits = await incoming(dir);
    const before = (await git(dir, ['rev-parse', 'HEAD'])).trim();
    // Uncommitted files that the new commits also change: ask to commit them first, rather than risk a clash.
    const statusZ = (await git(dir, ['status', '--porcelain=v1', '-z', '-uall'])).split('\0').filter(Boolean);
    const dirtyFiles = new Set(statusZ.map((l) => l.slice(3)));
    const theirs = (await git(dir, ['diff', '--name-only', 'HEAD...@{u}']).catch(() => '')).split('\n').filter(Boolean);
    const overlap = theirs.filter((f) => dirtyFiles.has(f));
    if (overlap.length) throw Object.assign(new Error('Some files you haven’t committed are also changed in the new commits. Commit them first, then pull.'), { code: 'overlap', files: overlap });
    const dirty = statusZ.length > 0;
    let stashed = false;
    if (dirty) {
      const n0 = (await git(dir, ['stash', 'list']).catch(() => '')).split('\n').filter(Boolean).length;
      await git(dir, ['stash', 'push', '--include-untracked', '-m', 'staged: set aside while pulling']);
      stashed = (await git(dir, ['stash', 'list']).catch(() => '')).split('\n').filter(Boolean).length > n0;
    }
    // Put the set-aside work back. apply, then drop only once it went in cleanly.
    const apply = () => git(dir, ['stash', 'apply', '--index']).catch(() => git(dir, ['stash', 'apply']));
    const putBack = async () => { if (!stashed) return; await apply(); await git(dir, ['stash', 'drop']); };
    // If putting it back clashes: return to exactly where we started, then put it back there.
    const restore = async () => {
      await git(dir, ['reset', '--hard', before]).catch(() => {});
      if (!stashed) return;
      const extra = (await git(dir, ['ls-tree', '-r', '--name-only', 'stash@{0}^3']).catch(() => '')).split('\n').filter(Boolean);
      for (const f of extra) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} }
      await putBack().catch(() => {});
    };
    try {
      if (up.ahead) await git(dir, ['rebase', '--no-autosquash', '@{u}']);
      else await git(dir, ['merge', '--ff-only', '@{u}']);
    } catch (e) {
      const files = await conflicted(dir);
      await git(dir, ['rebase', '--abort']).catch(() => {});
      await restore();
      throw Object.assign(new Error(files.length ? 'Your commits and the new ones change the same lines, so nothing was pulled.' : 'Couldn’t pull: ' + String(e.stderr || e.message).trim().split('\n').pop()), { code: files.length ? 'conflict' : 'failed', files });
    }
    try { await putBack(); }
    catch {
      const files = await conflicted(dir);
      await restore();
      throw Object.assign(new Error('Your uncommitted changes clash with the new commits, so nothing was pulled. Commit them first, then pull.'), { code: 'conflict', files });
    }
    const files = (await git(dir, ['diff', '--name-only', before, 'HEAD']).catch(() => '')).split('\n').filter(Boolean).length;
    lastBehind.set(dir, 0);
    return { pulled: commits.length, commits, files, replayed: up.ahead, kept: stashed };
  }

  async function upstreamCounts(dir) {
    try {
      const out = (await git(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).trim().split(/\s+/);
      return { ahead: +out[0], behind: +out[1], upstream: (await git(dir, ['rev-parse', '--abbrev-ref', '@{u}'])).trim() };
    } catch {
      // A branch made here that isn't on the remote yet: its commits that no remote has are still to push.
      const remotes = (await git(dir, ['remote']).catch(() => '')).trim();
      const ahead = remotes ? +(await git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes']).catch(() => '0')).trim() || 0 : 0;
      return { ahead, behind: 0, upstream: '', unpublished: !!remotes };
    }
  }

  // Tags on the remote, asked without prompts and with a time limit. null when the remote can't be reached.
  function remoteTags(dir) {
    return new Promise((resolve) => {
      execFile('git', ['ls-remote', '--tags', '--refs', 'origin'], {
        cwd: dir, timeout: 15000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
      }, (err, out) => resolve(err ? null : new Set(String(out).split('\n').map((l) => l.split('refs/tags/')[1]).filter(Boolean))));
    });
  }
  const readVersion = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || null; } catch { return null; } };

  async function branches(dir) {
    const head = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
    const raw = await git(dir, ['for-each-ref', '--format=%(refname)%1f%(refname:short)%1f%(committerdate:iso-strict)%1f%(objectname:short)%1f%(subject)', 'refs/heads', 'refs/remotes']).catch(() => '');
    const merged = new Set((await git(dir, ['branch', '-a', '--merged', 'HEAD', '--format=%(refname:short)']).catch(() => '')).split('\n').map((s) => s.trim()).filter(Boolean));
    return raw.split('\n').filter(Boolean).map((l) => {
      const [ref, name, date, sha, subject] = l.split('\x1f');
      return { name, remote: ref.startsWith('refs/remotes/'), date, sha, subject, current: name === head, merged: merged.has(name), bot: BOT_BRANCH.test(name) };
    }).filter((b) => !b.name.endsWith('/HEAD') && b.name !== 'origin');
  }

  async function stashes(dir) {
    const raw = await git(dir, ['stash', 'list', '--format=%gd%x1f%cI%x1f%gs']).catch(() => '');
    return raw.split('\n').filter(Boolean).map((l) => { const [ref, date, msg] = l.split('\x1f'); return { ref, date, msg }; });
  }

  async function oldestChange(dir) {
    const raw = await git(dir, ['status', '--porcelain=v1', '-z', '-uall']).catch(() => '');
    const files = raw.split('\0').filter(Boolean).map((p) => p.slice(3)).filter(Boolean);
    let oldest = null;
    for (const f of files.slice(0, 400)) {
      try { const m = fs.statSync(path.join(dir, f)).mtimeMs; if (oldest === null || m < oldest) oldest = m; } catch {}
    }
    return { dirty: files.length, oldest };
  }

  async function graph(dir, limit, all) {
    const args = ['log', '--topo-order', `-n${limit}`, '--format=%H%x1f%P%x1f%D%x1f%aI%x1f%an%x1f%s'];
    if (all) {
      // every local branch and remote branch except bots, plus tags
      const refs = (await branches(dir)).filter((b) => !b.bot).map((b) => (b.remote ? 'refs/remotes/' : 'refs/heads/') + b.name);
      args.push(...refs, 'HEAD');
    } else args.push('HEAD');
    const raw = await git(dir, args);
    const head = (await git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim();
    const commits = raw.split('\n').filter(Boolean).map((l) => {
      const [sha, parents, refs, date, author, subject] = l.split('\x1f');
      return { sha, parents: parents ? parents.split(' ') : [], refs: refs ? refs.split(', ').filter((r) => !BOT_BRANCH.test(r)) : [], date, author, subject };
    });
    return { head, commits };
  }

  async function commitDetail(dir, sha) {
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('Bad commit id');
    const meta = await git(dir, ['show', '-s', '--format=%H%x1f%an%x1f%aI%x1f%B', sha]);
    const [full, author, date, body] = meta.split('\x1f');
    const ns = await git(dir, ['show', '--numstat', '--format=', '-M', sha]);
    const files = ns.split('\n').filter(Boolean).map((l) => {
      const [a, d, ...p] = l.split('\t');
      return { path: p.join('\t'), add: a === '-' ? 0 : +a, del: d === '-' ? 0 : +d };
    });
    return { sha: full, author, date, message: body.trim(), files };
  }

  // Site weight: total size of CSS / JS / images / fonts in the tree, sampled weekly.
  function categorise(p) {
    if (/\.(s?css|sass|less)$/i.test(p)) return 'css';
    if (/\.(m?js|cjs|ts|tsx|jsx|liquid)$/i.test(p) && !/\.(md|html)$/i.test(p)) return /\.liquid$/i.test(p) && !/\.js\.liquid$/i.test(p) ? 'other' : 'js';
    if (IMG.test(p)) return 'images';
    if (/\.(woff2?|ttf|otf|eot)$/i.test(p)) return 'fonts';
    if (/\.(mp3|ogg|wav|m4a|mp4|webm|mov)$/i.test(p)) return 'media';
    return 'other';
  }
  async function treeWeight(dir, sha) {
    if (weightCache.has(sha)) return weightCache.get(sha);
    const raw = await git(dir, ['ls-tree', '-r', '-l', sha]);
    const t = { css: 0, js: 0, images: 0, fonts: 0, media: 0, other: 0 };
    for (const l of raw.split('\n')) {
      const m = l.match(/^\d+ blob [0-9a-f]+\s+(\d+)\t(.+)$/);
      if (!m) continue;
      if (/^(node_modules|vendor|_site|dist|\.git)\//.test(m[2])) continue;
      t[categorise(m[2])] += +m[1];
    }
    weightCache.set(sha, t);
    return t;
  }
  async function weight(dir, weeks) {
    const raw = await git(dir, ['log', '--first-parent', '--format=%H%x1f%cI%x1f%s', `--since=${weeks} weeks ago`, 'HEAD']);
    const rows = raw.split('\n').filter(Boolean).map((l) => { const [sha, date, subject] = l.split('\x1f'); return { sha, date, subject }; });
    // last commit of each week, newest first
    const seen = new Set();
    const picks = [];
    for (const r of rows) {
      const d = new Date(r.date); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const k = d.getTime();
      if (seen.has(k)) continue;
      seen.add(k);
      picks.push({ ...r, week: k });
    }
    if (!picks.length) {
      const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim();
      picks.push({ sha, date: new Date().toISOString(), subject: '', week: Date.now() });
    }
    const out = [];
    for (const p of picks.slice(0, weeks)) out.push({ ...p, ...(await treeWeight(dir, p.sha)) });
    // Biggest single jumps between consecutive samples
    return out.reverse();
  }

  async function imageReport(dir) {
    const raw = await git(dir, ['log', '--since=26 weeks ago', '--diff-filter=AM', '--name-only', '--format=%x1e%H%x1f%cI%x1f%s']).catch(() => '');
    const seen = new Map();
    for (const chunk of raw.split('\x1e')) {
      const [head, ...files] = chunk.split('\n');
      if (!head) continue;
      const [sha, date, subject] = head.split('\x1f');
      for (const f of files) if (f && (IMG.test(f) || VID.test(f)) && !seen.has(f)) seen.set(f, { path: f, sha, date, subject, committed: true });
    }
    const st = await git(dir, ['status', '--porcelain=v1', '-z', '-uall']).catch(() => '');
    for (const p of st.split('\0').filter(Boolean)) { const f = p.slice(3); if (IMG.test(f) || VID.test(f)) seen.set(f, { path: f, committed: false }); }
    // Shrink notes the files it has been through and the size it left them at (shrink.mjs rememberDone):
    // while a file still weighs that, there's nothing more Shrink can do for it, so it isn't flagged again.
    let shrunk = {};
    try { shrunk = JSON.parse(fs.readFileSync(path.join((await git(dir, ['rev-parse', '--absolute-git-dir'])).trim(), 'staged-trash', 'shrink-done.json'), 'utf8')); } catch {}
    const items = [];
    for (const it of seen.values()) {
      let bytes = 0;
      try { bytes = fs.statSync(path.join(dir, it.path)).size; } catch { continue; }
      const issues = [];
      if (shrunk[it.path] === bytes) { items.push({ ...it, bytes, issues, shrunk: true, ...(VID.test(it.path) ? { kind: 'video' } : {}) }); continue; }
      if (VID.test(it.path)) {
        // Videos: big is relative, so only flag the heavy ones (and .mov, which browsers handle badly).
        if (bytes > 10 * 1024 * 1024) issues.push('over 10 MB');
        else if (bytes > 2 * 1024 * 1024) issues.push('over 2 MB');
        if (/\.mov$/i.test(it.path)) issues.push('not MP4');
        items.push({ ...it, bytes, issues, kind: 'video' });
        continue;
      }
      if (bytes > 500 * 1024) issues.push('over 500 KB');
      else if (bytes > 250 * 1024) issues.push('over 250 KB');
      if (!MODERN_IMG.test(it.path) && !/favicon|apple-touch|og[-_]?image/i.test(it.path)) issues.push('not WebP');
      items.push({ ...it, bytes, issues });
    }
    items.sort((a, b) => b.issues.length - a.issues.length || b.bytes - a.bytes);
    return items.slice(0, 80);
  }

  // ---------- codebase: languages, frameworks and tooling, read from the files (cached per HEAD) ----------
  const stackCache = new Map(); // dir -> { key, value }
  const LANG = {
    js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript',
    css: 'CSS', scss: 'SCSS', sass: 'SCSS', less: 'Less', html: 'HTML', htm: 'HTML', liquid: 'Liquid', md: 'Markdown', mdx: 'MDX',
    vue: 'Vue', svelte: 'Svelte', astro: 'Astro', py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', swift: 'Swift', kt: 'Kotlin', java: 'Java',
    php: 'PHP', c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', cs: 'C#', dart: 'Dart', sh: 'Shell', zsh: 'Shell', lua: 'Lua',
    ex: 'Elixir', exs: 'Elixir', scala: 'Scala', sql: 'SQL', yml: 'YAML', yaml: 'YAML', json: 'JSON', toml: 'TOML', njk: 'Nunjucks', hbs: 'Handlebars', erb: 'Ruby',
  };
  // Data and docs formats are left out of the language mix.
  const MINOR = new Set(['Markdown', 'MDX', 'YAML', 'JSON', 'TOML']);
  const SKIP_PATH = /(^|\/)(node_modules|vendor|bower_components|_site|dist|build|out|\.next|\.nuxt|coverage|Pods)\//;
  const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  async function stack(dir) {
    const key = (await git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim() + ':' + (await git(dir, ['status', '--porcelain=v1']).catch(() => '')).length;
    const hit = stackCache.get(dir);
    if (hit && hit.key === key) return hit.value;
    const files = (await git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).catch(() => '')).split('\0').filter(Boolean);
    const bytes = new Map(); let total = 0, counted = 0, size = 0;
    for (const f of files) {
      let b = 0; try { b = fs.statSync(path.join(dir, f)).size; } catch { continue; }
      size += b; counted++;
      if (SKIP_PATH.test(f) || /\.min\.(js|css)$/i.test(f) || /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Gemfile\.lock|Cargo\.lock)$/.test(f)) continue;
      const lang = LANG[path.extname(f).slice(1).toLowerCase()];
      if (!lang) continue;
      if (MINOR.has(lang)) continue; // data and docs don't say what it's written in
      bytes.set(lang, (bytes.get(lang) || 0) + b); total += b;
    }
    const languages = [...bytes].map(([name, b]) => ({ name, bytes: b, share: total ? b / total : 0 })).sort((a, b) => b.bytes - a.bytes);
    const main = languages[0]?.name || '';

    const frameworks = [], tools = [];
    const add = (list, name) => { if (name && !list.includes(name)) list.push(name); };
    let pkg = null; try { pkg = JSON.parse(readText(path.join(dir, 'package.json')) || 'null'); } catch {}
    const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies } : {};
    const has = (d) => Object.prototype.hasOwnProperty.call(deps, d);
    const exists = (f) => fs.existsSync(path.join(dir, f));
    for (const [d, n] of [['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@sveltejs/kit', 'SvelteKit'], ['astro', 'Astro'], ['@remix-run/react', 'Remix'], ['gatsby', 'Gatsby'], ['@angular/core', 'Angular'], ['expo', 'Expo'], ['react-native', 'React Native'], ['electron', 'Electron'], ['@tauri-apps/api', 'Tauri'], ['react', 'React'], ['vue', 'Vue'], ['svelte', 'Svelte'], ['solid-js', 'Solid'], ['preact', 'Preact'], ['express', 'Express'], ['fastify', 'Fastify'], ['hono', 'Hono'], ['@nestjs/core', 'NestJS'], ['@11ty/eleventy', 'Eleventy'], ['remotion', 'Remotion']]) if (has(d)) add(frameworks, n);
    for (const [d, n] of [['typescript', 'TypeScript'], ['vite', 'Vite'], ['webpack', 'webpack'], ['tailwindcss', 'Tailwind CSS'], ['sass', 'Sass'], ['vitest', 'Vitest'], ['jest', 'Jest'], ['@playwright/test', 'Playwright'], ['eslint', 'ESLint'], ['prettier', 'Prettier'], ['@biomejs/biome', 'Biome'], ['storybook', 'Storybook'], ['@storybook/react', 'Storybook'], ['prisma', 'Prisma'], ['drizzle-orm', 'Drizzle'], ['three', 'three.js'], ['gsap', 'GSAP'], ['motion', 'Motion'], ['framer-motion', 'Motion']]) if (has(d)) add(tools, n);
    const gem = readText(path.join(dir, 'Gemfile'));
    if (/['"](jekyll|github-pages)['"]/.test(gem) || (exists('_config.yml') && !pkg)) add(frameworks, 'Jekyll');
    if (/['"]rails['"]/.test(gem)) add(frameworks, 'Rails');
    if (/['"]sinatra['"]/.test(gem)) add(frameworks, 'Sinatra');
    const py = readText(path.join(dir, 'requirements.txt')) + readText(path.join(dir, 'pyproject.toml'));
    for (const [re, n] of [[/\bdjango\b/i, 'Django'], [/\bflask\b/i, 'Flask'], [/\bfastapi\b/i, 'FastAPI'], [/\bstreamlit\b/i, 'Streamlit']]) if (re.test(py)) add(frameworks, n);
    if (exists('hugo.toml') || exists('hugo.yaml') || (exists('config.toml') && exists('archetypes'))) add(frameworks, 'Hugo');
    if (exists('pubspec.yaml')) add(frameworks, /flutter:/.test(readText(path.join(dir, 'pubspec.yaml'))) ? 'Flutter' : 'Dart');
    if (exists('Package.swift')) add(tools, 'Swift Package Manager');
    if (files.some((f) => /\.xcodeproj\//.test(f))) add(tools, 'Xcode');
    if (exists('Dockerfile') || exists('compose.yaml') || exists('docker-compose.yml')) add(tools, 'Docker');
    if (exists('vercel.json') || exists('vercel.ts')) add(tools, 'Vercel');
    if (exists('netlify.toml')) add(tools, 'Netlify');
    if (exists('CNAME') || files.some((f) => f.startsWith('.github/workflows/'))) add(tools, files.some((f) => f.startsWith('.github/workflows/')) ? 'GitHub Actions' : 'GitHub Pages');
    if (!frameworks.length && main === 'HTML') add(frameworks, 'Static site');

    let packageManager = '';
    if (pkg) packageManager = exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'Yarn' : exists('bun.lockb') || exists('bun.lock') ? 'Bun' : 'npm';
    else if (gem) packageManager = 'Bundler';
    else if (exists('Cargo.toml')) packageManager = 'Cargo';
    else if (exists('go.mod')) packageManager = 'Go modules';
    else if (exists('poetry.lock')) packageManager = 'Poetry';
    else if (exists('uv.lock')) packageManager = 'uv';
    else if (exists('requirements.txt')) packageManager = 'pip';
    let runtime = '';
    const nv = (readText(path.join(dir, '.nvmrc')) || readText(path.join(dir, '.node-version'))).trim() || pkg?.engines?.node || '';
    if (nv) runtime = `Node ${nv.replace(/^v/, '')}`;
    else if (pkg) runtime = 'Node';
    const rv = readText(path.join(dir, '.ruby-version')).trim();
    if (rv) runtime = runtime ? `${runtime}, Ruby ${rv}` : `Ruby ${rv}`;
    const gv = readText(path.join(dir, 'go.mod')).match(/^go (\S+)/m);
    if (gv) runtime = `Go ${gv[1]}`;
    const pv = readText(path.join(dir, '.python-version')).trim();
    if (pv) runtime = `Python ${pv}`;
    let license = typeof pkg?.license === 'string' && !/^SEE LICEN[CS]E/i.test(pkg.license) ? pkg.license : '';
    if (!license) {
      const lf = files.find((f) => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(f));
      const t = lf ? readText(path.join(dir, lf)).slice(0, 400) : '';
      license = /MIT License/i.test(t) ? 'MIT' : /Apache License/i.test(t) ? 'Apache 2.0' : /GNU GENERAL PUBLIC LICENSE/i.test(t) ? 'GPL' : /BSD/i.test(t) ? 'BSD' : lf ? (t.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, '').trim().slice(0, 40) : '';
    }
    const value = { main, languages: languages.slice(0, 8), frameworks, tools, packageManager, runtime, license, files: counted, size };
    stackCache.set(dir, { key, value });
    return value;
  }

  async function lastTag(dir) {
    try { return (await git(dir, ['describe', '--tags', '--abbrev=0'])).trim(); } catch { return ''; }
  }

  const readJson = (req) => new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });

  return async function handle(req, res, url, send) {
    const p = url.pathname;
    if (!p.startsWith('/api/x/')) return false;
    const ok = (o) => (send(res, 200, JSON.stringify(o)), true);
    const fail = (e, code = 500) => (send(res, code, JSON.stringify({ error: String(e && e.message || e) })), true);
    if (req.method !== 'GET' && req.headers['x-changes'] !== '1') return fail('Forbidden', 403);
    try {
      if (p === '/api/x/today') {
        const repos = await listRepos();
        const out = await Promise.all(repos.map(async (r) => {
          const [oc, up, br, st, branch] = await Promise.all([
            oldestChange(r.dir), upstreamCounts(r.dir), branches(r.dir), stashes(r.dir),
            git(r.dir, ['rev-parse', '--abbrev-ref', 'HEAD']).then((s) => s.trim()).catch(() => ''),
          ]);
          const stale = br.filter((b) => !b.remote && !b.current && !b.bot && Date.now() - Date.parse(b.date) > 30 * 864e5);
          return { name: r.name, branch, ...oc, ...up, staleBranches: stale.length, stashes: st.length };
        }));
        return ok({ repos: out });
      }
      const name = url.searchParams.get('repo') || '';
      const dir = await repoDir(name);
      if (!dir) return fail('No such repo', 404);

      // Branches from the header: switch, create, rename, delete, and publish a new one to the remote.
      if (p === '/api/x/branch' && req.method === 'POST') {
        const body = await readJson(req);
        const act = String(body.act || ''), name = String(body.name || '').trim(), to = String(body.to || '').trim();
        const valid = async (n) => n && !n.startsWith('-') && await git(dir, ['check-ref-format', '--branch', n]).then(() => true, () => false);
        const exists = (n) => git(dir, ['rev-parse', '-q', '--verify', `refs/heads/${n}`]).then(() => true, () => false);
        const why = (e) => String(e.stderr || e.message || '').trim();
        const done = async () => { const up = await upstreamCounts(dir); onIncoming && onIncoming({ repo: url.searchParams.get('repo'), behind: up.behind, ahead: up.ahead, branch: true }); };
        try {
          if (act === 'switch') {
            if (!await valid(name)) return fail('That isn’t a branch name', 400);
            // a branch that's only on the remote gets a local copy that tracks it
            const local = await exists(name);
            const remoteRef = !local && (await git(dir, ['for-each-ref', '--format=%(refname:short)', `refs/remotes/*/${name}`]).catch(() => '')).split('\n').filter(Boolean)[0];
            await git(dir, remoteRef ? ['switch', '--track', remoteRef] : ['switch', name]);
          } else if (act === 'create') {
            if (!await valid(name)) return fail('Branch names can’t have spaces, ~ ^ : ? * [ or start with a dash. Try something like fix/login-button.', 400);
            if (await exists(name)) return fail(`${name} already exists`, 409);
            await git(dir, ['switch', '-c', name, ...(body.from ? [String(body.from)] : [])]);
          } else if (act === 'rename') {
            if (!await exists(name)) return fail(`${name} isn't here anymore`, 404);
            if (!await valid(to)) return fail('That name won’t work as a branch name', 400);
            if (await exists(to)) return fail(`${to} already exists`, 409);
            await git(dir, ['branch', '-m', name, to]);
          } else if (act === 'delete') {
            const head = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
            if (name === head) return fail('Switch to another branch first, then delete this one.', 409);
            try { await git(dir, ['branch', body.force ? '-D' : '-d', name]); }
            catch (e) { if (/not fully merged/i.test(why(e))) return send(res, 409, JSON.stringify({ error: `${name} has commits that aren't on any other branch.`, code: 'unmerged' })), true; throw e; }
          } else if (act === 'delete-remote') {
            // origin/test: deletes the branch on the remote itself. If someone already deleted it there,
            // just forget the stale copy (fetch --prune), so it stops showing.
            const remotes = (await git(dir, ['remote'])).split('\n').filter(Boolean);
            const rem = remotes.find((r) => name.startsWith(r + '/')), br = rem ? name.slice(rem.length + 1) : '';
            if (!rem || !br || br.startsWith('-')) return fail('That isn’t a branch on a remote', 400);
            try { await git(dir, ['push', rem, '--delete', br]); }
            catch (e) { if (!/remote ref does not exist|unable to delete .*: remote ref/i.test(why(e))) throw e; }
            await git(dir, ['fetch', rem, '--prune']).catch(() => {});
            await git(dir, ['update-ref', '-d', `refs/remotes/${rem}/${br}`]).catch(() => {});
          } else if (act === 'publish') {
            const head = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
            await git(dir, ['push', '-u', 'origin', head]);
          } else return fail('Unknown branch action', 400);
        } catch (e) {
          const msg = why(e);
          const files = [...msg.matchAll(/^\t(.+)$/gm)].map((m) => m[1].trim());
          if (/would be overwritten|commit your changes or stash/i.test(msg)) return send(res, 409, JSON.stringify({ error: `Your uncommitted changes${files.length ? ' to ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '') : ''} would be lost. Commit them first, then switch.`, code: 'dirty', files })), true;
          throw new Error(msg.split('\n').filter(Boolean).pop() || 'git said no');
        }
        await done();
        const [up, br] = await Promise.all([upstreamCounts(dir), branches(dir)]);
        return ok({ ...up, branches: br, current: br.find((b) => b.current)?.name || '' });
      }
      if (p === '/api/x/state') {
        const [up, br, st, oc, tag] = await Promise.all([upstreamCounts(dir), branches(dir), stashes(dir), oldestChange(dir), lastTag(dir)]);
        return ok({ ...up, branches: br, stashes: st, ...oc, lastTag: tag });
      }
      if (p === '/api/x/graph') {
        const limit = Math.min(2000, Math.max(50, +url.searchParams.get('limit') || 300));
        return ok(await graph(dir, limit, url.searchParams.get('all') !== '0'));
      }
      if (p === '/api/x/commit') return ok(await commitDetail(dir, url.searchParams.get('sha') || ''));
      if (p === '/api/x/weight') return ok({ weeks: await weight(dir, Math.min(104, +url.searchParams.get('weeks') || 26)) });
      if (p === '/api/x/images') return ok({ images: await imageReport(dir) });
      if (p === '/api/x/stack') return ok(await stack(dir));

      if (p === '/api/x/fetch' && req.method === 'POST') {
        const r = await refresh(name, dir, true);
        return ok({ ...(r || await upstreamCounts(dir)), commits: await incoming(dir) });
      }
      if (p === '/api/x/incoming') return ok({ ...(await upstreamCounts(dir)), commits: await incoming(dir), fetchedAt: fetchedAt.get(dir) || 0 });
      if (p === '/api/x/pull' && req.method === 'POST') {
        try { return ok(await pull(dir)); }
        catch (e) { return send(res, 409, JSON.stringify({ error: e.message, code: e.code || 'failed', files: e.files || [] })), true; }
      }
      if (p === '/api/x/push' && req.method === 'POST') {
        const up = await upstreamCounts(dir);
        const branch = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
        const args = up.upstream ? ['push', '--follow-tags'] : ['push', '--follow-tags', '-u', 'origin', branch];
        let out;
        try { out = await git(dir, args); }
        catch (e) {
          const msg = (e.stderr || e.message || '').toString();
          if (/fetch first|non-fast-forward|rejected/i.test(msg)) return send(res, 409, JSON.stringify({ error: 'The remote has commits you don’t have yet. Pull them first, then push.', code: 'behind' })), true;
          throw new Error(msg.trim().split('\n').slice(-3).join(' '));
        }
        return ok({ pushed: true, output: String(out || '') });
      }
      // Put a repo that's only on this Mac on GitHub. With gh signed in, staged makes the GitHub repo
      // itself. Without it, GitHub's own "new repo" page opens filled in, and staged connects the repo
      // as soon as it exists there (it asks every few seconds), then sends your commits up.
      if (p === '/api/x/github' && req.method === 'POST') {
        const body = await readJson(req);
        const rname = String(body.name || path.basename(dir)).trim().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100);
        if (!rname) return send(res, 400, JSON.stringify({ error: 'Give the repo a name' })), true;
        const hasRemote = (await git(dir, ['remote']).catch(() => '')).trim();
        if (body.act === 'info') return ok({ commits: +((await git(dir, ['rev-list', '--count', 'HEAD']).catch(() => '0')).trim()) || 0, files: (await git(dir, ['status', '--porcelain', '-uall']).catch(() => '')).split('\n').filter(Boolean).length });
        if (hasRemote && body.act !== 'connect') return send(res, 409, JSON.stringify({ error: 'This repo is already connected to a remote' })), true;
        let commits = +((await git(dir, ['rev-list', '--count', 'HEAD']).catch(() => '0')).trim()) || 0;
        const branch = (await git(dir, ['symbolic-ref', '--short', 'HEAD']).catch(() => 'main')).trim() || 'main';
        // A brand-new repo has nothing to send. With firstCommit, everything in the folder (minus what
        // .gitignore leaves out) becomes the first commit, so GitHub gets your files, not an empty repo.
        const firstCommit = async () => {
          if (commits || !body.firstCommit) return;
          await git(dir, ['add', '-A']);
          await git(dir, ['commit', '-m', `🎉 Started ${path.basename(dir)}`]).catch((e) => { throw new Error(/identity|user\.email|user\.name/i.test(String(e.stderr || e.message)) ? 'Git doesn’t know your name and email yet, so it can’t make the first commit. Set them in Settings, or run git config --global user.email' : String(e.stderr || e.message).trim().split('\n').pop()); });
          commits = 1;
        };
        const quiet = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=10' };
        const run = (bin, argv, opt = {}) => new Promise((resolve) => execFile(bin, argv, { cwd: dir, timeout: 60000, env: quiet, ...opt }, (err, out, er) => resolve({ err, out: String(out || ''), er: String(er || '') })));
        // Who you are on GitHub, read from your other repos' remotes (and whether you use SSH or HTTPS).
        const others = await listRepos().catch(() => []);
        const owners = new Map(); let ssh = 0, https = 0;
        for (const r of others) {
          const u = (await git(r.dir, ['remote', 'get-url', 'origin']).catch(() => '')).trim(), gh = githubRepo(u);
          if (!gh) continue;
          const o = gh.split('/')[0]; owners.set(o, (owners.get(o) || 0) + 1);
          if (/^git@|^ssh:/.test(u)) ssh++; else https++;
        }
        const owner = String(body.owner || [...owners].sort((a, b) => b[1] - a[1])[0]?.[0] || '').trim();
        const sshUrl = `git@github.com:${owner}/${rname}.git`, httpsUrl = `https://github.com/${owner}/${rname}.git`;
        let remoteUrl = owner ? (ssh >= https ? sshUrl : httpsUrl) : '';
        const connect = async () => {
          await firstCommit();
          if (!hasRemote) await git(dir, ['remote', 'add', 'origin', remoteUrl]);
          else await git(dir, ['remote', 'set-url', 'origin', remoteUrl]);
          let pushed = false, pushError = '';
          if (commits) {
            const r = await run('git', ['push', '-u', 'origin', branch], { timeout: 120000 });
            pushed = !r.err; if (r.err) pushError = r.er.trim().split('\n').slice(-2).join(' ');
          }
          onIncoming && onIncoming({ repo: name, behind: 0, ahead: 0, branch: true });
          return { connected: true, url: `https://github.com/${owner}/${rname}`, pushed, pushError, commits };
        };
        if (body.act === 'connect') {
          if (!remoteUrl) return send(res, 400, JSON.stringify({ error: 'staged couldn’t tell your GitHub name' })), true;
          // Ask over the way you usually use first, then the other. "Not found" just means GitHub doesn't
          // have it yet; anything else (a key GitHub doesn't know, no sign-in) is worth saying out loud.
          const ways = remoteUrl === sshUrl ? [sshUrl, httpsUrl] : [httpsUrl, sshUrl];
          const problems = []; let notYet = false;
          for (const u of ways) {
            const r = await run('git', ['ls-remote', u], { timeout: 20000 });
            if (!r.err) { remoteUrl = u; return ok(await connect()); }
            const msg = (r.er || r.err.message || '').trim();
            if (/repository not found/i.test(msg)) { notYet = true; continue; }
            if (/could not read Username|terminal prompts disabled/i.test(msg)) continue; // no saved sign-in for HTTPS: says nothing either way
            problems.push(/permission denied|publickey/i.test(msg) ? 'GitHub didn’t accept your SSH key' : /host key/i.test(msg) ? 'your Mac hasn’t trusted github.com over SSH yet' : /connect to host|timed out|could not resolve|unable to access|unreachable|refused/i.test(msg) ? 'staged couldn’t reach GitHub' : msg.split('\n')[0]);
          }
          // GitHub answered "not there yet" one way: it's reachable, the repo just isn't made yet.
          return ok({ waiting: true, problem: notYet ? '' : problems[0] || '' });
        }
        // act: start. gh first (Homebrew's folder isn't always on PATH for apps).
        if (body.act === 'start') { const ghBin = await new Promise((r) => execFile('which', ['gh'], (e) => r(!e))) || fs.existsSync('/opt/homebrew/bin/gh') || fs.existsSync('/usr/local/bin/gh'); if (ghBin) await firstCommit(); }
        for (const bin of ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']) {
          const r = await run(bin, ['repo', 'create', rname, body.private === false ? '--public' : '--private', '--source', '.', '--remote', 'origin', ...(commits ? ['--push'] : [])]);
          if (r.err && r.err.code === 'ENOENT') continue;
          if (r.err) break; // not signed in, or the name is taken: fall back to the page
          const made = (await git(dir, ['remote', 'get-url', 'origin']).catch(() => '')).trim();
          onIncoming && onIncoming({ repo: name, behind: 0, ahead: 0, branch: true });
          return ok({ connected: true, url: `https://github.com/${githubRepo(made)}`, pushed: !!commits, commits });
        }
        if (!owner) return ok({ page: `https://github.com/new?name=${encodeURIComponent(rname)}&visibility=${body.private === false ? 'public' : 'private'}`, needOwner: true });
        return ok({ page: `https://github.com/new?name=${encodeURIComponent(rname)}&owner=${encodeURIComponent(owner)}&visibility=${body.private === false ? 'public' : 'private'}`, owner, remoteUrl });
      }
      // What a release would touch: the version in package.json, commits not pushed yet, and tags
      // made here that never reached the remote (a release that was tagged but not published).
      if (p === '/api/x/release-info') {
        const up = await upstreamCounts(dir);
        const local = (await git(dir, ['tag', '--list', '--sort=-creatordate', '--format=%(refname:short)']).catch(() => '')).split('\n').filter(Boolean).slice(0, 5);
        const remote = local.length ? await remoteTags(dir) : new Set();
        // When the remote can't be asked (an SSH key that needs unlocking, no network), a tag counts as
        // unpublished while its commit isn't on the upstream branch yet.
        let pending = remote ? local.filter((t) => !remote.has(t)) : [];
        if (!remote && up.upstream) for (const t of local) {
          const onRemote = await git(dir, ['merge-base', '--is-ancestor', `${t}^{commit}`, '@{u}']).then(() => true, () => false);
          if (!onRemote) pending.push(t);
        }
        // On GitHub, the newest tag that did reach the remote but never became a Release (pushed from
        // the cart, say) can still be published from here.
        const noRelease = [];
        const newest = local.find((t) => !pending.includes(t));
        const ghName = githubRepo((await git(dir, ['remote', 'get-url', 'origin']).catch(() => '')).trim());
        if (newest && ghName && !(await hasRelease(dir, ghName, newest))) noRelease.push(newest);
        // the notes written into each of those tags, when they say more than "<repo> <version>"
        const notes = {};
        for (const t of [...pending, ...noRelease]) {
          const body = (await git(dir, ['tag', '-l', '--format=%(contents)', t]).catch(() => '')).trim().replace(new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n+`), '');
          if (body.includes('\n')) notes[t] = body;
        }
        return ok({ pkg: readVersion(dir), ahead: up.ahead, upstream: up.upstream, pending, noRelease, notes });
      }
      if (p === '/api/x/tag' && req.method === 'POST') {
        const body = await readJson(req);
        const tag = String(body.name || '').trim();
        if (!/^[\w.\-/]+$/.test(tag) || tag.startsWith('-')) return fail('Use a simple tag name like v1.4.0', 400);
        const exists = await git(dir, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`]).then(() => true, () => false);
        if (exists && !body.existing) return fail(`${tag} already exists`, 409);
        if (!exists && body.existing) return fail(`${tag} isn't here anymore`, 404);
        let bumped = '';
        if (!exists) {
          // The release commit comes first, so the tag points at the commit that says "Released x.y.z":
          // the new version in package.json (and the README's clone command), and these notes at the
          // top of CHANGELOG.md.
          const version = tag.replace(/^v/, '');
          const bump = body.bump && /^\d+\.\d+\.\d+/.test(version) && readVersion(dir) && readVersion(dir) !== version;
          const files = [...(bump ? ['package.json', ...(fs.existsSync(path.join(dir, 'README.md')) ? ['README.md'] : [])] : []), ...(body.changelog ? ['CHANGELOG.md'] : [])];
          if (files.length) {
            // The README only gets its clone line bumped, so other edits in it may wait: the release
            // then bumps the committed copy alone (and the same line in yours) and leaves your edits uncommitted.
            let sideReadme = false;
            if (files.includes('README.md') && (await git(dir, ['status', '--porcelain', '--', 'README.md'])).trim()) {
              const staged = (await git(dir, ['diff', '--cached', '--name-only'])).split('\n').filter((f) => f && !files.includes(f));
              const inHead = (await git(dir, ['ls-files', '--', 'README.md'])).trim();
              if (!staged.length && inHead) { sideReadme = true; files.splice(files.indexOf('README.md'), 1); }
            }
            if ((await git(dir, ['status', '--porcelain', '--', ...files])).trim()) return fail(`${files.join(', ')} ${files.length > 1 ? 'have' : 'has'} changes that aren't committed. Commit them first, then release.`, 409);
            if (bump) {
              const pf = path.join(dir, 'package.json');
              fs.writeFileSync(pf, fs.readFileSync(pf, 'utf8').replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`));
              if (files.includes('README.md')) { const rf = path.join(dir, 'README.md'), md = fs.readFileSync(rf, 'utf8'); fs.writeFileSync(rf, md.replace(/--branch v\d+\.\d+\.\d+/g, `--branch v${version}`)); }
              if (sideReadme) {
                const bumpLine = (md) => md.replace(/--branch v\d+\.\d+\.\d+/g, `--branch v${version}`);
                const rf = path.join(dir, 'README.md'), tmp = path.join(os.tmpdir(), `staged-readme-${process.pid}.md`);
                fs.writeFileSync(tmp, bumpLine(await git(dir, ['show', 'HEAD:README.md'])));
                const blob = (await git(dir, ['hash-object', '-w', tmp])).trim(); fs.rmSync(tmp, { force: true });
                await git(dir, ['update-index', '--cacheinfo', `100644,${blob},README.md`]);
                fs.writeFileSync(rf, bumpLine(fs.readFileSync(rf, 'utf8')));
              }
            }
            if (body.changelog) {
              const cf = path.join(dir, 'CHANGELOG.md');
              const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date());
              const section = `## ${tag} · ${date}\n\n${String(body.body || '').trim() || tag}\n\n`;
              let md = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8') : `# Changelog\n\nAll notable changes to ${path.basename(dir)}.\n\n`;
              const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const own = md.match(new RegExp(`^## ${esc}(\\s|$)[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm'));
              if (own) md = md.replace(own[0], section);
              else { const at = md.search(/^## /m); md = at < 0 ? md.trimEnd() + '\n\n' + section : md.slice(0, at) + section + md.slice(at); }
              fs.writeFileSync(cf, md.trimEnd() + '\n');
            }
            await git(dir, ['add', '--', ...files]);
            await git(dir, ['commit', '-q', '-m', `🔖 Released ${bump || /^\d/.test(version) ? version : tag}`, ...(sideReadme ? [] : ['--', ...files])]);
            bumped = bump ? version : '';
          }
          await git(dir, ['tag', '-a', '--cleanup=verbatim', tag, '-m', String(body.notes || tag).trim() || tag]);
        }
        if (!body.push) return ok({ tag, bumped });
        // Push the branch and the tag together, so the release never points at a commit the remote doesn't have.
        const up = await upstreamCounts(dir);
        const branch = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
        try { await git(dir, ['push', ...(up.upstream ? [] : ['-u']), 'origin', branch, `refs/tags/${tag}`]); }
        catch (e) {
          const msg = String(e.stderr || e.message || '');
          if (/fetch first|non-fast-forward|rejected/i.test(msg)) throw new Error(`Tagged ${tag} here, but the remote has commits you don't have yet. Pull them, then publish ${tag} from Overview.`);
          throw new Error(`Tagged ${tag} here, but the push failed: ` + msg.trim().split('\n').pop());
        }
        // On GitHub, publish it as a Release (not just a tag): with the gh CLI when it's signed in,
        // otherwise hand back GitHub's "new release" page already filled in, so one click publishes it.
        const gh = githubRepo((await git(dir, ['remote', 'get-url', 'origin']).catch(() => '')).trim());
        if (!gh) return ok({ tag });
        const notes = String(body.body || '').trim();
        const made = await ghRelease(dir, tag, notes);
        if (made) return ok({ tag, release: made, published: true });
        const q = new URLSearchParams({ tag, title: tag, body: notes.slice(0, 6000) });
        const page = `https://github.com/${gh}/releases/new?${q}`;
        const [cmd, args] = process.platform === 'darwin' ? ['open', [page]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', page]] : ['xdg-open', [page]];
        execFile(cmd, args, () => {});
        return ok({ tag, release: page, published: false });
      }
      if (p === '/api/x/changelog' && req.method === 'POST') {
        const body = await readJson(req);
        const file = String(body.file || 'CHANGELOG.md');
        if (file.includes('..') || path.isAbsolute(file)) return fail('Bad file name', 400);
        fs.writeFileSync(path.join(dir, file), String(body.markdown || ''));
        return ok({ file });
      }
      if (p === '/api/x/file') {
        // Serves images from the repo for thumbnails. Images only, inside the repo only.
        const rel = url.searchParams.get('path') || '';
        const full = path.resolve(dir, rel);
        if (!full.startsWith(path.resolve(dir) + path.sep) || !IMG.test(full) || !fs.existsSync(full)) return fail('Not found', 404);
        const ext = path.extname(full).slice(1).toLowerCase();
        const type = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        res.writeHead(200, { 'content-type': type, 'cache-control': 'max-age=60', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
        res.end(fs.readFileSync(full));
        return true;
      }
      return fail('Not found', 404);
    } catch (e) {
      return fail(e);
    }
  };
}
