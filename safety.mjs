// Safe to push, worked out the way the project itself would fail.
//
// Instead of matching words between changes, this reads each file the way its language and framework
// do (ES modules and their exports, classic scripts sharing one page, Jekyll includes, layouts and data,
// Sass partials, assets a page shows, package.json and its lock file, Python, Swift and Go modules, Next.js
// API routes) and asks one question per commit: if only this commit went out on top of what's already
// committed, would something it touches point at a file, export, name or package that isn't there yet?
// Every reference is checked twice: in that commit's own state (HEAD plus just this commit) and in your
// full working tree. Broken alone but fine with everything = it needs another commit, and the other
// commit is found by adding each candidate and checking again. No model, no network: just the files.
import path from 'node:path';
import crypto from 'node:crypto';

const P = path.posix;
const JS = /\.(m?js|cjs|jsx|ts|tsx|mts|cts)$/i;
const SFC = /\.(vue|svelte|astro)$/i;
const HTMLISH = /\.(html?|liquid|md|markdown)$/i;
const STYLE = /\.(s[ac]ss|css|less)$/i;
const ASSET = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mov|mp3|wav|ogg|pdf|json|webmanifest)$/i;
const NODE_BUILTIN = new Set('assert buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib test'.split(' '));
const JS_GLOBAL = new Set('window document navigator location history localStorage sessionStorage console Math JSON Date Promise Map Set WeakMap WeakSet Symbol Array Object String Number Boolean RegExp Error TypeError fetch setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame performance URL URLSearchParams Intl Reflect Proxy globalThis self matchMedia getComputedStyle structuredClone queueMicrotask Image Audio Event CustomEvent HTMLElement Element Node NodeList DOMRect DOMMatrixReadOnly ResizeObserver MutationObserver IntersectionObserver AbortController Blob File FileReader FormData Headers Request Response TextEncoder TextDecoder crypto atob btoa alert confirm prompt process require module exports __dirname __filename Buffer import undefined NaN Infinity'.split(' '));

// ---------- state: HEAD with just some commits' changes applied ----------
// A modified file split into chunks can belong to several commits; each chunk goes on top of HEAD.
function applyHunks(head, hunks) {
  if (head == null) return null;
  const old = head.split('\n'), out = [];
  let at = 0; // next old line (0-based)
  for (const h of hunks.slice().sort((a, b) => start(a) - start(b))) {
    const s = start(h) - 1;
    const from = (h.lines?.[0] ?? '') && /^@@ -0[, ]/.test(h.head) ? s + 1 : s; // "-0,0": insert at top
    while (at < from && at < old.length) out.push(old[at++]);
    for (const l of h.all || h.lines || []) {
      if (l.startsWith('\\')) continue;
      if (l[0] === '+') out.push(l.slice(1));
      else if (l[0] === '-') at++;
      else { out.push(old[at] ?? l.slice(1)); at++; }
    }
  }
  while (at < old.length) out.push(old[at++]);
  return out.join('\n');
}
const start = (h) => +((h.head || '').match(/^@@ -(\d+)/) || [0, 1])[1] || 1;

// ---------- reading files the way their language does ----------
const stripJs = (t) => t
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
  .replace(/`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`/g, (m) => '`' + (m.match(/\$\{[^}]*\}/g) || []).join(' ') + '`')
  .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""');
