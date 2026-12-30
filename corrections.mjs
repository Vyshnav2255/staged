// What you changed about a suggestion, kept on this computer: a file moved to another commit, a
// subject you rewrote, and what each commit held when you made it. One JSON line per event in
// ~/.config/staged/corrections.jsonl. Only paths, chunk ids and subjects are kept, never file
// contents. Nothing reads this while you work: it is there so the grouping can later be checked
// against commits a person shaped rather than against its own suggestions.
import fs from 'node:fs';
import path from 'node:path';

export const CORRECTION_KINDS = ['move', 'merge', 'split', 'rename', 'commit'];
export const CORRECTIONS_CAP = 2000;

const text = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').slice(0, max) : undefined);
const units = (v) => (Array.isArray(v) ? v.filter((u) => typeof u === 'string' && u && u.length <= 600).slice(0, 5000) : undefined);
const group = (v) => (v && typeof v === 'object' ? { subject: text(v.subject) ?? null, units: units(v.units) || [] } : undefined);

// Keep only the fields an event may carry, so a page can't write anything else into the file.
export function cleanCorrection(raw) {
  if (!raw || typeof raw !== 'object' || !CORRECTION_KINDS.includes(raw.kind)) return null;
  const repo = text(raw.repo, 200);
  if (!repo) return null;
  const e = { at: new Date().toISOString(), repo, kind: raw.kind };
  if (raw.kind === 'rename') {
    Object.assign(e, { units: units(raw.units) || [], engineSubject: text(raw.engineSubject) ?? null, subject: text(raw.subject) ?? '' });
  } else if (raw.kind === 'commit') {
    Object.assign(e, {
      units: units(raw.units) || [], subject: text(raw.subject) ?? '',
      engineSubject: text(raw.engineSubject) ?? null, originSubject: text(raw.originSubject) ?? null,
      touched: !!raw.touched, renamed: !!raw.renamed, review: !!raw.review,
    });
    if (text(raw.sha, 64)) e.sha = text(raw.sha, 64);
  } else {
    Object.assign(e, { units: units(raw.units) || [], from: group(raw.from) || { subject: null, units: [] }, to: group(raw.to) || { subject: null, units: [] } });
  }
  return e;
}

// Add one event to the file. Returns true when it was written; a file that can't be written is
// simply not written, so recording never stands in the way of a commit.
export function recordCorrection(file, raw, cap = CORRECTIONS_CAP) {
  try {
    const e = cleanCorrection(raw);
    if (!e) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(e) + '\n');
    // Past the cap the oldest lines go. Only looked at once the file is big enough to be over it.
    if (fs.statSync(file).size > cap * 120) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      if (lines.length > cap) fs.writeFileSync(file, lines.slice(-cap).join('\n') + '\n');
    }
    return true;
  } catch { return false; }
}

export function readCorrections(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  } catch { return []; }
}

// GET /api/corrections lists what is kept; POST /api/corrections adds one event.
export function correctionRoutes({ file }) {
  const readBody = (req) => new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
  return async function handle(req, res, url, send) {
    if (url.pathname !== '/api/corrections') return false;
    if (req.method === 'GET') { send(res, 200, JSON.stringify({ file, events: readCorrections(file) })); return true; }
    if (req.method !== 'POST') { send(res, 405, JSON.stringify({ error: 'Method not allowed' })); return true; }
    if (req.headers['x-changes'] !== '1') { send(res, 403, JSON.stringify({ error: 'Forbidden' })); return true; }
    const saved = recordCorrection(file, await readBody(req));
    send(res, 200, JSON.stringify({ saved }));
    return true;
  };
}
