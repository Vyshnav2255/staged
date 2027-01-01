// What every part of the Commit page reads: the open repo's changes and suggested commits (cs), the
// message style, where the page is drawn (host, ctx), and the small helpers they all share.
import { EASE as M_EASE } from '../motion.js';

export const LEAD = /^\s*(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\uFE0F|\u200D)+\s*/u;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const compact = (n) => (n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
const GITMOJI = [
  ['✨', 'feat', 'New feature'], ['🎉', 'feat', 'Big milestone'], ['💄', 'style', 'UI and styles'], ['💫', 'style', 'Animations'],
  ['🎨', 'style', 'Structure and format'], ['🍱', 'chore', 'Assets'], ['🐛', 'fix', 'Bug fix'], ['🚑️', 'fix', 'Hotfix'],
  ['✏️', 'docs', 'Typos'], ['📝', 'docs', 'Docs and content'], ['⚡️', 'perf', 'Performance'], ['♻️', 'refactor', 'Refactor'],
  ['🔥', 'refactor', 'Remove code or files'], ['🚚', 'refactor', 'Move or rename'], ['🔧', 'chore', 'Config'], ['📦️', 'build', 'Packages'],
  ['⬆️', 'build', 'Upgrade dependencies'], ['🚸', 'feat', 'Usability'], ['♿️', 'feat', 'Accessibility'], ['📱', 'style', 'Responsive'],
  ['🔍️', 'feat', 'SEO'], ['🌐', 'feat', 'Translations'], ['💬', 'docs', 'Text and copy'], ['🙈', 'chore', '.gitignore'],
  ['👷', 'ci', 'CI'], ['✅', 'test', 'Tests'], ['🔒️', 'fix', 'Security'], ['⏪️', 'revert', 'Revert'],
  ['🔀', 'chore', 'Merge'], ['🧑‍💻', 'chore', 'Developer experience'], ['🥚', 'feat', 'Easter egg'], ['🚀', 'chore', 'Deploy'],
];
const TYPE_EMOJI = { feat: '✨', fix: '🐛', style: '💄', perf: '⚡️', refactor: '♻️', docs: '📝', chore: '🔧', build: '📦', ci: '👷', test: '✅' };

export let store = {};
try { store = JSON.parse(localStorage.getItem('changes.commit') || '{}'); } catch {}
export const save = () => { try { localStorage.setItem('changes.commit', JSON.stringify(store)); } catch {} };
export function setStore(v) { store = v; }
// Message style is per project: your pick for this repo, else the style its history already uses
// (conventional or plain), else your default from Settings.
export function learnedStyle(repo) { return cs.repo === repo ? cs.data?.grouping?.style?.format : undefined; }
export function formatFor(repo, learned) {
  const own = store.formats?.[repo];
  if (own) return own;
  if (learned === 'conventional' || learned === 'plain') return learned;
  return store.format || 'gitmoji';
}

export const cs = {
  repo: null, data: null, groups: [], files: new Map(), off: new Set(), open: new Set(), bodyOpen: new Set(),
  busy: null, error: '', banner: null, format: store.format || 'gitmoji', loading: false, hunksOff: new Map(), hunkOpen: new Set(),
  grouping: false,
  // The side panel: reviewing a batch before it's made, making it, then everything waiting to be pushed.
  panel: { mode: null, order: [], state: new Map(), pushed: null, fresh: null },
};
export let host = null, ctx = null;
export function setMount(el, context) { host = el; ctx = context; }

export function subjectFor(g, format = cs.format) {
  if (g.edited != null) return format === 'conventional' || format === 'plain' ? g.edited : `${g.emoji || '✨'} ${g.edited.replace(LEAD, '')}`;
  const scope = g.scope ? `(${g.scope})` : '';
  const emoji = g.emoji || TYPE_EMOJI[g.type] || '✨';
  if (format === 'conventional') return `${g.type}${scope}: ${g.conventional}`;
  if (format === 'both') return `${emoji} ${g.type}${scope}: ${g.conventional}`;
  if (format === 'plain') return cs.data?.grouping?.style?.tense === 'imperative' ? g.conventional.replace(/^\w/, (c) => c.toUpperCase()) : g.gitmoji;
  return `${emoji} ${g.gitmoji}`;
}
export const messageFor = (g) => {
  const subj = subjectFor(g).trim();
  const body = (g.body || '').trim();
  return body ? `${subj}\n\n${body}` : subj;
};

export const EASE = M_EASE.smooth, EASE_Q = M_EASE.quick;
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const groupById = (id) => cs.groups.find((g) => g.id === id);
