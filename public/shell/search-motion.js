// The motion of the page while you type a search.
import { MS, EASE as M_EASE } from '../motion.js';
import { $ } from './core.js';

// Typing a search moves things instead of cutting: the stats, chart and codebase card fold away
// (and back), rows that stay glide to their new places and rows that join fade in.
const FLIP_SEL = '.row[data-k], .group-head, .feat';
const flipKey = (el) => el.dataset.k || (el.dataset.feat ? 'f:' + el.dataset.feat : el.classList.contains('group-head') ? 'g:' + el.parentElement.id : null);
const SEARCH_HIDES = '.stats, .chart-card, .ov-pair'; // the Codebase and Page assets cards fold as the one row they are
const EASE = M_EASE.smooth;
export function fluid(update) {
  const main = document.querySelector('.main'), list = $('#list');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !list || list.hidden || !main.animate) return update();
  const was = main.classList.contains('is-searching');
  // ---- read: where everything is now ----
  const base0 = list.getBoundingClientRect().top;
  const before = new Map();
  for (const el of list.querySelectorAll(FLIP_SEL)) { const k = flipKey(el); if (k) before.set(k, el.getBoundingClientRect().top - base0); }
  const hadMarks = !!list.querySelector('mark.q-hit');
  const blocks = [...main.querySelectorAll(SEARCH_HIDES)].filter((el) => !el.hidden);
  // a block still folding is picked up from where it stands, so clearing the search mid-fold turns it round instead of jumping
  const shape = (el, cs = getComputedStyle(el)) => (cs.display === 'none' ? null : { height: cs.height, opacity: cs.opacity, marginTop: cs.marginTop, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, transform: cs.transform });
  const start = new Map(blocks.map((el) => [el, shape(el)]));
  // ---- write: the new page ----
  update();
  const now = main.classList.contains('is-searching');
  // a fold in flight is only cut when the search turns on or off; typing on lets it finish
  if (was !== now) for (const el of blocks) if (el.__fold) { el.__fold.cancel(); el.__fold = null; el.style.overflow = ''; el.classList.remove('is-leaving'); }
  list.classList.toggle('is-requery', hadMarks); // marks bloom when they first show, not again on every letter
  const none = { height: '0px', opacity: 0, marginTop: '0px', paddingTop: '0px', paddingBottom: '0px', transform: 'translateY(-6px)' };
  const fold = (el, out, from, to) => {
    el.style.overflow = 'hidden';
    const an = el.animate([from, to], { duration: out ? MS.quick : MS.smooth, easing: out ? M_EASE.quick : EASE });
    el.__fold = an;
    an.onfinish = () => { el.__fold = null; el.style.overflow = ''; if (out) el.classList.remove('is-leaving'); };
  };
  if (!was && now) {
    const out = blocks.filter((el) => start.get(el));
    for (const el of out) el.classList.add('is-leaving');
    for (const el of out) fold(el, true, start.get(el), none);
  }
  if (was && !now) {
    // ---- read, then write: the blocks that are back, at their full size ----
    const back = [...main.querySelectorAll(SEARCH_HIDES)].filter((el) => !el.hidden && el.offsetHeight).map((el) => [el, shape(el)]);
    for (const [el, full] of back) if (full) fold(el, false, start.get(el) || none, full);
  }
  // ---- read every row's new place, then write the moves ----
  const base = list.getBoundingClientRect().top, vh = innerHeight;
  const moves = [];
  for (const el of list.querySelectorAll(FLIP_SEL)) {
    const r = el.getBoundingClientRect();
    if (r.bottom < -40 || r.top > vh + 40) continue; // off screen: nothing to see
    moves.push([el, before.get(flipKey(el)), r.top - base]);
  }
  let fresh = 0;
  for (const [el, old, top] of moves) {
    if (old != null) {
      const dy = old - top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: EASE });
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: Math.min(fresh++, 12) * 18, easing: EASE, fill: 'backwards' });
    }
  }
  const empty = list.querySelector(':scope > .empty');
  if (empty) empty.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, easing: EASE });
}
