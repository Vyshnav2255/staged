// What a chunk defines, uses and imports, and the define/use links between chunks (defineUseLinks).
// Moved verbatim from commit.mjs.
import path from 'node:path';
import { isAsset } from '../writer.mjs';
import { readDiff, langOf, SYNTAX } from '../syntax.mjs';
import { STOPWORDS, DOM_API, LOCK_FILE, isTestPath, CODE_FILE } from './shared.mjs';

// ---------- grouping ----------
const NOT_COLLECTIONS = new Set(['includes', 'sass', 'layouts', 'data', 'plugins', 'site', 'drafts_unused', 'config']);
const WEAK_STEMS = new Set(['index', 'main', 'style', 'styles', 'app', 'site', 'base', 'readme', 'package', 'config', 'utils', 'helpers', 'types', 'vyshnav', 'global', 'globals', 'theme', 'variables', 'mixins', 'skill']);

const stemOf = (p) => path.basename(p).toLowerCase().replace(/^[_.]+/, '').replace(/(\.[a-z0-9]+)+$/i, '');

function collectionOf(p) {
  const segs = p.split('/');
  if (segs.length > 1 && segs[0].startsWith('_')) {
    const name = segs[0].slice(1).toLowerCase();
    if (!NOT_COLLECTIONS.has(name)) return name;
  }
  if (segs.length > 2 && /^(images?|img|assets)$/i.test(segs[0])) return segs[1].toLowerCase();
  return null;
}

