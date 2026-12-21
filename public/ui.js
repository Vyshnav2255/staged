import { icon } from './icons.js';
import { exitFallbackMs, MS } from './motion.js';
// Small shared helpers: escaping, numbers, dates, modal, toast, API calls.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const compact = (n) => (n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
export const bytes = (b) => (b >= 1048576 ? (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');
export const DAY = 86400000;
export function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + 'd ago';
  if (s < 86400 * 365) return Math.floor(s / 86400 / 30) + 'mo ago';
  return (s / 86400 / 365).toFixed(1).replace(/\.0$/, '') + 'y ago';
}
export const dShort = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
export const dLong = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const dMonth = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });

export async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-changes': '1' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  return data;
}

let toastT;
// A short note at the bottom. With an action (like Undo) it stays a little longer and has a button.
// busy: a spinner leads the text and the toast stays up until the next toast replaces it.
// Toasts say what kind of news they are: a tinted tile with an icon and a thin edge in the same colour.
// success = brand green, error = red, warning = amber, info = sky, neutral = stone. Most callers pass
// `type`; a plain message is neutral, and one that starts "Couldn’t…" reads as an error.
const TOAST_ICON = { success: 'Tick02', error: 'Cancel01', warning: 'Alert02', info: 'InformationCircle', neutral: 'Tick02' };
export function toast(msg, { action, onAction, ms, busy = false, type } = {}) {
  const t = document.getElementById('toast');
  const kind = busy ? 'busy' : type || (/^(couldn|could not|can.t |failed|something went wrong)/i.test(String(msg)) ? 'error' : 'neutral');
  // Already up (or on its way out): the new note takes its place where it stands, and one caught
  // while sinking comes back up from there. Only a hidden toast rises from below.
  const up = !t.hidden;
  t.className = `toast is-${kind}${action ? ' has-action' : ''}${up ? ' is-in' : ''}`;
  t.setAttribute('role', kind === 'error' || kind === 'warning' ? 'alert' : 'status');
  t.textContent = '';
  const tile = document.createElement('span');
  tile.className = 'toast-tile'; tile.setAttribute('aria-hidden', 'true');
  tile.innerHTML = busy ? '<span class="toast-spin"></span>' : icon(TOAST_ICON[kind], 15);
  const text = document.createElement('span');
  text.className = 'toast-tx'; text.textContent = msg;
  t.append(tile, text);
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-btn'; b.type = 'button';
    b.innerHTML = (/^undo$/i.test(action) ? icon('Undo02', 13) : '') + '<span></span>';
    b.lastChild.textContent = action;
    b.addEventListener('click', () => { hide(); onAction?.(); }, { once: true });
    t.append(b);
  }
  if (!up) {
    t.hidden = false;
    void getComputedStyle(t).opacity; // the resting look is on the books before it rises (style only, no layout)
    t.classList.add('is-in');
  }
  clearTimeout(toastT);
  const hide = () => { clearTimeout(toastT); t.classList.remove('is-in'); t.classList.add('is-out'); toastT = setTimeout(() => { t.hidden = true; t.classList.remove('is-out'); }, MS.exit + 50); };
  if (!busy) toastT = setTimeout(hide, ms || (action ? 6000 : kind === 'error' || kind === 'warning' ? 4200 : 2200));
}

export function copy(text, msg = 'Copied') {
  return navigator.clipboard.writeText(text).then(() => toast(msg, { type: 'info' }), () => toast('Couldn’t copy', { type: 'error' }));
}

