// Little moments, kept smooth: only transform, opacity and clip-path move, on springs.
// Commit (hand over): the card slides toward the cart and its row slides out of the cart's edge;
// the cards below slide up into the gap instead of jumping.
import { sfxFold, sfxLand, sfxDiscard } from './sfx.js';
import { MS, EASE } from './motion.js';
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;


// Call before the view redraws. Returns land(target), to call right after the redraw.
// Commit, "hand over": nothing flies. The card slides toward the cart and fades, the gap it leaves
// closes on the smooth spring (the list waits for this before it redraws, so nothing jumps), and the
// cart's new row slides out of the cart's edge (see paintPanel), so it reads as one thing passing across.
export function commitFold(card) {
  const none = () => {}; none.ready = Promise.resolve();
  if (!card) return none;
  if (calm()) { const f = (t) => { if (t !== false) sfxLand(); }; f.ready = Promise.resolve(); return f; }
  const h = card.offsetHeight, st = getComputedStyle(card);
  // the list's own gap goes too, so the cards below end exactly where the redraw puts them
  const gap = parseFloat(getComputedStyle(card.parentElement).rowGap) || 0;
  card.style.pointerEvents = 'none';
  sfxFold();
  const out = card.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(56px)' }], { duration: 180, easing: EASE.exit, fill: 'forwards' });
  const close = card.animate([
    { height: h + 'px', marginBottom: st.marginBottom, paddingTop: st.paddingTop, paddingBottom: st.paddingBottom },
    { height: '0px', marginBottom: -gap + 'px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' },
  ], { duration: MS.smooth, easing: EASE.smooth, delay: 120, fill: 'forwards' });
  const land = (target) => {
    if (target === false) {
      out.cancel(); close.cancel(); card.style.pointerEvents = '';
      return;
    }
    if (target == null) sfxLand(); // no cart on screen: the row's entrance can't play the sound
  };
  land.ready = close.finished.catch(() => {});
  return land;
}

// Discard: the row slips away to the left and folds shut, then the list redraws.
export function discardOut(el) {
  sfxDiscard();
  if (!el || calm()) return Promise.resolve();
  const h = el.getBoundingClientRect().height;
  el.style.overflow = 'hidden';
  return el.animate([
    { transform: 'none', opacity: 1, height: h + 'px', filter: 'saturate(1)' },
    { transform: 'translateX(-14px)', opacity: 0.25, height: h + 'px', offset: 0.55, filter: 'saturate(0)' },
    { transform: 'translateX(-24px)', opacity: 0, height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' },
  ], { duration: 340, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }).finished.catch(() => {});
}

