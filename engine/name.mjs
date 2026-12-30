// Naming: the subject and body of a commit (messageFor, messageForPast, plainerSubject, bodyFor), its emoji and
// its conventional form. Moved verbatim from commit.mjs.
import path from 'node:path';
import { factsFor, kindOf, isAsset, assetSubject, commonDir, topicOf, thingFor, nameOf, list, aboutOf, contextsOf } from '../writer.mjs';
import { isTestPath, CODE_FILE } from './shared.mjs';
import { WEAK_STEMS, collectionOf, stemOf } from './links.mjs';
import { featureName, addedComments, cssSubject, renameOf, VENDOR } from './phrases.mjs';


// A thin subject takes what the diff shows a person. Read after the groups are final, so a better
// name never changes which changes sit together. A subject is thin when it is a generic fallback
// ("Refined styles", "Updated dependencies"), only the file's own name ("Updated updater"), or only
// code names split into words ("Updated paint panel", "Added part kind and shape subject to commit").
// In order of trust: text a person sees (a heading, a list entry, a test's title), the comment
// written with the change, then the words of the selectors a style change touches.
function codeNameIn(phrase, text) {
  const w = phrase.toLowerCase().replace(/^(the|a|an)\s/, '').split(/\s+/).filter(Boolean);
  if (w.length === 1 && /^[a-z][a-z0-9]{2,}$/.test(w[0])) return new RegExp(`(function\\*?\\s+|\\b(const|let|var|class|def|func|fn)\\s+)${w[0]}\\b`, 'i').test(text) && !new RegExp(`(^|\\s)${w[0]}[\\s,.;]`, 'm').test(text.replace(/^[+-]?\s*(export\s+)?(async\s+)?(function\*?|const|let|var|class|def|func|fn)\s.*$/gm, ''));
  if (w.length < 2 || w.length > 5 || !w.every((x) => /^[a-z][a-z0-9]*$/.test(x))) return false;
  const camel = w[0] + w.slice(1).map((x) => x[0].toUpperCase() + x.slice(1)).join('');
  const names = [camel, camel[0].toUpperCase() + camel.slice(1), w.join('_'), w.join('-'), w.join('_').toUpperCase()].join('|');
  return new RegExp(`(^|[^\\w-])(${names})(?![\\w-])`).test(text) && !new RegExp(`\\b${w.join(' ')}\\b`, 'i').test(text);
}
function thinSubject(gm, fs_) {
  if (/[:“”"]| so /.test(gm)) return null;
  const m = gm.match(/^(Added|Updated|Removed|Reworked|Simplified|Refined|Tidied) (.+?)(?: (to|in|from|for) ((?:the )?[a-z][\w-]*(?: [a-z][\w-]*)?))?$/);
  if (!m) return null;
  const [, verb, object, , where] = m;
  if (/^(Refined|Updated) styles?$/.test(`${verb} ${object}`)) return { kind: 'styles', verb, object, where };
  if (verb === 'Updated' && object === 'dependencies' && !where) return { kind: 'deps', verb, object };
  const text = fs_.map((f) => f.diff || '').join('\n');
  const stems = new Set(fs_.flatMap((f) => path.basename(f.path).replace(/\.[^.]+$/, '').toLowerCase().split(/[-_.\s]+/)));
  const bare = object.replace(/^the /, '').toLowerCase();
  if (verb !== 'Added' && verb !== 'Removed' && !where && bare.split(' ').every((x) => stems.has(x) || x === 'documentation')) return { kind: 'stem', verb, object, where };
  const items = object.split(/, | and /);
  if (items.every((it) => codeNameIn(it, text))) return { kind: 'code', verb, object, where };
  return null;
}
// The comment written with the most new code under it, as one plain clause.
function leadingNote(fs_) {
  const gone = [];
  for (const f of fs_) for (const l of (f.diff || '').split('\n')) { const c = l[0] === '-' && !l.startsWith('---') ? l.slice(1).trim().match(/^(?:\/\/+|\/\*+|\*(?!\/)|#(?![{!\w]))\s*(.*?)\s*(?:\*+\/)?$/) : null; if (c) gone.push(new Set(c[1].toLowerCase().split(/\W+/).filter((x) => x.length > 2))); }
  const edited = (s) => { const w = s.toLowerCase().split(/\W+/).filter((x) => x.length > 2); return gone.some((g) => w.filter((x) => g.has(x)).length >= 0.6 * w.length); };
  const found = [];
  for (const f of fs_) {
    if (f.binary || /\.(md|markdown|txt|json|ya?ml|lock)$/i.test(f.path)) continue;
    let cur = null;
    const close = () => { if (cur) found.push(cur); cur = null; };
    for (const l of (f.diff || '').split('\n')) {
      if (l.startsWith('+++') || l.startsWith('---')) continue;
      if (l[0] !== '+') { if (l.startsWith('@@')) close(); continue; }
      const c = l.slice(1).trim().match(/^(?:\/\/+|\/\*+|\*(?!\/)|#(?![{!\w]))\s*(.*?)\s*(?:\*+\/)?$/);
      if (c) { if (cur && !cur.code) cur.said.push(c[1]); else { close(); cur = { said: [c[1]], code: 0 }; } }
      else if (cur && l.slice(1).trim()) cur.code++;
    }
    close();
  }
  const prose = fs_.map((f) => f.diff || '').join('\n');
  // A sentence's first word loses its capital unless it is a name: a word the change never writes in lower case.
  const lowerFirst = (x) => { const w = x.match(/^[A-Z][a-z]*(?=\s)/)?.[0]; if (!w) return x; const low = w.toLowerCase(); return /(s|ed|ing)$/.test(low) || /^[A-Z][a-z]* (for|the|a|an|to|on|in|out|up|off|over|with|from|each|every|all|if|when|until)\b/.test(x) || /^(a|an|the|one|no|each|every|all|only|when|while|if|on|in|at|for|with|after|before|shown|gone|new|some|this|its|to|from|by|as|until|once|two|three|any|both|what|how|where|why)$/.test(low) || new RegExp(`(^|[\\s(])${low}[\\s,.;:)]`).test(prose) ? low + x.slice(w.length) : x; };
  const out = [];
  for (const b of found) {
    const all = b.said.join(' ').replace(/\s+/g, ' ').replace(/\s*\([^)]*\)/g, '').trim();
    // An old note with a sentence added says the new sentence: the first one that was not there before.
    const first = (all.split(/(?<=[.!?])\s/).find((x) => x.split(' ').length >= 3 && !edited(x)) || '').replace(/[.!?:]+$/, '');
    if (!first) continue;
    const lead = first.split(/,\s/)[0];
    let clause = lead.split(' ').length >= 5 && lead !== first && !/^(until|when|while|if|once|before|after|as|with|for|in|on|at|by|unless|since|because)\b/i.test(lead) && first.split(' ').length > 13 ? lead : first;
    // "One copy of the wordmark: the splash" keeps the side of its colon that says more.
    if (clause.includes(': ')) { const [pre, ...post] = clause.split(': '); clause = pre.split(' ').length >= 4 ? pre : post.join(' '); }
    if (/[`{}=<>\[\]|\\"“”?]|\w\(|https?:/.test(clause) || !/^[A-Za-z]/.test(clause) || /^(it|this|that|these|those|see|todo|note|fixme|hack|eslint|prettier|ts-|type:|@)\b/i.test(clause)) continue;
    // A clause with no subject of its own ("Gone as soon as it has finished leaving"), or one that leans on a code name, does not stand alone.
    if (/^(\w+ed|shown|gone|kept|made|left|used|set|done|seen|drawn|taken|given|held) (on|in|as|only|when|by|for|to|at|from|with|once|after|before|so|until|while)\b/i.test(clause) || /\b(it|they|them)\b/i.test(clause) || /[a-z][A-Z]|\w_\w|\baria-|\bdata-|\w\.\w/.test(clause)) continue;
    const n = clause.split(' ').length;
    if (n < 4 || n > 16) continue;
    out.push({ clause: lowerFirst(clause), code: b.code });
    }
  let written = 0;
  for (const f of fs_) { if (f.binary || /\.(md|markdown|txt|json|ya?ml|lock)$/i.test(f.path)) continue; for (const l of (f.diff || '').split('\n')) if (l[0] === '+' && !l.startsWith('+++') && l.slice(1).trim() && !/^\s*(\/\/|\/\*|\*|#(?![{!\w]))/.test(l.slice(1))) written++;
  }
  out.sort((a, b) => b.code - a.code);
  const total = out.reduce((s, x) => s + x.code, 0);
  // One note has to stand for the change: the only one, or the one over most of the commented code.
  if (!out.length || out[0].code < 2) return '';
  if (out.length > 1 && out[0].code * 2 < total) return '';
  if (out[0].code * 3 < written) return '';
  return out[0].clause;
}
function fitSubject(head, clause) {
  let next = `${head}: ${clause}`;
  if (next.length > 72) {
    const ws = next.split(' ');
    let cut = '';
    for (let k = ws.length - 1; k >= 5; k--) if (/^(to|from|with|for|so|when|while|instead|and|or|until|before|after|without|by|as|rather)$/.test(ws[k]) && ws.slice(0, k).join(' ').length <= 72 && !/^(the|a|an|of|in|on|its|their|is|are)$/.test(ws[k - 1])) { cut = ws.slice(0, k).join(' ').replace(/[,;:]$/, ''); break; }
    next = cut;
  }
  return next && next.length <= 72 && next.split(': ')[1]?.split(' ').length >= 4 ? next : '';
}
function plainerSubject(gm, fs_) {
  const paths = [...new Set(fs_.map((f) => f.path))];
  const plus = (f) => (f.diff || '').split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++')).map((l) => l.slice(1));
  const minus = (f) => (f.diff || '').split('\n').filter((l) => l[0] === '-' && !l.startsWith('---')).map((l) => l.slice(1));
  const isDoc = (p) => /\.(md|markdown|mdx|txt|rst)$/i.test(p);
  // New tests, named for the file they test: say what they check, in the words of the first test.
  const tests = gm.match(/^Added ([a-z][\w ]*?) tests$/);
  if (tests) {
    const tf = fs_.filter((f) => isTestPath(f.path) && f.status === 'A');
    const titles = tf.flatMap((f) => plus(f).map((l) => l.match(/^\s*(?:test|it)\(\s*(['"`])(.{12,90}?)\1\s*,/)?.[2] || l.match(/^\s*def test_(\w{8,80})\(/)?.[1]?.replace(/_/g, ' ')).filter(Boolean));
    if (!titles.length) return null;
    const one = fitSubject(`Added tests for ${tests[1]}`, titles[0]);
    return one && titles.length <= 3 ? { gitmoji: one } : titles.length >= 2 ? { gitmoji: `Added ${titles.length} tests for ${tests[1]}` } : null;
  }
  // A new note or brief named only by its file: its top heading says what it is.
  if (paths.length === 1 && isDoc(paths[0]) && fs_.every((f) => f.status === 'A') && /^Added [a-z][a-z0-9 ]*$/.test(gm)) {
    const stem = path.basename(paths[0]).replace(/\.[^.]+$/, '').toLowerCase().split(/[-_.\s]+/);
    if (gm.slice(6).split(' ').every((x) => stem.includes(x))) {
      const h = (fs_[0].content || plus(fs_[0]).join('\n')).split('\n').map((l) => l.match(/^#\s+(.{3,60}?)\s*#*$/)?.[1]).find(Boolean);
      const kind = stem.find((x) => /^(handoff|brief|notes?|guide|plan|spec|roadmap|proposal|report|checklist|faq|todo)$/.test(x));
      if (h && !/[`<>\[\]]/.test(h) && h.split(' ').length >= 2 && !stem.join(' ').includes(h.toLowerCase())) return { gitmoji: kind ? `Added the ${kind.replace(/s$/, '')} “${h}”` : `Added “${h}”` };
    }
    return null;
  }
  const thin = thinSubject(gm, fs_);
  if (!thin) return null;
  // A list in a note that gained or lost an entry: Added “Step back a note” to the roadmap.
  if (paths.length === 1 && isDoc(paths[0]) && thin.kind === 'stem') {
    const entry = (l) => l.match(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ x]\]\s+)?(.{3,48}?)\s*$/)?.[1] || l.match(/^#{2,4}\s+(.{3,48}?)\s*#*$/)?.[1];
    const a = new Set(fs_.flatMap(plus).map(entry).filter(Boolean)), r = new Set(fs_.flatMap(minus).map(entry).filter(Boolean));
    const came = [...a].filter((x) => !r.has(x) && !/[`<>\[\]:]/.test(x)), went = [...r].filter((x) => !a.has(x) && !/[`<>\[\]:]/.test(x));
    const all = fs_.flatMap(plus).filter((l) => l.trim()).length, allGone = fs_.flatMap(minus).filter((l) => l.trim()).length;
    const doc = thin.object.replace(/^the /, '');
    const q = (xs) => list(xs.map((x) => `“${x}”`));
    let next = '';
    if (came.length && came.length <= 2 && !went.length && all - a.size <= 1) next = `Added ${q(came)} to the ${doc}`;
    else if (went.length && went.length <= 2 && !came.length && allGone - r.size <= 1) next = `Removed ${q(went)} from the ${doc}`;
    else if (came.length === 1 && went.length === 1 && all <= a.size + 1) next = `Updated the ${doc}: added ${q(came)}, removed ${q(went)}`;
    return next && next.length <= 72 ? { gitmoji: next } : null;
  }
  // A manifest that only gained run scripts, or only lost dependencies.
  if (thin.kind === 'deps' || (thin.kind === 'stem' && paths.length === 1 && /(^|\/)package\.json$/.test(paths[0]))) {
    const a = fs_.flatMap(plus), r = fs_.filter((f) => !/lock/i.test(path.basename(f.path))).flatMap(minus);
    if (paths.length === 1 && /(^|\/)package\.json$/.test(paths[0])) {
      const key = (l) => l.match(/^\s*"([\w:.@/-]+)"\s*:\s*"([^"]*)"/);
      const was = new Set(fs_.flatMap(minus).map((l) => key(l)?.[1]).filter(Boolean));
      const fresh = a.map(key).filter((k) => k && !was.has(k[1]));
      const scripts = fresh.filter((k) => !/^[\^~>=<*]?\d|^(latest|next|workspace:|file:|git\+|https?:)/.test(k[2]) && /\s/.test(k[2]));
      if (scripts.length >= 2 && scripts.length === fresh.length) {
        const fam = [...new Set(scripts.map((k) => k[1].split(':')[0]))];
        return { type: 'chore', emoji: '🔧', gitmoji: fam.length <= 3 && fam.length < scripts.length ? `Added ${list(fam.map((x) => `“${x}”`))} scripts` : `Added ${scripts.length} scripts` };
      }
      return null;
    }
    if (thin.kind !== 'deps') return null;
    const dep = (l) => l.match(/^\s*gem\s+['"]([\w-]+)['"]\s*(,.*)?$/) || l.match(/^([A-Za-z][\w.-]*)\s*(?:[=<>~!]=?.*)?$/);
    const manifest = fs_.filter((f) => /(^|\/)(Gemfile|requirements[^/]*\.txt)$/.test(f.path));
    if (manifest.length && !manifest.flatMap(plus).some((l) => l.trim())) {
      const goneDeps = [...new Set(manifest.flatMap(minus).filter((l) => !/^\s*#/.test(l)).map((l) => dep(l)).filter(Boolean))];
      const names = [...new Set(goneDeps.map((d) => d[1]))];
      if (!names.length) return null;
      const lock = fs_.filter((f) => /lock/i.test(path.basename(f.path))).flatMap(plus).join('\n');
      const pinned = goneDeps.every((d) => d[2]) && names.every((x) => !lock || new RegExp(`\\b${x}\\b`).test(lock)) && lock;
      const noun = /Gemfile$/.test(manifest[0].path) ? 'gem' : 'package';
      return { gitmoji: pinned ? `Removed the version pins on ${names.length <= 2 ? list(names) : `${names.length} ${noun}s`}` : `Removed ${names.length <= 2 ? list(names) : `${names.length} ${noun}s`}` };
    }
    return null;
  }
  // The comment written with the change says it in words.
  if (paths.length <= 4) {
    const note = leadingNote(fs_);
    if (note) {
      const big = fs_.slice().sort((x, y) => y.add + y.del - (x.add + x.del))[0];
      const place = thin.kind === 'styles' ? 'styles' : thin.kind === 'stem' ? thin.object : thin.where || nameOf(big.path).toLowerCase();
      // A note that names a thing ("the month's calmest and roughest drives") is what was added.
      const names = /^(the|a|an|[a-z]+['’]s)\s/i.test(note) && !/,/.test(note) && !/\s(is|are|was|were|be|gets?|has|have|can|will|only|never|always|now|doesn['’]t|don['’]t|isn['’]t|stays?|keeps?|shows?|reads?|goes|comes|means|needs?|says?)\s/i.test(` ${note} `) && note.split(' ').length <= 11;
      if (thin.verb === 'Added' && names && `Added ${note}`.length <= 72) return { gitmoji: `Added ${note}` };
      const weak = thin.kind !== 'styles' && (WEAK_STEMS.has(place.replace(/^the /, '')) || /^(app|file|files|code|index|main)$/.test(place));
      const next = weak ? '' : fitSubject(`${thin.kind === 'styles' ? 'Refined' : 'Updated'} ${place}`, note);
      if (next) return { gitmoji: next };
    }
  }
  // Styles with nothing else to say: the words of the selectors most of the rules share.
  if (thin.kind === 'styles' && !thin.where && fs_.every((f) => kindOf(f.path) === 'style')) {
    const tally = new Map(), text = fs_.map((f) => f.diff || '').join('\n').replace(/^[+-]\s*[.#][^{}]*\{[^{}]*\}?\s*$/gm, '');
    let rules = 0;
    for (const f of fs_) for (const l of (f.diff || '').split('\n')) {
      if (!/^[+-](?![+-])/.test(l)) continue;
      const sel = l.slice(1).match(/^\s*([.#][^{}@]*?)\s*\{/)?.[1];
      if (!sel) continue;
      rules++;
      const root = sel.split(',')[0].trim().split(/\s+|>|\+|~/)[0].match(/^[.#]([a-z][\w-]*)/i)?.[1];
      if (!root) continue;
      const said = root.replace(/^(is|has|js|u)-/, '').replace(/[-_]+/g, ' ').toLowerCase();
      if (said.split(' ').every((x) => x.length >= 4 && new RegExp(`(^|[\\s"'>(])${x}s?([\\s.,;:"'<)]|$)`, 'im').test(text))) tally.set(said, (tally.get(said) || 0) + 1);
    }
    const top = [...tally].sort((a, b) => b[1] - a[1])[0];
    if (top && rules >= 2 && top[1] * 2 > rules) return { gitmoji: `Refined styles for the ${top[0]}` };
  }
  return null;
}
// A helper named and nothing more ("Added set html to app") takes its reason from the comment written
// on top of it: "…, so refreshes don't rebuild the header" -> Added set html so refreshes don't rebuild
// the header. With no "so", the comment's first clause says what it is for: Added when idle: hidden
// panels are rebuilt when the main thread is idle.
function thinAddedWhy(gm, fs_) {
  const thin = gm.match(/^Added ([a-z][a-z0-9]*(?: [a-z0-9]+){0,2}) to [\w .-]+$/);
  if (!thin || new Set(fs_.map((f) => f.path)).size > 2) return '';
  const spaced = (x) => x.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[-_]+/g, ' ').toLowerCase();
  let said = '';
  for (const f of fs_) {
    const ls = (f.diff || '').split('\n');
    const at = ls.findIndex((l) => l[0] === '+' && [...l.slice(1).matchAll(/(?:function\*?\s+|\b(?:const|let|var|class|def|func|fn)\s+)([A-Za-z_$][\w$]*)/g)].some((m) => spaced(m[1]) === thin[1] || featureName(m[1]) === thin[1]));
    if (at < 1) continue;
    const above = [];
    const noteAt = (k) => (k >= 0 && ls[k][0] === '+' ? ls[k].slice(1).trim().match(/^(?:\/\/+|#)\s*(.*)$/)?.[1] : null);
    for (let k = at - 1; k >= at - 5; k--) { const c = noteAt(k); if (c == null) break; above.unshift(c); }
    if (above.length === 5 && noteAt(at - 6) != null) continue; // a long note: its last lines start mid-thought
    said = above.join(' ').replace(/\s+/g, ' ').trim();
    if (said) break;
  }
  if (!said) return '';
  const lowerFirst = (x) => (/^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x);
  const so = said.match(/,?\sso (?:that )?((?:a|an|the|[a-z]+s)\s[^.;:()`]{6,60}?)(?:[.;]|$)/);
  const first = said.split(/(?<=[.!?])\s/)[0].replace(/[.!?]$/, '');
  // (A clause that only sets the scene, "Until the real layers are in, …", is not the point: the whole sentence or nothing.)
  const lead = first.split(/,\s/)[0];
  const clause = lead.split(' ').length >= 5 && !/^(until|when|while|if|once|before|after|as|with|for|in|on|at|by|unless|since|because)\b/i.test(lead) ? lead : first;
  let next = '';
  if (so && so[1].split(' ').length <= 10) next = `Added ${thin[1]} so ${so[1].trim()}`;
  else if (clause.split(' ').length >= 4 && clause.split(' ').length <= 13 && !/[`(){}=<>\[\]]/.test(clause) && !/^(it|this|that|these|those|see|todo|note|fixme|hack)\b/i.test(clause)) next = `Added ${thin[1]}: ${lowerFirst(clause)}`;
  // Too long for a subject: stop the sentence before one of its later joining words, where it still reads whole.
  if (next.length > 72 && next.startsWith(`Added ${thin[1]}: `)) {
    const ws = next.split(' ');
    for (let k = ws.length - 1; k >= 6; k--) if (/^(to|from|with|for|so|when|while|instead|and|or|until|before|after|without|by|as)$/.test(ws[k]) && ws.slice(0, k).join(' ').length <= 72 && !/^(the|a|an|of|in|on|its|their|is|are)$/.test(ws[k - 1])) { next = ws.slice(0, k).join(' ').replace(/[,;:]$/, ''); break; }
  }
  return next && next.length <= 72 ? next : '';
}
// "every tag shows up as a release" -> "every tag show up as a release", for "Made ..." subjects.
const baseVerb = (w) => /(ss|sh|ch|x|o)es$/.test(w) ? w.slice(0, -2) : /ies$/.test(w) ? w.slice(0, -3) + 'y' : /[^s]s$/.test(w) ? w.slice(0, -1) : w;
// What a change does, read from the diff itself when its name came only from code: the comment's
// purpose, a rule that moved, Markdown no longer stripped, one piece of state swapped for another.
function storyOf(fs_) {
  const says = addedComments(fs_);
  for (const s of says) {
    // "Pushing happens in the side panel (hold to push)" -> Moved pushing to the side panel.
    const mv = s.replace(/\s*\([^)]*\)/g, '').match(/^([A-Z][a-z]+ing(?: [a-z]+){0,2}) (?:now )?(?:happens|lives|runs) (?:in|on) (the [a-z]+(?: [a-z]+)?)$/);
    if (mv) return `Moved ${mv[1].toLowerCase()} to ${mv[2]}`;
  }
  for (const s of says) {
    // "That way every tag shows up as a release" -> Made every tag show up as a release.
    const tw = s.match(/^(?:that|this) way,?\s+((?:every|each|the|a|an|all|any) [a-z]+(?: [a-z]+)?) ([a-z]+s) ([^,;—()]{3,40})$/i);
    if (tw && !/^(is|has|was|does)$/.test(tw[2])) { const gm = `Made ${tw[1].toLowerCase()} ${baseVerb(tw[2])} ${tw[3]}`; if (gm.length <= 64) return gm; }
    // "Releases always show every release, so ..." -> Made releases always show every release.
    const pl = s.match(/^([A-Z][a-z]{3,}s) (always|never|only|now) ([a-z]+ [^,;—()]{3,40}?)(?:,|$)/);
    if (pl && !/(ss|us|is)$/.test(pl[1]) && !/^(Always|Perhaps|Sometimes|Unless|Whereas|Besides|Otherwise|Thus)$/.test(pl[1]) && !/^(is|are|has|have|was|were|does)\b/.test(pl[3])) { const gm = `Made ${pl[1].toLowerCase()} ${pl[2]} ${pl[3]}`; if (gm.length <= 64) return gm; }
  }
  const lines = fs_.flatMap((f) => (f.diff || '').split('\n'));
  const plus = lines.filter((l) => l[0] === '+' && !l.startsWith('+++')), minus = lines.filter((l) => l[0] === '-' && !l.startsWith('---'));
  // A .replace() chain that strips Markdown (headings, **bold**) going or coming: Stopped stripping
  // Markdown from release notes. Without a noun nearby, the file's own name says where.
  const MD = /\.replace\(\/(?:\^#\+|\\\*\\\*|\\\[|`)[^/]*\/[gmi]*\s*,\s*(['"`])\1\)/g;
  const mdIn = (ls) => ls.reduce((n, l) => n + (l.match(MD) || []).length, 0);
  const mdGone = mdIn(minus) - mdIn(plus);
  if (Math.abs(mdGone) >= 2 || (mdGone && plus.length + minus.length <= 40)) {
    const near = lines.join(' ').toLowerCase();
    const nouns = { release: 'release notes', commit: 'commit messages', issue: 'issues', comment: 'comments', post: 'posts', message: 'messages', readme: 'the readme', changelog: 'the changelog' };
    const hit = Object.keys(nouns).map((n) => [n, (near.match(new RegExp(`\\b${n}s?\\b`, 'g')) || []).length]).filter(([, c]) => c).sort((a, b) => b[1] - a[1])[0];
    const stem = fs_.length === 1 ? nameOf(fs_[0].path).toLowerCase() : '';
    const what = hit ? nouns[hit[0]] : stem && !WEAK_STEMS.has(stem) ? `the ${stem}` : '';
    if (what) return mdGone > 0 ? `Stopped stripping Markdown from ${what}` : `Stripped Markdown from ${what}`;
  }
  // One piece of state taken out and another put in its place on the same object (cs.banner gone,
  // cs.panel new): Replaced the banner with the panel.
  {
    const props = (ls) => { const m = new Map(); for (const l of ls) for (const x of new Set([...l.matchAll(/\b([a-z]\w*)\.([a-z][a-z]{3,})\b(?!\s*\()/g)].map((y) => y[1] + '.' + y[2]))) m.set(x, (m.get(x) || 0) + 1); return m; };
    const was = props(minus), now = props(plus);
    const only = (a, b) => [...a].filter(([x]) => !b.has(x)).sort((p, q) => q[1] - p[1]);
    const gone = only(was, now), came = only(now, was);
    for (const [x, n] of gone.slice(0, 1)) {
      const obj = x.split('.')[0];
      const mine = came.filter(([y]) => y.startsWith(obj + '.'));
      const gone2 = gone.filter(([y]) => y.startsWith(obj + '.'));
      if (n < 3 || !mine.length || mine[0][1] < 3 || (mine[1] && mine[1][1] * 1.5 > mine[0][1]) || (gone2[1] && gone2[1][1] * 1.5 > n)) break;
      const a = featureName(x.split('.')[1]), b = featureName(mine[0][0].split('.')[1]);
      if (a && b && !/\s/.test(a + b)) return `Replaced the ${a} with the ${b}`;
    }
  }
  // A modifier class put on every mapped item but the first: class="area${i ? ' is-more' : ''}".
  for (const l of plus) {
    const m = l.match(/class="([a-z][\w-]*)\$\{\s*i\s*\?\s*'\s*(?:is|has)-([a-z]+)'\s*:\s*''\s*\}"/);
    if (m && /\.map\(\(\w+,\s*i\)/.test(l) && !minus.some((x) => x.includes(`'${m[0].split("'")[1]}'`))) { const item = m[1].replace(/^[a-z]{1,2}-(?=[a-z]{3})/, '').replace(/[-_]+/g, ' '); return `Marked every ${item} after the first as “${m[2]}”`; }
  }
  return '';
}

// A YAML settings file says which settings moved, key by key: "analytics: enabled: true -> false" is
// "Turned off analytics", a new "umami:" block is "Added umami settings". Top-level keys of a site
// config (_config.yml) are the site's: "role" -> "site role".
function configSubject(fs_) {
  const facts = [];
  for (const f of fs_) {
    if (!/\.ya?ml$/i.test(f.path) || collectionOf(f.path) || /(^|\/)(pnpm-lock|\.github\/|docker-compose)/i.test(f.path)) continue;
    // A list of records (- title: ..., url: ...) is data, not settings.
    if (/^\+\s*-\s+[\w-]+\s*:/m.test(f.diff || '')) continue;
    const site = /(^|\/)_?config\.ya?ml$/i.test(f.path);
    const seen = { '+': new Map(), '-': new Map() };
    const stack = { '+': [], '-': [] };
    for (const l of (f.diff || '').split('\n')) {
      if (l.startsWith('@@')) { stack['+'] = []; stack['-'] = []; continue; }
      if (/^(\+\+\+|---)/.test(l) || !/^[ +-]/.test(l)) continue;
      const m = l.slice(1).match(/^(\s*)([A-Za-z][\w -]*?)\s*:(?:\s+(.*?))?\s*(?:#.*)?$/);
      if (!m || /^\s*#/.test(l.slice(1))) continue;
      const depth = m[1].length, val = (m[3] || '').replace(/^["']|["']$/g, '').trim();
      for (const side of l[0] === ' ' ? ['+', '-'] : [l[0]]) {
        const st = stack[side];
        while (st.length && st.at(-1).depth >= depth) st.pop();
        const keyPath = [...st.map((x) => x.key), m[2]];
        st.push({ depth, key: m[2] });
        if (l[0] !== ' ') seen[side].set(keyPath.join('.'), { keyPath, val, section: !m[3] });
      }
    }
    // A setting is named with the block it sits in (author gravatar, google tracking id); a lone word reads as a setting.
    const name = (kp, leaf = true) => {
      const ws = kp.map((k) => k.replace(/[-_]+/g, ' ').toLowerCase());
      const out = site && kp.length === 1 && leaf ? 'site ' + ws[0] : ws.slice(-2).join(' ');
      return out.includes(' ') ? out : out + ' setting';
    };
    const addedSections = [...seen['+']].filter(([k, x]) => x.section && !seen['-'].has(k)).map(([k]) => k);
    const under = (k) => addedSections.some((s2) => k !== s2 && k.startsWith(s2 + '.'));
    for (const [k, x] of seen['+']) {
      if (under(k)) continue;
      const was = seen['-'].get(k);
      if (!was) facts.push(x.section ? { verb: 'Added', text: `${name(x.keyPath.slice(-1), false).replace(/ setting$/, '')} settings` } : { verb: 'Added', text: name(x.keyPath) });
      else if (was.val === x.val) continue;
      else if (/^(true|yes|on)$/i.test(was.val) && /^(false|no|off)$/i.test(x.val)) facts.push({ verb: 'Turned off', text: x.keyPath.length >= 2 && /^enabled?$/.test(x.keyPath.at(-1)) ? name(x.keyPath.slice(0, -1), false).replace(/ setting$/, '') : name(x.keyPath) });
      else if (/^(false|no|off)$/i.test(was.val) && /^(true|yes|on)$/i.test(x.val)) facts.push({ verb: 'Turned on', text: x.keyPath.length >= 2 && /^enabled?$/.test(x.keyPath.at(-1)) ? name(x.keyPath.slice(0, -1), false).replace(/ setting$/, '') : name(x.keyPath) });
      else if (was.val && !x.val) facts.push({ verb: 'Cleared', text: name(x.keyPath) });
      else facts.push({ verb: 'Changed', text: name(x.keyPath) });
    }
    for (const [k, x] of seen['-']) if (!seen['+'].has(k) && !x.section && ![...seen['-'].keys()].some((s2) => k.startsWith(s2 + '.') && seen['-'].get(s2).section)) facts.push({ verb: 'Removed', text: name(x.keyPath) });
  }
  if (!facts.length || facts.length > 3) return '';
  const [a, b] = facts;
  const gm = !b ? `${a.verb} ${a.text}` : a.verb === b.verb ? `${a.verb} ${a.text} and ${b.text}` : `${a.verb} ${a.text} and ${b.verb.toLowerCase()} ${b.text}`;
  return gm.length <= 64 && gm.split(' ').length >= 3 ? gm : '';
}

// A YAML list of records that only gained entries is named by what it lists: _data/visuals.yml with two
// new "- name:" items is "Added 2 visuals", not "Updated 63".
function recordsSubject(fs_) {
  const lists = fs_.filter((f) => /\.ya?ml$/i.test(f.path));
  if (lists.length !== 1) return '';
  const d = lists[0].diff || '';
  const came = (d.match(/^\+-\s+[\w-]+\s*:/gm) || []).length, went = (d.match(/^--\s+[\w-]+\s*:/gm) || []).length;
  if (!came || went || /^-(?!--)/m.test(d)) return '';
  const what = stemOf(lists[0].path).replace(/[-_]+/g, ' ').toLowerCase();
  if (!/^[a-z]+( [a-z]+)?$/.test(what) || /^(config|settings|data|site|index)$/.test(what)) return '';
  const many = what.endsWith('s') ? what : what + 's', one = what.replace(/s$/, '');
  return came === 1 ? `Added a new ${one}` : `Added ${came} ${many}`;
}

// The same for a JSON list: objects added straight under a named array ("posts": [ { … }, { … } ).
// Only when the JSON file is the one thing to read in the commit; the rest is media.
function jsonRecordsSubject(fs_) {
  const paths = [...new Set(fs_.map((f) => f.path))];
  const data = paths.filter((p) => /\.json$/i.test(p) && !/(^|\/)(package(-lock)?|tsconfig[\w.-]*|composer|manifest)\.json$/i.test(p));
  if (data.length !== 1 || paths.some((p) => p !== data[0] && !isAsset(kindOf(p)))) return '';
  const counts = new Map();
  for (const f of fs_) {
    if (f.path !== data[0] || f.status !== 'M') continue;
    const ls = (f.diff || '').split('\n');
    let key = '', indent = '';
    for (let k = 0; k < ls.length; k++) {
      const head = ls[k].match(/^[ +]\s*"([A-Za-z][\w-]*)":\s*\[\s*$/);
      if (head) { const next = ls[k + 1]?.match(/^\+(\s+)\{\s*$/); if (key && next && next[1].length > indent.length) continue; key = next ? head[1] : ''; indent = next ? next[1] : ''; continue; } // (a list inside a record is part of the record)
      if (!key) continue;
      if (ls[k] === '+' + indent + '{') counts.set(key, (counts.get(key) || 0) + 1);
      else if (/^[ +-]\s*\]/.test(ls[k]) && ls[k].slice(1).match(/^\s*/)[0].length < indent.length) key = '';
    }
  }
  if (counts.size !== 1) return '';
  const [[key, came]] = [...counts];
  const what = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').toLowerCase();
  if (!/^[a-z]+( [a-z]+)?$/.test(what) || /^(data|items|list|entries|records|values|results)$/.test(what)) return '';
  const many = what.endsWith('s') ? what : what + 's', one = what.replace(/s$/, '');
  // A long file's diff is shown cut short: then the count is only of what is shown, and is left out.
  const cut = fs_.some((f) => f.path === data[0] && (f.diff || '').length >= 11900);
  return cut ? `Added new ${many}` : came === 1 ? `Added a new ${one}` : `Added ${came} new ${many}`;
}

// One field of one record in a data list changed (link: … under "description: Brainfish"): the record's
// own name says which. "Changed the Brainfish link in timeline".
function recordFieldSubject(fs_) {
  if (fs_.length !== 1 || !/\.ya?ml$/i.test(fs_[0].path)) return '';
  const ls = (fs_[0].diff || '').split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => !/^(\+\+\+|---|diff |index )/.test(l));
  const changed = ls.filter((l) => /^[-+]/.test(l));
  if (changed.length !== 2 || changed[0][0] === changed[1][0]) return '';
  const kv = changed.map((l) => l.slice(1).match(/^(\s+)([A-Za-z][\w-]*):\s*(\S.*)$/));
  if (kv.some((m) => !m) || kv[0][2] !== kv[1][2] || kv[0][1] !== kv[1][1]) return '';
  const names = {};
  for (let k = ls.indexOf(changed[0]) - 1; k >= 0 && !ls[k].startsWith('@@'); k--) {
    const m = ls[k].slice(1).match(/^(\s*)(-\s+)?(name|title|label|description|id):\s*["']?([^"'#]{2,32}?)["']?\s*$/i);
    if (m && !(m[3].toLowerCase() in names)) names[m[3].toLowerCase()] = m[4];
    if (/^\s*-\s/.test(ls[k].slice(1))) break; // the record starts here
  }
  const name = names.name || names.title || names.label || names.description || names.id;
  const where = stemOf(fs_[0].path).replace(/[-_]+/g, ' ');
  if (!name || WEAK_STEMS.has(where)) return '';
  const gm = `Changed the ${name} ${kv[0][2].replace(/[-_]+/g, ' ')} in ${where}`;
  return gm.length <= 64 ? gm : '';
}
// A JSON config that gains a whole new block ("redirects": [ … ]) says which.
function jsonKeysSubject(fs_) {
  if (fs_.length !== 1 || !/\.json$/i.test(fs_[0].path) || /(^|\/)package(-lock)?\.json$/.test(fs_[0].path) || fs_[0].status !== 'M') return '';
  const d = fs_[0].diff || '';
  const gone = new Set([...d.matchAll(/^-\s*"([\w.-]+)":/gm)].map((m) => m[1]));
  const keys = [...new Set([...d.matchAll(/^\+\s*"([A-Za-z][\w.-]*)":\s*[\[{]\s*$/gm)].map((m) => m[1]))].filter((k) => !gone.has(k));
  const where = stemOf(fs_[0].path).replace(/[-_]+/g, ' ');
  if (!keys.length || keys.length > 2 || WEAK_STEMS.has(where)) return '';
  return `Added ${list(keys.map((k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').toLowerCase()))} to the ${where} config`;
}

// A page head that gained or lost meta tags says which: <meta name="theme-color"> gone is "Removed the
// theme color meta tag"; og:* and twitter:* tags are the Open Graph and Twitter card tags.
function metaSubject(fs_) {
  const names = (sign) => [...new Set(fs_.flatMap((f) => (f.diff || '').split('\n').filter((l) => l[0] === sign).flatMap((l) => [...l.slice(1).matchAll(/<meta\s+(?:name|property)="([\w:.-]+)"/g)].map((m) => m[1]))))];
  const plus = names('+'), minus = names('-');
  const came = plus.filter((x) => !minus.includes(x)), went = minus.filter((x) => !plus.includes(x));
  const say = (xs) => [...new Set(xs.map((x) => (/^og:/.test(x) ? 'Open Graph' : /^twitter:/.test(x) ? 'Twitter card' : x.replace(/[-_:.]+/g, ' '))))];
  const tags = (xs) => { const ws = say(xs); return ws.length <= 2 ? `the ${ws.join(' and ')} meta tag${xs.length > 1 ? 's' : ''}` : ''; };
  if (went.length && !came.length && tags(went)) return `Removed ${tags(went)}`;
  if (came.length && !went.length && tags(came)) return `Added ${tags(came)}`;
  return '';
}
function supportFile(f, fs_) {
  if (!isTestPath(f.path) && !/(^|\/)([\w-]+\.config\.[cm]?[jt]s|\.[\w-]+rc(\.\w+)?)$/.test(f.path)) return false;
  const total = fs_.reduce((s2, x) => s2 + (x.add || 0) + (x.del || 0), 0);
  // Tests count together with their fixtures: test/engine.test.mjs and test/fixtures/*.json.
  const own = isTestPath(f.path) ? fs_.filter((x) => isTestPath(x.path)).reduce((s2, x) => s2 + (x.add || 0), 0) : (f.add || 0);
  return own * 2 < total;
}
// What a new file calls itself in its opening comment, as a subject. "Shrink: makes heavy images
// and videos in a repo lighter, from the Health view." -> Added Shrink, which makes heavy images and
// videos in a repo lighter. "One progress bar for the whole app (…): a pill track …" -> Added one
// progress bar for the whole app. A comment that is not a title (a licence, a to-do, code) says nothing.
function newFileTitle(f) {
  const head = [];
  for (const l of f.content.split('\n').slice(0, 8)) { const t = l.trim(); if (!/^(\/\/|\/\*|\*|#(?![{!]))/.test(t)) break; head.push(t.replace(/^(\/\/+|\/\*+|\*+|#+)\s*/, '').replace(/\s*\*+\/\s*$/, '')); }
  const first = head.join(' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].replace(/[.!?:]$/, '');
  if (!first || /[`{}=<>\[\]]|https?:|copyright|licen[cs]e|todo|eslint|@ts-|use strict/i.test(first)) return '';
  const named = first.match(/^([A-Z][\w-]{2,24}): ([a-z]+[^s]s) (.{8,})$/);
  if (named) {
    const rest = named[3].replace(/\s\(.*$/, '').replace(/,\s.*$/, '').replace(/\s(so|because|since|but|when|while)\s.*$/i, '');
    const gm = `Added ${named[1]}, which ${named[2]} ${rest}`;
    return rest.split(' ').length >= 2 && gm.length <= 76 ? gm : '';
  }
  const phrase = first.split(/:\s| \(|, /)[0].trim();
  const words = phrase.split(' ');
  if (words.length < 4 || words.length > 9 || phrase.length > 60 || !/^(One|A|An|The)\s/.test(phrase) || /[()]/.test(phrase) || /\b(is|are|was|were|does|do)\b/.test(phrase)) return '';
  return `Added ${phrase.replace(/^The\s/, 'the ').replace(/^(One|A|An)\s/, (m) => m.toLowerCase())}`;
}
// What a change to a README says, read from the page itself, in place of "Updated documentation":
// the section its lines sit under (a heading the change adds, or one just above the changed lines),
// the version it moves to when nothing but a version number changed, the command it starts to list,
// or the entry (a bold term opening a row or a bullet) it adds or takes out. One file only.
function docsSubject(fs_) {
  const paths = [...new Set(fs_.map((f) => f.path))];
  if (paths.length !== 1) return '';
  const p = paths[0], base = path.basename(p), dir = path.basename(path.dirname(p));
  const nested = dir && dir !== '.' && !/^(docs?|documentation)$/i.test(dir);
  const noun = /^readme\b/i.test(base) ? (nested ? `the ${dir} README` : 'the README') : /^contributing\b/i.test(base) ? 'the contributing guide' : '';
  if (!noun) return '';
  if (fs_.every((f) => f.status === 'A')) return /^readme\b/i.test(base) ? (nested ? `Added a README for ${dir}` : 'Added a README') : 'Added a contributing guide';
  if (fs_.some((f) => f.status !== 'M')) return '';
  const lines = fs_.flatMap((f) => (f.diff || '').split('\n')).filter((l) => !/^(\+\+\+|---|diff |index )/.test(l));
  const plus = lines.filter((l) => l[0] === '+').map((l) => l.slice(1)).filter((l) => l.trim()), minus = lines.filter((l) => l[0] === '-').map((l) => l.slice(1)).filter((l) => l.trim());
  if (!plus.length && !minus.length) return '';
  const clean = (t) => t.replace(/[*_`]+/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+#*$/, '').trim();
  const fits = (gm) => (gm.length <= 72 ? gm : '');
  // Nothing but a version number moved.
  const VER = /\bv?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?\b/g;
  if (plus.length === minus.length && plus.every((l, k) => l !== minus[k] && l.replace(VER, 'V') === minus[k].replace(VER, 'V'))) {
    const to = [...new Set(plus.flatMap((l, k) => (l.match(VER) || []).filter((v) => !(minus[k].match(VER) || []).includes(v))))];
    if (to.length === 1) return fits(`Updated ${noun} to ${to[0]}`);
  }
  // Sections: headings the change adds, else the heading just above the changed lines of each chunk.
  const HEAD = /^#{1,6}\s+(\S.*)$/;
  const added = plus.map((l) => l.match(HEAD)?.[1]).filter(Boolean).map(clean);
  const gone = minus.map((l) => l.match(HEAD)?.[1]).filter(Boolean).map(clean);
  const fresh = added.filter((h) => !gone.includes(h));
  if (fresh.length && fresh.length <= 2 && plus.length > minus.length) return fits(`Added ${list(fresh)} to ${noun}`);
  const under = new Set(); let cur = '', loose = false;
  for (const l of lines) {
    if (l.startsWith('@@')) { cur = ''; continue; }
    const h = (l[0] === ' ' || l[0] === '+') && l.slice(1).match(HEAD)?.[1];
    if (h) { cur = clean(h); continue; }
    if ((l[0] === '+' || l[0] === '-') && l.slice(1).trim()) { if (cur) under.add(cur); else loose = true; }
  }
  if (under.size && under.size <= 2 && !loose) return fits(`Updated ${list([...under])} in ${noun}`);
  // A command it starts to list.
  const CMD = /^\s*(?:\$\s+)?((?:npm|npx|yarn|pnpm|bun|node|deno|git|make|cargo|go|pip3?|python3?|brew|docker|curl|gh)\s+[\w@:./ -]{2,40})\s*$/;
  if (!minus.length && plus.length <= 2 && plus.every((l) => CMD.test(l))) return fits(`Documented ${list([...new Set(plus.map((l) => l.match(CMD)[1].trim()))])} in ${noun}`);
  // Entries: rows or bullets that open with a bold term.
  const TERM = /^\s*(?:[-*+]\s+|\|\s*)\*\*([^*|]{2,30})\*\*/;
  const termsOf = (ls) => (ls.length && ls.length <= 3 && ls.every((l) => TERM.test(l)) ? [...new Set(ls.map((l) => l.match(TERM)[1].trim()))] : []);
  const inT = termsOf(plus), outT = termsOf(minus);
  if (outT.length && !plus.length) return fits(`Removed ${list(outT)} from ${noun}`);
  if (inT.length && !minus.length) return fits(`Added ${list(inT)} to ${noun}`);
  return `Updated ${noun}`;
}
// A server that starts answering a new address: the handler gains a test for '/api/widget' (or
// registers it with .get('/api/widget', …)) that no line already there spells. "Added the widget
// endpoint" says more than the name of the function all the routes live in.
function routeSubject(fs_) {
  const fresh = [];
  for (const f of fs_) {
    if (f.status !== 'M' || !CODE_FILE.test(f.path) || isTestPath(f.path)) continue;
    const lines = (f.diff || '').split('\n');
    const old = lines.filter((l) => l[0] !== '+').join('\n');
    for (const l of lines) if (l[0] === '+' && !l.startsWith('+++')) for (const m of l.slice(1).matchAll(/(?:[=!]==?\s*|\.(?:get|post|put|patch|delete|route)\(\s*)['"](\/(?:api\/)?[a-z][\w-]*(?:\/[a-z][\w-]*)*)['"]/g)) if (!old.includes(m[1]) && !fresh.includes(m[1])) fresh.push(m[1]);
  }
  if (!fresh.length || fresh.length > 3) return '';
  const names = [...new Set(fresh.map((r) => r.split('/').pop().replace(/[-_]+/g, ' ')))];
  const gm = `Added the ${list(names)} endpoint${names.length > 1 ? 's' : ''}`;
  return gm.length <= 72 ? gm : '';
}
function readIntent(fs_) {
  // A new file that opens with a sentence about itself: "X uses deterministic local rules for ..."
  if (fs_.length === 1 && (fs_[0].status === 'A' || fs_[0].untracked) && fs_[0].content) {
    const head = [];
    for (const l of fs_[0].content.split('\n').slice(0, 8)) { const t = l.trim(); if (!/^(\/\/|\/\*|\*|#(?![{!]))/.test(t)) break; head.push(t.replace(/^(\/\/+|\/\*+|\*+|#+)\s*/, '').replace(/\s*\*+\/\s*$/, '')); }
    const first = head.join(' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].replace(/[.!?:]$/, '');
    const m = first.match(/^(.{3,40}?)\s(uses|provides|adds|holds|keeps|handles|runs|draws|renders|shows|builds|writes|reads|turns|tracks|wraps)\s(.{6,70})$/i);
    if (m && !/[`(){}=<>\[\]]/.test(first)) {
      const obj = m[3].replace(/\s(so|because|since|but|when|while)\s.*$/i, '');
      const gm = /^(uses|provides|adds|holds)$/i.test(m[2]) ? `Added ${obj}` : `Added ${m[1][0].toLowerCase() + m[1].slice(1)} that ${m[2].toLowerCase()} ${obj}`;
      if (gm.length <= 72) return gm;
    }
  }
  // A handler that starts accepting new request fields: body.togetherPairs, searchParams.get('since').
  // The route the handler serves (sub === '/learn', app.post('/learn')) says where better than the
  // function around all the routes: "in the learn route", not "in commit routes".
  const fresh = [], seen = new Set(), ctx = new Set(), routes = new Set();
  for (const f of fs_) {
    const lines = (f.diff || '').split('\n');
    const old = lines.filter((l) => l[0] !== '+').join('\n');
    const h = lines.find((l) => l.startsWith('@@'))?.match(/@@[^@]*@@\s*(?:export\s+)?(?:async\s+)?(?:function\s+)?([A-Za-z_$][\w$]*)/)?.[1];
    let route = '', end = -1;
    for (const l of lines) {
      // A hunk that starts right where the last one ended (a line or two apart) is still in its route.
      const at = l.startsWith('@@') && l.match(/^@@ -(\d+)(?:,(\d+))?/);
      if (at) { if (+at[1] - end > 3) route = ''; end = +at[1] + +(at[2] ?? 1); }
      const r = l.slice(1).match(/(?:===?\s*|\.(?:get|post|put|patch|delete)\(\s*)['"]\/(?:api\/)?([a-z][\w-]*(?:\/[a-z][\w-]*)*)['"]/);
      if (r && l[0] !== '-') route = r[1].split('/').pop();
      if (l[0] === '+') for (const m of l.slice(1).matchAll(/\bbody\.([a-z][\w$]*)\b(?!\s*\()|searchParams\.get\(\s*['"]([\w-]+)['"]/g)) {
      const x = m[1] || m[2];
      if (/^(body|data|value|values|id|name|type|text|options|opts|params|payload|input|args|result)$/.test(x)) continue;
      if (seen.has(x) || new RegExp(`\\bbody\\.${x}\\b|['"]${x}['"]`).test(old)) continue;
      seen.add(x); fresh.push(x); if (h) ctx.add(h); routes.add(route);
    }
    }
  }
  if (fresh.length && fresh.length <= 3) {
    const words = fresh.map((x) => x.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(' '));
    const tail = words.every((w) => w.length >= 2 && w.at(-1) === words[0].at(-1)) ? words[0].at(-1) : '';
    const named = tail ? list(words.map((w) => w.slice(0, -1).join(' '))) + ' ' + tail : list(words.map((w) => w.join(' ')));
    const where = routes.size === 1 && [...routes][0] ? ` in the ${[...routes][0].replace(/[-_]+/g, ' ')} route` : ctx.size === 1 ? ' in ' + [...ctx][0].replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase() : '';
    return `Accepted ${named}${where}`;
  }
  return '';
}

// Subjects that say little: a bare file name, "Updated x in y", copy fallbacks, generic style passes.
const weakSubject = (s) => !/^Updated dependencies$/.test(s) && /^(Added|Updated|Refined|Tidied) [\w.-]+$|^Updated [\w .-]+ in [\w.-]+$|^Refined styles\b|^Tidied\b|^Updated [\w .-]+ markup$/.test(s);
const PAST_STOP = new Set('a an the and or of to for in on with by from into at as is are be this that its it our your their new more some all files file across styles style code logic page pages ui app minor small various changes update updates improvements improvement tweaks fixes bump bumps version versions dependency dependencies issues issue'.split(' '));
const PAST_VERB = /^(added|updated|refined|fixed|removed|improved|enhanced|changed|reworked|refactored|tweaked|polished|cleaned|made|moved|renamed|replaced|implemented|created|simplified|tidied|adjusted|restyled|wrote|tracked|bumped|increased|reduced|add|update|refine|fix|remove|improve|enhance|change|rework|refactor|tweak|polish|clean|make|move|rename|replace|implement|create|simplify|adjust)$/i;
function pastPhrase(history, paths, inDiff = () => true) {
  const near = history.filter((c) => c && c.subject && Array.isArray(c.files) && paths.every((p) => c.files.includes(p)) && c.files.length <= paths.length + 4).slice(0, 20);
  if (near.length < 2) return '';
  const fileWords = new Set(near.flatMap((c) => c.files).flatMap((p) => { const b = p.split('/').pop().toLowerCase(); return [b.replace(/[^a-z]/g, ''), b.split('.')[0]]; }));
  for (const p of paths) fileWords.delete(nameOf(p).toLowerCase());
  const grams = (subj) => {
    const ws = subj.replace(/^\S*\p{Extended_Pictographic}\S*\s*/u, '').replace(/^[a-z]+(\([^)]*\))?!?:\s*/, '').split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
    const out = new Set();
    for (let i = 0; i < ws.length; i++) {
      const a = ws[i].toLowerCase(), b = (ws[i + 1] || '').toLowerCase();
      if (PAST_VERB.test(a)) continue;
      const ok = (w) => w.length >= 3 && !PAST_STOP.has(w) && !/\d/.test(w) && !fileWords.has(w);
      if (ok(a)) {
        if (b && ok(b) && !PAST_VERB.test(b)) out.add(a + ' ' + b);
        out.add(a);
      }
    }
    return out;
  };
  const seen = new Map();
  near.forEach((c, at) => { for (const g of grams(c.subject)) { const e = seen.get(g) || { n: 0, at }; e.n++; seen.set(g, e); } });
  const best = [...seen].filter(([g, e]) => e.n >= 2 && g.includes(" ") && g.split(' ').every(inDiff) && !paths.some((p) => g === nameOf(p).toLowerCase()))
    .sort((a, b) => (b[0].includes(' ') - a[0].includes(' ')) || b[1].n - a[1].n || a[1].at - b[1].at)[0];
  return best ? 'the ' + best[0] : '';
}

const titleCase = (s) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const COLLECTION_LABEL = { books: 'Book notes', blogs: 'Blog posts', posts: 'Blog posts', microblogs: 'Microblogs', projects: 'Projects', visuals: 'Visuals', works: 'Work', freebies: 'Freebies', resources: 'Resources' };

function labelFor(fs_) {
  const coll = fs_.map((f) => collectionOf(f.path)).find(Boolean);
  if (coll && fs_.every((f) => collectionOf(f.path))) return COLLECTION_LABEL[coll] || titleCase(coll);
  const tops = new Set(fs_.map((f) => f.path.split('/')[0]));
  if (tops.size === 1 && [...tops][0].startsWith('.')) {
    const second = new Set(fs_.map((f) => f.path.split('/').slice(0, 3).join('/')));
    return second.size === 1 ? titleCase(path.basename([...second][0])) : titleCase([...tops][0].slice(1));
  }
  const t = topicOf(fs_);
  if (t) return t[0].toUpperCase() + t.slice(1);
  const biggest = [...fs_].sort((a, b) => b.add + b.del - (a.add + a.del))[0];
  return titleCase(stemOf(biggest.path)) || biggest.area;
}
const mode = (arr) => { const c = {}; for (const a of arr) c[a] = (c[a] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; };

function titleOf(f) {
  const m = (f.content || '').match(/^title:\s*["']?(.+?)["']?\s*$/m);
  if (m) return m[1];
  const t = f.diff && f.diff.match(/^[+ ]title:\s*["']?(.+?)["']?\s*$/m);
  return t ? t[1] : titleCase(stemOf(f.path));
}

// type, scope, conventional subject (imperative), gitmoji subject (past tense, like the user's history)
const EMOJI = { feat: '✨', fix: '🐛', style: '💄', perf: '⚡️', refactor: '♻️', docs: '📝', chore: '🔧', build: '⬆️', test: '✅', ci: '👷', remove: '🔥', content: '📝' };
const TO_IMP = { Added: 'Add', Upgraded: 'Upgrade', Fixed: 'Fix', Updated: 'Update', Removed: 'Remove', Refined: 'Refine', Polished: 'Polish', Renamed: 'Rename', Moved: 'Move', Improved: 'Improve', Changed: 'Change', Created: 'Create', Deleted: 'Delete', Cleaned: 'Clean', Made: 'Make', Tweaked: 'Tweak', Replaced: 'Replace', Restyled: 'Restyle', Reworked: 'Rework', Wrote: 'Write', Increased: 'Increase', Reduced: 'Reduce', Bumped: 'Bump', Tidied: 'Tidy', Retagged: 'Retag', Simplified: 'Simplify', Wired: 'Wire', Hooked: 'Hook', Turned: 'Turn', Grouped: 'Group', Accepted: 'Accept', Marked: 'Mark', Kept: 'Keep', Stripped: 'Strip', Stopped: 'Stop' };
export const toImperative = (s) => s
  .replace(/^[A-Z][a-z]+/, (w) => TO_IMP[w] || w)
  .replace(/(\band |, )([a-z]+ed|wrote|made)\b/g, (m, pre, w) => { const k = w[0].toUpperCase() + w.slice(1); return TO_IMP[k] ? pre + TO_IMP[k].toLowerCase() : m; });

function messageFor(fs_, label, tweaks, verbs, tense, emojiForType) {
  const m = messageForPast(fs_, label, tweaks, verbs, emojiForType);
  if (tense === 'imperative') m.gitmoji = toImperative(m.gitmoji);
  return m;
}

const WEAK_CONTEXTS = new Set(['load', 'render', 'draw', 'handle', 'onclick', 'onchange', 'init', 'update', 'main', 'index', 'constructor', 'anonymous', 'default', 'exports']);
// Short words a person would write; anything else that short is code shorthand (pkg, cfg, el).
const SHORT_OK = new Set('ui ux qr id os ai db on in up to by of at go do no it or as be app tab row key map box bar log tag url api css svg all new set get add top end day run git and for the out off one two few its use'.split(' '));
function usefulContexts(f) {
  // In a stylesheet the line git prints after @@ is often a whole rule, opened and closed on one
  // line (`svg.mix { … }`): the chunk below it is not inside that rule, so it names nothing here.
  if (kindOf(f.path) === 'style' && f.diff) f = { ...f, diff: f.diff.replace(/^(@@[^@]*@@)[^\n]*\{[^{\n]*\}[^{\n]*$/gm, '$1') };
  return [...new Set(contextsOf(f))].filter((name) => !WEAK_CONTEXTS.has(name.toLowerCase()) && name.toLowerCase().split(/\s+/).every((w) => w.length > 3 || SHORT_OK.has(w))).slice(0, 2);
}
function visibleCopy(f) {
  const added = [], removed = [], shapes = new Map();
  for (const line of (f.diff || '').split('\n')) {
    if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue;
    const target = line[0] === '+' ? added : removed, text = line.slice(1);
    const add = (value) => {
      const before = target.length;
      push(value);
      // The line with its words taken out: a removed and an added line of one shape are one label reworded.
      if (target.length > before) shapes.set(line[0] + target.at(-1), text.replace(value, '\0').trim());
    };
    const push = (value) => {
      const clean = value.replace(/&(?:amp|lt|gt|quot|#39);/g, ' ').replace(/\s+/g, ' ').trim();
      // Words people read, not code that happens to sit between > and < (a.length > 0 && b < 2).
      if (clean.length >= 4 && clean.length <= 88 && /[A-Za-z]{2}/.test(clean) && !/[=&|(){};$\[\]]|=>|\w\.\w|^--|:\s*['"]/.test(clean) && (clean.match(/[\p{L}\s]/gu) || []).length >= clean.length * 0.75 && (/\s/.test(clean) || /^\p{Lu}/u.test(clean)) && /[A-Za-z]{3}/.test(clean) && !/(^|\s)[b-hj-z](\s|$)|\s[-+*/]\s|…$|^\p{Extended_Pictographic}/u.test(clean) && !target.includes(clean)) target.push(clean);
    };
    for (const m of text.matchAll(/>([^<>]{3,88})</g)) add(m[1]);
    for (const m of text.matchAll(/(?:aria-label|placeholder|title|textContent|innerText)\s*=\s*(["'`])([^"'`]{3,88})\1/g)) add(m[2]);
    for (const m of text.matchAll(/(?:toast|confirmDialog|alert)\s*\(\s*(["'`])([^"'`]{3,88})\1/g)) add(m[2]);
  }
  // Text that is only moved or re-wrapped is not a wording change.
  const same = new Set(added.filter((x) => removed.includes(x)));
  added.splice(0, added.length, ...added.filter((x) => !same.has(x)));
  removed.splice(0, removed.length, ...removed.filter((x) => !same.has(x)));
  // Said the way a person would: Changed “Push” to “Hold to push”, Added “Cart” and “Save image”.
  const fits = (x) => x.length <= 40;
  const two = (xs) => { const ys = xs.filter(fits).slice(0, 2); return ys.length ? ys.map((x) => `“${x}”`).join(' and ') : ''; };
  if (added.length === 1 && removed.length === 1 && fits(added[0]) && fits(removed[0])) return `Changed “${removed[0]}” to “${added[0]}”`;
  // One label reworded and another new beside it: Changed “Weeks” to “Overview” and added “Health”.
  if (removed.length === 1 && added.length === 2 && fits(removed[0]) && added.every(fits)) {
    const to = added.filter((x) => shapes.get('+' + x) === shapes.get('-' + removed[0]));
    if (to.length === 1) return `Changed “${removed[0]}” to “${to[0]}” and added “${added.find((x) => x !== to[0])}”`;
  }
  if (added.length && two(added)) return `Added ${two(added)}`;
  if (removed.length && two(removed)) return `Removed ${two(removed)}`;
  return '';
}

function goneNames(fs_) {
  const out = [];
  for (const f of fs_) for (const m of (f.diff || '').matchAll(/^-\s*(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]{3,})/gm)) {
    const words = m[1].replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_$]+/g, ' ').trim().toLowerCase();
    if (words && !out.includes(words)) out.push(words);
  }
  return out;
}

function messageForPast(fs_, label, tweaks, verbs, emojiForType) {
  const collName = fs_.map((f) => collectionOf(f.path)).find(Boolean);
  const top = fs_[0].path.split('/')[0];
  const toolFolder = top.startsWith('.') && fs_.every((f) => f.path.startsWith(top + '/'));
  const scope = toolFolder ? top.slice(1) : collName && fs_.every((f) => collectionOf(f.path)) ? collName : slugOf(label);
  const added = fs_.filter((f) => f.status === 'A');
  const deleted = fs_.filter((f) => f.status === 'D');
  const coll = fs_.every((f) => collectionOf(f.path));
  const kinds = fs_.map((f) => kindOf(f.path));
  const onlyStyles = kinds.every((k) => k === 'style');
  const cssLine = onlyStyles && !tweaks ? cssSubject(fs_) : '';
  const renamed = fs_.length === 1 && fs_[0].status === 'M' ? renameOf(fs_[0]) : null;
  const facts = fs_.flatMap(factsFor).sort((x, y) => y.w - x.w);
  // Names that only live inside a regex (\p{Extended_Pictographic}) are not things the change added.
  const inRegex = new Set(fs_.flatMap((f) => [...(f.diff || '').matchAll(/\\[pP]\{([\w=]+)\}/g)].map((m) => m[1].replace(/[_=]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())));
  const said = facts.filter((x) => x.verb && !(x.text && inRegex.has(String(x.text).toLowerCase())));
  const intentNotes = facts.filter((x) => x.note).map((x) => x.note).join(' ');
  const fixNote = intentNotes.match(/\b(?:fix(?:es|ed)?|bug|broken|crash|regression|prevent(?:s|ed)?)\b[^.!?;]{0,100}/i)?.[0];
  const perfNote = intentNotes.match(/\b(?:performance|faster|speed(?:up)?|slow(?:er|down)?|optim(?:i|iz)(?:e|ed|ation))\b[^.!?;]{0,100}/i)?.[0];
  const copyChanges = fs_.map(visibleCopy).filter(Boolean);
  let fromHeader = false;
  const where = WEAK_STEMS.has(label.toLowerCase()) || /^(small tweaks|project setup|misc)$/i.test(label) ? '' : label.toLowerCase();
  const onlyTests = fs_.every((f) => /(^|\/)(?:__tests__|tests?|specs?)\/|(^|\/)(?:test|spec)\.[^.]+$|(?:\.|-)(?:test|spec)\.[^.]+$/i.test(f.path));
  const onlyDocs = !coll && fs_.every((f) => ['doc', 'text'].includes(kindOf(f.path)) || (/(^|\/)(readme|changelog|contributing)(\.[^/]+)?$/i.test(f.path) && !/\.(m?[jt]sx?|cjs|s?css|html?|py|go|rs|rb|php|vue|svelte)$/i.test(f.path)));
  const onlyCi = fs_.every((f) => /(^|\/)(\.github\/workflows|\.circleci|\.buildkite)(\/|$)|(^|\/)(Jenkinsfile|\.gitlab-ci\.yml)$/i.test(f.path));
  const onlyIgnoreRules = fs_.every((f) => /(^|\/)\.gitignore$|(^|\/)\.dockerignore$/i.test(f.path));
  const onlyReleaseTooling = fs_.every((f) => /(^|\/)(release|publish|version)(\.[cm]?[jt]s|\.sh)?$/i.test(f.path));
  const onlyTerminalTooling = fs_.every((f) => /(^|\/)(tui|cli|terminal)(\.[cm]?[jt]s)?$/i.test(f.path));
  const dependencyFiles = fs_.every((f) => /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Gemfile|Gemfile\.lock|requirements[^/]*\.txt|Pipfile|Pipfile\.lock)$/i.test(f.path));
  const dependencyChange = dependencyFiles && fs_.some((f) => /dependencies|devDependencies|optionalDependencies|requirements|\brequire\b|gem\s/i.test(f.diff || ''));
  let type, gm, emoji, conv;
  const asset = assetSubject(fs_);

  if (onlyIgnoreRules) {
    type = 'chore'; emoji = '🙈';
    gm = `${deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated'} ignore rules`;
  } else if (onlyCi) {
    type = 'ci'; emoji = '👷';
    gm = `${deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated'} CI workflow${fs_.length > 1 ? 's' : ''}`;
  } else if (onlyTests) {
    type = 'test'; emoji = '✅';
    const target = /^(test|tests|spec|specs)$/i.test(label) ? 'the change' : label.toLowerCase();
    gm = `${deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated'} tests for ${target}`;
  } else if (onlyReleaseTooling) {
    type = 'chore'; emoji = '🔖';
    gm = `${deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated'} release tooling`;
  } else if (onlyTerminalTooling) {
    type = 'chore'; emoji = '🔧';
    gm = `${deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated'} terminal helpers`;
  } else if (toolFolder && !tweaks) {
    const kind = /skills?$/.test(fs_[0].path.split('/')[1] || '') ? ' skill' : '';
    type = 'chore'; emoji = EMOJI.chore;
    gm = (added.length === fs_.length ? 'Added ' : 'Updated ') + label.toLowerCase() + kind;
  } else if (kinds.every((k) => k === 'junk')) {
    type = 'chore'; emoji = '🙈';
    gm = `${deleted.length === fs_.length ? 'Removed' : 'Added'} ${list([...new Set(fs_.map((f) => path.basename(f.path)))])}`;
  } else if (dependencyChange) {
    type = 'build'; emoji = added.length === fs_.length ? '➕' : deleted.length === fs_.length ? '➖' : '⬆️';
    gm = `${added.length === fs_.length ? 'Added' : deleted.length === fs_.length ? 'Removed' : 'Updated'} dependencies`;
    const names = facts.filter((f) => f.kind === 'config' && f.text?.includes('dependenc')).map((f) => f.text.replace(/ dependenc(?:y|ies)$/, ''));
    if (names.length && gm.length + names[0].length < 58) gm += `: ${names[0]}`;
  } else if (fixNote) {
    type = 'fix'; emoji = /security|vulnerab|permission|credential|secret/i.test(fixNote || '') ? '🔒️' : /crash|data loss|urgent|production/i.test(fixNote || '') ? '🚑️' : '🐛';
    const detail = fixNote?.replace(/^(?:fix(?:es|ed)?|bug|broken|crash|regression|prevent(?:s|ed)?)\s*(?:for|when|that|where|if)?\s*/i, '').trim();
    gm = detail ? `Fixed ${detail}` : `Fixed ${where || label.toLowerCase()} edge cases`;
  } else if (perfNote) {
    type = 'perf'; emoji = '⚡️';
    gm = `Improved ${perfNote}`;
  } else if (onlyDocs) {
    type = 'docs'; emoji = '📝';
    const action = deleted.length === fs_.length ? 'Removed' : added.length === fs_.length ? 'Added' : 'Updated';
    const subject = /^changelog$/i.test(label) ? (action === 'Added' ? 'a changelog' : 'the changelog') : /^(readme|contributing|docs?)$/i.test(label) ? 'documentation' : label.toLowerCase();
    gm = (subject === 'documentation' && docsSubject(fs_)) || `${action} ${subject}`;
  } else if (renamed) {
    // A view renamed in place: mountToday -> mountHome, "Today: ..." -> "Home: ...".
    type = 'feat'; emoji = '✨';
    gm = `Turned ${renamed[0]} into ${renamed[1]}`;
  } else if (copyChanges.length && fs_.length <= 2 && !added.some((f) => !isAsset(kindOf(f.path)) && !VENDOR.test(f.path) && f.add >= 20)) {
    type = kinds.every((k) => ['doc', 'text'].includes(k)) ? 'docs' : 'feat';
    emoji = type === 'docs' ? '📝' : '✨';
    gm = copyChanges[0];
  } else if (asset) {
    ({ type, emoji } = asset);
    gm = `${asset.verb} ${asset.what}`;
  } else if (coll && !tweaks) {
    const mds = fs_.filter((f) => /\.(md|markdown|html)$/i.test(f.path));
    const newDocs = mds.filter((f) => f.status === 'A');
    const book = label === 'Book notes' || (mds.length > 0 && labelFor(mds) === 'Book notes');
    if (newDocs.length) {
      const names = newDocs.map(titleOf);
      type = 'feat';
      gm = `Added ${names.length > 3 ? `${names.length} ${label.toLowerCase()}` : book ? 'book notes for ' + list(names) : list(names)}`;
      const edited = mds.filter((f) => f.status !== 'A');
      if (edited.length) gm += `, updated ${edited.length} more`;
    } else {
      const names = (mds.length ? mds : fs_).map(titleOf);
      type = 'docs'; emoji = '📝';
      gm = `Updated ${names.length > 3 ? `${names.length} ${label.toLowerCase()}` : book ? 'book notes for ' + list(names) : list(names)}`;
    }
    if (gm.length > 68) {
      const newN = newDocs.length, editN = mds.length - newN, n = label.toLowerCase();
      gm = newN ? `Added ${newN} ${n}${editN ? `, updated ${editN} more` : ''}` : `Updated ${editN} ${n}`;
    }
  } else if (fs_.every((f) => f.status === 'R')) {
    type = 'refactor'; emoji = '🚚';
    gm = `Moved ${label.toLowerCase()}`;
  } else if (fs_.every((f) => f.status === 'M' && /\.(md|markdown|txt)$/i.test(f.path) && f.add && f.del && Math.abs(f.add - f.del) <= 1) && fs_.reduce((s, f) => s + f.add + f.del, 0) <= 6) {
    type = 'docs'; emoji = '✏️';
    gm = `Fixed typos in ${label.toLowerCase()}`;
  } else if (deleted.length === fs_.length) {
    type = 'refactor'; emoji = EMOJI.remove;
    gm = `Removed ${label.toLowerCase()}`;
  } else if (added.some((f) => !isAsset(kindOf(f.path))) && !tweaks && !added.filter((f) => !isAsset(kindOf(f.path))).every((f) => supportFile(f, fs_))) {
    // Something new: name the thing, not the files it touched.
    type = 'feat';
    // Someone else's code dropped in (a vendored library) is not what the change is about.
    const own = added.filter((f) => !isAsset(kindOf(f.path)) && !VENDOR.test(f.path));
    // New tests name the commit only when they are most of it: tests that came along with a bigger
    // change are not what it is about.
    const testsLead = (f) => isTestPath(f.path) && !supportFile(f, fs_);
    const fresh = (own.length ? own : added.filter((f) => !isAsset(kindOf(f.path)))).sort((x, y) => supportFile(x, fs_) - supportFile(y, fs_) || y.add - x.add);
    const many = added.length >= 3 && commonDir(added.map((f) => f.path)) && !own.some((f) => f.add >= 20);
    let thing = many ? label.toLowerCase() : thingFor(fresh[0], fs_);
    // A folder of new scripts says what they are: "Added 10 raycast scripts", not "Added raycast".
    if (many && !/\s/.test(thing) && added.length === fs_.length && added.every((f) => /\.(sh|bash|zsh|py|rb|pl|ps1|m?js|cjs|ts)$/.test(f.path)) && !/scripts?$/.test(thing)) thing = `${added.length} ${thing} scripts`;
    let about = many ? null : aboutOf(fresh[0], thing);
    // New tests are named for what they test: test/engine.test.mjs -> "engine tests".
    const testFile = own.find((f) => /(^|\/)[\w-]+\.(test|spec)\.[cm]?[jt]sx?$/.test(f.path) && (testsLead(f) || (fs_.every((x) => x === f || x.add < f.add) && !own.some((x) => !isTestPath(x.path) && x.add * 2 >= f.add))));
    if (testFile && !many) { const stem = testFile.path.split('/').pop().replace(/\.(test|spec)\..*$/, '').replace(/[-_]+/g, ' '); about = { subject: `${stem} tests` }; type = 'test'; }
    // The first new file whose header says plainly what it is names the commit.
    if (!many && !about?.subject) for (const f of fresh.slice(1, 4).filter((x) => x.add * 2 >= fresh[0].add)) { const t = thingFor(f, fs_), a2 = aboutOf(f, t); if (a2?.subject) { thing = t; about = a2; break; } }
    // A header that is a section rule ("---- Weekly recap ------") is read without its dashes.
    if (about?.subject && /^[-=*#~_]{3,}\s|\s[-=*#~_]{3,}$/.test(about.subject)) { const t = about.subject.replace(/^[-=*#~_]{3,}\s*/, '').replace(/\s*[-=*#~_]{3,}$/, '').trim(); about = t ? { ...about, subject: t[0].toLowerCase() + t.slice(1) } : null; }
    // A header like "Tiny Markdown view for notes and changelogs: headings, lists, ..." names the thing before the colon.
    if (!many && !about?.subject) {
      const h = (fresh[0].content || '').split('\n').slice(0, 6).map((l) => l.trim()).find((l) => /^(\/\/|\/\*|\*|#)\s*\S/.test(l) && !/^#!/.test(l))?.replace(/^(\/\/+|\/\*+|\*+|#+)\s*/, '') || '';
      let pre = h.includes(': ') ? h.slice(0, h.indexOf(': ')) : '';
      // "The week as a picture to share, 1080 square: ..." names the thing before its comma.
      if (pre.split(' ').length > 8 || pre.length > 58) { const head = pre.split(', ')[0]; if (head !== pre && head.split(' ').length >= 4) pre = head; }
      if (pre && pre.split(' ').length >= 2 && pre.split(' ').length <= 8 && pre.length <= 58 && !/[`(){}=<>\[\]]/.test(pre)) about = { subject: pre };
    }
    // "Receipt image that turns a receipt or statement spec" lost its "into ...": keep just the name.
    if (about?.subject && /\sthat (turns|converts|maps|moves|changes|translates)\s/.test(about.subject) && !/\s(into|to)\s/.test(about.subject.split(' that ')[1])) about = { subject: about.subject.split(' that ')[0] };
    // A header that gives an order ("Test the production adapter ...", "Install / remove Claude Code
    // hooks ...") says what the new file is for: "Added a test for the production adapter ...". One that
    // asks a question ("Where Busy Lamp keeps its files") does not name it.
    if (about?.subject && /^(Where|What|How|When|Why|Which|Who)\b/.test(about.subject)) about = null;
    const opening = many ? "" : ((fresh[0]?.content || '').split('\n').slice(0, 4).map((l) => l.trim()).find((l) => /^("""|\'\'\'|\/\/|\/\*|\*|#(?!!))\s*\S/.test(l)) || '')
      .replace(/^("""|\'\'\'|\/\/+|\/\*+|\*+|#+)\s*/, '').replace(/("""|\'\'\'|\*\/)\s*$/, '').replace(/\s*\([^)]*\)/g, '').split(/[.;!?](?:\s|$)/)[0].trim();
    const ORDER = /^(Test|Check|Verify|Install|Prepare|Build|Run|Generate|Create|Make|Draw|Render|Read|Write|Sync|Export|Import|Fetch|Download|Upload|Convert|Update|Validate|Bundle|Package|Sign|Publish|Watch|Start|Stop|Launch|Open|Close|Drive|Apply|Copy|Find|Keep|Show|Turn|Load|Save|Send|Serve|Set up|Clean|Compile|Measure|Score|Compare|Split|Merge|Pick|Collect)( \/ [a-z]+)?\s(.+)$/;
    // "Development only: check ES5 grammar ..." says what it does after the colon.
    const [pre, ...post] = opening.split(/:\s/);
    const doing = post.length && (/\sonly$/i.test(pre) || !pre.includes(' ')) ? post.join(': ').replace(/^\w/, (c) => c.toUpperCase()) : pre;
    const plainText = (t) => t.split(' ').length <= 12 && !/[`{}=<>\[\]]/.test(t);
    if (ORDER.test(doing) && !/\sonly$/.test(doing) && plainText(doing)) about = { subject: doing };
    // "Shared, bounded checks for private files ..." was cut to its first word: keep the rest.
    else if (about?.subject && !about.subject.includes(' ') && opening.toLowerCase().startsWith(about.subject.toLowerCase() + ', ') && plainText(opening) && opening.split(' ').length <= 10) about = { subject: opening.slice(about.subject.length + 2) };
    if (about?.subject && (/\sonly$/i.test(about.subject) || /^(one|a|an|the|each|every)\s\w+\s\w{3,}s (every|each|all|the|a|an|its|their|our|your|this|that)\b/i.test(about.subject))) about = null;
    if (about?.subject) {
      const order = about.subject.match(ORDER);
      if (order) {
        const f0 = fresh[0].path, isTest = /(^|\/)(tests?|spec)\/|[._-](test|spec)\.|(^|\/)test[-_]/i.test(f0);
        const noun = isTest ? 'a test' : /(^|\/)[^/]*config[^/]*$|rc(\.\w+)?$/i.test(f0) ? 'a config' : /(^|\/)(scripts?|tools?|bin)\//.test(f0) || /\.(sh|py|rb|pl)$/.test(f0) ? 'a script' : 'a helper';
        const rest = order[3].replace(/^the\s/, 'the ');
        about = { subject: isTest && /^(Test|Check|Verify)$/.test(order[1]) ? `${noun} for ${rest}` : `${noun} to ${order[1].toLowerCase()}${order[2] || ''} ${rest}` };
      }
    }
    gm = `Added ${(about?.subject || thing).replace(/^(Tiny|Small|Little|Simple|Quiet|Short|Basic|New|One|Shared|Local|Plain|Light|Soft|Full|Single|Quick|Live|Main|Global|Custom)\s/, (w) => w.toLowerCase())}`;
    if (about?.subject) fromHeader = true;
    const extra = said.find((x) => x.w >= 6 && !gm.includes(x.text) && !sameFact(gm, x));
    if (extra && gm.length + extra.text.length < 60) gm = joinFact(gm, extra);
  } else if (cssLine) {
    // A small style change says exactly what moved: "Reduced font size for description".
    type = 'style'; emoji = '💄';
    gm = cssLine;
  } else if (said.length && said[0].w >= 6) {
    // A clear single change: a font swap, a weight change.
    const f0 = said[0];
    type = f0.kind === 'style' ? 'style' : 'feat';
    gm = `${f0.verb} ${f0.text}${where && f0.kind === 'style' && !/ with /.test(f0.text) ? ` for ${where}` : ''}`;
    const next = said.find((x) => x !== f0 && x.w >= 4 && !sameFact(gm, x));
    if (next && gm.length + next.text.length < 60) gm = joinFact(gm, next);
  } else if (onlyStyles || (kinds.every((k) => ['style', 'markup', 'icon', 'graphic'].includes(k)) && !facts.some((x) => x.kind === 'code'))) {
    type = 'style';
    const topics = [...new Set(facts.flatMap((x) => x.topics || []))].slice(0, 2);
    const adds = said.find((x) => x.verb === 'Added');
    const metaLine = metaSubject(fs_);
    if (tweaks) gm = `Polished ${list([...new Set(fs_.map((f) => nameOf(f.path).toLowerCase()))].slice(0, 3))}${fs_.length > 3 ? ' and more' : ''}`;
    else if (adds && !topics.length) gm = `${adds.verb} ${adds.text}`;
    else if (metaLine) gm = metaLine;
    else if (!topics.length && !kinds.includes('style') && where) gm = `Updated ${where} markup`; // no stylesheet touched: not "Refined styles"
    else {
      // A stylesheet hunk that opens under body or :root says nothing about where the change is.
      const place = where || list([...new Set(fs_.flatMap(usefulContexts))].filter((c) => !/^(body|html|:root|\*)$/i.test(c)).slice(0, 2));
      gm = `Refined ${topics.length ? list(topics) : 'styles'}${place ? ` ${topics.length ? 'in' : 'for'} ${place}` : ''}`;
    }
  } else if (tweaks) {
    type = 'chore';
    const best = said.find((x) => x.w >= 4);
    const names = [...new Set(fs_.map((f) => nameOf(f.path).toLowerCase()))].slice(0, 3);
    gm = best && fs_.length <= 2 ? `${best.verb} ${best.text}` : `Tidied ${list(names)}${fs_.length > 3 ? ' and more' : ''}`;
  } else {
    // Changes to existing code: say what was added or taken out.
    const add = fs_.reduce((s, f) => s + f.add, 0), del = fs_.reduce((s, f) => s + f.del, 0);
    const best = said.find((x) => x.kind === 'code' || x.kind === 'markup' || x.kind === 'doc' || x.kind === 'config') || said[0];
    // A comment you wrote with the change usually says it best: "Updated app server: restart only when …"
    const note = facts.find((x) => x.note && `Updated ${label}: ${x.note}`.length <= 72 && x.note.split(/\s+/).length >= 4 && !(x.note.split(/\s+/).length <= 6 && /,/.test(x.note)) && !/^(a|an|the|this|that|it|what|how|why|when|where|which|who)\s/i.test(x.note));
    if (note && (!best || best.w < 6) && fs_.length <= 2) { type = 'feat'; gm = `Updated ${where || label.toLowerCase()}: ${/^[A-Z](?![A-Z])/.test(note.note) ? note.note[0].toLowerCase() + note.note.slice(1) : note.note}`; }
    else if (best && best.verb === 'Added') { type = 'feat'; gm = `Added ${best.text}${where && best.kind === 'code' && !best.text.includes(where) ? ` to ${where}` : ''}`; }
    else if (best && best.verb === 'Removed') { type = 'refactor'; emoji = '🔥'; gm = `Removed ${best.text}${where ? ` from ${where}` : ''}`; }
    else if (best) { type = best.kind === 'doc' ? 'docs' : best.kind === 'config' ? 'chore' : 'feat'; gm = `${best.verb} ${best.text}`; }
    // Only taking out, and what went had a name: the constant, function or class that is gone.
    else if (!add && del && goneNames(fs_).length) { type = 'refactor'; emoji = '🔥'; gm = `Removed ${list(goneNames(fs_).slice(0, 2))}${where ? ` from ${where}` : label ? ` from ${label.toLowerCase()}` : ''}`; }
    else if (del > add * 2 && del > 20) { type = 'refactor'; gm = `Simplified ${label.toLowerCase()}`; }
    else if (facts.some((x) => x.fixy) && add < 40) {
      // New try/catch: say where errors are now caught, in the function git names for the chunk.
      const fn = fs_.length === 1 ? contextsOf(fs_[0])[0] : '';
      const at = fn && featureName(fn) ? featureName(fn) : label.toLowerCase();
      type = 'fix'; gm = `Handled errors in ${at}`;
    }
    else {
      type = kinds.every((k) => k === 'doc' || k === 'text') ? 'docs' : 'feat';
      const ctx = [...new Set(fs_.flatMap(usefulContexts))].filter((c) => c !== label.toLowerCase()).slice(0, 2);
      gm = ctx.length ? `Updated ${list(ctx)}${where && fs_.length === 1 ? ` in ${where}` : ''}` : `Updated ${label.toLowerCase()}`;
      // "Updated app" says nothing. With no better name, the function git prints for the chunk still
      // says where the edit is, short words and all: "Updated render now in app".
      if (!ctx.length && fs_.length === 1 && /^(app|file|files|code|index|main)$/i.test(label)) {
        const fn = (fs_[0].diff || '').match(/^@@[^@]*@@.*?\b(?:function\*?\s+|const\s+|let\s+|class\s+|def\s+|fn\s+|func\s+)([A-Za-z_$][\w$]{3,})/m)?.[1];
        const raw = fn ? fn.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_$]+/g, ' ').trim().toLowerCase() : '';
        if (raw && raw !== label.toLowerCase() && /\s/.test(raw)) gm = `Updated ${raw} in ${label.toLowerCase()}`;
      }
    }
    const next = said.find((x) => x !== best && x.w >= 4 && !gm.includes(x.text) && !sameFact(gm, x));
    if (next && gm.length + next.text.length < 58) gm = joinFact(gm, next);
  }
  // A button that came or went, named by its label: Added the “Copy notes” button.
  if (fs_.length <= 3 && /^(Updated|Refined|Tidied) [\w .-]+$/.test(gm)) {
    const lines = fs_.flatMap((f) => (f.diff || '').split('\n')), plus = lines.filter((l) => l[0] === '+'), minus = lines.filter((l) => l[0] === '-');
    const ids = (ls) => new Set(ls.flatMap((l) => [...l.matchAll(/<button\b[^>]*\bid="([\w-]+)"/g)].map((m) => m[1])));
    const was = ids(minus), now = ids(plus);
    const labelOf = (id, ls) => {
      const clean = (t) => t.replace(/\$\{[^}]*\}/g, '').replace(/<[^>]*>/g, '').replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
      for (const l of ls) {
        const m = l.match(new RegExp(`id="${id}"[^>]*>([^<{$]{3,30})</button>`)) || l.match(new RegExp(`['"]#${id}['"]\\)\\.(?:innerHTML|textContent)\\s*=\\s*[\`'"](.{3,80}?)[\`'"]\\s*;`));
        if (m && /^[A-Z][\w ’'.-]{2,28}$/.test(clean(m[1]))) return clean(m[1]);
      }
      for (const l of ls) { const m = l.match(new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*\\b(?:title|aria-label)="([^"]{3,60})"`)) || l.match(new RegExp(`<button\\b[^>]*\\b(?:title|aria-label)="([^"]{3,60})"[^>]*\\bid="${id}"`)); if (m && /^[A-Z][\w ’'.-]{2,28}$/.test(clean(m[1]))) return clean(m[1]); }
      return '';
    };
    const came = [...now].filter((x) => !was.has(x)).map((x) => labelOf(x, plus)).filter(Boolean);
    const went = [...was].filter((x) => !now.has(x)).map((x) => labelOf(x, minus)).filter(Boolean);
    if (came.length && !went.length) { type = 'feat'; emoji = '✨'; gm = `Added the ${list(came.map((x) => `“${x}”`))} button${came.length > 1 ? 's' : ''}`; }
    else if (went.length && !came.length) { type = 'refactor'; emoji = EMOJI.remove || '🔥'; gm = `Removed the ${list(went.map((x) => `“${x}”`))} button${went.length > 1 ? 's' : ''}`; }
  }
  // A vague subject takes the why from a comment written with it: "Fixed, not sticky: the sidebar never
  // travels with the page" -> Refined layout so the sidebar never travels with the page.
  if (fs_.length <= 2 && /^(Updated|Refined|Tidied) [\w .-]+$/.test(gm)) {
    for (const f of fs_) for (const l of (f.diff || '').split('\n')) {
      if (l[0] !== '+' || / so /.test(gm)) continue;
      const c = l.slice(1).trim().match(/^(?:\/\/+|\/\*+|\*|#)\s*(.*?)\s*(?:\*\/)?$/)?.[1];
      if (!c) continue;
      const after = c.replace(/^[^:]{3,40}:\s+/, '');
      const m = after.match(/^((?:the|a|an)\s+[a-z][\w-]*(?:\s[a-z][\w-]*){0,2}\s+(?:never|always|no longer|now|only|stays|keeps|sits|follows)\b[^,;—(]*)/i);
      if (m && m[1].split(' ').length <= 10 && `${gm} so ${m[1]}`.length <= 72) { gm = `${gm} so ${m[1][0].toLowerCase()}${m[1].slice(1).replace(/[.\s]+$/, '')}`; break; }
    }
  }
  // Two kinds of file say plainly what they gained: an icon set and package.json.
  if (fs_.length === 1 && /^(Updated|Refined|Tidied) [\w .-]+$/.test(gm)) {
    const d = fs_[0].diff || '', plus = d.split('\n').filter((l) => l[0] === '+' && !l.startsWith('+++')), minus = d.split('\n').filter((l) => l[0] === '-' && !l.startsWith('---'));
    const icons = [...new Set(plus.map((l) => l.match(/^\+\s*["']?([A-Z][A-Za-z]+)\d*["']?\s*:\s*["'`]\s*</)?.[1]).filter(Boolean))];
    const keyOf = (l) => l.match(/^[+-]\s*"([@\w][\w:./@-]*)"\s*:\s*"([^"]*)"/);
    const gone = new Set(minus.map((l) => keyOf(l)?.[1]).filter(Boolean));
    const keys = plus.map(keyOf).filter((m) => m && !gone.has(m[1]));
    if (icons.length >= 2 && plus.length - icons.length <= 2) {
      const words = icons.map((x) => x.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
      type = 'feat'; emoji = '✨'; gm = icons.length <= 3 ? `Added ${list(words)} icons` : `Added ${icons.length} icons`;
    } else if (/(^|\/)package\.json$/.test(fs_[0].path) && keys.length && keys.length <= 3) {
      const scripts = keys.filter((m) => !/^[\^~>=<*]?\d|^(latest|next|workspace:|file:|git\+|https?:)/.test(m[2]));
      const deps = keys.filter((m) => !scripts.includes(m));
      if (scripts.length && !deps.length) { type = 'chore'; emoji = '🔧'; gm = `Added ${list(scripts.map((m) => `“${m[1]}”`))} script${scripts.length > 1 ? 's' : ''}`; }
      else if (deps.length && !scripts.length) { type = 'build'; emoji = '➕'; gm = `Added ${list(deps.map((m) => m[1]))}`; }
    }
  }
  const fallbackEmoji = EMOJI[type];
  emoji = emojiForType?.[type] && (!emoji || emoji === fallbackEmoji) ? emojiForType[type] : emoji || fallbackEmoji;
  const emojiSuggestions = recommendEmojis({ type, emoji, files: fs_, facts, subject: gm, emojiForType });
  emoji = emojiSuggestions[0] || emoji;
  // Apply the repository's preferred verb after context selects the emoji.
  const v = verbs && verbs[emoji];
  if (v && !/^(Updated|Added)$/.test(v) && /^(Updated|Refined|Polished)\b/.test(gm) && v !== gm.split(' ')[0]) gm = gm.replace(/^\w+/, v);
  gm = gm.replace(/\s+/g, ' ').trim();
  if (gm.length > 72) gm = gm.slice(0, 71).replace(/\s+\S*$/, '') + '…';
  conv = toImperative(gm).replace(/^\w/, (c) => c.toLowerCase());
  return { type, scope: tweaks ? '' : scope, emoji, emojiSuggestions, conventional: conv, gitmoji: gm, body: bodyFor(fs_, facts, gm), source: 'guess', ...(fromHeader ? { fromHeader } : {}) };
}

// Rank a short, context-aware set. The chosen emoji leads; concrete change evidence
// comes next, then repository style and the familiar category defaults.
function recommendEmojis({ type, emoji, files, facts, subject, emojiForType }) {
  const text = [subject, ...facts.filter((f) => f.w >= 4).flatMap((f) => [f.text, ...(f.topics || [])])]
    .filter(Boolean).join(' ').toLowerCase();
  const ranked = new Map();
  const add = (value, score) => ranked.set(value, Math.max(ranked.get(value) || 0, score));
  const learned = emojiForType?.[type];
  if (learned) add(learned, 95);
  if (emoji) add(emoji, 100);
  const defaults = { feat: ['✨', '🚸', '🎉'], fix: ['🐛', '🩹', '🚑️'], style: ['💄', '💫', '📱'], perf: ['⚡️'], refactor: ['♻️', '🚚', '🔥'], docs: ['📝', '💬', '💡'], chore: ['🔧', '🍱', '🙈'], build: ['📦️', '⬆️', '➕', '➖'], test: ['✅', '🧪'], ci: ['👷', '💚'] };
  for (const [i, value] of (defaults[type] || ['✨']).entries()) add(value, 40 - i);
  const cues = [
    [/accessib|keyboard|screen reader|usability|navigation/i, '🚸', ['feat']],
    [/validat|invalid input|input check/i, '🦺', ['feat', 'fix']],
    [/analytic|telemetry|tracking|metrics/i, '📈', ['feat']],
    [/easter egg|hidden feature|surprise/i, '🥚', ['feat']],
    [/concurren|parallel|thread(?:ing)?/i, '🧵', ['feat', 'perf', 'refactor']],
    [/security|vulnerab|permission|credential|secret/i, '🔒️', ['fix']],
    [/crash|urgent|production hotfix/i, '🚑️', ['fix']],
    [/typo|spelling/i, '✏️', ['docs', 'fix']],
    [/animation|transition|motion/i, '💫', ['style', 'feat']],
    [/responsive|mobile|viewport/i, '📱', ['style', 'feat']],
    [/format|prettier|indentation/i, '🎨', ['style', 'refactor']],
    [/performance|faster|speed|optim(?:i|iz)/i, '⚡️', ['perf']],
    [/dead code|unused|remove code/i, '⚰️', ['refactor']],
    [/rename|renamed|move file|moved file/i, '🚚', ['refactor']],
    [/architecture|module boundary|server split/i, '🏗️', ['refactor', 'chore']],
    [/dependency|package|lockfile/i, '📦️', ['build']],
    [/database|schema|migration/i, '🗃️', ['build', 'chore', 'feat']],
    [/sound|audio|chime/i, '🔊', ['feat']],
    [/workflow|pipeline|continuous integration/i, '👷', ['ci']],
    [/deploy|release|publish/i, '🚀', ['chore']],
    [/font|icon|image|asset|brand/i, '🍱', ['chore', 'style']],
    [/comment|explanation/i, '💡', ['docs']],
    [/copy|wording|text/i, '💬', ['docs', 'feat']],
  ];
  for (const [re, value, types] of cues) if (types.includes(type) && re.test(text)) add(value, 120);
  return [...ranked].sort((a, b) => b[1] - a[1]).map(([value]) => value).slice(0, 6);
}

// "Added sky view" + Added "Akt font" -> "Added sky view and Akt font"
const sameFact = (gm, x) => { const a = x.text.toLowerCase().split(/\s+/).slice(0, 3).join(' '); return gm.toLowerCase().includes(a); };
const joinFact = (gm, x) => gm.split(' ')[0] === x.verb ? `${gm} and ${x.text}` : `${gm} and ${x.verb.toLowerCase()} ${x.text}`;
const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Body: what changed, in words, one line each. Files only where nothing better can be said.
function bodyFor(fs_, facts, subject) {
  facts = [...facts];
  const contextFor = usefulContexts;
  const hasDetail = facts.some((x) => x.kind === 'code' && x.verb && x.w >= 4 || x.topics?.length && x.w >= 3)
    || fs_.some((f) => contextFor(f).length || visibleCopy(f));
  if (fs_.length < 2 && facts.filter((x) => x.verb).length < 2 && !hasDetail) return '';
  const out = [];
  const covered = new Set();
  const seen = new Set([subject.toLowerCase()]);
  const push = (line, file) => {
    const k = line.toLowerCase(), core = k.replace(/^- /, '').replace(/ \([^)]*\)$/, '');
    if (seen.has(k) || [...seen].some((x) => x.includes(core))) return;
    seen.add(k); out.push(line); if (file) covered.add(file);
  };
  for (const x of facts) {
    if (x.note) {
      // Source comments explain implementation choices; commit bodies should describe effects.
      continue;
    } else if (x.kind === 'code' && x.verb && x.w >= 4) {
      const f = fs_.find((item) => item.path === x.file), context = f && contextFor(f);
      push(`- ${x.verb} ${x.text}${context?.length ? ` in ${list(context)}` : ''}`, x.file);
    } else if (x.verb && x.w >= 4) push(`- ${x.verb} ${x.text}`, x.file);
    else if (x.topics?.length && x.w >= 3) {
      const f = fs_.find((item) => item.path === x.file), context = f && contextFor(f);
      push(`- Refined ${list(x.topics.slice(0, 3))}${context?.length ? ` in ${list(context)}` : ''}`, x.file);
    }
  }
  for (const f of fs_) if (!covered.has(f.path)) {
    const copy = visibleCopy(f);
    if (copy) push(`- ${copy}`, f.path);
  }
  const hasCode = fs_.some((f) => kindOf(f.path) === 'script' || kindOf(f.path) === 'markup');
  if (hasCode) for (let i = out.length - 1; i >= 0; i--) {
    const source = facts.find((x) => x.kind === 'doc' && out[i].toLowerCase().includes(String(x.text || '').toLowerCase()));
    if (source) out.splice(i, 1);
  }
  const assets = fs_.filter((f) => isAsset(kindOf(f.path)));
  if (assets.length > 1 && assets.length < fs_.length) { const a = assetSubject(assets); if (a) push(`- ${a.verb} ${a.what}`); }
  for (const f of fs_) {
    if (covered.has(f.path) || isAsset(kindOf(f.path)) && assets.length > 1) continue;
    if (f.status === 'A' && WEAK_STEMS.has(stemOf(f.path).toLowerCase())) continue;
    if (f.status === 'M' && !(collectionOf(f.path) && /\.(md|markdown|html)$/i.test(f.path))) continue; // "Updated index.html" adds nothing
    const context = contextFor(f);
    if (context.length) {
      const verb = f.status === 'A' ? 'Added' : f.status === 'D' ? 'Removed' : 'Updated';
      push(`- ${verb} ${list(context)} in ${nameOf(f.path).toLowerCase()}`, f.path);
      continue;
    }
    const what = collectionOf(f.path) && /\.(md|markdown|html)$/i.test(f.path) ? titleOf(f) : f.status === 'A' ? thingFor(f, fs_) : nameOf(f.path).toLowerCase();
    push(`- ${f.status === 'A' ? 'Added' : f.status === 'D' ? 'Removed' : 'Updated'} ${what}`, f.path);
  }
  return out.slice(0, 4).join('\n');
}

export { titleOf, labelFor, messageFor, weakSubject, storyOf, visibleCopy, thinAddedWhy, newFileTitle, readIntent, routeSubject, recordsSubject, recordFieldSubject, configSubject, jsonKeysSubject, metaSubject, jsonRecordsSubject, pastPhrase, TO_IMP, plainerSubject };
