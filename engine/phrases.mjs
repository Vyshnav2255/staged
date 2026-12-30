// Words read out of a diff for a subject: a feature's name, a comment's phrase, what a stylesheet change is
// about, a label, a rename, and the subject of a commit with a known shape. Moved verbatim from commit.mjs.
import path from 'node:path';
import { kindOf, isAsset, assetSubject, nameOf, list } from '../writer.mjs';
import { DOM_API, STOPWORDS, ARCHIVE, TAG_KEYS, partKind } from './shared.mjs';
import { definitionsIn, stemOf, collectionOf } from './links.mjs';
// A code name read as words: initMotionSystem -> motion system, suggestMerges -> merge suggestions,
// scroll-fade -> scroll fade, --motion-fast-duration -> motion durations.
const NOUN_OF = { suggest: 'suggestions', update: 'updates', preview: 'previews', render: '', get: '', compute: '', calc: '', append: '', allow: '', init: '', setup: '', build: '', make: '', create: '', handle: '', apply: '', mount: '', open: '', show: '', draw: '', wire: '' };
const TWO_VERBS = /^(define|use|read|write|load|save|find|link|split|join|group|sort|match|build|parse|send|fetch|open|close|show|hide|add|remove|move|copy|drag|drop|undo|redo)$/;
// Names that tie chunks together but aren't things a person would name a commit after: a regex
// class (A-Za-z_), a CSS pseudo-class (focus-visible), a data- or aria- attribute, a git flag.
const VENDOR = /(^|\/)(vendor|vendors|third[-_]party|node_modules|lib\/ext)\//i;
const NOT_A_THING = /^(A-Za-z|a-z|A-Z|0-9)|^(Extended_Pictographic|Emoji_Presentation|Emoji_Modifier|Regional_Indicator|White_Space|Alphabetic)$|^(focus|focus-visible|focus-within|first-child|last-child|nth-child|hover|active|checked|disabled|placeholder-shown|not)$|^(data|aria)-|^--(abbrev|format|no-|porcelain|numstat|shortstat|name-only|pretty|oneline|since|until|author|grep|follow|cached|staged|verify|quiet|force|all|tags|depth|unified)/;
function featureName(name) {
  if (NOT_A_THING.test(name) || DOM_API.test(name)) return '';
  // Code abbreviations as a word of the name (eng-pulse, btnRow, cfgPath) name code, not a feature.
  if (name.replace(/^--/, '').split(/[-_]|(?<=[a-z0-9])(?=[A-Z])/).some((w) => /^(eng|btn|cfg|pkg|msg|img|src|ctx|evt|err|str|num|obj|arr|tmp|idx|cnt|val|req|res|elem|util|utils|impl|dlg|hdr|ftr|cmp|rl|rp)$/i.test(w))) return '';
  // gh is GitHub's own CLI: ghRelease -> GitHub release.
  if (/^gh[A-Z][a-z]/.test(name)) { const rest = featureName(name[2].toLowerCase() + name.slice(3)); return rest ? `GitHub ${rest}` : ''; }
  // State flags and shorthand (justMoved, rl-badge, cm-head) name a variable, not a feature.
  if (/^(just|is|has|was|did|can|should|last|prev|next|cur|tmp|old)[A-Z_-]/.test(name) || name.replace(/^--/, '').replace(/^(cm|js|is|has|el|my|u)[-_]/, '').split(/[-_]|(?<=[a-z0-9])(?=[A-Z])/).some((w) => w.length > 0 && w.length <= 2 && !/^(ui|ux|qr|id|os|ai|db|on|in|up|to|by|of|at|go|do|no|it|or|as|be)$/i.test(w))) return '';
  // A product or brand written as one PascalCase word (GitHub, JavaScript) stays as written.
  if (/^[A-Z][a-z]+[A-Z][a-z]+$/.test(name) && /^(GitHub|GitLab|JavaScript|TypeScript|WebKit|YouTube|LinkedIn|PayPal|WordPress|MacBook|iPhone)$/.test(name)) return name;
  let words = name.replace(/^--/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (name.startsWith('--')) words = words.filter((w) => !/^(fast|moderate|slow|exit|sm|md|lg|xl|\d+)$/.test(w));
  while (words.length > 1 && /^(is|has|cm|js|u|el|my|the)$/.test(words[0])) words.shift();
  words = words.filter((w, i) => w.length > 1 || i === 0);
  while (words.length > 1 && /^(ms|px|el|fn|cb|id|ids|list|state|value|min|max|file|files|key|url|path|by|for|of|to|from|with)$/.test(words.at(-1))) words.pop();
  if (words.length > 1 && words[0] in NOUN_OF) {
    const noun = NOUN_OF[words.shift()];
    if (noun) words = [...words.map((w, i) => (i === words.length - 1 ? w.replace(/s$/, '') : w)), noun];
  }
  // Two verbs in a row name what the thing links or does: defineUseLinks -> define-and-use links.
  if (words.length >= 3 && TWO_VERBS.test(words[0]) && TWO_VERBS.test(words[1])) words = [`${words[0]}-and-${words[1]}`, ...words.slice(2)];
  if (name.startsWith('--') && words.length && !/s$/.test(words.at(-1))) words[words.length - 1] += 's';
  const out = words.join(' ');
  return out.length >= 4 && words.length <= 4 && !STOPWORDS.has(out) ? out : '';
}
// A tiny function that only picks a value out of a string (githubRepo: one .match and a return)
// is plumbing, not the feature the group is about.
function parserHelper(name, fs_) {
  for (const f of fs_) {
    const ls = (f.diff || '').split('\n'), at = ls.findIndex((l) => new RegExp(`^\\+\\s*(export\\s+)?(async\\s+)?function\\s+${name.replace(/[$]/g, '\\$')}\\s*\\(|^\\+\\s*(export\\s+)?const\\s+${name.replace(/[$]/g, '\\$')}\\s*=\\s*(async\\s*)?\\(`).test(l));
    if (at < 0) continue;
    const body = [];
    for (let k = at + 1; k < ls.length && body.length < 6; k++) { if (/^\+\}\s*;?\s*$/.test(ls[k])) break; body.push(ls[k]); }
    return body.length <= 3 && body.some((l) => /\.(match|exec|replace|split)\(/.test(l)) && body.some((l) => /\breturn\b/.test(l));
  }
  return false;
}
// A value held for a moment inside one function (const [treeOut, diffOut] = await Promise.all(…),
// const key = dir + head) is how the work is done, not what it is: every place it shows up is in
// one file, it is declared as a plain value, and nothing styles it, exports it or calls it.
function localValue(name, fs_) {
  const x = name.replace(/[$]/g, '\\$');
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return false;
  const word = new RegExp(`(^|[^\\w$.-])${x}(?![\\w$-])`);
  const has = fs_.filter((f) => !f.binary && (f.diff || '').split('\n').some((l) => /^[-+]/.test(l) && word.test(l.slice(1))));
  if (!has.length || new Set(has.map((f) => f.path)).size !== 1) return false;
  const text = has.map((f) => (f.diff || '').split('\n').filter((l) => l[0] === '+').join('\n')).join('\n');
  if (new RegExp(`\\bfunction\\*?\\s+${x}\\b|\\bclass\\s+${x}\\b|\\b${x}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|[\\w$]+\\s*=>)|\\bexport\\b[^\\n]*\\b${x}\\b|(^|[^\\w$.])${x}\\s*\\(`, 'm').test(text)) return false;
  return new RegExp(`\\b(?:const|let|var)\\s+(?:${x}\\b|[\\[{][^=\\n]*\\b${x}\\b[^=\\n]*[\\]}]\\s*=)`).test(text);
}
// The comment you wrote above a new name usually says what it is better than the name does:
// "/* Low-profile scrollbar treatment. */" -> low-profile scrollbar treatment; "One shared highlight
// glides between repository rows." -> a shared highlight that glides between repository rows.
const COMMENT_VERBS = new Set('glides slides fades shows keeps holds lives opens closes moves stays sits follows runs reads writes uses makes lets gives takes picks sorts groups tracks marks turns wraps fills draws renders appears steps hides lifts springs eases snaps scrolls points tells lists checks catches finds saves loads sends handles covers mirrors'.split(' '));
const COMMENT_IMPERATIVE = /^(find|keep|make|use|show|let|give|take|pick|sort|group|track|mark|turn|wrap|fill|draw|render|hide|check|catch|save|load|send|handle|return|get|set|add|remove|skip|try|only|don't|do|note|todo|fixme|hack|see|when|if|this|these|it|we|i)\b/i;
// A plain word that is only ever a field (`soft: true` set here, `x.soft` read there) is how two
// chunks are tied, not what the change is: "Added soft" names nothing.
function plainField(name, fs_) {
  if (!/^[a-z][a-z0-9]*$/.test(name)) return false;
  let seen = 0;
  const any = new RegExp(`(^|[^\\w$-])${name}(?![\\w$-])`, 'g'), field = new RegExp(`(?:\\.|[{,(]\\s*)${name}(?![\\w$-])(?!\\s*\\()|(^|[{,(\\s])${name}\\s*:(?!:)`, 'g');
  for (const f of fs_) {
    if (f.binary) continue;
    for (const l of (f.diff || '').split('\n')) {
      if (l[0] !== '+' || l.startsWith('+++')) continue;
      const body = l.slice(1).replace(/\/\*.*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/, '$1');
      const all = (body.match(any) || []).length;
      if (!all) continue;
      if ((body.match(field) || []).length < all) return false;
      seen += all;
    }
  }
  return seen > 0;
}
function commentPhrase(name, fs_) {
  for (const f of fs_) {
    const lines = (f.status === 'A' && f.content ? f.content.split('\n').map((l) => '+' + l) : (f.diff || '').split('\n'));
    const defines = (l) => l[0] === '+' && (name == null ? /^\+\s*(export\s+)?(async\s+)?(function|class|const|let|[.#][\w-]|--)/.test(l) : definitionsIn(l.slice(1), /\.(s?css|less|sass)$/i.test(f.path) || /^\s*[.#-]/.test(l.slice(1))).includes(name));
    for (let at = lines.findIndex(defines), tries = 0; at >= 0 && tries < 1; at = -1, tries++) {
    if (at < 1) continue;
    const said = [];
    let inBlock = false;
    for (let k = at - 1; k >= 0 && k >= at - 6; k--) {
      const t = lines[k].slice(1).trim();
      if (lines[k][0] !== '+') break;
      if (!inBlock && /\*\/$/.test(t) && !/\/\*/.test(t)) inBlock = true;
      if (!inBlock && !/^(\/\/|\/\*|\*|#(?!\{))/.test(t)) break;
      // A section divider (// ---------- codebase: language mix ----------) is read without its rule.
      said.unshift(t.replace(/^(\/\/+|\/\*+|\*+|#+)\s*/, '').replace(/\s*\*+\/\s*$/, '').replace(/^[-=*#~_]{3,}\s*/, '').replace(/\s*[-=*#~_]{3,}$/, ''));
      if (inBlock && /\/\*/.test(t)) inBlock = false;
    }
    const sentences = said.join(' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/);
    // A short motto first ("Defined here, used there.") is a title, not a description: read on.
    const first = (sentences.length > 1 && sentences[0].split(' ').length <= 6 && /,/.test(sentences[0]) ? sentences[1] : sentences[0]).replace(/[.!?:]$/, '').replace(/^.*\s[›»>]\s/, '');
    // "codebase card on a repo's Overview: language mix, what it's built with" is titled before its colon.
    const titled = first.match(/^([A-Za-z][^:(){}=<>\[\]`]{6,56}):\s+\S/)?.[1];
    // "Something failed: two soft notes" says when it plays, not what it is.
    if (/^(something|anything|nothing|everything|someone|anyone)\b/i.test(first)) continue;
    if (titled && titled.split(' ').length >= 2 && titled.split(' ').length <= 7 && !COMMENT_IMPERATIVE.test(titled) && !/\b(is|are|was|were|should|must|can|will|does|has)\b/.test(titled) && !/\b\w{3,}[^s'’]s (every|each|all|the|a|an|its|their|our|your|this)\b/i.test(titled)) return /^(A|An|The|One)\s/.test(titled) || (/^[A-Z][a-z]/.test(titled) && !/^[A-Z][a-z]+ [A-Z]/.test(titled)) ? titled[0].toLowerCase() + titled.slice(1) : titled;
    if (!first || COMMENT_IMPERATIVE.test(first) || /[`(){}=<>\[\]]/.test(first) || /^(shown|kept|used|made|done|given|taken|seen|known|found|held|left|set|put|read|built|sent|written|drawn|called)\b/i.test(first)) continue;
    let words = first.split(' ');
    const cut = words.findIndex((w, i) => i >= 2 && /^(for|so|because|since|unless|but)$/i.test(w) || /[,;—]$/.test(w));
    if (cut > 0) words = words.slice(0, /[,;—]$/.test(words[cut]) ? cut + 1 : cut).map((w) => w.replace(/[,;—]$/, ''));
    const verbAt = words.findIndex((w, i) => i >= 1 && i <= 4 && COMMENT_VERBS.has(w.toLowerCase()));
    const lower = (ws) => { const out = []; ws.forEach((w, i) => out.push(/^[A-Z](?:[a-z]|$)/.test(w) && (i === 0 || (!/^[A-Z]/.test(out[i - 1] || '') && !/^[A-Z][a-z]/.test(ws[i + 1] || ''))) ? w.toLowerCase() : w)); return out; };
    let phrase;
    if (verbAt > 0) {
      const np = lower(words.slice(0, verbAt));
      if (/^(both|each|all|these|those|they|it|we|you|there|here|then|so|and|or|but)$/i.test(np[0])) continue;
      if (!np.some((w) => w.replace(/[^a-z]/gi, '').length >= 3)) continue; // "gh lives in ..." is about a tool, not the thing
      if (/^(one|the)$/i.test(np[0])) np[0] = 'a';
      phrase = /^(that|which|who)$/i.test(np.at(-1)) ? `${np.join(' ')} ${words.slice(verbAt).join(' ')}` : `${np.join(' ')} that ${words.slice(verbAt).join(' ')}`;
    } else if (words.length <= 5 && !words.some((w) => /^(is|are|was|were|be|been|being|has|have|had|can|could|will|would|should|must|may|might|does|do|did|blocks|crosses|means|needs|gets)$/i.test(w))) phrase = lower(words).join(' ');
    // "Bundle metadata only" is a caveat and "one observer serves every option" a sentence, not a name.
    if (phrase && /\sonly$/i.test(phrase)) continue;
    if (phrase && verbAt <= 0 && /\b\w{3,}s (every|each|all|the|a|an|its|their|our|your|this|that)\b/i.test(phrase)) continue;
    if (phrase && phrase.length >= 8 && phrase.length <= 64 && phrase.split(' ').length >= 2) return phrase;
    }
  }
  return '';
}
// Small style edits, read declaration by declaration: which rule, which property, which way.
const CSS_ELEMENT = { a: 'links', img: 'images', p: 'paragraphs', h1: 'headings', h2: 'headings', h3: 'headings', h4: 'headings', ul: 'lists', ol: 'lists', li: 'list items', button: 'buttons', input: 'inputs', body: 'the page', html: 'the page', nav: 'navigation', footer: 'footer', header: 'header', svg: 'icons', table: 'tables', code: 'code', pre: 'code blocks', blockquote: 'quotes', hr: 'dividers', ':root': 'theme' };
const CSS_PROP = { 'font-size': 'font size', 'font-weight': 'font weight', 'font-family': 'font', 'line-height': 'line height', 'letter-spacing': 'letter spacing', 'border-radius': 'corner radius', 'background-color': 'background', background: 'background', color: 'text color', 'box-shadow': 'shadow', 'z-index': 'stacking', 'max-width': 'max width', 'min-width': 'min width', 'max-height': 'max height', 'min-height': 'min height', 'grid-template-columns': 'columns', gap: 'spacing', 'row-gap': 'row spacing', 'column-gap': 'column spacing', fill: 'fill color', stroke: 'stroke color', 'stroke-width': 'stroke width', 'text-decoration': 'underline', transition: 'transition', opacity: 'opacity' };
function selectorWords(sel) {
  const last = sel.split(',')[0].trim().split(/\s+|>|\+|~/).filter(Boolean);
  const words = [];
  for (const part of last.slice(-2)) {
    const bare = part.replace(/::?[a-z-]+(\([^)]*\))?/g, '').replace(/\[[^\]]*\]/g, '');
    const cls = bare.match(/[.#]([a-z][\w-]*)/gi);
    if (cls) words.push(cls.map((c) => c.slice(1).replace(/^(is|has|js|u)-/, '').replace(/^[a-z]{1,2}-(?=[a-z]{3})/, '').replace(/[-_]+/g, ' ')).join(' '));
    else if (CSS_ELEMENT[bare.toLowerCase()]) words.push(CSS_ELEMENT[bare.toLowerCase()]);
    else if (bare) words.push(bare.toLowerCase());
  }
  const hover = /:hover|:focus/.test(sel) ? ' on hover' : '';
  return (words.at(-1) || '').replace(/\bbtn\b/g, 'button').replace(/\bnav\b/g, 'navigation').replace(/\bimg\b/g, 'image').trim() + hover;
}
// A rule inside a media query only holds there: (hover: none) is touch screens.
const MEDIA_PHRASE = [[/hover:\s*none|pointer:\s*coarse/, 'on touch screens'], [/hover:\s*hover|pointer:\s*fine/, 'on mouse devices'], [/prefers-reduced-motion/, 'with reduced motion'], [/prefers-color-scheme:\s*dark/, 'in dark mode'], [/^\s*print\b/, 'in print'], [/max-width/, 'on narrow screens'], [/min-width/, 'on wide screens']];
function cssSubject(fs_) {
  const edits = [], mediaOf = new Map();
  for (const f of fs_) {
    let sel = '', media = '', depth = 0;
    const rem = new Map(), add = new Map();
    const flush = () => {
      for (const [k, v] of rem) { const [s2, prop] = k.split('\0'); if (!add.has(k)) edits.push({ sel: s2, prop, from: v, to: null, f }); else if (add.get(k) !== v) edits.push({ sel: s2, prop, from: v, to: add.get(k), f }); }
      for (const [k, v] of add) if (!rem.has(k)) { const [s2, prop] = k.split('\0'); edits.push({ sel: s2, prop, from: null, to: v, f }); }
      rem.clear(); add.clear();
    };
    for (const l of (f.diff || '').split('\n')) {
      // (A rule written on one line and closed there, `svg.mix { … }`, is only the line git happened to print: the chunk is not inside it.)
      if (l.startsWith('@@')) { flush(); const h = l.match(/@@[^@]*@@\s*(.*\{)?(.*)$/); sel = h?.[1] && !h[2].includes('}') ? h[1].replace(/\{\s*$/, '').trim() : ''; continue; }
      if (l.startsWith('+++') || l.startsWith('---')) continue;
      const body = l.slice(1);
      let text = body;
      const mq = body.match(/@media\s*([^{]+)\{/);
      if (mq) { media = mq[1].trim(); depth = 0; }
      if (media) depth += (body.match(/\{/g) || []).length - (body.match(/\}/g) || []).length;
      const here = media;
      if (media && depth <= 0) media = '';
      const open = body.lastIndexOf('{');
      // A nested Sass rule (&:hover, &.active) belongs to the rule it sits in.
      if (open >= 0) { const s2 = body.slice(0, open).trim(); sel = s2.startsWith('&') && sel && !sel.startsWith('&') ? sel.split(',')[0].trim() + s2.slice(1) : s2 || sel; text = body.slice(open + 1); }
      if (l[0] !== '+' && l[0] !== '-') { if (body.includes('}')) { flush(); } continue; }
      // A Sass mixin that sets a property counts as setting it: @include themed(color, $dark-700, $dark-300).
      const mixin = text.match(/^\s*@include\s+[\w-]+\(\s*([a-z][a-z-]*)\s*,\s*([^;{}]+)\)\s*;?\s*$/);
      if (mixin) { (l[0] === '+' ? add : rem).set(sel + '\0' + mixin[1], mixin[2].trim()); continue; }
      for (const m of text.matchAll(/(?:^|;)\s*(-?[a-z][a-z-]*)\s*:\s*([^;{}]+)/g)) {
        if (m[1].startsWith('--') || /^(-webkit|-moz)/.test(m[1])) continue;
        (l[0] === '+' ? add : rem).set(sel + '\0' + m[1], m[2].trim());
        mediaOf.set(sel, here);
      }
    }
    flush();
  }
  if (!edits.length || edits.length > 3) return '';
  // A hunk deep inside a rule shows no selector: the stylesheet's own name says where (_articles.scss -> articles).
  const fileWords = (f) => { const n = stemOf(f.path).replace(/[-_]+/g, ' '); return /^(style|styles|main|base|index|global|globals|app|site|variables|theme)$/.test(n) ? '' : n; };
  let sels = [...new Set(edits.map((e) => selectorWords(e.sel) || fileWords(e.f)).filter(Boolean))];
  // "links and links on hover" is just links.
  sels = sels.filter((x) => !(x.endsWith(' on hover') && sels.includes(x.slice(0, -9))));
  if (!sels.length || sels.length > 2 || sels.some((x) => x.length > 28)) return '';
  const num = (v) => { const m = String(v || '').match(/^(-?[\d.]+)(px|rem|em|%|vh|vw)?$/); return m ? parseFloat(m[1]) : null; };
  const verbOf = (e) => (e.to == null ? 'Removed' : e.from == null ? 'Added' : num(e.from) != null && num(e.to) != null ? (num(e.to) < num(e.from) ? 'Reduced' : 'Increased') : 'Changed');
  const props = edits.map((e) => ({ v: verbOf(e), p: CSS_PROP[e.prop] || e.prop.replace(/-/g, ' ') }));
  const verbs = [...new Set(props.map((x) => x.v))];
  const verb = verbs.length === 1 ? verbs[0] : 'Adjusted';
  const what = list([...new Set(props.map((x) => x.p))]);
  const where = list(sels);
  const prep = verb === 'Removed' ? 'from' : verb === 'Added' ? 'to' : 'for';
  const medias = [...new Set(edits.map((e) => mediaOf.get(e.sel) || ''))];
  const onlyIn = medias.length === 1 && medias[0] ? MEDIA_PHRASE.find(([re]) => re.test(medias[0]))?.[1] || '' : '';
  // Full opacity under a media query is "always shown there": Stopped always showing discard on touch screens.
  if (onlyIn && edits.length === 1 && edits[0].prop === 'opacity' && (edits[0].to ?? edits[0].from) === '1' && (edits[0].to == null || edits[0].from == null)) return edits[0].to == null ? `Stopped always showing ${where} ${onlyIn}` : `Kept ${where} visible ${onlyIn}`;
  const gm = `${verb} ${what} ${prep} ${where}${onlyIn ? ' ' + onlyIn : ''}`;
  return gm.length <= 70 ? gm : '';
}
// The label people see on a new element is its name: <button class="modal-handle" aria-label="Close
// sheet"> is a close sheet button, not a modal handle.
function labelPhrase(name, fs_) {
  if (name.startsWith('--')) return '';
  const esc_ = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const f of fs_) for (const l of (f.diff || '').split('\n')) {
    if (l[0] !== '+') continue;
    const m = l.match(new RegExp(`<(\\w+)[^>]*class="[^"]*\\b${esc_}\\b[^"]*"[^>]*>`));
    if (!m) continue;
    // What it is called: its aria-label, else the words on it (past any ${icon(...)} in a template), and
    // a title only when it reads as a name. A tooltip ("Every push this week, added up") is a sentence about it.
    const shown = l.slice(l.indexOf(m[0]) + m[0].length).replace(/^(?:\s*\$\{[^}]*\})+\s*/, '').match(/^([A-Za-z][^<{$]{2,30})</)?.[1];
    const tip = m[0].match(/title="([^"]{3,40})"/)?.[1];
    const label = m[0].match(/aria-label="([^"]{3,40})"/)?.[1] || shown || (tip && !/[,.:;]/.test(tip) && tip.trim().split(/\s+/).length <= 4 ? tip : '');
    if (!label || /\$\{/.test(label)) continue;
    const tag = { button: 'button', a: 'link', input: 'field', select: 'menu', nav: 'menu' }[m[1].toLowerCase()] || '';
    if (!tag && !/\s/.test(label.trim())) continue;
    const words_ = label.trim().replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
    return `${/s$/.test(words_) || /^(this|that|these|those|my|your|our|the|all|every|each)\b/i.test(words_) ? '' : /^[aeiou]/i.test(words_) ? 'an ' : 'a '}${words_}${tag && !new RegExp(`\\b${tag}$`, 'i').test(words_) ? ' ' + tag : ''}`;
  }
  return '';
}
// A view renamed in place: exports and the header both swap one word for another.
function renameOf(f) {
  const d = f.diff || '';
  const gone = [...d.matchAll(/^-\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const came = [...d.matchAll(/^\+\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  for (const a of gone) for (const b of came) {
    if (a === b) continue;
    let k = 0; while (k < a.length && a[k] === b[k]) k++;
    const pre = a.slice(0, k);
    const oldW = a.slice(k), newW = b.slice(k);
    if (pre.length >= 3 && /^[A-Z][a-z]+$/.test(oldW) && /^[A-Z][a-z]+$/.test(newW) && came.length <= 6) {
      // The header should agree: the old word leaves it, the new one arrives.
      const head = (sign) => (d.split('\n').find((l) => l[0] === sign && /^.\s*(\/\/|\/\*|\*)/.test(l)) || '');
      if (head('-').includes(oldW) && head('+').includes(newW)) return [oldW, newW];
      if (!head('-') && !head('+')) return [oldW, newW];
    }
  }
  return null;
}
function shapeSubject(fs_, { label, reasons, unused }) {
  const all = (fn) => fs_.every(fn);
  const statusVerb = all((f) => f.status === 'A') ? 'Added' : all((f) => f.status === 'D') ? 'Removed' : 'Updated';
  // Shapes the grouping already named (round 17): the first commit of a project, one file split
  // into several, a Sass move from @import to @use, a clean-out of one stylesheet.
  if (reasons.has('first commit') && all((f) => f.status === 'A')) return { type: 'feat', emoji: '🎉', gitmoji: 'Initial commit' };
  if (reasons.has('one file split up')) {
    const gone = fs_.filter((f) => f.status === 'D' && !f.binary).sort((a, b) => b.del - a.del)[0];
    const fresh = gone ? fs_.filter((f) => f.status === 'A' && path.extname(f.path) === path.extname(gone.path)) : [];
    if (gone && fresh.length >= 3) {
      const dirs = [...new Set(fresh.map((f) => path.dirname(f.path)))].sort((a, b) => fresh.filter((f) => path.dirname(f.path) === b).length - fresh.filter((f) => path.dirname(f.path) === a).length);
      return { type: 'refactor', emoji: '♻️', gitmoji: `Split ${path.basename(gone.path)} into ${fresh.length} files${dirs[0] && dirs[0] !== '.' ? ' under ' + dirs[0] : ''}` };
    }
  }
  if (reasons.has('removed together') && all((f) => f.status === 'D')) return { type: 'chore', emoji: '🔥', gitmoji: `Removed ${fs_.length} unused ${all((f) => /\.svg$/i.test(f.path)) ? 'icons' : all((f) => !/\.svg$/i.test(f.path)) ? 'images' : 'icons and images'}` };
  if (reasons.has('describes the saved media')) {
    const media = fs_.filter((f) => f.binary), data = fs_.filter((f) => !f.binary);
    if (media.length >= 2 && data.length === 1 && media.every((f) => f.status === 'M')) { const clips = media.filter((f) => /\.(mp4|webm|mov)$/i.test(f.path)).length; return { type: 'chore', emoji: '🍱', gitmoji: `Re-saved ${media.length - clips} images${clips ? ` and ${clips === 1 ? 'a video' : clips + ' videos'}` : ''}, with their details in ${path.basename(data[0].path)}` }; }
  }
  if (reasons.has('moves to Sass modules') && fs_.filter((f) => /\.(scss|sass)$/i.test(f.path)).length >= fs_.length * 0.7) return { type: 'refactor', emoji: '♻️', gitmoji: 'Moved the Sass partials from @import to @use' };
  if (reasons.has('stylesheet clean-out') && fs_.length === 1 && fs_[0].ids) return { type: 'refactor', emoji: '🔥', gitmoji: `Removed unused styles in ${fs_[0].ids.length} places in ${path.basename(fs_[0].path)}` };
  // Built files with no diff to read (three zips in dist/): named by what they share and what they are.
  if (fs_.length >= 2 && all((f) => f.binary && !f.diff && !isAsset(kindOf(f.path)))) {
    const exts = [...new Set(fs_.map((f) => path.extname(f.path).slice(1).toLowerCase()))];
    if (exts.length === 1 && exts[0]) {
      const parts = fs_.map((f) => path.basename(f.path, path.extname(f.path)).toLowerCase().split(/[-_. ]+/));
      const shared = [];
      for (let k = 0; parts.every((p) => p[k] && p[k] === parts[0][k]); k++) shared.push(parts[0][k]);
      const name = shared.join(' ');
      if (name || ARCHIVE.test(exts[0])) return { type: 'chore', emoji: statusVerb === 'Removed' ? '🔥' : '🍱', gitmoji: `${statusVerb} the ${name ? name + ' ' : ''}${exts[0]} ${ARCHIVE.test(exts[0]) ? 'downloads' : 'files'}` };
    }
  }
  // Pictures swapped for the same name in another format (logo.png out, logo.webp in), with the
  // lines that now point at the new names and nothing else: a conversion, named for what was converted.
  {
    const isPic = (f) => isAsset(kindOf(f.path)), ext = (f) => path.extname(f.path).slice(1).toLowerCase();
    const bare = (f) => f.path.slice(0, f.path.length - path.extname(f.path).length);
    const came = new Map(fs_.filter((f) => f.status === 'A' && isPic(f)).map((f) => [bare(f), f]));
    const pairs = fs_.filter((f) => f.status === 'D' && isPic(f) && came.has(bare(f)) && ext(came.get(bare(f))) !== ext(f));
    const rest = fs_.filter((f) => !isPic(f));
    if (pairs.length >= 2 && pairs.length * 2 === fs_.length - rest.length && rest.every((f) => f.status === 'M' && f.add === f.del)) {
      const from = [...new Set(pairs.map(ext))], to = [...new Set(pairs.map((f) => ext(came.get(bare(f)))))];
      const FMT = (e) => ({ jpg: 'JPEG', jpeg: 'JPEG', webp: 'WebP' }[e] || e.toUpperCase());
      const entries = rest.filter((f) => collectionOf(f.path) && /\.(md|markdown|mdx)$/i.test(f.path));
      const dirs = pairs.map((f) => path.dirname(f.path).split('/'));
      let shared = 0; while (dirs.every((d) => d[shared] && d[shared] === dirs[0][shared])) shared++;
      const folder = shared ? dirs[0][shared - 1] : '';
      const name = entries.length === 1 ? path.basename(entries[0].path, path.extname(entries[0].path)).replace(/[-_]+/g, ' ') : /^(images?|img|assets|public|static|src|\d+)$/i.test(folder) ? '' : folder.replace(/[-_]+/g, ' ');
      const noun = pairs.every((f) => /icon/.test(kindOf(f.path))) ? 'icons' : 'images';
      if (from.length === 1 && to.length === 1) return { type: 'chore', emoji: '🍱', gitmoji: `Converted ${pairs.length} ${name ? name + ' ' : ''}${FMT(from[0])} ${noun} to ${FMT(to[0])}` };
    }
  }
  // Entries taken out of a collection, with their pictures (and the old addresses sent somewhere
  // else): named by how many went, and by the tag they all carried.
  {
    const written = (f) => collectionOf(f.path) && /\.(md|markdown|mdx)$/i.test(f.path);
    const gone = fs_.filter((f) => f.status === 'D' && written(f)), rest = fs_.filter((f) => !(f.status === 'D' && written(f)));
    const pics = rest.filter((f) => f.status === 'D' && isAsset(kindOf(f.path)));
    const routes = rest.filter((f) => f.status === 'M' && /redirect/i.test(f.diff || '') && /\.(json|ya?ml|toml)$|(^|\/)_redirects$/i.test(f.path));
    if (gone.length >= 2 && pics.length + routes.length === rest.length) {
      const tagsOf = (f) => { const m = (f.diff || '').match(/^-(?:tags?|categor(?:y|ies)):\s*(.+?)\s*$/m); return m ? m[1].replace(/^\[|\]$/g, '').split(',').map((t) => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : []; };
      const tag = tagsOf(gone[0]).find((t) => t.length <= 20 && gone.every((f) => tagsOf(f).includes(t))) || '';
      const coll = collectionOf(gone[0].path), noun = /^(blogs?|posts?|articles?|writing|journal|news)$/.test(coll) ? 'posts' : coll.replace(/[-_]+/g, ' ');
      return { type: 'chore', emoji: '🔥', gitmoji: `Removed ${gone.length} ${tag ? tag + ' ' : ''}${noun}${routes.length ? ' and redirected their URLs' : pics.length ? ' and their images' : ''}` };
    }
  }
  // Deleted images no change in the pile stops pointing at were unused.
  if (fs_.length >= 2 && all((f) => f.status === 'D' && isAsset(kindOf(f.path)) && unused(f.path))) {
    const a = assetSubject(fs_);
    if (a && a.verb === 'Removed') return { type: 'chore', emoji: '🔥', gitmoji: `Removed ${/^\d+ /.test(a.what) ? a.what.replace(/^(\d+) /, '$1 unused ') : 'unused ' + a.what}` };
  }
  // A README rewritten (most of what was there replaced, and more written), with the pictures it
  // now shows: said as that, since no two or three terms would cover it.
  {
    const docs = fs_.filter((f) => f.status === 'M' && kindOf(f.path) === 'doc'), pics = fs_.filter((f) => f.status === 'A' && isAsset(kindOf(f.path)));
    const readme = docs.find((f) => /(^|\/)readme(\.[a-z]+)?$/i.test(f.path));
    if (readme && docs.length === 1 && docs.length + pics.length === fs_.length && readme.del >= 60 && readme.add >= readme.del) {
      const names = pics.map((f) => nameOf(f.path).toLowerCase()).filter(Boolean);
      const gm = `Rewrote the README${names.length && names.length <= 3 ? ` with ${list(names)} image${names.length > 1 ? 's' : ''}` : names.length ? ` with ${names.length} images` : ''}`;
      return { type: 'docs', emoji: '📝', gitmoji: gm.length <= 72 ? gm : 'Rewrote the README' };
    }
  }
  // A README says which parts it now covers: the term each changed row or bullet leads with.
  if (all((f) => f.status === 'M' && kindOf(f.path) === 'doc') && fs_.some((f) => /(^|\/)readme(\.[a-z]+)?$/i.test(f.path))) {
    const lead = [], heads = [];
    for (const f of fs_) for (const l of (f.diff || '').split('\n')) {
      if (l[0] !== '+' || l.startsWith('+++')) continue;
      const m = l.match(/^\+\s*(?:[-*|>]\s*)*\*\*([A-Za-z][^*|]{1,28})\*\*/), h = l.match(/^\+#{1,4}\s+([A-Za-z][^#]{2,28}?)\s*$/);
      if (m && !/[.!?:]$/.test(m[1].trim()) && !lead.includes(m[1].trim())) lead.push(m[1].trim());
      if (h && !heads.includes(h[1])) heads.push(h[1]);
    }
    const terms = [...lead, ...heads.filter((h) => !lead.includes(h))].slice(0, 3);
    while (terms.length > 1 && `Updated README for ${list(terms)}`.length > 60) terms.pop();
    if (terms.length) return { type: 'docs', emoji: '📝', gitmoji: `Updated README for ${list(terms)}` };
  }
  // Entries of one collection, edited but not added.
  const collName = collectionOf(fs_[0].path);
  if (collName && fs_.length >= 2 && all((f) => collectionOf(f.path) === collName && f.status === 'M' && /\.(md|markdown|mdx|html)$/i.test(f.path))) {
    const what = label.toLowerCase();
    // The same front-matter key changed in each (tags: [Health] -> tags: [Thoughts]).
    const edits = fs_.map((f) => {
      const ls = (f.diff || '').split('\n').filter((l) => /^[-+]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const at = +((f.diff || '').match(/^@@ -(\d+)/m)?.[1] || 99);
      const kv = ls.map((l) => l.match(/^([-+])([A-Za-z][\w-]*):\s*(.+?)\s*$/));
      if (!ls.length || ls.length > 4 || at > 12 || kv.some((m) => !m) || new Set(kv.map((m) => m[2])).size !== 1) return null;
      const vals = (sign) => kv.filter((m) => m[1] === sign).flatMap((m) => m[3].replace(/^\[|\]$/g, '').split(',').map((v) => v.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
      const was = vals('-');
      return { key: kv[0][2], now: vals('+').filter((v) => !was.includes(v)) };
    });
    if (edits.every(Boolean) && new Set(edits.map((e) => e.key)).size === 1) {
      const key = edits[0].key, vals = [...new Set(edits.flatMap((e) => e.now))];
      if (vals.length && vals.length <= 3 && vals.every((v) => v.length <= 24)) {
        const gm = TAG_KEYS.test(key) ? `Retagged ${fs_.length} ${what} as ${list(vals)}` : `Changed ${key.replace(/[-_]+/g, ' ')} to ${list(vals)} in ${fs_.length} ${what}`;
        if (gm.length <= 72) return { type: 'docs', emoji: '📝', gitmoji: gm };
      }
    }
  }
  // One page, layout or section deleted, with nothing else: named for the file, not for words that were on it.
  if (fs_.length === 1 && fs_[0].status === 'D' && !isAsset(kindOf(fs_[0].path)) && partKind(fs_[0].path)) {
    const name = nameOf(fs_[0].path).toLowerCase(), kind = partKind(fs_[0].path);
    return { type: 'refactor', emoji: '🔥', gitmoji: `Removed the ${name}${new RegExp(`\\b${kind}$`).test(name) ? '' : ' ' + kind}` };
  }
  // Moved: the comment written at the new place says where it lives now.
  if ([...reasons].some((r) => r.startsWith('moves '))) {
    for (const sentence of addedComments(fs_)) {
      const m = sentence.replace(/\s*\([^)]*\)/g, '').match(/^(The [a-z]+(?: [a-z]+){0,2}) (?:now )?(?:lives|sits|happens|runs|is|goes) (?:on|in|at|under) ((?:the )?[A-Za-z]+(?: [a-z]+)?)(?=$|[:,;—])/);
      if (m) return { type: 'refactor', emoji: '🚚', gitmoji: `Moved the ${m[1].slice(4)} to ${m[2]}` };
    }
  }
  // A part taken out: almost nothing added, and a deleted file or a removed heading says what it was.
  const add = fs_.reduce((n, f) => n + f.add, 0), del = fs_.reduce((n, f) => n + f.del, 0);
  if (fs_.length >= 2 && del >= 8 && del >= add * 3 && !fs_.some((f) => f.status === 'A')) {
    const gone = fs_.filter((f) => f.status === 'D' && !isAsset(kindOf(f.path)));
    if (gone.length === 1) {
      const name = nameOf(gone[0].path).toLowerCase(), kind = partKind(gone[0].path);
      return { type: 'refactor', emoji: '🔥', gitmoji: `Removed the ${name}${kind && !new RegExp(`\\b${kind}$`).test(name) ? ' ' + kind : ''}` };
    }
    // "// Count-up numbers" above a block that went: the block's own title.
    const titles = [];
    for (const f of fs_) { const ls = (f.diff || '').split('\n');
      for (let k = 0; k < ls.length - 1; k++) {
        const m = ls[k].match(/^-\s*(?:\/\/+|\/\*+|#)\s*([A-Z][\w’'-]*(?: [\w’'-]+){0,4})\s*(?:\*\/)?\s*$/);
        if (m && /^-\s*[^\s/*#]/.test(ls[k + 1]) && !COMMENT_IMPERATIVE.test(m[1]) && !titles.includes(m[1])) titles.push(m[1]);
      } }
    if (titles.length && titles.length <= 3) return { type: 'refactor', emoji: '🔥', gitmoji: `Removed ${list(titles.map((t) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t)))}` };
  }
  return null;
}
// What a change says about itself, read without any model.
// Sentences from the comments written with a change: consecutive "+ // ..." lines read as one block.
function addedComments(fs_) {
  const out = [];
  for (const f of fs_) {
    let cur = [];
    const done = () => { if (cur.length) out.push(...cur.join(' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/)); cur = []; };
    for (const l of (f.diff || '').split('\n')) {
      const c = l[0] === '+' && !l.startsWith('+++') ? l.slice(1).trim().match(/^(?:\/\/+|\/\*+|\*(?!\/)|#(?![{!\w]))\s*(.*?)\s*(?:\*+\/)?$/) : null;
      if (c) cur.push(c[1]); else done();
    }
    done();
  }
  return out.map((s) => s.replace(/[.!?:]+$/, '').trim()).filter((s) => s.length >= 8 && !/[`{}=<>\[\]]/.test(s));
}

export { shapeSubject, featureName, parserHelper, localValue, plainField, NOT_A_THING, commentPhrase, labelPhrase, TWO_VERBS, NOUN_OF, addedComments, cssSubject, renameOf, VENDOR };