// Modal: returns { el, close }. `wide` for drawers with more content.
// A side panel is part of the app, never a popup: it docks on the right like the cart, slides in,
// pushes the page over instead of covering it, and leaves the page usable (no backdrop). Only one
// docks at a time; opening another replaces it. Esc or its close button puts it away.
let docked = null;
export const closeDock = () => docked?.close();
// A docked panel can belong to a repo. When you pick another repo it either follows you
// (follow(repo) reopens it for the new one) or puts itself away.
export function syncDock(repo) {
  const d = docked;
  if (!d || !d.repo || d.repo === repo) return;
  if (d.follow && repo && repo !== 'all') d.follow(repo); else d.close();
}
export function modal({ title, body, actions = '', wide = false, side = false, onClose, repo = null, follow = null }) {
  if (side) docked?.close(true);
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap' + (side ? ' is-side is-dock' : '');
  wrap.innerHTML = `<div class="modal ${wide ? 'is-wide' : ''}" role="dialog" ${side ? '' : 'aria-modal="true"'} aria-label="${esc(title)}">
    <header class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn modal-x" aria-label="Close">${icon('Cancel01', 16)}</button></header>
    <div class="modal-body scroll-fade">${body}</div>
    ${actions ? `<footer class="modal-foot">${actions}</footer>` : ''}
  </div>`;
  document.body.appendChild(wrap);
  const box = wrap.querySelector('.modal');
  if (side) {
    requestAnimationFrame(() => {
      document.body.style.setProperty('--dock-w', box.offsetWidth + 'px');
      document.body.classList.add('has-dock');
    });
  } else void getComputedStyle(box).opacity; // its closed look is on the books first, or it would pop in with no transition
  requestAnimationFrame(() => wrap.classList.add('is-open'));
  const prev = document.activeElement;
  let gone = false;
  // swap: another panel is taking this one's place, so the page stays pushed over
  const close = (swap = false) => {
    if (gone) return; gone = true;
    wrap.classList.add('is-closing');
    wrap.classList.remove('is-open');
    document.removeEventListener('keydown', onKey, true);
    // gone as soon as it has finished leaving (the timer is only a fallback), so nothing invisible lingers over the page
    const timer = setTimeout(() => wrap.remove(), side ? (reducedMotion() ? 0 : MS.close + 80) : exitFallbackMs('slow')); // with motion reduced a docked panel doesn't slide, so it doesn't wait either
    box.addEventListener('transitionend', (e) => {
      if (e.target !== box || e.propertyName !== (side ? 'transform' : 'opacity')) return;
      clearTimeout(timer); wrap.remove();
    });
    if (side) { if (docked === handle) docked = null; if (!swap) document.body.classList.remove('has-dock'); }
    if (!swap && prev && prev.focus && prev.isConnected) prev.focus();
    onClose && onClose();
  };
  const handle = { el: wrap, repo, follow, close: (swap) => close(swap === true) };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    // a docked panel only takes Esc when you're in it or nothing else is focused
    if (side && document.activeElement && document.activeElement !== document.body && !wrap.contains(document.activeElement)) return;
    e.stopPropagation(); close();
  };
  document.addEventListener('keydown', onKey, true);
  if (!side) wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  wrap.querySelector('.modal-x').addEventListener('click', () => close());
  setTimeout(() => (wrap.querySelector('[autofocus]') || wrap.querySelector('input, textarea, button.btn-primary'))?.focus(), 30);
  if (side) docked = handle;
  return handle;
}

export function confirmDialog({ title, text, ok = 'Continue', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title,
      body: `<p class="modal-text">${text}</p>`,
      actions: `<button class="text-btn bordered" data-no>Cancel</button><button class="btn-primary ${danger ? 'is-danger' : ''}" data-yes>${esc(ok)}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    m.el.querySelector('[data-no]').onclick = () => m.close();
    m.el.querySelector('[data-yes]').onclick = () => { done = true; resolve(true); m.close(); };
  });
}

export const TYPES = ['feature', 'ui', 'fix', 'perf', 'refactor', 'other'];
export const TYPE_LABEL = { feature: 'Feature', ui: 'Design', fix: 'Fix', perf: 'Perf', refactor: 'Chore', other: 'Other' };
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Where a repo lives: GitHub, GitLab, Bitbucket or another git host.
const HOSTS = {
  github: { name: 'GitHub', icon: 'Github', commit: '/commit/' },
  gitlab: { name: 'GitLab', icon: 'Gitlab', commit: '/-/commit/' },
  bitbucket: { name: 'Bitbucket', icon: 'Link01', commit: '/commits/' },
  git: { name: 'your remote', icon: 'Link01', commit: '/commit/' },
};
export const hostOf = (r) => HOSTS[r?.provider] || HOSTS.git;
export const commitUrl = (r, sha) => (r?.remote ? r.remote + hostOf(r).commit + sha : '');

// Fixed panels (the sidebar, the cart, docked panels, menus) keep the wheel to themselves: once the
// part under the pointer can't scroll any further, the scroll stops there instead of moving the page behind.
const PANELS = '.side, .cmp, .modal-wrap.is-dock .modal, .cm-menu';
const canScroll = (el, dx, dy) => {
  const s = getComputedStyle(el);
  if (Math.abs(dy) >= Math.abs(dx)) return /auto|scroll/.test(s.overflowY) && (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  return /auto|scroll/.test(s.overflowX) && (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
};
const onWheel = (e) => {
  if (e.ctrlKey) return; // pinch zoom
  const panel = e.target.closest?.(PANELS);
  if (!panel) return;
  for (let el = e.target; el; el = el.parentElement) {
    if (canScroll(el, e.deltaX, e.deltaY)) return;
    if (el === panel) break;
  }
  e.preventDefault();
};
// A wheel listener that may cancel the scroll makes the browser ask the page before every scroll under
// it. So it sits on the panels' own roots (the sidebar, and whatever is added to <body> beside the app:
// the cart, docked panels, menus) and never on the page itself, which then scrolls without waiting.
const guard = (el) => { if (el.nodeType === 1 && !el.__wheel && !el.classList.contains('shell')) { el.__wheel = true; el.addEventListener('wheel', onWheel, { passive: false }); } };
for (const el of document.querySelectorAll('.side')) guard(el);
for (const el of document.body.children) guard(el);
new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) guard(n); }).observe(document.body, { childList: true });
