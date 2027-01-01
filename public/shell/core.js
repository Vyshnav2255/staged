// What every part of the app shell shares: the constants, date helpers, the state (which repo, tab, range and
// search), reading and writing the address, the commits it selects, and two small DOM writers.
import { dShort } from '../ui.js';

// ---------- constants ----------
export const TYPES = ['feature', 'ui', 'fix', 'perf', 'refactor', 'other'];
export const TYPE_LABEL = { feature: 'Feature', ui: 'Design', fix: 'Fix', perf: 'Perf', refactor: 'Chore', other: 'Other' };
export const NOTES_LABEL = { feature: 'New', ui: 'Design', fix: 'Fixes', perf: 'Performance', refactor: 'Maintenance', other: 'Other' };
export const RANGES = { '4w': 4, '12w': 12, '1y': 52, all: Infinity };
export const DAY = 86400000;
export const WEEK = 7 * DAY;

export const $ = (s) => document.querySelector(s);
export const fmt = new Intl.NumberFormat('en');
export const dMonth = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
export const dTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

export function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
export function monthStart(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); }
export function weekLabel(ws) {
  const we = ws + 6 * DAY;
  const a = new Date(ws), b = new Date(we);
  const thisWeek = weekStart(Date.now());
  const prefix = ws === thisWeek ? 'This week' : ws === thisWeek - WEEK ? 'Last week' : '';
  const range = a.getMonth() === b.getMonth()
    ? `${a.getDate()} – ${dShort.format(b)}`
    : `${dShort.format(a)} – ${dShort.format(b)}`;
  const year = b.getFullYear() !== new Date().getFullYear() ? ' ' + b.getFullYear() : '';
  return prefix ? `${prefix} · ${range}` : range + year;
}

// ---------- state ----------
export const VIEWS = ['week', 'release', 'tree', 'commit', 'readme', 'settings', 'about'];
export const PANE_VIEWS = ['tree', 'commit', 'readme', 'settings', 'about'];
export const GLOBAL_VIEWS = ['readme', 'settings', 'about'];
export const isHome = () => state.repo === 'all' && state.view === 'week';
export const state = { repoState: null, data: null, repo: 'all', view: 'week', range: '12w', q: '', off: new Set(), open: new Set(), expanded: new Set() };

export function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('repo')) state.repo = h.get('repo');
  if (VIEWS.includes(h.get('view'))) state.view = h.get('view');
  if (RANGES[h.get('range')]) state.range = h.get('range');
}
export function writeHash() {
  const h = new URLSearchParams({ repo: state.repo, view: state.view, range: state.range });
  history.replaceState(null, '', '#' + h);
}

export function currentRepos() {
  return state.repo === 'all' ? state.data.repos : state.data.repos.filter((r) => r.name === state.repo);
}
export function allCommits() {
  const list = currentRepos().flatMap((r) => r.commits);
  return state.repo === 'all' ? list.sort((a, b) => b.t - a.t) : list;
}
// Releases always show every release, so the time range doesn't apply there.
export function range() { return state.view === 'release' ? 'all' : state.range; }
export function rangeStart() {
  const n = RANGES[range()];
  return n === Infinity ? -Infinity : weekStart(Date.now()) - (n - 1) * WEEK;
}
export function matches(c) {
  if (state.off.has(c.type)) return false;
  if (!state.q) return true;
  const q = state.q.toLowerCase();
  return c.subject.toLowerCase().includes(q) || c.areas.some((a) => a.toLowerCase().includes(q)) || c.sha.startsWith(q) || c.repo.toLowerCase().includes(q);
}
export function visible() {
  const start = rangeStart();
  return allCommits().filter((c) => c.t >= start && matches(c));
}

// Write HTML only when it differs from what's already there, so refreshes don't rebuild the header.
export function setHTML(el, html) { if (el && el.__html !== html) { el.innerHTML = html; el.__html = html; } }
// Set an attribute only when it changes, so observers (the tab thumbs) hear about real changes only.
export function setAttr(el, name, value) { if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value); }
