// Reading a stylesheet as text, the way a browser's tokenizer would see its blocks.
// Comments are blanked (same length, so offsets and lines hold); strings are emptied only for brace counting.
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const noStrings = (css) => css.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) => m[0] + ' '.repeat(m.length - 2) + m[0]);

// Every top-level statement: a rule or at-rule that closes back at depth 0, or an "@import …;" style line.
// { heads: [{ text, line }], depth: blocks left open, low: below zero when a } closes nothing }
export function topLevel(css) {
  const shown = noComments(css), bare = noStrings(shown);
  const heads = []; let depth = 0, low = 0, start = 0;
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i];
    if (ch === '{') { if (depth === 0) heads.push({ text: shown.slice(start, i).trim().replace(/\s+/g, ' '), line: css.slice(0, start).split('\n').length + (shown.slice(start, i).match(/^\s*/)[0].split('\n').length - 1) }); depth++; }
    else if (ch === '}') { depth--; if (depth < low) low = depth; if (depth <= 0) start = i + 1; }
    else if (ch === ';' && depth === 0) { const text = shown.slice(start, i).trim(); if (text) heads.push({ text, line: css.slice(0, i).split('\n').length }); start = i + 1; }
  }
  return { heads, depth, low };
}

// The first rule written in the file that the browser did not keep, given the browser's own list of
// selector texts (at-rules as '@'). null when the two agree.
const squash = (s) => s.replace(/["']/g, '').replace(/\s+/g, '').replace(/::(before|after)/g, ':$1').toLowerCase();
// A browser writes :is(...) back without the parts it cannot use (a pseudo-element inside it), so such a
// selector is matched on how it starts.
const same = (k, h) => squash(k) === squash(h) || (/:is\(|:where\(/.test(h) && squash(k).slice(0, 30) === squash(h).slice(0, 30));
export function firstDropped(heads, kept) {
  let j = 0;
  for (const h of heads) {
    const k = kept[j];
    if (h.text.startsWith('@') ? k === '@' : k !== undefined && k !== '@' && same(k, h.text)) { j++; continue; }
    return h;
  }
  return null;
}
