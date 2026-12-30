// Reading code the way it is written, not by the look of a line. A small scanner for JavaScript and
// TypeScript, and one for CSS and SCSS: enough to know, for every line, whether it is code, a comment
// or the inside of a string or template, how deep in braces it sits, and what it declares. It reads
// whole files and also pieces of a diff, where the text starts and stops anywhere; when a piece can't
// be read with confidence it says so (`known: false`) and the caller keeps its older, simpler reading.
// No dependencies, no network, no AI. One pass over the text.

const JS_FILE = /\.(m?[jt]sx?|cjs)$/i;
const CSS_FILE = /\.(s?css|less)$/i;
export const langOf = (p) => (JS_FILE.test(p) ? 'js' : CSS_FILE.test(p) ? (/\.css$/i.test(p) ? 'css' : 'scss') : null);

// Which readers of the engine use this module.
//   seams       subhunk.mjs: a line inside a template, a comment or a value never starts a part
//   comments    commit.mjs, names a chunk uses: comments are taken out by the scanner, so a `/*` inside
//               a string or a regular expression no longer swallows the lines after it
//   styleNames  commit.mjs: in a sheet a class or an id is only named in a selector (not `#fafaf9`, not `.png`)
//   defs        commit.mjs: a `function x` or `const x` inside a string or template text declares nothing
//   selectors   commit.mjs: every rule that opens on a line defines its classes (one-line @media blocks)
// defs and selectors read the code correctly but each lowers one answer-key case (round 23). Round 24
// traced why and found no general rule that wins it back, so both stay off (logs/bench: mechanisms.md).
// defs: a test that quotes 'function x' no longer counts as a second definer of x, so the helper's one
// real definer pulls its callers and tests into one commit. selectors: the second rule on a line gains
// a definer, which swaps a same-file "both add" tie for a "uses" tie to the style block.
// bench only: STAGED_SYNTAX='{"defs":true}' turns one on or off without editing this file.
export const SYNTAX = { seams: true, comments: true, styleNames: true, defs: false, selectors: false };
if (process.env.STAGED_SYNTAX) { try { Object.assign(SYNTAX, JSON.parse(process.env.STAGED_SYNTAX)); } catch {} }
const ID_START = /[A-Za-z_$]/, ID_PART = /[\w$]/;
// after these words a `/` starts a regular expression, not a division
const REGEX_AFTER = new Set('return typeof instanceof in of new delete void throw case do else yield await'.split(' '));
const blank = (n) => ' '.repeat(n);

