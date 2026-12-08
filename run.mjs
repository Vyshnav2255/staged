// Run: each project's own commands (serve the site, build, test, …) on a button. staged finds them
// from the files a project already has, you can add your own, and it opens the page once a dev
// server says where it is. Commands run in your login shell, so rbenv, nvm and friends are on PATH.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile, execFileSync } from 'node:child_process';
import net from 'node:net';

const WIN = process.platform === 'win32';
const SHELL = process.env.SHELL || ['/bin/zsh', '/bin/bash'].find((s) => fs.existsSync(s)) || '/bin/sh';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const has = (dir, f) => fs.existsSync(path.join(dir, f));
const URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w.-]+\.local)(?::\d+)?(?:\/[^\s'"<>)\]\u001b]*)?/i;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
// Scripts that keep running and serve a page, so they get "open when ready".
const SERVE = /^(dev|start|serve|preview|watch|storybook|develop)(:|$)/i;

function pm(dir) {
  if (has(dir, 'bun.lockb') || has(dir, 'bun.lock')) return 'bun';
  if (has(dir, 'pnpm-lock.yaml')) return 'pnpm';
  if (has(dir, 'yarn.lock')) return 'yarn';
  return 'npm';
}

// What a project can run, best guess first. Each: { id, label, cmd, kind: 'serve' | 'task', from }
export function detect(dir) {
  const out = [];
  const add = (id, label, cmd, kind, from) => { if (!out.some((x) => x.cmd === cmd)) out.push({ id, label, cmd, kind, from }); };
  const gem = read(path.join(dir, 'Gemfile'));
  if (/jekyll|github-pages/.test(gem) || (has(dir, '_config.yml') && !has(dir, 'package.json'))) {
    const bx = gem ? 'bundle exec ' : '';
    add('jekyll:serve', 'Serve site', `${bx}jekyll serve --livereload`, 'serve', 'Jekyll');
    add('jekyll:build', 'Build site', `${bx}jekyll build`, 'task', 'Jekyll');
  }
  const pkgRaw = read(path.join(dir, 'package.json'));
  if (pkgRaw) {
    let pkg = {}; try { pkg = JSON.parse(pkgRaw); } catch {}
    const m = pm(dir), run = m === 'npm' ? 'npm run' : m === 'yarn' ? 'yarn' : `${m} run`;
    const scripts = Object.keys(pkg.scripts || {});
    // serve-like scripts first, then the rest in the file's order
    const order = [...scripts.filter((s) => SERVE.test(s)), ...scripts.filter((s) => !SERVE.test(s))];
    for (const s of order) add(`npm:${s}`, s, s === 'start' && m === 'npm' ? 'npm start' : `${run} ${s}`, SERVE.test(s) ? 'serve' : 'task', 'package.json');
    if (!has(dir, 'node_modules') && Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) add('npm:install', 'Install packages', `${m} install`, 'task', 'package.json');
  }
  const mk = read(path.join(dir, 'Makefile'));
  for (const [, t] of mk.matchAll(/^([A-Za-z0-9][\w.-]*):(?!=)/gm)) if (!/^\./.test(t)) add(`make:${t}`, `make ${t}`, `make ${t}`, /^(dev|serve|run|start)$/.test(t) ? 'serve' : 'task', 'Makefile');
  if (has(dir, 'Cargo.toml')) { add('cargo:run', 'cargo run', 'cargo run', 'serve', 'Cargo'); add('cargo:test', 'cargo test', 'cargo test', 'task', 'Cargo'); }
  if (has(dir, 'manage.py')) add('django:serve', 'Run server', 'python3 manage.py runserver', 'serve', 'Django');
  if (has(dir, 'go.mod')) { add('go:run', 'go run .', 'go run .', 'serve', 'Go'); add('go:test', 'go test ./...', 'go test ./...', 'task', 'Go'); }
  if (!out.some((x) => x.kind === 'serve') && has(dir, 'index.html')) add('static:serve', 'Serve folder', 'python3 -m http.server', 'serve', 'index.html');
  return out;
}


// ── Ports ────────────────────────────────────────────────────────────────────────────────────────
// Every dev server wants 3000, 4000 or 5173, so two projects at once used to fight over one port.
// staged gives each project its own: the tool's usual port the first time, the next free one when
// that's taken, and the same one again every time after that so a project keeps its address.
// Known tools get the port as a flag; everything else gets PORT in its environment.
const TOOLS = [
  // [pattern in the command, usual port, flags for port p]
  [/\bjekyll\s+(serve|s)\b/, 4000, (p) => `--port ${p}`],
  [/\bvite\s+preview\b/, 4173, (p) => `--port ${p} --strictPort`],
  [/\bvite(\s+(dev|serve))?(\s|$)(?!build)/, 5173, (p) => `--port ${p} --strictPort`],
  [/\bnext\s+(dev|start)\b/, 3000, (p) => `-p ${p}`],
  [/\bastro\s+(dev|preview|start)\b/, 4321, (p) => `--port ${p}`],
  [/\b(nuxt|nuxi)\s+(dev|preview)\b/, 3000, (p) => `--port ${p}`],
  [/\b(storybook\s+dev|start-storybook)\b/, 6006, (p) => `-p ${p}`],
  [/\b(webpack\s+serve|webpack-dev-server)\b/, 8080, (p) => `--port ${p}`],
  [/\beleventy\b.*--serve\b/, 8080, (p) => `--port=${p}`],
  [/\bhugo\s+(server|serve)\b/, 1313, (p) => `--port ${p}`],
  [/\bmanage\.py\s+runserver\b/, 8000, (p) => `${p}`],
  [/\bhttp\.server\b/, 8000, (p) => `${p}`],
  [/\breact-scripts\s+start\b/, 3000, null], // reads PORT
];
const FIXED = /(--port\b|--port=|\s-p\s*\d|\bPORT=|\brunserver\s+\S*\d|http\.server\s+\d)/; // the command already says its port
// Ports a browser refuses to open, and ones macOS keeps for itself (AirPlay on 5000 and 7000).
const AVOID = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5000, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 7000, 10080]);

