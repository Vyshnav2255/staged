// Browser checks for the app itself. They run against a private copy of the server on its own port, with scratch
// repos in a temp folder and its settings in another, so nothing here reads or writes your real repos or
// ~/.config/staged. Playwright is not a dependency of staged: it is used when found, and the checks skip when not.
//   npm run test:ui
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);

// Where a browser comes from: PLAYWRIGHT_PATH, an installed playwright, then a copy this Mac is known to have.
export function findBrowser() {
  const tries = [process.env.PLAYWRIGHT_PATH, 'playwright', '/Users/vyshnav/GitHub/CleanFrame/node_modules/playwright'].filter(Boolean);
  for (const t of tries) {
    try {
      const pw = require(t);
      if (!pw?.chromium) continue;
      const shell = path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell');
      return { chromium: pw.chromium, executablePath: fs.existsSync(shell) ? shell : undefined };
    } catch {}
  }
  return null;
}
export const SKIP = findBrowser() ? false : 'no Playwright found (set PLAYWRIGHT_PATH to a playwright folder to run the browser checks)';

// ---------- scratch repos ----------
const DAY = 86400000;
export function git(dir, args, at) {
  const when = at ? new Date(at).toISOString() : undefined;
  return execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com', ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}) },
  });
}
const write = (dir, rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
function repo(root, name, files, at = Date.now() - 3 * DAY, subject = 'Initial commit') {
  const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  if (files) { for (const [rel, text] of Object.entries(files)) write(dir, rel, text); git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', subject], at); }
  return dir;
}

const SITE_JS = `import { esc } from './ui.js';
export function start() {
  return 1;
}
export function stop() {
  return 0;
}
`;
// Three functions added in one run of lines (one git chunk), two of which belong together: the engine cuts
// the chunk into three parts.
const SITE_JS_NEW = `import { esc } from './ui.js';
export function start() {
  return 1;
}
export function portRows(jobs) {
  const row = (j) => \`<div class="port-row"><b>:\${esc(j.port)}</b><span>\${esc(j.repo)}</span><button>stop</button></div>\`;
  const list = jobs.map(row).join('');
  if (!list) return '';
  return \`<div class="ports">\${list}</div>\`;
}
export function heat(days) {
  const lv = (n) => (!n ? 0 : n < 3 ? 1 : n < 7 ? 2 : n < 15 ? 3 : 4);
  const cells = days.map((n) => \`<i class="l\${lv(n)}"></i>\`).join('');
  const key = [1, 2, 3, 4].map((l) => \`<i class="l\${l}"></i>\`).join('');
  return \`<div class="heat">\${cells}</div><div class="heat">\${key}</div>\`;
}
export function sideLabel(q) {
  const input = \`<input placeholder="Repos" value="\${esc(q)}">\`;
  const icon = '<svg></svg>';
  const cls = 'side-label';
  return \`<label class="\${cls}">\${input}\${icon}</label>\`;
}
export function stop() {
  return 0;
}
`;
const SITE_CSS = `body { margin: 0; }
.card { padding: 8px; }
.end { color: red; }
`;
const SITE_CSS_NEW = `body { margin: 0; }
.card { padding: 8px; }

/* Port rows: the port leads */
.port-row { display: grid; gap: 10px; height: 68px; }
.port-row b { font-size: 24px; font-weight: 500; }
.port-row span { color: green; }
.port-row button { width: 28px; height: 28px; }
.port-row button:active { transform: scale(.96); }

/* Heatmap pixels */
.heat { display: grid; gap: 2px; }
.heat i { width: 9px; height: 9px; border-radius: 1.5px; }
.heat i.l1 { background: #cfe; }
.heat i.l2 { background: #9d9; }
.heat i.l3 { background: #4b6; }
.heat i.l4 { background: #164; }

/* Sidebar label field */
.side-label { width: 100%; border: 0; background: none; }
.side-label input { font-size: 12px; font-weight: 500; }
.side-label input::placeholder { color: gray; }
.side-label svg { flex: none; }
.side-label:focus-within { box-shadow: 0 1px 0 gray; }
.end { color: red; }
`;
const proto = (name) => ({
  [`prototypes/${name}/index.html`]: `<!doctype html><title>${name}</title><link rel="stylesheet" href="style.css"><script type="module" src="app.js"></script>\n`,
  [`prototypes/${name}/app.js`]: `import { play } from './sound.js';\nexport const name = '${name}';\ndocument.body.addEventListener('click', () => play('${name}'));\n`,
  [`prototypes/${name}/sound.js`]: `export function play(what) { return new Audio('audio/' + what + '.mp3').play(); }\n`,
  [`prototypes/${name}/style.css`]: `body { margin: 0; font: 16px system-ui; }\n.${name} { display: grid; }\n`,
});

// Seven repos, so the sidebar's "Repos" label is a search field (it is one from seven up).
//   site     two tracked files changed; each change is one git chunk the engine cuts into three parts
//   folders  one untracked folder holding two self-contained prototypes: one entry to git, two commits to staged
//   calm     clean, with commits over the last days, so Home has activity
//   fresh    git turned on, nothing committed yet
//   notes-a, notes-b, notes-c   clean fillers
export function makeRepos(root) {
  const now = Date.now();
  const site = repo(root, 'site', { 'app.js': SITE_JS, 'style.css': SITE_CSS, 'ui.js': 'export const esc = (s) => String(s);\n' });
  write(site, 'app.js', SITE_JS_NEW); write(site, 'style.css', SITE_CSS_NEW);
  const folders = repo(root, 'folders', { 'README.md': '# Folders\n\nPrototypes live here.\n' });
  for (const n of ['flip', 'bound']) for (const [rel, text] of Object.entries(proto(n))) write(folders, rel, text);
  const calm = repo(root, 'calm', { 'index.html': '<h1>Calm</h1>\n' }, now - 6 * DAY, 'Added the page');
  [[5, 'Added a heading'], [3, 'Added a footer'], [2, 'Fixed the footer link'], [1, 'Updated the heading'], [0.1, 'Added a note']].forEach(([ago, subject], i) => {
    fs.appendFileSync(path.join(calm, 'index.html'), `<p>line ${i}</p>\n`); git(calm, ['add', '-A']); git(calm, ['commit', '-q', '-m', subject], now - ago * DAY);
  });
  repo(root, 'fresh', null);
  for (const n of ['notes-a', 'notes-b', 'notes-c']) repo(root, n, { 'notes.md': `# ${n}\n` }, now - 9 * DAY, 'Added notes');
  return { site, folders, calm };
}
export const REPOS = ['calm', 'folders', 'fresh', 'notes-a', 'notes-b', 'notes-c', 'site'];

// ---------- the app, privately ----------
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function waitFor(fn, ms = 15000, every = 100) { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, every)); } }
export { waitFor };