// ---------- JavaScript ----------
// One pass over `lines`. `start`: 'code', 'template' (the text begins inside a `…` literal) or
// 'comment' (inside /* … */). Returns one record per line:
//   starts  what the line begins inside: 'code' | 'template' | 'comment'
//   depth   brace depth of code at the start of the line (can go below 0 in a piece of a file)
//   tpl     how many template literals are open at the start of the line
//   code    the line with comments blanked out
//   bare    the line with comments, string and template text and regex bodies blanked out
// and counts of what read wrongly: `${` met in plain code, and lines of template text that look like code.
const CODEY = /^\s*(?:(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b|(?:export\s+)?(?:const|let|var|class)\s+[\w$]+|import\s+[\w{*]|\}\s*$|\}\);?\s*$|\}\s*else\b|return\b.*;\s*$|(?:if|for|while|switch)\s*\(.*\{\s*$)/;
export function scanJs(lines, start = 'code') {
  const out = new Array(lines.length);
  // frames: code frames count their own open braces; a template frame sits between two code frames
  const stack = [{ t: 'code', braces: 0 }];
  if (start === 'template') stack.push({ t: 'tpl' });
  let comment = start === 'comment', depth = 0, last = '', odd = 0, codey = 0, minDepth = 0;
  for (let n = 0; n < lines.length; n++) {
    const s = lines[n], len = s.length;
    const top0 = stack[stack.length - 1];
    const tplOpen = stack.reduce((c, f) => c + (f.t === 'tpl' ? 1 : 0), 0);
    const rec = { starts: comment ? 'comment' : top0.t === 'tpl' ? 'template' : 'code', depth, tpl: tplOpen, code: '', bare: '' };
    if (rec.starts === 'template' && CODEY.test(s)) codey++;
    let code = '', bare = '', i = 0;
    while (i < len) {
      const c = s[i];
      if (comment) {
        const e = s.indexOf('*/', i);
        if (e < 0) { code += blank(len - i); bare += blank(len - i); i = len; } else { code += blank(e + 2 - i); bare += blank(e + 2 - i); i = e + 2; comment = false; }
        continue;
      }
      const top = stack[stack.length - 1];
      if (top.t === 'tpl') {
        if (c === '\\') { code += s.slice(i, i + 2); bare += blank(Math.min(2, len - i)); i += 2; continue; }
        if (c === '`') { stack.pop(); code += c; bare += c; i++; last = 'str'; continue; }
        if (c === '$' && s[i + 1] === '{') { stack.push({ t: 'code', braces: 0, hole: true }); code += '${'; bare += '${'; i += 2; last = '{'; continue; }
        code += c; bare += ' '; i++; continue;
      }
      // code
      if (c === ' ' || c === '\t') { code += c; bare += c; i++; continue; }
      if (c === '/' && s[i + 1] === '/') { code += blank(len - i); bare += blank(len - i); i = len; continue; }
      if (c === '/' && s[i + 1] === '*') { comment = true; code += '  '; bare += '  '; i += 2; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1; while (j < len && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
        // a quote that never closes on its line is not a string (an apostrophe in JSX text)
        if (j >= len) { code += c; bare += ' '; i++; continue; }
        code += s.slice(i, j + 1); bare += c + blank(j - i - 1) + c; i = j + 1; last = 'str'; continue;
      }
      if (c === '`') { stack.push({ t: 'tpl' }); code += c; bare += c; i++; continue; }
      if (c === '/') {
        const isRe = last === '' || last === 'op' || last === '(' || last === '[' || last === '{' || last === '}' || last === ',' || last === 'kw';
        if (isRe) {
          let j = i + 1, cls = false, ok = false;
          for (; j < len; j++) { const d = s[j]; if (d === '\\') { j++; continue; } if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) { ok = true; break; } }
          if (ok) { let k = j + 1; while (k < len && /[a-z]/.test(s[k])) k++; code += s.slice(i, k); bare += '/' + blank(j - i - 1) + '/' + s.slice(j + 1, k); i = k; last = 'str'; continue; }
        }
        code += c; bare += c; i++; last = 'op'; continue;
      }
      if (ID_START.test(c)) {
        let j = i + 1; while (j < len && ID_PART.test(s[j])) j++;
        const w = s.slice(i, j); code += w; bare += w; i = j; last = REGEX_AFTER.has(w) ? 'kw' : 'id'; continue;
      }
      if (c >= '0' && c <= '9') { let j = i + 1; while (j < len && /[\w.]/.test(s[j])) j++; code += s.slice(i, j); bare += s.slice(i, j); i = j; last = 'id'; continue; }
      if (c === '{') { top.braces++; depth++; code += c; bare += c; i++; last = '{'; continue; }
      if (c === '}') {
        if (top.braces === 0 && top.hole) { stack.pop(); code += c; bare += c; i++; last = 'str'; continue; }
        top.braces--; depth--; if (depth < minDepth) minDepth = depth;
        code += c; bare += c; i++; last = '}'; continue;
      }
      if (c === '$' && s[i + 1] === '{') odd++;
      code += c; bare += c; i++;
      last = c === ')' ? ')' : c === ']' ? ']' : c === '(' ? '(' : c === '[' ? '[' : c === ',' ? ',' : 'op';
    }
    rec.code = code; rec.bare = bare; out[n] = rec;
  }
  out.odd = odd; out.codey = codey; out.minDepth = minDepth;
  out.endsIn = comment ? 'comment' : stack[stack.length - 1].t === 'tpl' ? 'template' : 'code';
  return out;
}

// A piece of a file: where does it start? Read it each way and keep the reading that reads cleanly.
// `known` is false when two readings are as good as each other.
export function scanJsPiece(lines) {
  const raw = lines.join('\n');
  const tries = ['code'];
  if (raw.includes('`')) tries.push('template');
  const close = raw.indexOf('*/'), open = raw.indexOf('/*');
  if (close >= 0 && (open < 0 || close < open)) tries.push('comment');
  const reads = tries.map((t) => { const r = scanJs(lines, t); return { t, r, bad: r.odd * 2 + r.codey }; });
  if (reads.length === 1) return Object.assign(reads[0].r, { known: true, start: 'code' });
  reads.sort((a, b) => a.bad - b.bad);
  // a comment's end with no start before it can only be read one way, unless that `*/` sits in a string
  const com = reads.find((x) => x.t === 'comment');
  if (com) { const asCode = reads.find((x) => x.t === 'code'); if (com.bad <= asCode.bad && /^\s*(\*|\/\*)/.test(lines.find((l) => l.trim()) || '') ) return Object.assign(com.r, { known: true, start: 'comment' }); }
  const best = reads.filter((x) => x.t !== 'comment');
  if (best.length === 1) return Object.assign(best[0].r, { known: true, start: best[0].t });
  const known = best[0].bad < best[1].bad;
  const pick = known ? best[0] : best.find((x) => x.t === 'code');
  return Object.assign(pick.r, { known, start: pick.t });
}

// What a JavaScript text declares. Each entry: { name, kind, line, end, depth, names?, from?, exported?, parent? }
// kind: 'function' | 'class' | 'method' | 'const' | 'import' | 'export'. `depth` 0 is the top of the
// text. For a piece of a file pass the lines of scanJsPiece and its result as `scan`.
const TOKEN = /[A-Za-z_$][\w$]*|\d[\w.]*|=>|\.\.\.|[{}()\[\];,=:*.?<>!&|+\-/]|[`'"]/g;
const CARRY = new Set(['=', ',', '(', '[', '.', '?', ':', '=>', '&', '|', '+', '-', '*', '/', '<', '!', 'op']);
export function outlineJs(lines, scan = null) {
  const sc = scan || scanJs(lines);
  const decls = [];
  const braces = []; // kind of each open brace: 'block' | 'class' | 'obj' | 'fn'
  let paren = 0, prev = '', prevLine = -1;
  const waiting = []; // declarations not yet closed: { d, at: braces.length, body: -1 | brace index }
  const closeAt = (level, line) => { for (let k = waiting.length - 1; k >= 0; k--) if (waiting[k].at >= level && waiting[k].body < 0) { waiting[k].d.end = line; waiting.splice(k, 1); } };
  // tokens of the whole text, with their line
  const toks = [];
  for (let n = 0; n < lines.length; n++) { if (sc[n].starts !== 'code' && !sc[n].bare.trim()) continue; for (const m of sc[n].bare.matchAll(TOKEN)) toks.push([m[0], n, m.index]); }
  const word = (t) => t && /^[A-Za-z_$]/.test(t[0]);
  let stmt = true; // at the start of a statement (or of a property, inside an object)
  for (let i = 0; i < toks.length; i++) {
    const [t, n] = toks[i];
    const inKind = braces[braces.length - 1] || 'top';
    // a new line starts a statement unless the one before carries on
    if (n !== prevLine && paren === 0 && !CARRY.has(prev) && inKind !== 'obj') stmt = true;
    if (stmt && paren === 0 && word(toks[i])) {
      const level = braces.length;
      let j = i, exported = false;
      const peek = (k) => (toks[k] ? toks[k][0] : '');
      if (inKind === 'class' || inKind === 'obj') {
        // a method: [static] [async] [get|set] [*] name (
        while (['static', 'async', 'get', 'set', '*'].includes(peek(j)) && peek(j + 1) !== '(' && peek(j + 1) !== ':' && peek(j + 1) !== '=' && peek(j + 1) !== ',') j++;
        const name = peek(j);
        if (/^[A-Za-z_$]/.test(name)) {
          const after = peek(j + 1);
          let kind = null;
          if (after === '(') kind = 'method';
          else if ((after === ':' || after === '=') && (peek(j + 2) === 'function' || (peek(j + 2) === 'async' && (peek(j + 3) === 'function' || peek(j + 3) === '(')) || arrowAt(toks, j + 2))) kind = 'method';
          if (kind) { const d = { name, kind, line: n, end: n, depth: level, parent: inKind }; decls.push(d); waiting.push({ d, at: level, body: -1 }); }
        }
      } else {
        closeAt(level, prevLine < 0 ? n : Math.max(prevLine, 0));
        if (peek(j) === 'export') { exported = true; j++; if (peek(j) === 'default') j++; }
        if (peek(j) === 'import' && peek(j + 1) !== '(' && peek(j + 1) !== '.') {
          const names = []; let k = j + 1, end = n;
          for (; k < toks.length && toks[k][0] !== ';' && (toks[k][1] === n || paren === 0 && braces.length === level && (CARRY.has(peek(k - 1)) || peek(k) === 'from' || peek(k - 1) === 'from' || peek(k) === '}' || peek(k - 1) === '{')); k++) {
            if (word(toks[k]) && !['from', 'as', 'type'].includes(toks[k][0]) && peek(k - 1) !== 'as' || (word(toks[k]) && peek(k - 1) === 'as')) { if (peek(k + 1) !== 'as') names.push(toks[k][0]); }
            end = toks[k][1];
          }
          const text = sc.slice(n, end + 1).map((r) => r.code).join(' ');
          const from = text.match(/['"]([^'"]+)['"]\s*;?\s*$/)?.[1] || null;
          decls.push({ name: from || names[0] || '', kind: 'import', line: n, end, depth: level, names, from });
          i = k - 1; prev = ';'; prevLine = end; stmt = true; continue;
        }
        let k = j; if (peek(k) === 'async' && peek(k + 1) === 'function') k++;
        if (peek(k) === 'function') {
          k++; if (peek(k) === '*') k++;
          if (word(toks[k]) && peek(k + 1) === '(') { const d = { name: peek(k), kind: 'function', line: n, end: n, depth: level, exported }; decls.push(d); waiting.push({ d, at: level, body: -1 }); }
        } else if (peek(k) === 'class' && word(toks[k + 1])) {
          const d = { name: peek(k + 1), kind: 'class', line: n, end: n, depth: level, exported }; decls.push(d); waiting.push({ d, at: level, body: -1, cls: true });
        } else if (['const', 'let', 'var'].includes(peek(k))) {
          if (word(toks[k + 1])) {
            const fn = peek(k + 2) === '=' && (peek(k + 3) === 'function' || (peek(k + 3) === 'async' && (peek(k + 4) === 'function' || peek(k + 4) === '(' || peek(k + 5) === '=>')) || arrowAt(toks, k + 3));
            const d = { name: peek(k + 1), kind: fn ? 'function' : 'const', line: n, end: n, depth: level, exported }; decls.push(d); waiting.push({ d, at: level, body: -1, plain: !fn });
          } else if (peek(k + 1) === '{' || peek(k + 1) === '[') {
            const names = []; let q = k + 2, dp = 1;
            for (; q < toks.length && dp > 0; q++) { const x = toks[q][0]; if (x === '{' || x === '[') dp++; else if (x === '}' || x === ']') dp--; else if (word(toks[q]) && peek(q + 1) !== ':') names.push(x); }
            if (names.length) { const d = { name: names[0], names, kind: 'const', line: n, end: toks[Math.min(q, toks.length) - 1][1], depth: level, exported }; decls.push(d); waiting.push({ d, at: level, body: -1, plain: true }); }
            i = q - 1; prev = toks[i][0]; prevLine = toks[i][1]; stmt = false; continue;
          }
        } else if (exported && peek(j) === '{') {
          const names = []; let q = j + 1;
          for (; q < toks.length && toks[q][0] !== '}'; q++) if (word(toks[q]) && toks[q][0] !== 'as' && peek(q - 1) !== 'as') names.push(toks[q][0]);
          decls.push({ name: names[0] || '', names, kind: 'export', line: n, end: toks[Math.min(q, toks.length - 1)][1], depth: level });
          i = Math.min(q, toks.length - 1); prev = '}'; prevLine = toks[i][1]; stmt = false; continue;
        }
      }
    }
    stmt = false;
    if (t === '(' || t === '[') paren++;
    else if (t === ')' || t === ']') paren = Math.max(0, paren - 1);
    else if (t === '{') {
      const w = waiting[waiting.length - 1];
      let kind;
      if (w && w.body < 0 && w.at === braces.length && paren === 0 && !w.plain) { kind = w.cls ? 'class' : 'fn'; w.body = braces.length; }
      else if (prev === ')' || prev === '=>' || prev === 'else' || prev === 'try' || prev === 'finally' || prev === 'do' || prev === '' || prev === ';' || prev === '{' || prev === '}') kind = prev === '=>' || prev === ')' ? 'fn' : 'block';
      else kind = 'obj';
      braces.push(kind); if (kind !== 'fn' && kind !== 'block') stmt = true; else stmt = true;
    } else if (t === '}') {
      braces.pop();
      for (let k = waiting.length - 1; k >= 0; k--) {
        const w = waiting[k];
        if (w.body === braces.length) { w.d.end = n; waiting.splice(k, 1); } else if (w.at > braces.length) { w.d.end = n; waiting.splice(k, 1); }
      }
      stmt = braces[braces.length - 1] !== 'obj';
    } else if (t === ';' && paren === 0) { for (let k = waiting.length - 1; k >= 0; k--) if (waiting[k].at === braces.length && (waiting[k].plain || waiting[k].body < 0)) { waiting[k].d.end = n; waiting.splice(k, 1); } stmt = true; }
    else if (t === ',' && paren === 0 && (inKind === 'obj' || inKind === 'class')) { for (let k = waiting.length - 1; k >= 0; k--) if (waiting[k].at === braces.length && waiting[k].body < 0) { waiting[k].d.end = n; waiting.splice(k, 1); } stmt = true; }
    prev = t; prevLine = n;
  }
  for (const w of waiting) { w.d.end = w.body >= 0 ? lines.length - 1 : Math.max(w.d.end, prevLine < w.d.line ? w.d.line : w.plain ? w.d.end : prevLine); if (w.body >= 0) w.d.open = true; }
  // a plain const with no `;` ends where the next statement at its level starts
  for (const [k, d] of decls.entries()) if (d.kind === 'const' && d.end === d.line) { const next = decls.slice(k + 1).find((x) => x.depth <= d.depth); let e = (next ? next.line : lines.length) - 1; while (e > d.line && !lines[e].trim()) e--; if (sc[d.line].bare.trimEnd().endsWith(';')) e = d.line; d.end = Math.max(d.line, Math.min(e, endOfRun(sc, d.line, e))); }
  return decls;
}
// (async)? ( … ) =>   or   x =>
function arrowAt(toks, k) {
  const at = (q) => (toks[q] ? toks[q][0] : '');
  if (at(k) === 'async') k++;
  if (/^[A-Za-z_$]/.test(at(k)) && at(k + 1) === '=>') return true;
  if (at(k) !== '(') return false;
  let dp = 0;
  for (let q = k; q < toks.length && q < k + 400; q++) { const x = toks[q][0]; if (x === '(' || x === '[' || x === '{') dp++; else if (x === ')' || x === ']' || x === '}') { dp--; if (dp === 0) return at(q + 1) === '=>' || (at(q + 1) === ':' && toks.slice(q + 2, q + 12).some((y) => y[0] === '=>')); } }
  return false;
}
// the last line a statement starting at `from` reaches before braces and brackets are back where they were
function endOfRun(sc, from, max) {
  let bal = 0;
  for (let n = from; n <= max; n++) {
    for (const ch of sc[n].bare) { if (ch === '{' || ch === '(' || ch === '[') bal++; else if (ch === '}' || ch === ')' || ch === ']') bal--; }
    if (bal <= 0 && !/[,=(\[{+\-*&|?:]\s*$/.test(sc[n].bare.trimEnd())) return n;
  }
  return max;
}

// ---------- CSS and SCSS ----------
// One pass over `lines`. Returns one record per line:
//   kind    'blank' | 'comment' | 'selector' (a rule's selectors, up to its `{`) | 'at' (an at-rule's
//           own line) | 'decl' (a property and its value, or more of a value) | 'close' | 'other'
//   depth   how many blocks are open at the start of the line (can go below 0 in a piece of a file)
//   code    the line with comments blanked out
//   bare    the line with comments, strings and url(…) contents blanked out
//   selector  on a 'selector' line: its selector text
//   at        on an 'at' line: the at-rule's name ('media', 'keyframes' …)
// plus `.rules`: [{ selectors, at, name, line, end, depth, parent, comment, decls: [{ prop, value, line }] }].
export function scanCss(lines, { scss = false, start = 'code' } = {}) {
  const out = new Array(lines.length);
  const rules = [], open = [];
  let comment = start === 'comment', depth = 0, minDepth = 0;
  // the statement being read: text since the last `{`, `}` or `;`, with the lines it covers
  let st = { text: '', lines: [], colon: false };
  let paren = 0, interp = 0, lastComment = -2, commentFrom = -1;
  const reset = () => { st = { text: '', lines: [], colon: false }; paren = 0; };
  const kindOfLines = (ls, kind, extra) => { for (const n of ls) if (out[n] && (out[n].kind === 'other' || out[n].kind === 'pending')) Object.assign(out[n], { kind }, extra && extra(n)); };
  for (let n = 0; n < lines.length; n++) {
    const s = lines[n], len = s.length;
    const rec = { kind: 'pending', depth, code: '', bare: '' };
    out[n] = rec;
    let code = '', bare = '', i = 0, any = false, onlyComment = comment;
    if (!st.lines.includes(n)) st.lines.push(n);
    while (i < len) {
      const c = s[i];
      if (comment) {
        const e = s.indexOf('*/', i);
        if (e < 0) { code += blank(len - i); bare += blank(len - i); i = len; } else { code += blank(e + 2 - i); bare += blank(e + 2 - i); i = e + 2; comment = false; }
        continue;
      }
      if (c === '/' && s[i + 1] === '*') { if (!any) onlyComment = true; comment = true; code += '  '; bare += '  '; i += 2; continue; }
      if (scss && c === '/' && s[i + 1] === '/' && (i === 0 || /[\s;{}(,]/.test(s[i - 1]))) { if (!any) onlyComment = true; code += blank(len - i); bare += blank(len - i); i = len; continue; }
      if (c === ' ' || c === '\t') { code += c; bare += c; st.text += c; i++; continue; }
      any = true; onlyComment = false;
      if (c === '"' || c === "'") {
        let j = i + 1; while (j < len && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
        if (j >= len) j = len - 1;
        code += s.slice(i, j + 1); bare += c + blank(Math.max(0, j - i - 1)) + (j > i ? c : ''); st.text += c + c; i = j + 1; continue;
      }
      if ((c === 'u' || c === 'U') && /^url\(/i.test(s.slice(i, i + 4)) && !/[\w-]/.test(s[i - 1] || ' ')) {
        let j = i + 4; while (j < len && /\s/.test(s[j])) j++;
        if (s[j] !== '"' && s[j] !== "'") { const e = s.indexOf(')', j); const end = e < 0 ? len : e + 1; code += s.slice(i, end); bare += 'url(' + blank(Math.max(0, end - i - 5)) + (e < 0 ? '' : ')'); st.text += 'url()'; i = end; continue; }
      }
      if (c === '#' && s[i + 1] === '{') { interp++; code += '#{'; bare += '#{'; st.text += '#{'; i += 2; continue; }
      if (c === '}' && interp > 0) { interp--; code += c; bare += c; st.text += c; i++; continue; }
      if (c === '(') paren++; else if (c === ')') paren = Math.max(0, paren - 1);
      if (c === '{') {
        const head = st.text.trim();
        const at = head.match(/^@([\w-]+)\s*(.*)$/s);
        const first = st.lines.filter((x) => out[x].kind === 'pending' || out[x].kind === 'other');
        const r = { selectors: [], at: null, name: '', line: first.length ? first[0] : n, end: lines.length - 1, depth, parent: open.length ? open[open.length - 1] : null, comment: null, decls: [], open: true };
        if (at) { r.at = at[1].toLowerCase(); r.name = at[2].trim(); kindOfLines(first, 'at', () => ({ at: r.at })); if (rec.kind === 'pending') Object.assign(rec, { kind: 'at', at: r.at }); }
        else { r.selectors = splitTop(head); (rec.heads ||= []).push(head); kindOfLines(first, 'selector', (x) => ({ selector: selectorPart(out, lines, x, n, i) })); if (rec.kind === 'pending') Object.assign(rec, { kind: 'selector', selector: head }); }
        if (lastComment >= 0 && lastComment === r.line - 1) r.comment = [commentFrom, lastComment];
        rules.push(r); open.push(r);
        depth++; code += c; bare += c; i++; reset(); st.lines.push(n); continue;
      }
      if (c === '}') {
        if (st.text.trim()) declOf(st, out, open, n);
        const r = open.pop(); if (r) { r.end = n; r.open = false; }
        depth--; if (depth < minDepth) minDepth = depth;
        if (rec.kind === 'pending') rec.kind = 'close';
        code += c; bare += c; i++; reset(); st.lines.push(n); continue;
      }
      if (c === ';' && paren === 0) { st.text += c; declOf(st, out, open, n); code += c; bare += c; i++; reset(); st.lines.push(n); continue; }
      code += c; bare += c; st.text += c; i++;
    }
    rec.code = code; rec.bare = bare;
    if (!s.trim()) { rec.kind = 'blank'; st.lines = st.lines.filter((x) => x !== n); }
    else if (onlyComment && !any) { rec.kind = 'comment'; st.lines = st.lines.filter((x) => x !== n); if (lastComment !== n - 1) commentFrom = n; lastComment = n; }
    st.text += ' ';
  }
  // what is left unread at the end of a piece: a selector list or a value still going
  for (const n of st.lines) if (out[n].kind === 'pending') { const t = st.text.trim(); out[n].kind = !t ? 'other' : /^[^:{}]*:\s/.test(t) && !/^[.#&:>*\[]/.test(t) || /^(--|\$)[\w-]+\s*:/.test(t) ? 'decl' : 'selector'; if (out[n].kind === 'selector') { out[n].selector = out[n].bare.trim(); out[n].loose = true; } }
  for (const r of out) if (r && r.kind === 'pending') r.kind = 'other';
  out.rules = rules; out.minDepth = minDepth; out.endsIn = comment ? 'comment' : 'code';
  return out;
}
// the selector text one line of a rule's head carries (the head can run over several lines)
function selectorPart(out, lines, x, last, at) { const t = x === last ? out[x].bare === '' ? lines[x].slice(0, at) : lines[x].slice(0, at) : lines[x]; return t.replace(/\/\*.*?\*\//g, ' ').trim(); }
function splitTop(head) {
  const parts = []; let dp = 0, cur = '';
  for (const ch of head) { if (ch === '(' || ch === '[') dp++; else if (ch === ')' || ch === ']') dp--; if (ch === ',' && dp === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch; }
  if (cur.trim()) parts.push(cur.trim());
  return parts.map((p) => p.replace(/\s+/g, ' '));
}
function declOf(st, out, open, n) {
  const t = st.text.trim().replace(/;$/, '');
  const m = t.match(/^((?:--|\$)?[\w-]+)\s*:\s*([\s\S]*)$/);
  const own = st.lines.filter((x) => out[x] && out[x].kind === 'pending');
  if (/^@/.test(t)) { for (const x of own) Object.assign(out[x], { kind: 'at', at: t.match(/^@([\w-]+)/)[1].toLowerCase() }); return; }
  for (const x of own) out[x].kind = 'decl';
  if (m && open.length) open[open.length - 1].decls.push({ prop: m[1], value: m[2].trim(), line: st.lines[0] });
}
export function scanCssPiece(lines, opt = {}) {
  const raw = lines.join('\n');
  const close = raw.indexOf('*/'), open = raw.indexOf('/*');
  const start = close >= 0 && (open < 0 || close < open) ? 'comment' : 'code';
  const r = scanCss(lines, { ...opt, start });
  return Object.assign(r, { known: true, start });
}

// ---------- a diff's lines ----------
// The lines of one unit's diff (signs kept, `@@` lines allowed), read per chunk and per side: unchanged
// and added lines as the new file has them, removed lines as the old file had them. Returns one record
// per diff line (null for headers), each with `known`. `lang`: 'js' | 'css' | 'scss'.
export function readDiff(lines, lang) {
  const out = new Array(lines.length).fill(null);
  if (lang !== 'js' && lang !== 'css' && lang !== 'scss') return out;
  let from = 0;
  const flush = (to) => {
    const idx = []; for (let i = from; i < to; i++) { const l = lines[i]; if (l === undefined || l[0] === '\\' || /^(\+\+\+|---) /.test(l) || l.startsWith('diff ') || l.startsWith('index ')) continue; idx.push(i); }
    if (!idx.length) return;
    const side = (drop) => idx.filter((i) => lines[i][0] !== drop);
    const read = (ix) => { const ts = ix.map((i) => lines[i].slice(1)); return lang === 'js' ? scanJsPiece(ts) : scanCssPiece(ts, { scss: lang === 'scss' }); };
    const nw = side('-'), od = side('+');
    let rn, ro;
    try { rn = read(nw); ro = nw.length === od.length && nw.every((x, k) => x === od[k]) ? rn : read(od); } catch { return; }
    // both sides start at the same place in the file, so they start in the same state
    if (lang === 'js' && rn.start !== ro.start) { rn.known = false; ro.known = false; }
    nw.forEach((i, k) => { out[i] = rn[k]; out[i].known = rn.known; });
    od.forEach((i, k) => { if (lines[i][0] === '-') { out[i] = ro[k]; out[i].known = ro.known; } });
  };
  for (let i = 0; i < lines.length; i++) if (lines[i] !== undefined && lines[i].startsWith('@@')) { flush(i); from = i + 1; }
  flush(lines.length);
  return out;
}
