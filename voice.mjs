// The author's voice, learned from what they already wrote: the commit subjects of this repo (learnVoice)
// and the subjects they typed over a suggestion (learnFixes). applyVoice then changes only the form of a
// suggested subject: the verb word, the name of a place, the length. It never adds a claim: every word it
// puts in is either the author's own word for the same kind of verb, their own name for the files the
// commit touches, or a word they wrote in place of the engine's twice before. No model, no network.

const LEAD = /^\s*(?:\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*|:\w+:)\s*/u;
const CONV = /^[a-z]+(?:\([^)]*\))?!?:\s*/;
const bare = (s) => String(s || '').replace(LEAD, '').replace(CONV, '').trim();
const lc = (s) => s.toLowerCase();
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// Kinds of verb, by the word a subject opens with. "change" is every other past-tense opener.
const KINDS = {
  add: /^(add|added|create|created|introduce|introduced|implement|implemented|built|build|wired|wire)$/,
  remove: /^(remove|removed|delete|deleted|drop|dropped|cut|retire|retired|strip|stripped)$/,
  fix: /^(fix|fixed|correct|corrected|repair|repaired|stop|stopped|prevent|prevented|patch|patched)$/,
  move: /^(move|moved|rename|renamed|split|extract|extracted|relocate|relocated)$/,
  style: /^(style|styled|restyle|restyled|polish|polished|refine|refined|redrew|redraw|eased|ease)$/,
  docs: /^(document|documented)$/,
  test: /^(test|tested)$/,
};
// Verbs that take a plain noun after them, so one can stand where another stood ("Updated the cart" ->
// "Reworked the cart"). "Made", "Kept", "Let", "Turned" need a clause after them and are never swapped in.
const TAKES_NOUN = /^(updated|reworked|refined|improved|polished|tweaked|changed|tidied|simplified|rewrote|adjusted|restyled|revised|refreshed|cleaned|added|introduced|created|removed|dropped|deleted|fixed|moved|renamed)$/;
// The engine's plain word for each kind. Only these give way to the author's usual word: a verb that says
// more ("Rewrote", "Simplified", "Changed X to Y") was chosen for what the diff shows and stays.
const PLAIN = { add: 'added', remove: 'removed', fix: 'fixed', move: 'moved', change: 'updated', style: 'refined' };
export const kindOf = (word) => { const w = lc(word || ''); for (const [k, re] of Object.entries(KINDS)) if (re.test(w)) return k; return 'change'; };
const SKIP = /^(merge\b|revert\b|fixup!|squash!|initial commit|wip\b)|^(?:v?\d+\.\d+(?:\.\d+)?\b)|\b(?:released?|bumped?(?: the)? version|version bump)\b/i;
const STOP = new Set('a an the and or of to in on for with from by at as is it its into so that this these those up no not across over under own new more per via when where which their them out off than then too also once each every all only one two three while after before without'.split(' '));
const median = (xs, q = 0.5) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const baseWords = (p) => { const b = p.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/\.(test|spec|min|config)$/i, ''); return lc(b.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ')).trim(); };
export const placeWords = baseWords;

// commits: [{ subject, files, sha? }], newest first. skip: subjects or shas the engine wrote and the author
// took as they were (so it does not learn its own words back).
export function learnVoice(commits, { skip = new Set(), limit = 400 } = {}) {
  const rows = [];
  for (const c of (commits || []).slice(0, limit)) {
    const subject = String(c?.subject || '').trim();
    if (!subject || SKIP.test(bare(subject)) || skip.has(subject) || (c.sha && skip.has(c.sha))) continue;
    rows.push({ subject, plain: bare(subject), files: Array.isArray(c.files) ? c.files : [] });
  }
  const n = rows.length;
  const form = { gitmoji: 0, conventional: 0, plain: 0, capital: 0, period: 0, past: 0, imperative: 0 };
  const lengths = [], verbs = {};
  for (const r of rows) {
    if (LEAD.test(r.subject)) form.gitmoji++; else if (CONV.test(r.subject)) form.conventional++; else form.plain++;
    if (/^\p{Lu}/u.test(r.plain)) form.capital++;
    if (/\.$/.test(r.plain)) form.period++;
    lengths.push(r.plain.length);
    const first = (r.plain.match(/^[A-Za-z]+/) || [''])[0];
    if (!first) continue;
    if (/(ed|ote|ept|ade|ut|ew|ought|old|ent|ook|an|ave|id)$/i.test(first) && !/^(add|need|embed|speed|feed)$/i.test(first)) form.past++; else form.imperative++;
    const k = kindOf(first);
    (verbs[k] ||= {})[cap(lc(first))] = (verbs[k][cap(lc(first))] || 0) + 1;
  }
  // The author's own name for a file: a word or pair of words that turns up in the subjects of commits
  // touching that file, and hardly anywhere else. today.js is "Home"; commit-view.js is "the cart".
  const gramsOf = (plain) => {
    const ws = plain.split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean).slice(1);
    const out = new Set();
    for (let i = 0; i < ws.length; i++) {
      const a = ws[i], b = ws[i + 1];
      if (a.length >= 3 && !STOP.has(lc(a)) && !/^\d/.test(a)) out.add(a);
      if (b && !STOP.has(lc(a)) && !STOP.has(lc(b)) && a.length >= 2 && b.length >= 2 && !/^\d/.test(a) && !/^\d/.test(b)) out.add(a + ' ' + b);
    }
    return out;
  };
  const all = new Map(), byFile = new Map(), fileN = new Map(), display = new Map();
  for (const r of rows) {
    const g = gramsOf(r.plain);
    for (const w of g) { const k = lc(w); all.set(k, (all.get(k) || 0) + 1); const d = display.get(k) || {}; d[w] = (d[w] || 0) + 1; display.set(k, d); }
    if (!r.files.length || r.files.length > 3) continue; // a commit about many files says little about any one
    for (const f of r.files) {
      fileN.set(f, (fileN.get(f) || 0) + 1);
      const m = byFile.get(f) || new Map();
      for (const w of g) m.set(lc(w), (m.get(lc(w)) || 0) + 1);
      byFile.set(f, m);
    }
  }
  const places = {};
  for (const [f, m] of byFile) {
    const total = fileN.get(f);
    if (total < 4) continue;
    const own = baseWords(f);
    let best = null;
    for (const [w, k] of m) {
      if (k < 3 || k / total < 0.3) continue;
      const elsewhere = (all.get(w) || 0) - k;
      if (elsewhere > k * 0.5) continue; // a word used all over the repo names nothing
      if (KINDS.add.test(w) || TAKES_NOUN.test(w)) continue;
      const score = k / total - elsewhere / Math.max(1, n) + (w.includes(' ') ? 0.05 : 0);
      if (!best || score > best.score) best = { w, k, score };
    }
    if (!best || best.w === own || own.split(' ').includes(best.w)) continue;
    const shown = Object.entries(display.get(best.w)).sort((a, b) => b[1] - a[1])[0][0];
    // The word the author puts before it: "on Home", "in the cart".
    const lead = {};
    for (const r of rows) { const mm = r.plain.match(new RegExp('\\b(in|on|to|for|from) (the )?' + shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')); if (mm) { const key = lc(mm[1]) + (mm[2] ? ' the' : ''); lead[key] = (lead[key] || 0) + 1; } }
    const top = Object.entries(lead).sort((a, b) => b[1] - a[1])[0];
    // A place has a name: written with a capital in the middle of a sentence ("on Home"), or said after
    // "in", "on" or "to" three times or more. A word that is only what those commits were about ("gradient") is not one.
    // ("to" does not count for a small-letter word: "to reflect merge" is no place.)
    const named = /^\p{Lu}/u.test(shown) || (top && /^(in|on)\b/.test(top[0]) && top[1] >= 3 && best.k >= 4);
    if (!named) continue;
    places[f] = { noun: shown, seen: best.k, of: total, ...(top && top[1] >= 2 ? { lead: top[0] } : {}) };
  }
  const usual = {};
  for (const [k, ws] of Object.entries(verbs)) {
    const tot = Object.values(ws).reduce((a, b) => a + b, 0);
    const top = Object.entries(ws).filter(([w]) => TAKES_NOUN.test(lc(w))).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 3 && top[1] / tot >= 0.6) usual[k] = top[0];
  }
  return {
    count: n,
    style: !n ? 'unknown' : form.gitmoji >= form.conventional && form.gitmoji >= form.plain ? 'gitmoji' : form.conventional > form.plain ? 'conventional' : 'plain',
    capital: n ? form.capital / n >= 0.5 : true,
    period: n ? form.period / n >= 0.5 : false,
    tense: form.imperative > form.past ? 'imperative' : 'past',
    length: { median: median(lengths), p90: median(lengths, 0.9) },
    verbs, usual, places,
  };
}

// What the author did to suggestions: events from corrections.jsonl (rename, and commit with renamed: true).
// A habit is a swap seen `need` times. Word swaps are kept per repo; form habits (a tail always cut, a
// prefix always dropped) may come from every repo.
const tokens = (s) => bare(s).split(/\s+/).filter(Boolean);
export function learnFixes(events, repo, { need = 2 } = {}) {
  const verb = new Map(), noun = new Map(), accepted = new Set();
  let pairs = 0, cutTail = 0, cutSeen = 0, dropLead = 0, leadSeen = 0;
  for (const e of events || []) {
    if (!e || typeof e !== 'object') continue;
    if (e.kind === 'commit' && e.touched === false && e.renamed === false && e.repo === repo) { if (e.subject) accepted.add(e.subject); if (e.sha) accepted.add(e.sha); }
    const from = e.engineSubject, to = e.subject;
    if (!(e.kind === 'rename' || (e.kind === 'commit' && e.renamed)) || !from || !to || bare(from) === bare(to)) continue;
    const mine = e.repo === repo;
    const a = tokens(from), b = tokens(to);
    if (!a.length || !b.length) continue;
    // form, from every repo
    leadSeen++; if (LEAD.test(from) && !LEAD.test(to)) dropLead++;
    const colon = bare(from).indexOf(': ');
    if (colon > 0) { cutSeen++; if (!bare(to).includes(bare(from).slice(colon + 2).split(' ').slice(0, 3).join(' '))) cutTail++; }
    if (!mine) continue;
    pairs++;
    // the verb: first word changed, and the rest mostly kept
    const restA = new Set(a.slice(1).map(lc)), kept = b.slice(1).filter((w) => restA.has(lc(w))).length;
    if (lc(a[0]) !== lc(b[0]) && /^[A-Za-z]+$/.test(b[0]) && kept >= Math.min(2, a.length - 1) && TAKES_NOUN.test(lc(b[0]))) { const k = cap(lc(a[0])) + '\0' + cap(lc(b[0])); verb.set(k, (verb.get(k) || 0) + 1); }
    // one run of words swapped for another, the same words on both sides of it
    let p = 0; while (p < a.length && p < b.length && lc(a[p]) === lc(b[p])) p++;
    let q = 0; while (q < a.length - p && q < b.length - p && lc(a[a.length - 1 - q]) === lc(b[b.length - 1 - q])) q++;
    const was = a.slice(p, a.length - q), now = b.slice(p, b.length - q);
    if (p >= 1 && was.length >= 1 && was.length <= 3 && now.length >= 1 && now.length <= 3 && p + q >= 1) { const k = lc(was.join(' ')) + '\0' + now.join(' '); noun.set(k, (noun.get(k) || 0) + 1); }
  }
  const pick = (m) => { const best = new Map(); for (const [k, c] of m) { if (c < need) continue; const [from, to] = k.split('\0'); if (!best.has(from) || best.get(from).c < c) best.set(from, { to, c }); } return Object.fromEntries([...best].map(([f, v]) => [f, v.to])); };
  return {
    pairs,
    verbs: pick(verb),   // { Added: 'Reworked' }
    words: pick(noun),   // { 'commit view': 'cart' }
    cutTail: cutSeen >= need && cutTail === cutSeen,
    dropLead: leadSeen >= need && dropLead === leadSeen,
    accepted,
  };
}

// group: { files: [{ path, status, add, del }] } as far as known. Returns the subject, changed or not.
export function applyVoice(subject, group, profile, fixes) {
  let s = String(subject || '');
  if (!s || (!profile && !fixes)) return s;
  const lead = (s.match(LEAD) || [''])[0];
  let body = s.slice(lead.length);
  const files = group?.files || [];
  const first = () => (body.match(/^[A-Za-z]+/) || [''])[0];
  const setFirst = (w) => { body = body.replace(/^[A-Za-z]+/, w); };
  // 1. what the author corrected before
  if (fixes) {
    const v = fixes.verbs?.[cap(lc(first()))];
    if (v) setFirst(v);
    for (const [from, to] of Object.entries(fixes.words || {})) {
      const re = new RegExp('(^|\\s)' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[\\s,:.])', 'i');
      if (re.test(body) && !new RegExp('\\b' + to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(body)) body = body.replace(re, '$1' + to);
    }
    if (fixes.cutTail && body.indexOf(': ') > 0) body = body.slice(0, body.indexOf(': '));
  }
  if (profile && profile.count >= 8) {
    // 2. the author's usual word for this kind of verb
    const w = first(), k = kindOf(w), usual = profile.usual?.[k];
    if (usual && lc(usual) !== lc(w) && PLAIN[k] === lc(w) && !(fixes?.verbs && Object.values(fixes.verbs).includes(cap(lc(w)))) && !(profile.verbs?.[k]?.[cap(lc(w))] >= 3)) setFirst(usual);
    // 3. the author's name for the place: a tail that is only the file's own name read out
    const m = body.match(/^(.*\S) (in|to|on|for|from) (?:the )?([a-z0-9][a-z0-9 ]*)$/);
    if (m) {
      const hit = files.map((f) => f.path).filter((p) => baseWords(p) === m[3] && profile.places?.[p]);
      const nouns = [...new Set(hit.map((p) => profile.places[p].noun))];
      if (nouns.length === 1 && !new RegExp('\\b' + nouns[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(m[1])) {
        const pl = profile.places[hit[0]];
        body = `${m[1]} ${pl.lead ? pl.lead.replace(/ the$/, '') : m[2]} ${pl.lead?.endsWith(' the') ? 'the ' : ''}${pl.noun}`;
      }
    }
    // 4. form: no full stop unless the author ends with one; capital as the author writes
    if (!profile.period) body = body.replace(/\.$/, '');
    else if (!/[.!?…]$/.test(body)) body += '.';
    // (after a "fix:" prefix everyone writes small, and the conventional subject already does; that says nothing here)
    if (!profile.capital && profile.style !== 'conventional' && /^[A-Z][a-z]/.test(body)) body = body[0].toLowerCase() + body.slice(1);
    // 5. length: a tail after a colon goes when it carries the subject far past what the author writes
    const max = Math.max(72, profile.length?.p90 || 72);
    if (body.length > max && body.indexOf(': ') > 12) body = body.slice(0, body.indexOf(': '));
  }
  const keepLead = !(fixes?.dropLead);
  return (keepLead ? lead : '') + body;
}

// What the engine is handed: learn.voice = voiceFor(...). Cached by the newest commit and the number of events.
const cache = new Map();
export function voiceFor(commits, events, repo) {
  const key = repo + '\0' + (commits?.[0]?.sha || commits?.[0]?.subject || '') + '\0' + (commits?.length || 0) + '\0' + (events?.length || 0);
  if (cache.has(key)) return cache.get(key);
  const fixes = learnFixes(events || [], repo);
  const profile = learnVoice(commits || [], { skip: fixes.accepted });
  const v = { profile, fixes };
  if (cache.size > 30) cache.clear();
  cache.set(key, v);
  return v;
}

// The conventional subject wants the bare verb. toImperative (commit.mjs) knows the engine's own verbs; a verb
// that came from the author ("Introduced", "Tweaked") is taken back to its stem here.
export function bareVerb(subject, toImperative) {
  const done = toImperative(subject);
  const w = (done.match(/^[A-Za-z]+/) || [''])[0];
  if (!/ed$/.test(w) || /^(need|embed|speed|feed|seed)$/i.test(w)) return done;
  let stem = /ied$/.test(w) ? w.slice(0, -3) + 'y' : w.slice(0, -2);
  if (/([b-df-hj-np-tv-z])\1$/.test(stem) && !/(ss|ll|ff|zz)$/.test(stem)) stem = stem.slice(0, -1);
  else if (/(c|v|z|u|[aeiou]s|[aeiou]g|[^aeiou]l|[aeiou][aeiou]?[dtkpmnr])$/.test(stem) && !/(er|en|on|it|et|ow|ay|ish|ain|eat|oad|eep|ood|ook|eak|ean|oin|ait|oom|aim|een|eed)$/.test(stem)) stem += 'e';
  return stem + done.slice(w.length);
}
