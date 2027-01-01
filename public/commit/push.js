// Pushing from the cart: the hold that charges the button, then the push.
import { icon } from '../icons.js';
import { pixelCharge } from '../ripple.js';
import { MS } from '../motion.js';
import { sfxTick, sfxDrain, sfxApproved } from '../sfx.js';
import { toast, api } from '../ui.js';
import { receiptSpec, compareUrl, logPush } from '../receipt.js';
import { cs, calm } from './state.js';
import { loadChanges } from './load.js';
import { panelEl, pd, route, onPushed, demo, cartKey, outgoing, onCommitView, refreshOutgoing, SLIDE, paintPanel } from './panel.js';
import { curSheet } from './sheet.js';

// ---------- hold to push ----------
const HOLD_PUSH = 1200;
export let charge = null;
export function startCharge(btn, x = null) {
  const P = cs.panel;
  if (charge || P.pushing || btn.disabled) return;
  const t0 = performance.now();
  // oldest first: they leave in the order they were made
  const rows = [...panelEl.querySelectorAll('.cmp-item.is-out')].reverse();
  const fill = btn.querySelector('.cmp-charge');
  btn.classList.add('is-charging'); panelEl.classList.add('is-charging');
  // the charge fills in as pixels (ripple.js); the plain bar is only the reduced-motion fallback
  const px = pixelCharge(btn, HOLD_PUSH);
  const fa = calm() || px ? null : fill?.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: HOLD_PUSH, easing: 'cubic-bezier(.5, 0, .75, 1)', fill: 'forwards' });
  const timers = rows.map((li, i) => setTimeout(() => { li.classList.add('is-armed'); sfxTick(i); }, ((i + 1) / (rows.length + 1)) * HOLD_PUSH * 0.9));
  timers.push(setTimeout(() => btn.classList.add('is-ready'), HOLD_PUSH * 0.72));
  timers.push(setTimeout(() => finish(true), HOLD_PUSH));
  const early = () => finish(false);
  const finish = (go) => {
    if (charge?.finish !== finish) return;
    const stale = charge.stale;
    charge = null;
    timers.forEach(clearTimeout);
    removeEventListener('pointerup', early); removeEventListener('pointercancel', early); btn.removeEventListener('pointerleave', early); removeEventListener('blur', early);
    btn.classList.remove('is-ready'); panelEl?.classList.remove('is-charging');
    if (go) { px?.done(); return pushNow(btn); }
    if (stale) setTimeout(paintPanel, MS.close); // what was held back, once the charge has drained
    px?.drain(MS.close);
    btn.classList.remove('is-charging');
    for (const li of rows) li.classList.remove('is-armed');
    const held = performance.now() - t0;
    if (fa) {
      const m = new DOMMatrixReadOnly(getComputedStyle(fill).transform);
      fa.cancel();
      fill.animate([{ transform: `scaleX(${m.a})` }, { transform: 'scaleX(0)' }], { duration: MS.smooth, easing: SLIDE });
    }
    if (held > 160) sfxDrain();
    // a tap instead of a hold: the button gives a little shake so you know to keep pressing
    if (held < 300 && !calm()) btn.animate([{ transform: 'none' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(-1.5px)' }, { transform: 'none' }], { duration: 340, easing: 'ease-out' });
  };
  charge = { finish };
  addEventListener('pointerup', early); addEventListener('pointercancel', early); btn.addEventListener('pointerleave', early); addEventListener('blur', early);
}
async function pushNow(btn) {
  const P = cs.panel, practice = !!demo, repo = cartKey(), items = outgoing().slice();
  P.pushing = true; panelEl?.classList.add('is-sending');
  btn.classList.remove('is-charging'); btn.classList.add('is-pushing', 'is-launch');
  // Card accepted: the reader beeps, then the commits fly off to the remote.
  const lbl = btn.querySelector('.cmp-lbl');
  btn.classList.add('is-approved');
  if (lbl) lbl.innerHTML = `${icon('Tick02', 14)}Approved`;
  if (!calm()) { sfxApproved(); await new Promise((ok) => setTimeout(ok, 420)); }
  const upstream = practice ? 'nowhere (practice)' : pd.outgoing?.upstream || 'the remote', branch = practice ? 'practice' : pd.branch;
  // The receipt starts printing straight away and the push runs while it feeds out, so the wait
  // is the printer working, not a button that looks stuck. The stamp waits for the remote.
  const k = `staged-push-no:${repo}`;
  let no = 1;
  try { no = (+localStorage.getItem(k) || 0) + 1; } catch {}
  const link = practice ? '' : compareUrl(route.remote, route.provider, pd.outgoing?.base, items[0]?.sha);
  const R = { id: String(Date.now()), items, repo, name: practice ? 'practice' : repo, upstream, branch, at: Date.now(), practice, no, link };
  R.spec = receiptSpec(R);
  R.sent = (practice ? new Promise((ok) => setTimeout(ok, 600)) : api(`/api/x/push?repo=${encodeURIComponent(repo)}`, {})).then(() => {
    try { localStorage.setItem(k, String(no)); } catch {}
    if (!practice) logPush(R);
    return true;
  }, (e) => { toast(e.message, { type: 'error' }); return false; });
  P.pushed = R;
  panelEl?.classList.remove('is-sending');
  paintPanel();
  // P.pushing stays on until the remote answers, so closing the receipt early can't start a second push.
  const ok = await R.sent;
  P.pushing = false;
  if (!ok && !curSheet()) paintPanel();
  if (practice || !ok) return;
  await refreshOutgoing();
  if (onCommitView()) loadChanges(cs.repo, { keep: true });
  onPushed?.();
}