const isModule = (t) => /^\s*(import\s[\w{*'"]|import\s*\{|export\s)/m.test(t || '');

function jsImports(text) {
  const out = []; // { spec, names: [..] | null (side effect / namespace = anything), line }
  const t = (text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '');
  for (const m of t.matchAll(/(?:^|[;\n])\s*import\s+(type\s+)?([\s\S]*?)\s+from\s*['"]([^'"]+)['"]/g)) {
    const clause = m[2], names = [];
    let bound = [];
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) for (const part of braces[1].split(',')) { const [a, b] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/); if (a) { names.push(a.trim()); bound.push((b || a).trim()); } }
    const def = clause.replace(/\{[\s\S]*\}/, '').replace(/\*\s+as\s+\w+/, '').replace(/,/g, ' ').trim();
    if (def && /^[A-Za-z_$][\w$]*$/.test(def)) bound.push(def);
    const ns = clause.match(/\*\s+as\s+([\w$]+)/); if (ns) bound.push(ns[1]);
    out.push({ spec: m[3], names: m[1] ? [] : names, bound, type: !!m[1] });
  }
  for (const m of t.matchAll(/(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g)) out.push({ spec: m[1], names: [], bound: [] });
  for (const m of t.matchAll(/(?:^|[;\n])\s*export\s+(?:\*(?:\s+as\s+\w+)?|\{([^}]*)\})\s*from\s*['"]([^'"]+)['"]/g)) out.push({ spec: m[2], names: m[1] ? m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean) : [], bound: [] });
  for (const m of t.matchAll(/\b(?:import\s*\(|require\s*\()\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ spec: m[1], names: [], bound: [] });
  return out;
}
function jsExports(text) {
  const t = text || '', out = new Set();
  if (/\bmodule\.exports\b|\bexports\.\w+\s*=/.test(t) || /^\s*export\s+\*\s+from/m.test(t)) out.add('*');
  for (const m of t.matchAll(/^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]);
  for (const m of t.matchAll(/^\s*export\s+(?:const|let|var)\s*\{([^}]*)\}/gm)) for (const p of m[1].split(',')) { const n = p.split(':').pop().trim().split('=')[0].trim(); if (n) out.add(n); }
  for (const m of t.matchAll(/^\s*export\s*\{([^}]*)\}(?!\s*from)/gm)) for (const p of m[1].split(',')) { const n = p.trim().split(/\s+as\s+/).pop().replace(/^type\s+/, '').trim(); if (n) out.add(n); }
  for (const m of t.matchAll(/^\s*export\s*\{([^}]*)\}\s*from/gm)) for (const p of m[1].split(',')) { const n = p.trim().split(/\s+as\s+/).pop().trim(); if (n) out.add(n); }
  if (/^\s*export\s+default\b/m.test(t)) out.add('default');
  return out;
}
// Names a script defines at its top level (no indentation), or a module imports.
function jsTopDefs(text) {
  const out = new Set();
  for (const m of (text || '').matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|(?:const|let|var|class)\s+([A-Za-z_$][\w$]*))/gm)) out.add(m[1] || m[2]);
  for (const m of (text || '').matchAll(/^(?:export\s+)?(?:const|let|var)\s*[{[]([^=]*)[}\]]\s*=/gm)) for (const p of m[1].split(',')) { const n = p.split(':').pop().trim().split('=')[0].replace(/^\.\.\./, '').trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) out.add(n); }
  for (const i of jsImports(text)) for (const b of i.bound) out.add(b);
  return out;
}
// Identifiers the code reads (not property names after a dot, not object keys).
function jsUses(text) {
  const out = new Set(), t = stripJs(text || '');
  for (const m of t.matchAll(/(?<![\w$.]|\?\.)([A-Za-z_$][\w$]*)(?!\s*:(?!:)|[\w$])/g)) out.add(m[1]);
  return out;
}
function pyDefs(text) { const out = new Set(); for (const m of (text || '').matchAll(/^(?:async\s+)?(?:def|class)\s+(\w+)|^(\w+)\s*(?::[^=\n]*)?=/gm)) out.add(m[1] || m[2]); for (const m of (text || '').matchAll(/^from\s+\S+\s+import\s+\(?([^)\n]+)/gm)) for (const p of m[1].split(',')) out.add(p.trim().split(/\s+as\s+/).pop()); for (const m of (text || '').matchAll(/^import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)) out.add(m[2] || m[1].split('.')[0]); return out; }
function pyImports(text) { const out = []; for (const m of (text || '').matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+\(?([^)\n]+)/gm)) out.push({ mod: m[1], names: m[2].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter((x) => x && x !== '*') }); for (const m of (text || '').matchAll(/^\s*import\s+([\w.]+)/gm)) out.push({ mod: m[1], names: [] }); return out; }
// Swift and Go share names across the files of one module or package without importing them.
function typedDefs(text, lang) {
  const out = new Set(), t = (text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '');
  const re = lang === 'swift'
    ? /^(?:(?:public|private|fileprivate|internal|open|final|@\w+(?:\([^)]*\))?)\s+)*(?:class|struct|enum|protocol|actor|typealias|func|let|var)\s+([A-Za-z_]\w*)/gm
    : /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+|var\s+|const\s+)([A-Za-z_]\w*)/gm;
  for (const m of t.matchAll(re)) if (!(lang === 'go' && /^func\s+\(/.test(m[0]))) out.add(m[1]);
  return out;
}
function typedUses(text) { const out = new Set(), t = (text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '').replace(/"(?:\\.|[^"\\\n])*"/g, '""'); for (const m of t.matchAll(/(?<![\w.])([A-Za-z_]\w*)\b/g)) out.add(m[1]); return out; }