// How a command gets its port: { want, cmd(p, lr) } or null when it isn't a dev server we can steer.
export function portPlan(dir, c) {
  if (c.kind !== 'serve') return null;
  let body = c.cmd, viaPm = null;
  const m = c.cmd.match(/^(npm|yarn|pnpm|bun)(?:\s+run)?\s+([\w:.-]+)\s*$/);
  if (m) { // a package.json script: look at what it really runs
    let pkg = {}; try { pkg = JSON.parse(read(path.join(dir, 'package.json'))); } catch {}
    const s = pkg.scripts?.[m[2]];
    if (s) { body = s; viaPm = m[1]; }
  }
  if (FIXED.test(body) || FIXED.test(c.cmd)) return null;
  const t = TOOLS.find(([re]) => re.test(body));
  const lr = /\bjekyll\b/.test(body) && /--livereload\b/.test(body) && !/--livereload-port\b/.test(body);
  if (!t) return { want: 3000, env: true, cmd: () => c.cmd, lr: false };
  const [, want, flags] = t;
  // Flags only go on when the tool is the whole script; in `a && vite` or `concurrently …` they'd land on the wrong program.
  const single = !/&&|\|\||[;&|]|\bconcurrently\b|\bnpm-run-all\b|\brun-p\b/.test(body);
  if (!flags || (viaPm && !single)) return { want, env: true, cmd: () => c.cmd, lr: false };
  return {
    want, env: true, lr,
    cmd: (p, l) => {
      const f = flags(p) + (lr && l ? ` --livereload-port ${l}` : '');
      return viaPm ? `${c.cmd}${viaPm === 'npm' ? ' --' : ''} ${f}` : `${c.cmd} ${f}`;
    },
  };
}