const GENERIC_EXPORTS = new Set('list words kindof isasset commondir topicof nameof'.split(' '));
function exportsOf(text) {
  const out = new Set();
  const add = (name) => { if (name.length >= 4 && !GENERIC_EXPORTS.has(name.toLowerCase())) out.add(name); };
  for (const m of text.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]{3,})/g)) add(m[1]);
  for (const m of text.matchAll(/\bexport\s*\{([^}]+)\}/g)) for (const x of m[1].split(',')) add(x.trim().split(/\s+as\s+/).pop());
  return [...out];
}
function addedText(f) {
  return (f.diff || '').split('\n').filter((l) => l.startsWith('+')).join('\n');
}
// Does this change's added text declare x: a function, a const, a module-level NAME = …
function definesNameIn(f, x) { return (f.diff || '').split('\n').some((l) => l[0] === '+' && (definitionsIn(l.slice(1), false).includes(x) || new RegExp('^\\+' + x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?::[^=]+)?=[^=]').test(l))); }
// The comment lines among a change's added lines: a // line or tail, and everything inside /* … */.
function commentsIn(added) {
  const out = []; let open = false;
  for (const raw of added.split('\n')) {
    const l = raw.replace(/^\+/, '');
    if (open) { out.push(l); if (l.includes('*/')) open = false; continue; }
    if (/\/\*/.test(l)) { out.push(l.slice(l.indexOf('/*'))); if (!l.slice(l.indexOf('/*') + 2).includes('*/')) open = true; continue; }
    const m = l.match(/(?:^|\s)\/\/\s.*$/); if (m) out.push(m[0]);
  }
  return out;
}
function introducedHooks(f) {
  // data-* attributes and class names a change introduces: these often wire a file to a new script or style.
  const add = addedText(f);
  const del = (f.diff || '').split('\n').filter((l) => l.startsWith('-')).join('\n');
  const hooks = new Set();
  for (const m of add.matchAll(/\bdata-[a-z][a-z0-9-]{2,}/g)) hooks.add(m[0]);
  for (const m of add.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c.length >= 6 && c.includes('-')) hooks.add(c);
  for (const h of [...hooks]) if (del.includes(h)) hooks.delete(h);
  return hooks;
}

// ---------- imports and meaning, for grouping ----------
// Paths a piece of code refers to: ES imports, require, new URL (workers), script and link tags,
// CSS @import and url(). Package names (no ./ or /) are skipped: they aren't files in the repo.
function importsIn(text) {
  const out = [];
  const res = [
    /\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bnew\s+(?:URL|Worker)\(\s*['"]([^'"]+)['"]/g,
    /<(?:script|img|source|link|use)\b[^>]*?\b(?:src|href)=["']([^"'#?]+)/gi,
    /@import\s+(?:url\()?\s*['"]?([^'")\s;]+)/g,
    /url\(\s*['"]?([^'")]+?)['"]?\s*\)/g,
  ];
  for (const re of res) for (const m of text.matchAll(re)) if (/^(\.|\/)/.test(m[1]) || /^[\w-]+\.[a-z]{2,5}$/i.test(m[1])) out.push(m[1]);
  return out;
}
function resolveImport(from, spec, byPath) {
  const base = spec.startsWith('/') ? [spec.slice(1), 'public' + spec, 'src' + spec] : [path.posix.join(path.posix.dirname(from), spec)];
  for (const b of base) for (const ext of ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '/index.js', '/index.ts']) {
    const p = path.posix.normalize(b + ext);
    if (byPath.has(p)) return byPath.get(p);
  }
  return null;
}

// What a change is about, for weighing two changes against each other: the names in the lines it adds
// and removes (identifiers, CSS classes, custom properties, data attributes, routes), the plain words
// inside those names, and the words of its path. `kept` holds names seen in unchanged lines around it.
const COMMON_NAMES = new Set('document window console element elements queryselector queryselectorall getelementbyid addeventlistener removeeventlistener createelement appendchild classlist innerhtml textcontent setattribute getattribute removeattribute preventdefault stoppropagation settimeout cleartimeout setinterval clearinterval requestanimationframe disabled hidden include includes endif endfor assign capture content container wrapper section important transparent inherit initial currentcolor uppercase lowercase pointer relative absolute position display opacity visibility transition transform animation background duration function constructor prototype promise response request headers stringify parsefloat parseint tostring tolowercase touppercase startswith endswith foreach indexof contains children parentnode target currenttarget dataset viewbox xmlns stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule evenodd'.split(' '));
// Names every program uses: the language's and the platform's own, which say nothing about a feature.
const BUILTIN = /^(readFile|writeFile|appendFile|exists|mkdir|readdir|stat|unlink|rm|rename|copyFile)(Sync)?$|^(getFullYear|getMonth|getDate|getDay|getHours|getMinutes|getTime|toISOString|toLocale\w+|toFixed|toUpperCase|toLowerCase|startsWith|endsWith|indexOf|lastIndexOf|forEach|flatMap|findIndex|matchAll|replaceAll|padStart|padEnd|localeCompare|fromEntries|isArray|hasOwnProperty|querySelector(All)?|getElementById|addEventListener|removeEventListener|createElement|appendChild|removeChild|insertBefore|classList|className|cssText|tagName|nodeName|innerHTML|innerText|textContent|setAttribute|getAttribute|removeAttribute|preventDefault|stopPropagation|setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|getBoundingClientRect|matchMedia|cancelAnimationFrame|IntersectionObserver|ResizeObserver|MutationObserver|scrollIntoView|localStorage|sessionStorage|getItem|setItem|removeItem|backgroundColor|fontSize|fontWeight|innerWidth|innerHeight|clientWidth|clientHeight|offsetWidth|offsetHeight|scrollTop|scrollLeft|parentNode|parentElement|firstChild|lastChild|nextSibling|currentTarget|dataset|JSON|stringify|parseInt|parseFloat|isNaN|encodeURIComponent|decodeURIComponent|statusCode|writeHead|setHeader|content-type|user-agent|utf-8|utf8|no-cache|no-store|DS_Store|node_modules|package-lock|use strict)$/i;
const NOISE = /^(prefers|color|repeating|linear|radial|conic|font|background|border|margin|padding|text|line|letter|box|flex|grid|align|justify|transition|animation|transform|max|min|overflow|pointer|white|word|object|outline|user|aria|webkit|moz|inline|stroke|fill|list|place|row|column|scroll|will|backdrop|mix|accent|caret|content|items|self|space|ease|cubic|sans|serif|system|apple|blink|segoe|helvetica|no|pre|not|is|has|first|last|nth|only|focus|hover|active|before|after)-/;
function signalsOf(f) {
  const plus = new Map(), minus = new Map(), kept = new Set(), where = new Set(), shown = new Map();
  const bump = (m, k, w = 1) => m.set(k, (m.get(k) || 0) + w);
  const read = (line, into) => {
    for (const m of line.matchAll(/--[a-z][\w-]{3,}|[A-Za-z_$][\w$]*(?:-[A-Za-z0-9_]+)*/g)) {
      const raw = m[0];
      if (raw.length < 4) continue;
      const low = raw.toLowerCase();
      const parts = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
      // A name: something made of parts (camelCase, kebab-case, snake_case), or one long word.
      const named = parts.length >= 2 && !BUILTIN.test(raw);
      if (named && !NOISE.test(low) && !STOPWORDS.has(low) && !COMMON_NAMES.has(low)) { if (into) { bump(into, 'I:' + low); shown.set('I:' + low, raw); } else kept.add('I:' + low); }
      if (into) for (const w of parts) bump(into, 'W:' + w);
    }
  };
  if (f.status === 'A' && f.content) for (const l of f.content.slice(0, 30000).split('\n')) read(l, plus);
  else for (const l of (f.diff || '').split('\n')) {
    if (l.startsWith('@@')) continue;
    if (l[0] === '+') read(l.slice(1), plus); else if (l[0] === '-') read(l.slice(1), minus); else read(l, null);
  }
  for (const w of f.path.replace(/\.[a-z0-9]+$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 3 && !STOPWORDS.has(w) && !WEAK_STEMS.has(w) && !/^(public|src|assets|includes|sass|pages|test|tests|lib|js|css|scss|html|data)$/.test(w)) where.add('W:' + w);
  return plus.size || minus.size || where.size ? { plus, minus, kept, where, shown } : null;
}
// Defined here, used there. A chunk that brings in a brand-new name (a function, a constant, a CSS
// class, a custom property, a keyframes) and the chunks that start using that name are one change,
// the way a person reads a diff: `exitFallbackMs` added in motion.js and first called in ui.js.
// A name counts only when it is fresh (never in unchanged or removed lines), specific (made of parts
// or long) and defined in at most two places. Each using chunk joins the one definer it leans on most,
// so a chunk that touches three features can't chain them all together.
const NAME_TOKEN = /--[a-z][\w-]+|[A-Za-z_$][\w$]*(?:-[A-Za-z0-9_]+)*/g;
// Names the language or its ecosystem owns: two changes that both say RegExp, or both list
// pnpm-lock.yaml, share nothing of their own.
const LANG_GLOBAL = /^(fe[A-Z][A-Za-z]+|SourceGraphic|SourceAlpha|fractalNoise|userSpaceOnUse|objectBoundingBox|crispEdges|currentColor|shape-rendering|linearGradient|radialGradient|clipPath|foreignObject|textPath|animateTransform|animateMotion|viewBox|preserveAspectRatio|patternUnits|patternTransform|gradientUnits|gradientTransform|baseFrequency|numOctaves|stdDeviation|getContext|createImageData|putImageData|drawImage|RegExp|WeakMap|WeakSet|WeakRef|ArrayBuffer|SharedArrayBuffer|DataView|BigInt|(Ui|I)nt(8|16|32)(Clamped)?Array|Float(32|64)Array|TypeError|RangeError|SyntaxError|ReferenceError|AggregateError|isFinite|isInteger|isSafeInteger|MAX_SAFE_INTEGER|MIN_SAFE_INTEGER|globalThis|setImmediate|queueMicrotask|allSettled|getOwnPropertyNames|defineProperty|toString|valueOf|charCodeAt|codePointAt|fromCharCode|toSorted|toReversed|trimStart|trimEnd|NodeList|HTMLElement|CustomEvent|EventTarget|AbortSignal|FormData|ReadableStream|WebSocket|pnpm-lock|pnpm-workspace|npm-shrinkwrap|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|go\.sum|go\.mod)$/;
function specificName(raw) {
  if (raw.length < 5 || BUILTIN.test(raw) || LANG_GLOBAL.test(raw) || DOM_API.test(raw) || /^[A-Za-z0-9]{1,2}(?:-[A-Za-z0-9]{1,2})+$/.test(raw)) return false;
  const low = raw.toLowerCase();
  if (STOPWORDS.has(low) || COMMON_NAMES.has(low)) return false;
  const parts = raw.replace(/^--/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts.length >= 2 || raw.length >= 8;
}
function definitionsIn(line, css) {
  const out = [];
  if (css) {
    const sel = line.includes('{') ? line.slice(0, line.indexOf('{')) : /,\s*$/.test(line) && /^\s*[.#&:>*\[\w\s-]/.test(line) && !/:\s+\S/.test(line) ? line : '';
    // A rule that sweeps over many parts at once (:is(.btn, .chip, .tab …):active, or a comma list
    // that starts with four different classes) restyles what is already there; it defines none of them.
    const own = sel.replace(/:(?:is|where)\([^)]*\)/g, ' ');
    const leads = new Set(own.split(',').map((x) => x.trim().match(/^\.([a-z][\w-]*)/i)?.[1]).filter(Boolean));
    if (sel && leads.size < 4) for (const m of own.matchAll(/\.([a-z][\w-]*)/gi)) out.push(m[1]);
    for (const m of line.matchAll(/(--[a-z][\w-]+)\s*:/gi)) out.push(m[1]);
    for (const m of line.matchAll(/@keyframes\s+([\w-]+)/g)) out.push(m[1]);
    // A Sass variable set at the start of a line ($heading-color: … !default;) is declared there.
    { const v = line.match(/^\s*(\$[a-z][\w-]*)\s*:(?!:)/i); if (v) out.push(v[1]); }
  } else {
    for (const m of line.matchAll(/(?:function\*?\s+|\b(?:const|let|var|class)\s+)([A-Za-z_$][\w$]*)/g)) out.push(m[1]);
    // (Names taken apart from a module, const { a, b } = await import('./x.js') or = require('./x'), are imports: x.js defines them.)
    for (const m of line.matchAll(/\b(?:const|let|var)\s*\{([^}=]+)\}\s*=(?!\s*(?:await\s+)?(?:import|require)\s*\()/g)) for (const x of m[1].split(',')) { const k = x.split(':').pop().trim(); if (k) out.push(k); }
    // Go, Rust and Python: func Name / func (m *Model) Name, fn name, def name, struct/enum/trait Name, type Name struct.
    for (const m of line.matchAll(/\b(?:fn|def|func(?:\s*\([^)]*\))?|struct|enum|trait)\s+([A-Za-z_]\w*)\s*[(<{:]|\btype\s+([A-Za-z_]\w*)\s+(?:struct|interface|func)\b/g)) out.push(m[1] || m[2]);
    const key = line.match(/^\s*(?:async\s+)?([a-z][a-z0-9]*[A-Z][\w$]*)\s*(?::|\([^)]*\)\s*\{)/);
    if (key) out.push(key[1]);
    for (const m of line.matchAll(/[{,]\s*([a-z][a-z0-9]*[A-Z][\w$]*)\s*:(?!:)/g)) out.push(m[1]);
    // A custom property set from code with a template (`--motion-${tier}-duration`) defines a family.
    for (const m of line.matchAll(/setProperty\(\s*`(--[a-z][\w-]*\$\{[^}]+\}[\w-]*)`/g)) out.push('~' + m[1]);
    for (const m of line.matchAll(/(--[a-z][\w-]+)['"]?\s*[:,]/gi)) out.push(m[1]);
  }
  // A template partial that starts reading a parameter (Liquid's include.label_now) defines it;
  // the include tag that passes label_now="…" uses it.
  for (const m of line.matchAll(/\binclude\.([a-z][a-z0-9]*_[a-z0-9_]+)/g)) out.push(m[1]);
  return out.filter(specificName);
}
// The same, for a line syntax.mjs has read. In code: what the line declares outside its strings,
// template text and comments, plus the custom properties it sets from a string. In a sheet: the classes
// of every rule that opens on the line (a one-line @media block holds several), and the properties,
// keyframes and Sass variables the line declares; a value is never a selector.
function readDefinitions(sy, body, styled) {
  if (!styled) return [...new Set([...definitionsIn(sy.bare, false), ...definitionsIn(body, false).filter((x) => x.startsWith('--') || x[0] === '~')])];
  const out = [];
  // A head that runs over several lines (.a,\n.b {) is read where each of its lines stands: the line
  // that opens the rule brings only the classes written on it, not those of the lines above once more.
  for (const h of sy.heads || []) out.push(...definitionsIn(h + ' {', true).filter((x) => /^[-$@]/.test(x) || body.includes('.' + x)));
  if (sy.kind === 'selector' && !(sy.heads || []).length && sy.selector) out.push(...definitionsIn(sy.selector.replace(/,\s*$/, '') + ' {', true));
  out.push(...definitionsIn(body.replace(/\{/g, ' ').replace(/,\s*$/, ''), true));
  return [...new Set(out)];
}
// The text of a sheet's line in which a class or an id can be named: its selectors. Custom properties count anywhere.
function readStyleNames(sy, body) {
  const sel = [...(sy.heads || []), sy.kind === 'selector' && !(sy.heads || []).length ? sy.selector || '' : ''].join(' ');
  return sel + ' ' + [...body.matchAll(/--[a-z][\w-]+/gi)].map((m) => m[0]).join(' ');
}
// A clean-out of one stylesheet: chunk after chunk that only takes lines away, with nothing put in
// their place and no other file dropping the classes they name (that would be a feature leaving,
// styles and all). Eight such chunks or more, at least half of what changed in the sheet. Returns
// those chunks (as indexes into the unit list), remembered per list.
const cleanOutMemo = new WeakMap();
function cleanOutChunks(files) {
  if (cleanOutMemo.has(files)) return cleanOutMemo.get(files);
  const out = new Set(), bySheet = new Map();
  files.forEach((f, i) => { if (f.unitOf && f.status === 'M' && !f.binary && /\.(s?css|less|sass)$/i.test(f.path)) (bySheet.get(f.unitOf) || bySheet.set(f.unitOf, []).get(f.unitOf)).push(i); });
  if (bySheet.size) {
    const elsewhere = (p, sign) => files.filter((f) => f.path !== p && !f.binary).flatMap((f) => (f.diff || '').split('\n').filter((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l))).join('\n');
    for (const [p, is] of bySheet) {
      const pure = is.filter((i) => files[i].add === 0 && files[i].del > 0);
      if (pure.length < 8 || pure.length * 2 < is.length) continue;
      // Dropped by another file and put back by none: a name that only moved (one script split into several) is still in use.
      const other = elsewhere(p, '-'), back = elsewhere(p, '+');
      const only = pure.filter((i) => {
        const names = new Set(); for (const l of files[i].diff.split('\n')) if (l[0] === '-' && !l.startsWith('---') && !/^-\s*[\w-]+\s*:[^{]*;\s*$/.test(l)) for (const m of l.matchAll(/[.#]([A-Za-z_][\w-]{2,})/g)) names.add(m[1]);
        return ![...names].some((x) => { const re = new RegExp(`(^|[^\\w-])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`); return re.test(other) && !re.test(back); });
      });
      if (only.length < 8 || only.length * 2 < is.length) continue;
      for (const i of only) out.add(i);
      // When the clean-out is most of the sheet (twenty chunks, seven in ten), a rule written on one
      // line that comes back with some of its declarations gone and nothing new is the same trimming:
      // the selector it still names is no tie to whatever else uses that class.
      if (only.length >= 20 && only.length >= is.length * 0.7) {
        const decls = (l) => { const at = l.indexOf('{'); return at < 0 ? null : { sel: l.slice(0, at).replace(/\s+/g, ' ').trim(), ds: l.slice(at + 1).replace(/\}\s*$/, '').split(';').map((d) => d.replace(/\s+/g, ' ').trim()).filter(Boolean) }; };
        for (const i of is) {
          const f = files[i];
          if (out.has(i) || !f.add || f.add > f.del) continue;
          const ls = f.diff.split('\n').slice(1), was = ls.filter((l) => l[0] === '-').map((l) => l.slice(1)), now = ls.filter((l) => l[0] === '+').map((l) => l.slice(1)).filter((l) => l.trim());
          const olds = was.map(decls).filter(Boolean), flat = new Set(was.map((l) => l.replace(/\s+/g, ' ').trim()));
          if (now.every((l) => { const d = decls(l); return d ? olds.some((o) => o.sel === d.sel && d.ds.every((x) => o.ds.includes(x))) : flat.has(l.replace(/\s+/g, ' ').trim()); })) out.add(i);
        }
      }
    }
  }
  cleanOutMemo.set(files, out);
  return out;
}
function defineUseLinks(files, kinds, coll, isNew, union, hint = () => {}) {
  const n = files.length;
  const plus = [], minus = [], keptIn = [], kept = new Set(), defs = [], size = [], props = [];
  const tokens = (line, into) => { for (const m of line.matchAll(NAME_TOKEN)) into.add(m[0]); };
  const keptByPath = new Map(), importOnly = [], addedLines = [], styleNames = [], styleGone = [];
  for (let i = 0; i < n; i++) {
    const f = files[i], p = new Set(), m = new Set(), d = new Set(), k = new Set(), pr = { add: new Set(), del: new Set() };
    plus.push(p); minus.push(m); defs.push(d); keptIn.push(k); props.push(pr); styleNames.push(new Set()); styleGone.push(new Set());
    // A changelog lists names from every change it records: it defines and uses none of them.
    if (isAsset(kinds[i]) || (coll[i] && isNew[i]) || /(^|\/)CHANGELOG\.md$/i.test(f.path) || LOCK_FILE.test(f.path)) { size.push(0); continue; }
    const css = /\.(s?css|less|sass)$/i.test(f.path), html = /\.(html?|svelte|vue)$/i.test(f.path);
    const lines = f.status === 'A' && f.content ? f.content.slice(0, 60000).split('\n').map((l) => '+' + l) : (f.diff || '').split('\n');
    let changed = 0, inStyle = false, inComment = false;
    // What each line really is (syntax.mjs): code, a comment, or the inside of a string or template; in
    // a sheet, a rule's selectors or a property. Used where the piece could be read with confidence.
    let syn = null;
    if (langOf(f.path) && (SYNTAX.comments || SYNTAX.styleNames || SYNTAX.defs || SYNTAX.selectors)) { try { syn = readDiff(lines, langOf(f.path)); } catch { syn = null; } }
    addedLines[i] = lines.filter((l) => l[0] === '+' && !l.startsWith('+++')).length;
    importOnly[i] = lines.some((l) => l[0] === '+' && !l.startsWith('+++')) && lines.every((l) => l[0] !== '+' || l.startsWith('+++') || /^\+\s*(import\b|export\s*\{|(const|let|var)\s.*=\s*require\(|\s*$)/.test(l));
    for (const [li, l] of lines.entries()) {
      if (l.startsWith('@@') || l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ')) continue;
      const styled = css || inStyle;
      const sy = syn && syn[li] && syn[li].known ? syn[li] : null;
      // Words in comments are prose, not uses: a comment saying "one shared highlight" doesn't use
      // the `highlight` variable another chunk declares.
      let body = l.slice(1);
      if (inComment) { const end = body.indexOf('*/'); if (end < 0) body = ''; else { body = body.slice(end + 2); inComment = false; } }
      body = body.replace(/\/\*.*?\*\//g, ' ');
      if (body.includes('/*')) { body = body.slice(0, body.indexOf('/*')); inComment = true; }
      if (!styled) body = body.replace(/(^|[\s;{}(),])\/\/.*$/, '$1');
      if (/^\s*\*/.test(body) && !styled) body = '';
      if (sy && SYNTAX.comments) body = sy.code;
      // A rule that sweeps over many parts at once (:is(.btn, .chip, .tab, .card …):active) restyles
      // what is already there: it neither defines those parts nor belongs to any one of them.
      if (styled) body = body.replace(/:(?:is|where)\((?:[^()]|\([^()]*\))*\)/g, (m) => ((m.match(/\./g) || []).length >= 4 ? ' ' : m));
      if (html && /<style\b/i.test(body)) inStyle = true;
      if (l[0] === '+') { changed++; tokens(body, p); for (const x of (sy && (styled ? SYNTAX.selectors : SYNTAX.defs) ? readDefinitions(sy, body, styled) : definitionsIn(body, styled))) d.add(x); if (styled) for (const x of (sy && SYNTAX.styleNames ? readStyleNames(sy, body) : body).matchAll(/[.#]([a-z][\w-]*)|(--[a-z][\w-]+)/gi)) styleNames[i].add(x[1] || x[2]); }
      else if (l[0] === '-') { changed++; tokens(body, m); if (styled) for (const x of (sy && SYNTAX.styleNames ? readStyleNames(sy, body) : body).matchAll(/[.#]([a-z][\w-]*)|(--[a-z][\w-]+)/gi)) styleGone[i].add(x[1] || x[2]); }
      else tokens(body, k);
      // Style properties a chunk adds or drops (mask-image, scrollbar-width, ::-webkit-scrollbar).
      if (styled && (l[0] === '+' || l[0] === '-')) for (const x of body.matchAll(/(?:^|[;{\s])(-?[a-z]+(?:-[a-z]+)+)\s*:(?!:)|::?(-webkit-[a-z-]+)/g)) (l[0] === '+' ? pr.add : pr.del).add(x[1] || x[2]);
      if (html && /<\/style>/i.test(body)) inStyle = false;
    }
    for (const x of k) kept.add(x);
    if (!keptByPath.has(f.path)) keptByPath.set(f.path, new Set());
    for (const x of k) keptByPath.get(f.path).add(x);
    size.push(changed);
  }
  // Fresh names only: one already in the code (unchanged or removed lines anywhere) says nothing.
  const definers = new Map(), families = [], keyframes = new Set();
  for (const f of files) for (const m of (f.diff || '').matchAll(/^\+.*@keyframes\s+([\w-]+)/gm)) keyframes.add(m[1]);
  for (let i = 0; i < n; i++) for (const x of defs[i]) {
    if (x[0] === '~') { families.push([new RegExp('^' + x.slice(1).replace(/[.*+?^()|[\]\\]/g, '\\$&').replace(/\$\{[^}]+\}/g, '[\\w-]+') + '$'), i]); continue; }
    if (kept.has(x) || minus.some((m) => m.has(x))) continue;
    if (!definers.has(x)) definers.set(x, []);
    definers.get(x).push(i);
  }
  for (const [x, ds] of definers) for (const [re, i] of families) if (re.test(x) && !ds.includes(i)) ds.push(i);
  // One new method written out in several files of a Go, Rust or Python program (an interface gains
  // resetLinesRendered and each renderer implements it) is one change: the implementations go together.
  const typedLang = (i) => /\.(go|rs|py)$/i.test(files[i].path);
  for (const [x, ds] of definers) if (ds.length > 2 && ds.length <= 6 && ds.every(typedLang) && new Set(ds.map((d) => files[d].path)).size >= 2) { for (const d of ds.slice(1)) union(ds[0], d, `both add ${x}`); definers.set(x, [ds[0]]); }
  // A Sass variable is declared once per theme file (and again inside each of its mode blocks): the
  // skins that all gain $heading-color are one change, so those count by file, not by chunk.
  const sassVars = new Map();
  for (const [x, ds] of definers) if (x[0] === '$' && ds.length >= 2 && new Set(ds.map((i) => files[i].path)).size <= 3 && ds.length <= 8) sassVars.set(x, ds);
  for (const [x, ds] of sassVars) { for (const d of ds.slice(1)) union(ds[0], d, `defines ${x}`); if (ds.length > 2) definers.set(x, [ds[0]]); }
  for (const [x, ds] of definers) if (ds.length > 2) definers.delete(x);
  // The same custom property declared in two places (CSS and the code that sets it) is one system.
  // Only when a stylesheet is one of the two: `--name-only` in two chunks of a script is a command-line flag.
  const sheet = (i) => /\.(s?css|less|sass|styl|html?|vue|svelte)$/i.test(files[i].path);
  for (const [x, ds] of definers) if (x.startsWith('--') && ds.length === 2 && ds.some(sheet)) union(ds[0], ds[1], `defines ${x}`);
  // Prose talks about code in plain words: a README saying "frameworks" doesn't use the `frameworks`
  // a chunk declares. Only a name spelled as code (camelCase, kebab-case, snake_case) counts there.
  const codeLike = (x) => /[a-z0-9][A-Z]|[A-Za-z0-9][-_][A-Za-z0-9]/.test(x.replace(/^--/, ''));
  const users = new Map();
  // Between two modules a new name only travels through an import: commit.mjs calling its own nameOf
  // does not use the nameOf a new page keeps to itself. A module (a file that shows import or export
  // lines, or is .mjs or TypeScript) uses another script's new name only when one of its own added
  // lines imports it, or reaches it as a property (lib.name).
  const SCRIPT = /\.(?:[cm]?[jt]sx?)$/i;
  const moduleSeen = new Map(), importedIn = new Map();
  for (const f of files) {
    if (!SCRIPT.test(f.path) || f.binary) continue;
    const text = f.diff || '';
    if (/\.(mjs|mts|tsx?)$/i.test(f.path) || /^[-+ ]\s*(import\s[^(]|export\s)/m.test(text) || (f.content && /^\s*(import\s[^(]|export\s)/m.test(f.content))) moduleSeen.set(f.path, true);
    const names = importedIn.get(f.path) || importedIn.set(f.path, new Set()).get(f.path);
    for (const l of text.split('\n')) if (l[0] === '+' && /\b(import|require)\b/.test(l)) for (const m of l.matchAll(/[A-Za-z_$][\w$]*/g)) names.add(m[0]);
  }
  const reaches = (x, u, ds) => {
    if (!/^[A-Za-z_$][\w$]*$/.test(x) || !SCRIPT.test(files[u].path) || !moduleSeen.get(files[u].path)) return true;
    if (!ds.every((d) => SCRIPT.test(files[d].path) && files[d].path !== files[u].path)) return true;
    if (importedIn.get(files[u].path)?.has(x)) return true;
    // Only a bare call is ruled out (nameOf(…)): a field read off a response, a key in an options
    // object, a method handed over in a context all cross between files without an import.
    const e = x.replace(/[$]/g, '\\$'), text = addedText(files[u]);
    const bare = new RegExp(`(^|[^.\\w$'"\`-])${e}\\s*\\(`, 'm').test(text), other = new RegExp(`(^|[^\\w$])${e}(?![\\w$]|\\s*\\()|\\.${e}(?![\\w$])`, 'm').test(text);
    if (!bare || other) return true;
    // …and only when the name is not exported where it is made.
    return ds.some((d) => new RegExp(`export\\s[^\\n]*(^|[^\\w$])${e}(?![\\w$])`, 'm').test((files[d].content || '') + '\n' + (files[d].diff || '')));
  };
  for (const [x, ds] of definers) users.set(x, plus.map((p, i) => (p.has(x) && !ds.includes(i) && (kinds[i] !== 'doc' || codeLike(x)) && reaches(x, i, ds) ? i : -1)).filter((i) => i >= 0));
  const totalUsers = new Array(n).fill(0);
  for (const [x, ds] of definers) for (const d of ds) totalUsers[d] += users.get(x).length;
  // A big chunk that brings in names for several features at once (a long block of new styles at the
  // end of a stylesheet) is a hub: its users spread over many files, so pulling each of them in would
  // fuse every feature it serves into one commit. Users then join their feature some other way.
  const userFiles = defs.map(() => new Set());
  // (A module's own tests are not one more feature it serves.)
  for (const [x, ds] of definers) for (const d of ds) for (const u of users.get(x)) if (files[u].path !== files[d].path && !isTestPath(files[u].path)) userFiles[d].add(files[u].path);
  const userChunks = defs.map(() => new Set());
  for (const [x, ds] of definers) for (const d of ds) for (const u of users.get(x)) if (files[u].path !== files[d].path) userChunks[d].add(u);
  const hubDef = size.map((sz, d) => sz >= 120 && (userFiles[d].size >= 3 || (userFiles[d].size >= 2 && userChunks[d].size >= 6)));
  // A chunk of new names that mostly serve one other file (six new sounds: five played by the tape
  // deck, one by the scale) belongs with that file's feature. The odd caller, with a feature of its
  // own to stay with, is a guest there: it does not pull the two features into one commit.
  const servedNames = defs.map(() => new Map());
  for (const [x, ds] of definers) for (const d of ds) for (const u of users.get(x)) if (files[u].path !== files[d].path) { const m = servedNames[d]; (m.get(files[u].path) || m.set(files[u].path, new Set()).get(files[u].path)).add(x); }
  const guestOf = (u, d) => { const m = servedNames[d], mine = m.get(files[u].path)?.size || 0; let top = 0; for (const [p, xs] of m) if (p !== files[u].path) top = Math.max(top, xs.size); return m.size === 2 && mine > 0 && top >= 3 && top >= 3 * mine; };
  // A one-word class (.cardot) is too short to count as a name anywhere else, but here the facts are
  // plain: a stylesheet gains three lines or more of rules for a class no line of the code had, and
  // one or two other files start putting that class on an element. The rules and the markup that
  // wears them are one change.
  {
    const shortClass = new Map();
    for (let i = 0; i < n; i++) {
      if (!/\.(s?css|less|sass)$/i.test(files[i].path) || size[i] >= 120) continue;
      const seen = new Map();
      for (const l of (files[i].status === 'A' && files[i].content ? files[i].content.slice(0, 60000) : addedText(files[i])).split('\n')) { const sel = l.includes('{') ? l.slice(0, l.indexOf('{')) : ''; for (const x of new Set([...sel.matchAll(/\.([a-z]{3,7})(?![\w-])/g)].map((m) => m[1]))) seen.set(x, (seen.get(x) || 0) + 1); }
      for (const [x, c] of seen) if (c >= (x.length >= 5 ? 3 : 6) && !specificName(x) && !STOPWORDS.has(x) && !COMMON_NAMES.has(x) && !BUILTIN.test(x) && !kept.has(x) && !minus.some((m) => m.has(x))) (shortClass.get(x) || shortClass.set(x, []).get(x)).push(i);
    }
    for (const [x, ds] of shortClass) {
      if (ds.length > 2) continue;
      const worn = new RegExp('class(?:Name)?\\s*[=:]\\s*["\'`{][^"\'\n]*(?<![\\w-])' + x + '(?![\\w-])|classList\\.\\w+\\([^)\n]*["\'`]' + x + '["\'`]|["\'`][^"\'`\n]*\\.' + x + '(?![\\w-])[^"\'`\n]*["\'`]');
      const us = []; for (let u = 0; u < n; u++) if (!ds.includes(u) && !isAsset(kinds[u]) && !/\.(s?css|less|sass)$/i.test(files[u].path) && plus[u].has(x) && worn.test(files[u].status === 'A' && files[u].content ? files[u].content.slice(0, 60000) : addedText(files[u]))) us.push(u);
      if (!us.length || new Set(us.map((u) => files[u].path)).size > 2) continue;
      for (const d of ds.slice(1)) union(ds[0], d, `both add ${x}`);
      for (const u of us) union(u, ds[0], `uses ${x}`);
    }
  }
  const isCss = (i) => /\.(s?css|less|sass)$/i.test(files[i].path);
  const PSEUDO = /^((first|last|only|nth)(-last)?-(child|of-type)|focus-(visible|within)|placeholder-shown)$/;
  const bothAdd = [], own = new Array(n).fill(false);
  // A name two chunks of one file both bring in (a button added to markup, its click handler).
  const addedIn = new Map();
  for (let i = 0; i < n; i++) if (files[i].unitOf) for (const x of plus[i]) if (specificName(x) && /[-_A-Z]/.test(x.slice(1))) (addedIn.get(x) || addedIn.set(x, []).get(x)).push(i);
  // CSS pseudo-classes (:last-child, :focus-visible) are syntax every stylesheet chunk may add, not a name.
  for (const [x, is] of addedIn) {
    // In styles only a class, id or custom property is a name; a value (ui-monospace) is just a value.
    if (is.length < 2 || is.length > (2) || PSEUDO.test(x) || is.some((i) => /\.(s?css|less|sass)$/i.test(files[i].path) && !styleNames[i].has(x)) || is.some((i) => files[i].path !== files[is[0]].path) || definers.has(x) || props.some((pr) => pr.add.has(x) || pr.del.has(x))) continue;
    if (minus.some((m) => m.has(x)) || keptByPath.get(files[is[0]].path).has(x)) continue;
    if (x.startsWith('--') && !sheet(is[0])) continue; // a command-line flag, not a custom property
    for (const j of is.slice(1)) bothAdd.push([is[0], j, x]); for (const i of is) own[i] = true;
  }
  // Two long chunks sharing a single new word could be chance (both run `ls-tree`); two short ones
  // sharing it, or long ones sharing two, are one change.
  const addPairs = new Map();
  for (const [a, b] of bothAdd) addPairs.set(a + ':' + b, (addPairs.get(a + ':' + b) || 0) + 1);
  for (const [a, b, x] of bothAdd) if (Math.min(size[a], size[b]) < 20 || addPairs.get(a + ':' + b) >= 2) union(a, b, `both add ${x}`);
  // A new name that turns up in just two files (a page sets nav_title, the navbar reads it; a link
  // gains data-random-page, a script looks for it) is one change even where nothing "defines" it:
  // templates, data and attributes have no declarations. Short chunks need one such name, long ones two.
  {
    const freshIn = new Map();
    // (The name of a new file, spelled in the import lines of the two files that load it, is that
    // file's name. When one of the two is itself a new module, it builds on the first: the rules for
    // imports weigh that, and the shared spelling adds nothing.)
    const newStems = new Set(files.filter((f) => f.status === 'A').map((f) => path.basename(f.path).replace(/\.[^.]+$/, '')));
    // A glyph asked for by name (icon('ArrowDown01', 12)) comes from the icon set every screen draws
    // from: two menus showing the same arrow share nothing but the set.
    const glyphs = new Set();
    for (const f of files) if (!f.binary) for (const m of (f.diff || '').matchAll(/\b[A-Za-z_$]*[iI]con[A-Za-z_$]*\(\s*['"`]([\w-]+)['"`]/g)) glyphs.add(m[1]);
    for (let i = 0; i < n; i++) if (size[i]) for (const x of plus[i]) {
      if (!specificName(x) || !codeLike(x) || kept.has(x) || PSEUDO.test(x) || definers.has(x) || glyphs.has(x) || (isCss(i) && !styleNames[i].has(x))) continue;
      (freshIn.get(x) || freshIn.set(x, []).get(x)).push(i);
    }
    const pairs = new Map();
    for (let [x, is] of freshIn) {
      // The README that documents a new setting is a third place, not a reason to doubt the two
      // that make it work (the config file that sets hide_feed_link, the template that reads it).
      const docs = x.length >= 10 && x.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).length >= 3 ? is.filter((i) => kinds[i] === 'doc') : [];
      if (docs.length && new Set(docs.map((i) => files[i].path)).size === 1) is = is.filter((i) => !docs.includes(i));
      const paths = new Set(is.map((i) => files[i].path));
      if (paths.size !== 2 || is.length > 3 || minus.some((m) => m.has(x)) || props.some((pr) => pr.add.has(x) || pr.del.has(x)) || (x.startsWith('--') && !is.some(sheet))) continue;
      if (newStems.has(x) && is.some((i) => files[i].status === 'A')) continue;
      for (const a of is) for (const b of is) if (a < b && files[a].path !== files[b].path) { const k = a + ':' + b; if (!pairs.has(k)) pairs.set(k, { a, b, xs: [] }); pairs.get(k).xs.push(x); }
    }
    // Two names or more that only these two files bring in is no chance: that tie holds firmer than one name does.
    for (const { a, b, xs } of pairs.values()) if (Math.min(size[a], size[b]) < 20 || xs.length >= 2) union(a, b, `both add ${xs.sort((p, q) => q.length - p.length)[0]}`, xs.length >= 2 ? 0.9 : 0.86, xs);
  }
  // Names that leave the code together: a panel's markup goes from one file and its styles from
  // another, and nothing anywhere still mentions them. Taking a feature out is one change.
  const droppedIn = new Map();
  const pure = (i) => addedLines[i] * 3 <= size[i];
  for (let i = 0; i < n; i++) if (size[i] && minus[i].size) for (const x of minus[i]) if (specificName(x) && /[-_A-Z]/.test(x.slice(1)) && !kept.has(x) && !plus.some((p) => p.has(x))) (droppedIn.get(x) || droppedIn.set(x, []).get(x)).push(i);
  const dropPairs = new Map();
  for (const [x, is] of droppedIn) {
    if (is.length < 2 || new Set(is.map((i) => files[i].path)).size > 5) continue;
    for (const j of is.slice(1)) { if (files[j].path === files[is[0]].path) continue; const key = is[0] + ':' + j; if (!dropPairs.has(key)) dropPairs.set(key, { a: is[0], b: j, x, c: 0, code: 0, worn: 0 }); if (pure(is[0]) && pure(j)) dropPairs.get(key).c++; if (codeLike(x) && [is[0], j].every((i) => !isCss(i) || styleGone[i].has(x))) dropPairs.get(key).code++; if (codeLike(x) && isCss(is[0]) !== isCss(j) && [is[0], j].every((i) => (isCss(i) ? styleGone[i].has(x) && pure(i) : true))) dropPairs.get(key).worn++; }
    // A deleted file's own names are gone for good: the chunks that drop its class or its hook
    // (the rule that styled it, the code that looked for it) are the same removal.
    const whole = is.filter((i) => files[i].status === 'D');
    if (whole.length === 1 && codeLike(x)) for (const j of is) if (j !== whole[0] && files[j].status !== 'D') union(whole[0], j, `both drop ${x}`);
  }
  // The same class losing its rules in two places of one sheet (the panel's block, and the override
  // further down that restyled it) is the same removal, when nothing anywhere still names the class.
  for (const [x, is] of droppedIn) {
    if (!codeLike(x) || new Set(is.map((i) => files[i].path)).size > 5) continue;
    const sheets = is.filter((i) => isCss(i) && files[i].unitOf && styleGone[i].has(x) && pure(i));
    for (const i of sheets) for (const j of sheets) if (i < j && files[i].path === files[j].path && Math.min(size[i], size[j]) < 20) union(i, j, `both drop ${x}`);
  }
  // A class worn only in combination: the rule for `.cmp-mark.is-soft` goes from the sheet and the one
  // line of markup that wore both (class="cmp-mark is-soft") goes from the script. Each word alone is
  // still everywhere; the pair is gone from both, and that is one change. (Removals only.)
  {
    const seen = new Map();
    for (let i = 0; i < n; i++) {
      if (!isCss(i) || !size[i]) continue;
      for (const l of (files[i].diff || '').split('\n')) {
        if (!/^[-+]/.test(l) || /^(\+\+\+|---)/.test(l)) continue;
        const sel = l.includes('{') ? l.slice(1, l.indexOf('{')) : '';
        for (const m of sel.matchAll(/\.([a-z][\w-]*)\.([a-z][\w-]*)(?![\w-]|\.)/gi)) { const k = l[0] + m[1] + ' ' + m[2]; (seen.get(k) || seen.set(k, new Set()).get(k)).add(i); }
      }
    }
    for (const [k, sheets] of seen) {
      const sign = k[0], [a, b] = k.slice(1).split(' '); if (sign === '+') continue;
      if (sheets.size > 2 || (!a.includes('-') && !b.includes('-'))) continue;
      const worn = new RegExp('["\'`\\s]' + a + '\\s+' + b + '(?![\\w-])|["\'`\\s]' + b + '\\s+' + a + '(?![\\w-])');
      const compound = new RegExp('\\.' + a + '\\.' + b + '(?![\\w-])');
      // Still styled (or already styled) elsewhere in the sheet: nothing left or arrived.
      if (files.some((f, o) => isCss(o) && (f.diff || '').split('\n').some((l) => (l[0] === ' ' || (l[0] !== sign && /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l))) && compound.test(l)))) continue;
      const users = [];
      for (let u = 0; u < n; u++) if (!isCss(u) && size[u] && !isAsset(kinds[u]) && (files[u].diff || '').split('\n').some((l) => l[0] === sign && !/^(\+\+\+|---)/.test(l) && worn.test(l)) && !(files[u].diff || '').split('\n').some((l) => l[0] !== sign && /^[-+ ]/.test(l) && !/^(\+\+\+|---)/.test(l) && worn.test(l))) users.push(u);
      if (users.length !== 1) continue;
      for (const i of sheets) union(i, users[0], `${sign === '-' ? 'both drop' : 'both add'} ${a}.${b}`, 0.88);
    }
  }
  // One shared word could be chance; three dropped together is a feature leaving.
  // A name spelled as code (data-count-up, ongoing-dot) is no chance word: with a short chunk on one side, one is enough.
  for (const { a, b, x, c, code, worn } of dropPairs.values()) if (c >= 3 || (code >= 1 && Math.min(size[a], size[b]) < 20) || worn >= 1) union(a, b, `both drop ${x}`);
  // Moved: names that leave one file and turn up in another (a button and its click handler taken out
  // of the cart panel, the same two added to Home). One shared name could be chance; two is a move.
  {
    const movedTo = new Map();
    for (let r = 0; r < n; r++) {
      if (!size[r] || !minus[r].size || addedLines[r] * 3 > size[r]) continue;
      for (const x of minus[r]) {
        if (plus[r].has(x) || !specificName(x) || !codeLike(x) || (isCss(r) && !styleGone[r].has(x))) continue;
        // A design token (--motion-enter) only moves out of a stylesheet when its own line goes: a
        // rule that read it through var() and is deleted takes no token anywhere. (A script that
        // stops naming one while the sheet starts to is an inline style moved into the sheet.)
        if (x.startsWith('--') && isCss(r) && !(files[r].diff || '').split('\n').some((l) => l[0] === '-' && new RegExp('(^|[^\\w-])' + x + '\\s*:').test(l.slice(1)))) continue;
        const adders = [];
        for (let a = 0; a < n; a++) if (a !== r && files[a].path !== files[r].path && plus[a].has(x) && !minus[a].has(x) && (!isCss(a) || styleNames[a].has(x)) && !(size[a] >= 40 && keptByPath.get(files[a].path)?.has(x))) adders.push(a);
        if (!adders.length || new Set(adders.map((a) => files[a].path)).size > 1) continue;
        for (const a of adders) { const k = r + ':' + a; if (!movedTo.has(k)) movedTo.set(k, { r, a, xs: [] }); movedTo.get(k).xs.push(x); }
      }
    }
    for (const { r, a, xs } of movedTo.values()) if (xs.length >= 2 && !cleanOutChunks(files).has(r)) union(r, a, `moves ${xs.sort((p, q) => q.length - p.length)[0]}`);
  }
  // A chunk that is nearly all removal (a reader's setup taken out, thirteen lines) and declares one
  // new name on its way is the removal's chunk. The chunks that use that name are a feature of
  // their own: they go with each other, not into the removal.
  const strayDef = (d) => !!files[d].unitOf && addedLines[d] <= 2 && files[d].del >= 6 && files[d].del >= 3 * Math.max(1, files[d].add);
  for (const [x, ds] of definers) {
    if (ds.length !== 1 || !strayDef(ds[0])) continue;
    const us = users.get(x).filter((u) => files[u].path === files[ds[0]].path);
    if (us.length >= 2 && us.length <= 4 && us.length === users.get(x).length) for (const u of us.slice(1)) union(us[0], u, `both touch ${x}`);
  }
  // The chunk whose added import line takes the name in (the top of the file, whatever else it changes).
  const importLineHas = (v, y) => /^[A-Za-z_$][\w$]*$/.test(y) && new RegExp('^\\+.*\\b(?:import|require)\\b.*(?<![\\w$])' + y.replace(/[$]/g, '\\$') + '(?![\\w$])', 'm').test(files[v].diff || '');
  for (let u = 0; u < n; u++) {
    const score = new Map(), named = new Map(), narrow = new Map(), count = new Map();
    for (const [x, ds] of definers) {
      const us = users.get(x);
      if (!us.includes(u)) continue;
      // A chunk that starts a feature of its own and also uses a widely shared new token (a motion
      // duration, a colour) belongs to its own feature, not to the token's.
      // (Counted without the tests that exercise the name: a test adds a user, not a feature.)
      if ((isTestPath(files[u].path) ? us : us.filter((v) => !isTestPath(files[v].path))).length > 3 && (size[u] > 8 || totalUsers[u] > 0 || own[u])) continue;
      if (x.startsWith('--') && (totalUsers[u] > 0 || own[u])) continue;
      // A keyframes another rule borrows (one pulse ring for three different dots) is shared motion:
      // a chunk with a feature of its own stays with that feature.
      if (keyframes.has(x) && (totalUsers[u] > 0 || own[u])) continue;
      for (const d of ds) {
        // Only other files are kept off a hub: callers inside the hub's own file are its feature (closedRepos).
        if (hubDef[d] && files[u].path !== files[d].path) { hint(u, d, x); continue; }
        if (strayDef(d)) { hint(u, d, x); continue; }
        if ((totalUsers[u] > 0 || own[u]) && guestOf(u, d)) { hint(u, d, x); continue; }
        score.set(d, (score.get(d) || 0) + 1 / us.length);
        count.set(d, (count.get(d) || 0) + 1);
        if (!named.has(d) || x.length > named.get(d).length) named.set(d, x);
        if ((isTestPath(files[u].path) ? us : us.filter((v) => !isTestPath(files[v].path))).length <= 2) narrow.set(d, x);
      }
    }
    let best = -1;
    for (const [d, s] of score) if (best < 0 || s > score.get(best) + 1e-9 || (Math.abs(s - score.get(best)) < 1e-9 && totalUsers[d] > totalUsers[best])) best = d;
    // Two long chunks that each bring in a feature and share one helper name are two features.
    // So are two chunks of one stylesheet, each styling a feature of its own, where one mentions a single
    // class of the other (search hiding the new card while you type).
    const lone = best >= 0 && count.get(best) === 1 && totalUsers[u] >= 1 && ((size[u] >= 60 && size[best] >= 60) || (isCss(u) && files[u].path === files[best].path));
    if (best >= 0 && !lone) union(u, best, `uses ${named.get(best)}`);
    // A one-line chunk is small enough to wire two parts together (a template line that renders the
    // new list with the new class), when each name it uses is shared by at most one other chunk.
    if (best >= 0 && addedLines[u] === 1 && !importOnly[u]) for (const [d, x] of narrow) if (d !== best) union(u, d, `uses ${x}`);
    // A chunk whose new names only this chunk uses (besides the import line) serves it alone: fx.js's
    // foldRepaint, called only by the view's draw, goes with draw even when draw found a better match.
    // Not for a line or two that starts two features (initMotion(); initRepoHover();): that's wiring.
    // A name the best match defines too is already accounted for there.
    if (addedLines[u] > 2) for (const [d, x] of narrow) if (d !== best && !hubDef[d] && !definers.get(x).includes(best) && files[d].path !== files[u].path && [...definers].every(([y, ds]) => !ds.includes(d) || users.get(y).every((v) => v === u || isTestPath(files[v].path) || (files[v].path === files[u].path && (importOnly[v] || importLineHas(v, y)))))) union(u, d, `uses ${x}`);
  }
  // A chunk that edits a function (named in its hunk header) and a chunk elsewhere that starts calling it.
  // A function reworked in three or more places (a whole panel drawn inside one long function) is
  // a lot of ground for one call to speak for. "Starts" is then the word: a file that already had
  // the function in hand (its import line sits among the lines another of its chunks takes out or
  // leaves alone) is only using it once more, and says nothing about those chunks.
  const headFn = (f) => ((f.unitOf || f.hunks?.length === 1) && (f.diff || '').split('\n').find((l) => l.startsWith('@@')) || '').match(/@@[^@]*@@.*?\b(?:function\*?\s+|(?:const|let)\s+)([A-Za-z_$][\w$]{4,})/)?.[1];
  const inFn = new Map();
  for (const f of files) { const fn = headFn(f); if (fn) inFn.set(f.path + '\0' + fn, (inFn.get(f.path + '\0' + fn) || 0) + 1); }
  const hadIt = (j, fn) => keptByPath.get(files[j].path)?.has(fn) || files.some((f, o) => o !== j && f.path === files[j].path && minus[o].has(fn));
  for (let i = 0; i < n; i++) {
    const head = (files[i].unitOf || files[i].hunks?.length === 1) && (files[i].diff || '').split('\n').find((l) => l.startsWith('@@'));
    const fn = head && head.match(/@@[^@]*@@.*?\b(?:function\*?\s+|(?:const|let)\s+)([A-Za-z_$][\w$]{4,})/)?.[1];
    if (!fn || !specificName(fn)) continue;
    // The header names the last function above the chunk. Once that function's closing brace has
    // gone by (new code added after it, at the end of the file), the chunk is not an edit to it.
    { const body = (files[i].diff || '').split('\n'), at = body.indexOf(head); let left = false;
      for (let k = at + 1; k < body.length && !/^[-+]/.test(body[k]); k++) if (/^ [}\])]/.test(body[k])) left = true;
      if (left) continue; }
    const callers = [];
    // It has to be the function itself, not another object's method of that name (ctx.openRun),
    // nor a function of that name the other file declares for itself (each view's own onClick).
    const ownFn = (j, x) => (files[j].diff || '').split('\n').some((l) => l[0] === '+' && new RegExp('\\b(?:function\\*?\\s+|(?:const|let|var)\\s+)' + x.replace(/\$/g, '\\$') + '\\b').test(l));
    const direct = new RegExp('(^|[^.\\w$])' + fn.replace(/\$/g, '\\$') + '\\b');
    for (let j = 0; j < n; j++) if (j !== i && files[j].path !== files[i].path && plus[j].has(fn) && !minus[j].has(fn) && !(inFn.get(files[i].path + '\0' + fn) >= 3 && hadIt(j, fn)) && !ownFn(j, fn) && (files[j].diff || '').split('\n').some((l) => l[0] === '+' && direct.test(l.slice(1)))) callers.push(j);
    if (callers.length && callers.length <= 2) for (const j of callers) union(i, j, `changes ${fn}`);
  }
  // A function whose parameters change, and the call rewritten to match: pickFolder(repo) becoming
  // pickFolder(kind) in one chunk, pickFolder(body.kind === 'repo') becoming pickFolder(body.kind) in
  // the one other chunk that calls it. The new parameter and the call that passes it are one change.
  {
    const SIG = /(?:^|[\s;])(?:async\s+)?(?:function\*?|def|func|fn)\s+([A-Za-z_$][\w$]{3,})\s*\(([^)]*)\)|(?:^|[\s;])(?:const|let|var)\s+([A-Za-z_$][\w$]{3,})\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/;
    const changedOf = (i) => (files[i].binary ? [] : (files[i].diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l)));
    const resig = new Map();
    for (let i = 0; i < n; i++) {
      if (files[i].status !== 'M') continue;
      const was = new Map(), now = new Map();
      for (const l of changedOf(i)) { const m = l.slice(1).match(SIG); if (m) (l[0] === '-' ? was : now).set(m[1] || m[3], (m[2] ?? m[4]).replace(/\s+/g, '')); }
      for (const [fn, ps] of was) if (now.has(fn) && now.get(fn) !== ps) (resig.get(fn) || resig.set(fn, []).get(fn)).push(i);
    }
    for (const [fn, ds] of resig) {
      if (ds.length !== 1) continue;
      const call = new RegExp('(^|[^.\\w$])' + fn.replace(/\$/g, '\\$') + '\\s*\\(');
      const calls = (l) => call.test(l.slice(1)) && !SIG.test(l.slice(1));
      const callers = [];
      for (let j = 0; j < n; j++) { if (j === ds[0] || files[j].status !== 'M' || !CODE_FILE.test(files[j].path) || /\.(md|mdx|markdown|txt)$/i.test(files[j].path)) continue; const c = changedOf(j); if (c.some((l) => l[0] === '-' && calls(l)) && c.some((l) => l[0] === '+' && calls(l))) callers.push(j); }
      // One call site: with several, the callers are as likely each their own work, brought in line.
      if (callers.length === 1) union(ds[0], callers[0], `changes ${fn}`);
    }
  }
  // Clean-up chunks: a chunk that only drops styling (mask-image: none, scrollbar-width: none) which a
  // new rule elsewhere in the same file now provides goes with that rule.
  const replacedBy = [];
  for (let u = 0; u < n; u++) {
    if (!files[u].unitOf || size[u] > 4 || [...defs[u]].some((x) => definers.has(x)) || !props[u].del.size) continue;
    const gone = [...props[u].del].filter((x) => !props[u].add.has(x));
    if (!gone.length) continue;
    let best = -1, bestN = 0;
    for (let d = 0; d < n; d++) {
      if (d === u || hubDef[d] || files[d].path !== files[u].path || ![...defs[d]].some((x) => definers.has(x))) continue;
      // A property several new rules set (max-width, in three places) points at none of them.
      const hit = gone.filter((x) => props[d].add.has(x) && !props[d].del.has(x) && !props.some((pr, o) => o !== d && o !== u && files[o].path === files[u].path && pr.add.has(x) && !pr.del.has(x))).length;
      if (hit > bestN) { best = d; bestN = hit; }
    }
    if (best >= 0) replacedBy.push([u, best]);
  }
  // One long new block sets every common property, so in a sheet-wide clean-out (eight chunks or
  // more that only take lines away, half of what changed in the sheet) every dropped declaration
  // would seem replaced by it. There none is: the clean-out is its own job (see cssCleanup).
  for (const [u, best] of replacedBy) if (!cleanOutChunks(files).has(u)) union(u, best, `replaced by ${[...defs[best]].find((x) => definers.has(x))}`);
}

export { NAME_TOKEN, definitionsIn, specificName, stemOf, collectionOf, definesNameIn, cleanOutChunks, addedText, WEAK_STEMS, importsIn, resolveImport, introducedHooks, exportsOf, commentsIn, defineUseLinks, BUILTIN, signalsOf };