// Files a page, stylesheet or template points at. A name built from a variable ({% include svg/{{ x }}.svg %})
// can't be checked, so it's left out rather than read as the folder before it.
export function pageRefs(text, file) {
  const out = []; const t = text || '';
  const add = (spec, why, kind = 'file') => { if (!spec || /^(https?:|\/\/|data:|mailto:|tel:|#|\{\{|\{%|javascript:)/i.test(spec)) return; out.push({ spec: spec.split(/[?#]/)[0], why, kind }); };
  if (HTMLISH.test(file) || SFC.test(file) || JS.test(file)) {
    for (const m of t.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) add(m[1], 'loads');
    for (const m of t.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.(?:css|js|mjs|woff2?|png|svg|ico|webmanifest|json))["']/gi)) add(m[1], 'loads');
    for (const m of t.matchAll(/<(?:img|source|video|audio)\b[^>]*\bsrc=["']([^"']+)["']/gi)) add(m[1], 'shows');
    for (const m of t.matchAll(/\bsrcset=["']([^"']+)["']/gi)) for (const p of m[1].split(',')) add(p.trim().split(/\s+/)[0], 'shows');
    for (const m of t.matchAll(/\{\{\s*["']([^"']+)["']\s*\|\s*(?:relative_url|absolute_url)/g)) add(m[1].startsWith('/') ? m[1] : '/' + m[1], 'links');
    for (const m of t.matchAll(/\{%-?\s*include\s+([\w./-]+)(?=\s|-?%\})/g)) add('_includes/' + m[1], 'includes', 'include');
    for (const m of t.matchAll(/\{%-?\s*include_relative\s+([\w./-]+)(?=\s|-?%\})/g)) add(m[1], 'includes');
    for (const m of t.matchAll(/\{%-?\s*link\s+([\w./ -]+?)\s*-?%\}/g)) add('/' + m[1], 'links to');
    for (const m of t.matchAll(/\bsite\.data\.([\w-]+)/g)) add(m[1], 'reads', 'data');
    const fm = t.match(/^---\n([\s\S]*?)\n---/);
    if (fm) { const l = fm[1].match(/^layout:\s*["']?([\w./-]+)["']?\s*$/m); if (l && l[1] !== 'null' && l[1] !== 'none') add(l[1], 'uses layout', 'layout'); }
  }
  if (STYLE.test(file) || HTMLISH.test(file) || SFC.test(file)) {
    for (const m of t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1], 'shows');
    if (STYLE.test(file)) for (const m of t.matchAll(/@(?:import|use|forward)\s+["']([^"']+)["']/g)) add(m[1], 'imports', 'sass');
  }
  return out;
}

// ---------- the project ----------
function profileOf(paths) {
  const has = (re) => paths.some((p) => re.test(p));
  return {
    jekyll: has(/^_config\.ya?ml$/),
    next: has(/^next\.config\.\w+$/) || has(/^(src\/)?app\/.*(page|layout)\.[jt]sx?$/),
    publicRoot: has(/^public\/index\.html$/) ? 'public/' : has(/^(next\.config|vite\.config)\.\w+$/) ? 'public/' : '',
  };
}

/**
 * ctx: { head: Map(path -> HEAD text | null), work: Map(path -> working text | null) for changed files,
 *        tree: Set(paths at HEAD), working: Set(paths in the working tree), hunksOf: Map(path -> hunks) }
 * groups: [{ id, files: [path], hunks?: { path: [hunkId] } }]
 * Returns Map("a>b" -> Set(reasons)), like the old pushNeeds.
 */
export function groupNeeds(ctx, groups, opts = {}) {
  const changed = ctx.files || [...ctx.work.keys()];
  const prof = profileOf([...ctx.working]);
  // Which group owns each changed file or chunk.
  const owner = (p, hunk) => groups.findIndex((g) => (g.files || []).includes(p) && (!g.hunks?.[p] || hunk == null || g.hunks[p].includes(hunk)));
  const unitsOf = groups.map(() => new Map()); // path -> 'all' | [hunks]
  // States given from outside (the cart): a file can be changed by both sides, so each group owns all its files.
  if (ctx.stateText) groups.forEach((g, k) => { for (const p of g.files || []) unitsOf[k].set(p, 'all'); });
  else for (const p of changed) {
    const hs = ctx.hunksOf.get(p);
    const split = hs?.length && groups.some((g) => g.hunks?.[p]);
    if (!split) { const k = owner(p); if (k >= 0) unitsOf[k].set(p, 'all'); continue; }
    for (const h of hs) { const k = owner(p, h.id); if (k < 0) continue; const cur = unitsOf[k].get(p); if (cur !== 'all') unitsOf[k].set(p, [...(cur || []), h]); }
  }
  // A state = a set of groups applied on HEAD.
  const memo = new Map();
  const textIn = (p, set) => {
    if (ctx.stateText) return ctx.stateText(p, set);
    if (!ctx.work.has(p)) return undefined; // unchanged: same everywhere
    const key = p + '\0' + set.join(',');
    if (memo.has(key)) return memo.get(key);
    let all = false; const hs = [];
    for (const k of set) { const u = unitsOf[k].get(p); if (u === 'all') all = true; else if (u) hs.push(...u); }
    const total = ctx.hunksOf.get(p)?.length || 0;
    const v = all || (total && hs.length === total) ? ctx.work.get(p) : hs.length ? applyHunks(ctx.head.get(p), hs) : ctx.head.get(p);
    memo.set(key, v);
    return v;
  };
  const ALL = groups.map((_, k) => k);
  const exists = (p, set) => { const t = textIn(p, set); return t === undefined ? ctx.working.has(p) || ctx.tree.has(p) : t !== null; };
  const resolveJs = (from, spec, set) => {
    let base;
    if (spec.startsWith('.')) base = P.normalize(P.join(P.dirname(from), spec));
    else if (spec.startsWith('/')) base = (prof.publicRoot && !from.startsWith(prof.publicRoot) ? '' : prof.publicRoot) + spec.slice(1);
    else if (/^[@~]\//.test(spec)) base = spec.slice(2);
    else return null;
    const cands = [base, ...['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.vue', '.svelte', '.json', '.css', '.scss'].map((e) => base + e), ...['index.js', 'index.ts', 'index.tsx', 'index.jsx', 'index.mjs'].map((e) => base + '/' + e)];
    if (/^[@~]\//.test(spec)) cands.push(...cands.map((c) => 'src/' + c));
    // a TypeScript file imports ./x.js meaning ./x.ts
    if (/\.js$/.test(base)) cands.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'));
    for (const c of cands) if (exists(c, set)) return c;
    return { missing: cands.find((c) => ctx.work.has(c) || ctx.working.has(c) || ctx.tree.has(c)) || base };
  };
  const resolvePage = (from, spec, kind, set) => {
    let cands;
    if (kind === 'include') cands = [spec];
    else if (kind === 'layout') cands = ['_layouts/' + spec + '.html', '_layouts/' + spec];
    else if (kind === 'data') cands = ['yml', 'yaml', 'json', 'csv', 'tsv'].map((e) => `_data/${spec}.${e}`);
    else if (kind === 'sass') {
      if (/^(sass:|~|https?:)/.test(spec) || !/^[\w./-]+$/.test(spec)) return true;
      const dirs = [P.dirname(from), '_sass', 'assets/css', 'src/styles', 'styles'], names = [];
      for (const d of dirs) { const b = P.normalize(P.join(d, spec)), dn = P.dirname(b), bn = P.basename(b); for (const pre of ['', '_']) for (const e of ['', '.scss', '.sass', '.css']) names.push(P.join(dn, pre + bn + e)); names.push(P.join(b, '_index.scss')); }
      cands = names;
    } else {
      const s = decodeURI(spec);
      const root = s.startsWith('/') ? (prof.jekyll ? '' : from.startsWith('public/') || prof.publicRoot ? 'public/' : '') : P.dirname(from) + '/';
      const b = P.normalize(root + s.replace(/^\//, ''));
      cands = [b, b.replace(/^public\//, ''), b + '/index.html', b + '.html'];
      if (prof.jekyll && /\.css$/.test(b)) cands.push(b.replace(/\.css$/, '.scss'), b.replace(/\.css$/, '.sass'));
    }
    for (const c of cands) if (exists(c, set)) return c;
    return { missing: cands.find((c) => ctx.work.has(c)) || cands[0] };
  };
  const pkgDeps = (set) => {
    const t = textIn('package.json', set);
    if (t === undefined) return null; // unchanged: not a question
    try { const j = JSON.parse(t || '{}'); return new Set(Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.peerDependencies, ...j.optionalDependencies })); } catch { return null; }
  };

  // Everything one file's text asks of the rest of the project, as checks to run in a state.
  const checksFor = (f, text) => {
    const out = [];
    if (text == null) return out;
    if (JS.test(f) || SFC.test(f)) {
      const mod = isModule(text) || /\.(mjs|mts|tsx?|vue|svelte|astro)$/.test(f);
      for (const i of jsImports(text)) {
        if (/^(node:|bun:|virtual:|https?:)/.test(i.spec)) continue;
        if (!/^[./@~]/.test(i.spec) || (/^@[^/]/.test(i.spec))) {
          const pkg = i.spec.startsWith('@') ? i.spec.split('/').slice(0, 2).join('/') : i.spec.split('/')[0];
          if (NODE_BUILTIN.has(pkg)) continue;
          out.push({ why: `imports ${pkg}`, ok: (s) => { const d = pkgDeps(s); return !d || d.has(pkg); }, about: 'package.json' });
          continue;
        }
        out.push({
          why: `imports ${P.basename(i.spec)}`,
          ok: (s) => { const r = resolveJs(f, i.spec, s); return !!r && !r.missing; },
          about: (s) => { const r = resolveJs(f, i.spec, ALL); return typeof r === 'string' ? r : r?.missing; },
        });
        for (const n of i.names) {
          if (n === 'default' || n === '*') continue;
          out.push({
            why: `imports ${n} from ${P.basename(i.spec)}`,
            ok: (s) => { const r = resolveJs(f, i.spec, s); if (!r || r.missing) return true; const t = textIn(r, s); if (t === undefined || !JS.test(r)) return true; const ex = jsExports(t); return ex.has('*') || ex.has(n); },
            about: () => { const r = resolveJs(f, i.spec, ALL); return typeof r === 'string' ? r : null; },
          });
        }
      }
      // A name this file reads that it (or, for classic scripts, the page) defines somewhere in your work.
      out.push({ kind: 'names', mod });
    }
    if (/\.py$/.test(f)) {
      for (const i of pyImports(text)) {
        const rel = i.mod.startsWith('.'), m = i.mod.replace(/^\.+/, '').replace(/\./g, '/');
        const base = rel ? P.join(P.dirname(f), m) : m;
        const cands = [base + '.py', base + '/__init__.py', P.join(P.dirname(f), m) + '.py'];
        const local = cands.find((c) => ctx.work.has(c) || ctx.working.has(c) || ctx.tree.has(c));
        if (!local) continue;
        out.push({ why: `imports ${i.mod}`, ok: (s) => cands.some((c) => exists(c, s)), about: () => local });
        for (const n of i.names) out.push({ why: `imports ${n} from ${i.mod}`, ok: (s) => { const t = textIn(local, s); return t === undefined || t === null || pyDefs(t).has(n); }, about: () => local });
      }
    }
    if (/\.(swift|go)$/.test(f)) out.push({ kind: 'typed', lang: f.endsWith('.swift') ? 'swift' : 'go' });
    for (const r of pageRefs(text, f)) {
      if (r.kind === 'file' && !ASSET.test(r.spec) && !/\.(css|s[ac]ss|m?js|html?)$/i.test(r.spec)) continue;
      if ((r.kind === 'include' || r.kind === 'layout' || r.kind === 'data') && !prof.jekyll) continue;
      const shown = r.kind === 'data' ? `site.data.${r.spec}` : r.kind === 'layout' ? `the ${r.spec} layout` : P.basename(r.spec);
      out.push({ why: `${r.why} ${shown}`, ok: (s) => { const x = resolvePage(f, r.spec, r.kind, s); return x === true || typeof x === 'string'; }, about: () => { const x = resolvePage(f, r.spec, r.kind, ALL); return typeof x === 'string' ? x : x?.missing; } });
    }
    if (f === 'package.json') {
      try {
        const j = JSON.parse(text);
        for (const [name, cmd] of Object.entries(j.scripts || {})) for (const m of String(cmd).matchAll(/(?:^|\s)(?:node|bun|tsx|ts-node|bash|sh|python3?)\s+([\w./-]+\.\w+)/g)) out.push({ why: `runs ${m[1]} (npm run ${name})`, ok: (s) => exists(P.normalize(m[1]), s), about: () => P.normalize(m[1]) });
        for (const m of [j.main, ...(typeof j.bin === 'string' ? [j.bin] : Object.values(j.bin || {}))].filter(Boolean)) out.push({ why: `starts at ${m}`, ok: (s) => exists(P.normalize(m), s), about: () => P.normalize(m) });
      } catch {}
    }
    // Next.js: the page asks an API route that only your work adds.
    if (prof.next && (JS.test(f))) for (const m of text.matchAll(/\bfetch\(\s*[`'"](\/api\/[\w/-]+)/g)) {
      const r = m[1].replace(/\/$/, '');
      const cands = ['app', 'src/app'].flatMap((d) => ['ts', 'js'].map((e) => `${d}${r}/route.${e}`)).concat(['pages', 'src/pages'].flatMap((d) => ['ts', 'js'].map((e) => `${d}${r}.${e}`)));
      if (!cands.some((c) => ctx.work.has(c))) continue;
      out.push({ why: `calls ${r}`, ok: (s) => cands.some((c) => exists(c, s)), about: () => cands.find((c) => ctx.work.has(c)) });
    }
    return out;
  };

  // Names: a module reads a name its own file defines or imports only in your work; a classic script
  // reads a global another classic script defines only in your work; Swift and Go share a module's names.
  const classic = changed.filter((p) => JS.test(p) && !/\.(mjs|mts|tsx?)$/.test(p) && !isModule(ctx.work.get(p)) && !isModule(ctx.head.get(p)));
  const definedBy = (p, t, kind) => (kind === 'typed' ? typedDefs(t, p.endsWith('.swift') ? 'swift' : 'go') : jsTopDefs(t));
  const nameChecks = (f, ch, set) => {
    const broken = [];
    const text = textIn(f, set);
    if (text == null) return broken;
    const scope = ch.kind === 'typed'
      ? changed.filter((p) => (ch.lang === 'swift' ? p.endsWith('.swift') : p.endsWith('.go') && P.dirname(p) === P.dirname(f)))
      : ch.mod ? [f] : classic.includes(f) ? classic : [f];
    const inSet = new Set(), inAll = new Map();
    for (const p of scope) {
      for (const x of definedBy(p, textIn(p, set) || '', ch.kind)) inSet.add(x);
      for (const x of definedBy(p, textIn(p, ALL) || '', ch.kind)) if (!inAll.has(x)) inAll.set(x, p);
    }
    const uses = ch.kind === 'typed' ? typedUses(text) : jsUses(text);
    // Only a use this state adds, or one left behind after a definition it had at HEAD went away:
    // a local variable that happens to share a new top-level name was there all along.
    const atHead = new Set(); for (const p of scope) for (const x of definedBy(p, ctx.head.get(p) || '', ch.kind)) atHead.add(x);
    const headText = ctx.head.get(f) || '';
    for (const x of uses) {
      if (inSet.has(x) || !inAll.has(x) || JS_GLOBAL.has(x) || x.length < 3) continue;
      if (!atHead.has(x) && countUses(text, x) <= countUses(headText, x)) continue;
      broken.push({ name: x, where: inAll.get(x) });
    }
    return broken;
  };

  const needs = new Map();
  const detail = [];
  const need = (a, b, why, file, about) => { if (a === b) return; const k = a + '>' + b; if (!needs.has(k)) needs.set(k, new Set()); if (needs.get(k).size < 6) needs.get(k).add(why); detail.push({ a, b, why, file, about }); };
  const touching = (p) => ALL.filter((k) => unitsOf[k].has(p));
  const fixers = (g, test, about) => {
    // the one other group that makes it work, or every group that changes what it's about
    const cand = about ? touching(about).filter((k) => k !== g) : ALL.filter((k) => k !== g);
    const single = cand.filter((h) => test([g, h].sort((a, b) => a - b)));
    if (single.length) return single.slice(0, 1).concat(single.length > 1 && cand.length <= 3 ? single.slice(1) : []);
    return test(ALL) ? cand.filter((h) => !test([g])) : [];
  };
  // What's broken in file f in a state: each failing check, by its reason, with what it's about.
  const brokenMemo = new Map();
  const brokenIn = (f, set) => {
    const key = f + '\0' + set.join(',');
    if (brokenMemo.has(key)) return brokenMemo.get(key);
    const out = new Map();
    for (const ch of checksFor(f, textIn(f, set))) {
      if (ch.kind === 'names' || ch.kind === 'typed') { for (const b of nameChecks(f, ch, set)) out.set(`uses ${b.name}`, b.where); continue; }
      if (!ch.ok(set)) out.set(ch.why, typeof ch.about === 'function' ? ch.about() : ch.about);
    }
    brokenMemo.set(key, out);
    return out;
  };
  const sorted = (a) => [...a].sort((x, y) => x - y);
  // The files f's checks can point at: a group touching none of them (nor f) can't break f.
  const depsOf = (f) => {
    const out = new Set();
    for (const ch of [...checksFor(f, textIn(f, ALL)), ...checksFor(f, ctx.head.get(f))]) {
      if (ch.kind === 'names') { for (const p of ch.mod ? [f] : classic.includes(f) ? classic : [f]) out.add(p); continue; }
      if (ch.kind === 'typed') { for (const p of changed) if (ch.lang === 'swift' ? p.endsWith('.swift') : p.endsWith('.go')) out.add(p); continue; }
      const a = typeof ch.about === 'function' ? ch.about() : ch.about; if (a) out.add(a);
    }
    if (f === 'package.json' || /lock/.test(f)) out.add('package.json');
    return [...out];
  };
  for (const f of changed) {
    const inAll = brokenIn(f, ALL);
    const deps = depsOf(f);
    for (const g of ALL) {
      const mine = unitsOf[g].has(f);
      if (!mine && !deps.some((p) => unitsOf[g].has(p))) continue;
      const alone = brokenIn(f, [g]);
      for (const [why, about] of alone) {
        if (inAll.has(why)) {
          // broken either way: not about pushing this one alone, but worth a heads-up when this group did it
          if (opts.soft && (mine || (about && unitsOf[g].has(about))) && !brokenIn(f, []).has(why)) detail.push({ a: g, b: null, why, file: f, about: about || null, soft: true });
          continue;
        }
        // its own files, or a file it changes that another file still leans on
        if (!mine && !(about && unitsOf[g].has(about))) continue;
        if (!mine && brokenIn(f, []).has(why)) continue; // already broken before any of your work
        const cand = ALL.filter((h) => h !== g && (unitsOf[h].has(f) || (about && unitsOf[h].has(about))));
        const fix = cand.filter((h) => !brokenIn(f, sorted([g, h])).has(why));
        for (const h of (fix.length ? fix : cand).slice(0, 3)) need(g, h, why, f, about);
      }
    }
  }
  // package.json and its lock file go out together, or an install from a clean checkout fails.
  const lock = changed.find((p) => /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(p));
  if (lock && ctx.work.has('package.json')) {
    const depsOf = (s) => { try { const j = JSON.parse(textIn('package.json', s) || '{}'); return JSON.stringify([j.dependencies, j.devDependencies, j.optionalDependencies]); } catch { return ''; } };
    const head = depsOf([]);
    for (const g of touching('package.json')) if (depsOf([g]) !== head) for (const h of touching(lock)) if (h !== g) { need(g, h, `changes dependencies; ${lock} has to match`, 'package.json', lock); need(h, g, `${lock} matches dependencies in package.json`, lock, 'package.json'); }
  }
  needs.detail = detail;
  return needs;
}
const countUses = (t, x) => (stripJs(t).match(new RegExp(`(?<![\\w$.])${x.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) || []).length;
const jsOrTypedUses = (ch, t) => (ch.kind === 'typed' ? typedUses(t || '') : jsUses(t || ''));

/** Reads what groupNeeds needs from git: HEAD and working text of every changed file, and the trees. */
export async function readSafetyContext(git, dir, files, readFile) {
  const head = new Map(), work = new Map(), hunksOf = new Map();
  const [treeOut, listOut] = await Promise.all([
    git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']).catch(() => ''),
    git(dir, ['ls-files', '-co', '--exclude-standard']).catch(() => ''),
  ]);
  const tree = new Set(treeOut.split('\n').filter(Boolean)), working = new Set(listOut.split('\n').filter(Boolean));
  const textual = (p) => !/\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp4|webm|mov|mp3|wav|ogg|pdf|zip|gz|lockb)$/i.test(p);
  await Promise.all(files.map(async (f) => {
    const p = f.path;
    if (f.hunks?.length) hunksOf.set(p, f.hunks);
    if (!textual(p)) { head.set(p, tree.has(p) ? '' : null); work.set(p, f.status === 'D' ? null : ''); return; }
    const h = tree.has(f.from || p) ? await git(dir, ['show', `HEAD:${f.from || p}`]).catch(() => null) : null;
    head.set(p, h && h.length < 1.5e6 ? h : h == null ? null : '');
    work.set(p, f.status === 'D' ? null : readFile(p));
    if (f.from && f.from !== p) { head.set(f.from, h); work.set(f.from, null); }
  }));
  return { head, work, tree, working, hunksOf };
}


// One file's diff as chunks you can pick from: { id, head, all } (id = the chunk's own lines, so it
// survives other edits nearby).
export function diffHunks(diff) {
  const out = []; let cur = null;
  for (const l of String(diff || '').split('\n')) {
    if (l.startsWith('@@')) { cur = { head: l, all: [] }; out.push(cur); continue; }
    if (!cur || l.startsWith('diff ') || l.startsWith('index ') || l.startsWith('--- ') || l.startsWith('+++ ')) { if (l.startsWith('diff ')) cur = null; continue; }
    if (l === '' ) continue;
    cur.all.push(l);
  }
  for (const h of out) { while (h.all.length && h.all[h.all.length - 1] === '') h.all.pop(); h.id = crypto.createHash('sha1').update(h.all.join('\n')).digest('hex').slice(0, 10); }
  return out;
}

// ---------- the cart: would what you push still work without what isn't committed? ----------
// The same question with two "groups": everything the push sends (upstream -> HEAD) and everything
// still uncommitted (HEAD -> your working tree). Broken at HEAD but fine in your working tree means
// the push leaves out a piece it needs. Broken in both, and only since these commits, is a heads-up.
// Files the push doesn't touch that use a name it removes are read too.
const TEXTUAL = (p) => !/\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp4|webm|mov|mp3|wav|ogg|pdf|zip|gz|lockb)$/i.test(p);
export async function pushSafety(git, dir, commits, readFile, opts = {}) {
  const out = new Map();
  if (!commits.length) return out;
  const oldest = commits[commits.length - 1].sha;
  const base = opts.base || (await git(dir, ['rev-parse', '--verify', '-q', `${oldest}^`]).catch(() => '')).trim();
  const lines = (s) => s.split('\n').filter(Boolean);
  const [pushedOut, statusOut, treeOut, listOut, ...perCommit] = await Promise.all([
    base ? git(dir, ['diff', '--name-only', '--no-renames', base, 'HEAD']).catch(() => '') : git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']).catch(() => ''),
    git(dir, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames']).catch(() => ''),
    git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']).catch(() => ''),
    git(dir, ['ls-files', '-co', '--exclude-standard']).catch(() => ''),
    ...commits.map((c) => git(dir, ['show', '--format=', '--name-only', '--no-renames', c.sha]).catch(() => '')),
  ]);
  const pushed = new Set(lines(pushedOut));
  const pending = new Set(statusOut.split('\0').filter(Boolean).map((e) => e.slice(3)));
  const tree = new Set(lines(treeOut)), working = new Set(lines(listOut));
  if (!pushed.size) return out;
  // Code at HEAD outside the push that still names something the push removes.
  const removed = new Set();
  if (base) {
    const d = await git(dir, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base, 'HEAD', '--', ...[...pushed].filter((p) => JS.test(p) || /\.py$/.test(p))]).catch(() => '');
    for (const l of d.split('\n')) {
      if (l[0] !== '-' || l.startsWith('---')) continue;
      const m = l.slice(1).match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)|def\s+(\w+))/);
      const x = m && (m[1] || m[2] || m[3]); if (x && x.length > 3) removed.add(x);
    }
  }
  const extra = new Set();
  if (removed.size && removed.size < 300) {
    const args = ['grep', '-l', '-w', '-F', '-I'];
    for (const x of removed) args.push('-e', x);
    for (const p of lines(await git(dir, [...args, 'HEAD', '--']).catch(() => ''))) { const q = p.replace(/^HEAD:/, ''); if (!pushed.has(q) && !pending.has(q) && (JS.test(q) || /\.py$/.test(q))) extra.add(q); }
  }
  const files = [...new Set([...pushed, ...pending, ...[...extra].slice(0, 60)])];
  const show = (rev, p) => (rev ? git(dir, ['show', `${rev}:${p}`]).catch(() => null) : Promise.resolve(null));
  const texts = new Map(); // p -> [base, HEAD, working]
  await Promise.all(files.map(async (p) => {
    if (!TEXTUAL(p)) { texts.set(p, [base && pushed.has(p) ? '' : tree.has(p) ? '' : null, tree.has(p) ? '' : null, working.has(p) ? '' : null]); return; }
    const [b, h] = await Promise.all([pushed.has(p) ? show(base, p) : null, tree.has(p) ? show('HEAD', p) : null]);
    const head = h != null && h.length < 1.5e6 ? h : h == null ? null : '';
    const was = pushed.has(p) ? (b != null && b.length < 1.5e6 ? b : b == null ? null : '') : head;
    let now = head;
    if (pending.has(p)) { const r = readFile(p); now = r == null ? null : r.length < 1.5e6 ? r : ''; }
    texts.set(p, [was, head, now]);
  }));
  const ctx = {
    files: files.filter((p) => texts.has(p)),
    head: new Map([...texts].map(([p, t]) => [p, t[0]])),
    work: new Map([...texts].map(([p, t]) => [p, t[2]])),
    tree: new Set([...tree].filter((p) => !texts.has(p))), working: new Set([...working, ...tree]),
    hunksOf: new Map(),
    stateText: (p, set) => { const t = texts.get(p); if (!t) return undefined; return set.length === 0 ? t[0] : set.length === 2 ? t[2] : set[0] === 0 ? t[1] : (pending.has(p) ? t[2] : t[0]); },
  };
  const groups = [{ id: 'push', files: files.filter((p) => pushed.has(p) || extra.has(p)) }, { id: 'work', files: files.filter((p) => pending.has(p)) }];
  const needs = groupNeeds(ctx, groups, { soft: true });
  // Which outgoing commit carries each problem: the newest one that touched the file (or what it's about).
  const touched = commits.map((c, i) => new Set(lines(perCommit[i] || '')));
  const carrier = (...ps) => { for (const p of ps) { if (!p) continue; const i = touched.findIndex((s) => s.has(p)); if (i >= 0) return commits[i].sha; } return commits[0].sha; };
  const phrase = (d) => {
    if (d.about && !pending.has(d.about) && pending.has(d.file) && d.file !== d.about) return `${d.why}; the change in ${d.file} that stops that isn’t committed yet`;
    const m = d.why.match(/^uses (\S+)$/);
    if (m && d.about === d.file) return `uses ${m[1]}, but the change in ${d.file} that brings it in isn’t committed yet`;
    if (m) return `uses ${m[1]}, which only your uncommitted ${d.about} adds`;
    if (/^imports [^ ]+$/.test(d.why) && d.about) return `imports ${d.about}, which isn’t committed yet`;
    if (/ from /.test(d.why) && d.about) return `${d.why}, which only your uncommitted ${d.about} has`;
    return `${d.why}, which isn’t committed yet`;
  };
  const add = (sha, o) => { const l = out.get(sha) || out.set(sha, []).get(sha); if (l.length < 4 && !l.some((x) => x.why === o.why)) l.push(o); };
  for (const d of needs.detail) {
    if (d.a !== 0) continue;
    if (d.soft) add(carrier(d.about, d.file), { kind: 'gone', soft: true, name: d.why, file: d.file, why: `${d.file} ${d.why}, which isn’t there any more` });
    else if (d.b === 1) add(carrier(d.file, d.about), { kind: d.why.startsWith('uses ') ? 'name' : 'file', name: d.why, file: d.about || d.file, why: phrase(d) });
  }
  // What would fix each one: the missing file itself, or, for a file you've also changed in other ways,
  // just the chunk that brings the missing piece in (so the rest of your work stays out of that commit).
  const hunkCache = new Map();
  const hunksOfPending = async (p) => {
    if (!hunkCache.has(p)) hunkCache.set(p, git(dir, ['diff', '-U3', '--no-color', '--no-ext-diff', 'HEAD', '--', p]).then(diffHunks).catch(() => []));
    return hunkCache.get(p);
  };
  for (const d of needs.detail) {
    // the missing piece, or (a removal) the uncommitted change that stops this file needing it
    const p = d.about && pending.has(d.about) ? d.about : pending.has(d.file) ? d.file : null;
    if (d.a !== 0 || d.b !== 1 || d.soft || !p) continue;
    const sha = carrier(d.file, d.about), risk = (out.get(sha) || []).find((x) => x.name === d.why && !x.soft);
    if (!risk || risk.fix) continue;
    if (!tree.has(p) || !TEXTUAL(p) || texts.get(p)?.[2] == null) { risk.fix = { path: p, whole: true }; continue; }
    const hs = (await hunksOfPending(p)).slice(0, 40);
    if (hs.length <= 1) { risk.fix = { path: p, whole: true, hunks: hs.length }; continue; }
    const small = [...hs].sort((a, b) => a.all.length - b.all.length);
    const only = [...new Set([d.file, p])];
    for (const h of small) {
      const t = texts.get(p), withH = applyHunks(t[1], [{ ...h, lines: h.all }]);
      const sub = { ...ctx, files: only, stateText: (q, set) => (q === p && set.length === 2 ? withH : ctx.stateText(q, set)) };
      const n = groupNeeds(sub, [{ id: 'push', files: only.filter((q) => groups[0].files.includes(q)) }, { id: 'work', files: only.filter((q) => groups[1].files.includes(q)) }], {});
      if (n.detail.some((x) => x.a === 0 && x.b === 1 && x.why === d.why)) { risk.fix = { path: p, hunk: h.id, hunks: hs.length }; break; }
    }
    if (!risk.fix) risk.fix = { path: p, whole: true, hunks: hs.length };
  }
  for (const [, l] of out) l.sort((a, b) => !!a.soft - !!b.soft);
  return out;
}