// Free means nothing listens on it on any local address, IPv4 or IPv6, and nothing answers there.
const tryListen = (port, host) => new Promise((r) => {
  const s = net.createServer();
  s.once('error', (e) => r(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT' || e.code === 'EINVAL'));
  s.listen({ port, host, exclusive: true }, () => s.close(() => r(true)));
});
export const answers = (port, host) => new Promise((r) => {
  const k = net.connect({ port, host });
  const done = (v) => { k.destroy(); r(v); };
  k.setTimeout(250, () => done(false)); k.once('connect', () => done(true)); k.once('error', () => done(false));
});
export async function portFree(port) {
  for (const h of ['127.0.0.1', '::1', '0.0.0.0', '::']) if (!(await tryListen(port, h))) return false;
  return !(await answers(port, '127.0.0.1')) && !(await answers(port, '::1'));
}
export async function pickPort(want, taken = new Set()) {
  for (let p = want; p < want + 400 && p < 65536; p++) if (!AVOID.has(p) && !taken.has(p) && (await portFree(p))) return p;
  return 0;
}

export function runRoutes({ repoDir, store, repos = async () => [] }) {
  const jobs = new Map(); // `${repo}\0${id}` -> job
  const loadSaved = () => { try { return JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return {}; } };
  const saveSaved = (v) => { fs.mkdirSync(path.dirname(store), { recursive: true }); fs.writeFileSync(store, JSON.stringify(v, null, 2)); };
  const commandsFor = (repo, dir) => {
    const saved = loadSaved()[repo] || {};
    const own = (saved.custom || []).map((c) => ({ ...c, kind: c.kind || 'task', from: 'yours', custom: true }));
    const found = detect(dir).filter((c) => !(saved.hidden || []).includes(c.id));
    const all = [...found, ...own];
    const pin = saved.main && all.find((c) => c.id === saved.main);
    return pin ? [pin, ...all.filter((c) => c !== pin)] : all;
  };
  const view = (j) => ({ id: j.id, label: j.label, cmd: j.ran || j.cmd, port: j.port || undefined, kind: j.kind, state: j.state, code: j.code, url: j.url, at: j.at, ended: j.ended, log: j.log.join('').slice(-12000) });
  const open = (url) => {
    const [cmd, a] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
    execFile(cmd, a, () => {});
  };
  // Stops the command and everything it started (a dev server's watchers, node under npm).
  // Windows has no process groups, so taskkill walks the tree instead.
  const killTree = (j, force) => {
    if (WIN) { try { execFileSync('taskkill', ['/pid', String(j.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} return; }
    try { process.kill(-j.child.pid, force ? 'SIGKILL' : 'SIGTERM'); } catch { try { j.child.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch {} }
  };
  const stop = (j) => {
    if (j.state !== 'running') return;
    j.state = 'stopping';
    killTree(j, false);
    setTimeout(() => { if (j.state === 'stopping') killTree(j, true); }, 4000).unref();
  };
  // A staged restart shouldn't leave dev servers holding their ports with no way to stop them.
  const killAll = () => { for (const j of jobs.values()) if (j.state === 'running' || j.state === 'stopping') killTree(j, false); };
  process.on('exit', killAll);
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { killAll(); process.exit(0); });

  // Which port each project's server lives on: its home port, kept in run.json, and the ports
  // staged's own running servers hold (one still booting hasn't bound its port yet).
  const homes = (except) => {
    const taken = new Set(), all = loadSaved();
    for (const [r, v] of Object.entries(all)) for (const [id, p] of Object.entries({ ...v.ports, ...v.lr })) if (!(r === except.repo && id === except.id)) taken.add(p);
    for (const j of jobs.values()) if (j.state === 'running' || j.state === 'stopping') { if (j.port) taken.add(j.port); if (j.lrPort) taken.add(j.lrPort); }
    return taken;
  };
  const remember = (repo, id, kind, p) => {
    const all = loadSaved(), mine = all[repo] || (all[repo] = {});
    if (mine[kind]?.[id] === p) return;
    mine[kind] = { ...mine[kind], [id]: p };
    saveSaved(all);
  };
  // Picks go one at a time, so two servers started together can't both land on the same free port.
  let picking = Promise.resolve();
  const allocate = (repo, dir, c) => (picking = picking.then(async () => {
    const plan = portPlan(dir, c);
    if (!plan) return { cmd: c.cmd };
    const saved = loadSaved()[repo] || {}, taken = homes({ repo, id: c.id });
    const pickFor = async (home, want) => (home && !taken.has(home) && (await portFree(home)) ? home : pickPort(want, taken));
    const home = saved.ports?.[c.id], port = await pickFor(home, home || plan.want);
    if (!port) return { cmd: c.cmd };
    taken.add(port);
    const lrHome = saved.lr?.[c.id], lrPort = plan.lr ? await pickFor(lrHome, lrHome || 35729) : 0;
    const moved = home && port !== home ? home : 0;
    return { cmd: plan.cmd(port, lrPort), port, lrPort, moved, env: plan.env };
  }).catch(() => ({ cmd: c.cmd })));

  async function start(repo, dir, c, { openWhenReady }) {
    const key = repo + '\0' + c.id, old = jobs.get(key);
    if (old && (old.state === 'running' || old.state === 'stopping')) return old;
    const a = await allocate(repo, dir, c);
    const again = jobs.get(key); // a second click while the port was being picked
    if (again && again !== old && (again.state === 'running' || again.state === 'stopping')) return again;
    const env = { ...process.env, FORCE_COLOR: '0', CI: process.env.CI || '', BROWSER: 'none', ...(a.port && a.env ? { PORT: String(a.port) } : {}) };
    // A login shell on macOS and Linux, so rbenv, nvm and the rest of your PATH are there. cmd on Windows.
    const child = WIN
      ? spawn(a.cmd, { cwd: dir, shell: true, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(SHELL, ['-ilc', a.cmd], { cwd: dir, detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const j = { ...c, repo, child, state: 'running', code: null, url: null, at: Date.now(), ended: null, log: [], size: 0, openWhenReady, port: a.port || 0, lrPort: a.lrPort || 0, ran: a.cmd };
    if (a.moved) { const note = `staged · Port ${a.moved} is in use by another app, so this runs on ${a.port} for now.\n`; j.log.push(note); j.size += note.length; }
    const ready = (u) => {
      j.url = u;
      if (j.port && new URL(u).port === String(j.port)) { remember(repo, c.id, 'ports', j.port); if (j.lrPort) remember(repo, c.id, 'lr', j.lrPort); }
      if (j.openWhenReady) open(u);
    };
    const onData = (buf) => {
      // the login shell's own noise about job control isn't the command's output
      const t = String(buf).replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/^.*(no job control in this shell|cannot set terminal process group|Inappropriate ioctl for device).*\n?/gm, '');
      if (!t) return;
      j.log.push(t); j.size += t.length;
      while (j.size > 60000 && j.log.length > 1) j.size -= j.log.shift().length;
      if (!j.url) {
        // the page, not a side channel: Jekyll prints its LiveReload address first
        const line = t.split('\n').find((l) => URL_RE.test(l) && !/live ?reload|websocket|hmr|\bws:/i.test(l) && !/:35729\b/.test(l) && !(j.lrPort && l.includes(':' + j.lrPort)));
        const m = line && line.match(URL_RE);
        if (m) ready(m[0].replace(/0\.0\.0\.0|\[::1?\]/, 'localhost').replace(/[.,;:]+$/, ''));
      }
    };
    // Some servers never print their address. Once the port staged gave it answers, that's the page.
    if (j.port) {
      const t0 = Date.now();
      const knock = async () => {
        if (j.url || j.state !== 'running' || Date.now() - t0 > 180000) return;
        if ((await answers(j.port, '127.0.0.1')) || (await answers(j.port, '::1'))) {
          setTimeout(() => { if (!j.url && j.state === 'running') ready(`http://localhost:${j.port}`); }, 800).unref(); // the log usually says the full address a beat later
          return;
        }
        setTimeout(knock, 500).unref();
      };
      setTimeout(knock, 500).unref();
    }
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('error', (e) => { onData(`\n${e.message}\n`); j.state = 'failed'; j.ended = Date.now(); });
    child.on('exit', (code, sig) => { j.code = code; j.ended = Date.now(); j.state = j.state === 'stopping' || sig ? 'stopped' : code === 0 ? 'done' : 'failed'; });
    jobs.set(key, j);
    return j;
  }

  // Servers staged didn't start (one from a Terminal, or one left over from before staged
  // restarted): anything listening on a local port whose working folder is inside one of your
  // repos. Found with lsof, so macOS and Linux only. Cached for a few seconds, since it's polled.
  const sh = (cmd, args) => new Promise((r) => execFile(cmd, args, { timeout: 3000, maxBuffer: 4e6 }, (_, out) => r(String(out || ''))));
  const etime = (t) => { const m = String(t).trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/); return m ? (((+m[1] || 0) * 24 + (+m[2] || 0)) * 60 + +m[3]) * 60 + +m[4] : 0; };
  const nice = (cmd) => {
    const c = cmd.replace(/^\S*\//, '').replace(/\s+/g, ' ').trim();
    const m = c.match(/\b(jekyll serve|next dev|next start|vite(?: dev| preview)?|astro dev|nuxt dev|remix dev|webpack serve|storybook dev|http\.server|manage\.py runserver|rails server|hugo server|eleventy --serve)\b/);
    return m ? m[1].replace('manage.py ', '').replace('http.server', 'python http.server') : c.split(' ').slice(0, 3).join(' ').slice(0, 40);
  };
  let ext = { at: 0, list: [], busy: null };
  const external = async () => {
    if (WIN) return [];
    if (Date.now() - ext.at < 4000) return ext.list;
    if (ext.busy) return ext.busy;
    ext.busy = (async () => {
      const ports = new Map(); // pid -> Set(port)
      let pid = 0;
      for (const l of (await sh('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])).split('\n')) {
        if (l[0] === 'p') pid = +l.slice(1);
        else if (l[0] === 'n' && pid) { const m = l.match(/(?:^n|\])(?:\*|127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]|::1?|[\d.]+)?:(\d+)$/) || l.match(/:(\d+)$/); if (m) (ports.get(pid) || ports.set(pid, new Set()).get(pid)).add(+m[1]); }
      }
      ports.delete(process.pid); ports.delete(process.ppid);
      if (!ports.size) return [];
      const ids = [...ports.keys()].join(',');
      const cwd = new Map(); pid = 0;
      for (const l of (await sh('lsof', ['-a', '-p', ids, '-d', 'cwd', '-Fpn'])).split('\n')) { if (l[0] === 'p') pid = +l.slice(1); else if (l[0] === 'n' && pid) cwd.set(pid, l.slice(1)); }
      const info = new Map();
      for (const l of (await sh('ps', ['-o', 'pid=,pgid=,etime=,command=', '-p', ids])).split('\n')) { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/); if (m) info.set(+m[1], { pgid: +m[2], up: etime(m[3]), cmd: m[4] }); }
      const ours = new Set([...jobs.values()].filter((j) => j.child?.pid && (j.state === 'running' || j.state === 'stopping')).map((j) => j.child.pid));
      const list = (await repos()).filter((r) => r.dir).sort((a, b) => b.dir.length - a.dir.length);
      const out = [];
      for (const [p, set] of ports) {
        const d = cwd.get(p), i = info.get(p);
        if (!d || !i || ours.has(i.pgid) || ours.has(p) || /(^|\/)(node_modules|\.git)(\/|$)/.test(d)) continue;
        const r = list.find((x) => d === x.dir || d.startsWith(x.dir + path.sep));
        if (!r) continue;
        const port = Math.min(...[...set].filter((n) => n !== 35729)); // not LiveReload's side channel
        if (!Number.isFinite(port)) continue;
        out.push({ repo: r.name, id: 'ext:' + p, pid: p, label: nice(i.cmd), cmd: i.cmd, kind: 'serve', state: 'running', url: `http://localhost:${port}`, at: Date.now() - i.up * 1000, external: true });
      }
      return out;
    })().catch(() => []);
    const list = await ext.busy;
    ext = { at: Date.now(), list, busy: null };
    return list;
  };
  const stopExternal = async (repo, id) => {
    const e = (await external()).find((x) => x.repo === repo && x.id === id);
    if (!e) return false;
    try { process.kill(e.pid, 'SIGTERM'); } catch { return false; }
    setTimeout(() => { try { process.kill(e.pid, 0); process.kill(e.pid, 'SIGKILL'); } catch {} }, 4000).unref();
    ext.at = 0;
    return true;
  };

  return async function handle(req, res, url, sendJson) {
    if (!url.pathname.startsWith('/api/run/')) return false;
    const sub = url.pathname.slice('/api/run'.length);
    const ok = (b) => sendJson(res, 200, JSON.stringify(b));
    const fail = (m, code = 400) => sendJson(res, code, JSON.stringify({ error: m }));
    if (req.method !== 'GET' && req.headers['x-changes'] !== '1') return fail('Forbidden', 403), true;
    // Everything running right now, across every repo: the sidebar dots and Home's "Running" card.
    if (sub === '/running' && req.method === 'GET') {
      const mine = [...jobs.values()].filter((j) => j.state === 'running' || j.state === 'stopping').map((j) => ({ repo: j.repo, id: j.id, label: j.label, cmd: j.cmd, kind: j.kind, state: j.state, url: j.url, at: j.at }));
      const theirs = (await external()).filter((e) => !mine.some((j) => j.repo === e.repo && j.url && j.url.includes(':' + e.url.split(':').pop())));
      return ok({ jobs: [...mine, ...theirs.map(({ pid, ...e }) => e)] }), true;
    }
    const repo = url.searchParams.get('repo') || '';
    const dir = await repoDir(repo);
    if (!dir) return fail('No such repo', 404), true;
    const body = req.method === 'POST' ? await new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); }) : {};
    const jobsOf = () => [...jobs.values()].filter((j) => j.repo === repo).map(view);
    try {
      if (sub === '/list' && req.method === 'GET') return ok({ commands: commandsFor(repo, dir), jobs: jobsOf() }), true;
      if (sub === '/start' && req.method === 'POST') {
        const c = commandsFor(repo, dir).find((x) => x.id === body.id);
        if (!c) return fail('That command isn’t there any more. Refresh and try again.', 404), true;
        const j = await start(repo, dir, c, { openWhenReady: body.open !== false && c.kind === 'serve' });
        return ok({ job: view(j) }), true;
      }
      if (sub === '/stop' && req.method === 'POST') {
        if (String(body.id).startsWith('ext:')) return ok({ stopped: await stopExternal(repo, body.id) }), true;
        const j = jobs.get(repo + '\0' + body.id); if (j) stop(j);
        return ok({ stopped: !!j }), true;
      }
      if (sub === '/open' && req.method === 'POST') {
        if (String(body.id).startsWith('ext:')) { const e = (await external()).find((x) => x.repo === repo && x.id === body.id); if (e) open(e.url); return ok({ opened: !!e }), true; }
        const j = jobs.get(repo + '\0' + body.id); if (j?.url) open(j.url);
        return ok({ opened: !!j?.url }), true;
      }
      if (sub === '/clear' && req.method === 'POST') {
        const j = jobs.get(repo + '\0' + body.id); if (j && j.state !== 'running' && j.state !== 'stopping') jobs.delete(repo + '\0' + body.id);
        return ok({}), true;
      }
      // Your own commands, and which one is the main button.
      if (sub === '/save' && req.method === 'POST') {
        const all = loadSaved(), mine = all[repo] || (all[repo] = {});
        if (body.add) {
          const cmd = String(body.add.cmd || '').trim(); if (!cmd) return fail('Type a command first'), true;
          const label = String(body.add.label || '').trim() || cmd;
          mine.custom = [...(mine.custom || []), { id: 'own:' + Date.now().toString(36), label, cmd, kind: body.add.kind === 'serve' ? 'serve' : 'task' }];
        }
        if (body.remove) { mine.custom = (mine.custom || []).filter((c) => c.id !== body.remove); if (!String(body.remove).startsWith('own:')) mine.hidden = [...new Set([...(mine.hidden || []), body.remove])]; }
        if ('main' in body) mine.main = body.main || undefined;
        if (body.unhide) mine.hidden = [];
        saveSaved(all);
        return ok({ commands: commandsFor(repo, dir) }), true;
      }
      return fail('Not found', 404), true;
    } catch (e) { return fail(e.message || String(e), 500), true; }
  };
}