// Starts everything one test file needs and returns it with a stop() that always cleans up.
export async function startApp({ width = 1440, height = 900 } = {}) {
  const found = findBrowser();
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'staged-ui-')));
  const root = path.join(tmp, 'repos'), home = path.join(tmp, 'home');
  fs.mkdirSync(root); fs.mkdirSync(home);
  const repos = makeRepos(root);
  let port = await freePort();
  if (port === 4321) port = await freePort();
  let out = '';
  const child = spawn(process.execPath, ['app-server.mjs', '--port', String(port), '--no-open', root], { cwd: APP, env: { ...process.env, STAGED_HOME: home, STAGED_NO_OPEN: '1', STAGED_ROOT: '', GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  let browser = null;
  const stop = async () => {
    try { await browser?.close(); } catch {}
    try { if (child.exitCode == null) child.kill('SIGTERM'); } catch {}
    await new Promise((r) => { if (child.exitCode != null) return r(); child.once('exit', r); setTimeout(() => { try { child.kill('SIGKILL'); } catch {} r(); }, 3000); });
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  };
  try {
    await waitFor(async () => (await fetch(base + '/')).ok, 20000);
    // The scratch folder must be the only place this copy looks.
    const seen = await (await fetch(base + '/api/repos')).json();
    const roots = (seen.roots || [seen.root]).map((r) => fs.realpathSync(r));
    if (roots.length !== 1 || roots[0] !== root) throw new Error('the test server is looking outside its scratch folder: ' + roots.join(', '));
    browser = await found.chromium.launch(found.executablePath ? { executablePath: found.executablePath } : {});
  } catch (e) { await stop(); throw new Error(e.message + (out ? '\n' + out.slice(-600) : '')); }

  // A page that remembers what went wrong on it.
  async function newPage(opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: opts.width || width, height: opts.height || height }, colorScheme: 'light' });
    if (opts.storage) await ctx.addInitScript((kv) => { for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); }, opts.storage);
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push('error: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
    page.on('requestfailed', (r) => { if (!/ERR_ABORTED/.test(r.failure()?.errorText || '')) problems.push('failed: ' + r.url()); });
    page.on('response', (r) => { if (r.status() >= 400) problems.push(r.status() + ': ' + r.url()); });
    page.problems = problems;
    // The app reads the address once, when it loads, so every visit is a fresh load.
    page.go = async (hash, ready) => { await page.goto('about:blank'); await page.goto(base + '/' + (hash ? '#' + hash : '')); if (ready) await page.waitForSelector(ready, { timeout: 15000 }); };
    return page;
  }
  const api = async (p) => (await fetch(base + p)).json();
  const corrections = () => { try { return fs.readFileSync(path.join(home, 'corrections.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  return { base, root, home, repos, newPage, api, corrections, stop, log: () => out };
}
