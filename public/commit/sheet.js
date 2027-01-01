// The sheet in the cart's place: a push receipt, or the weekly statement (stmt).
import { sfxLaser, sfxStamp, sfxTear, sfxBeeps } from '../sfx.js';
import { api } from '../ui.js';
import { drawCard } from '../week-card.js';
import { statementSpec, weekOf, bestWeek } from '../receipt.js';
import { cs, calm } from './state.js';
import { draw } from './cards.js';
import { panelEl, setDemo, cartKey, onCommitView, paintPanel } from './panel.js';

// A sheet: this repo's push receipt, printed on paper, or the weekly statement, a card of pixels (which can show anywhere).
export let stmt = null;
export const curSheet = () => stmt || (cs.panel.pushed?.repo === cartKey() ? cs.panel.pushed : null);
// last: show last week instead of this one. from: the card on screen being swapped (the button on it).
export function openStatement(last = false, from = null) {
  const now = Date.now(), lastWeek = weekOf(now).start - 1, at = last ? lastWeek : now;
  // Half a year of pushes, for the best week the bar is measured against. The other week is read from the same ones.
  const pushes = from?.pushes || api(`/api/changes/pushes?since=${weekOf(lastWeek - 182 * 864e5).start}`).then((d) => d.pushes, () => null);
  if (from && stmt !== from) return;
  const fresh = !panelEl;
  stmt = { id: 's' + now, last, pushes, refocus: !!from, ready: pushes.then((p) => ({ spec: statementSpec(p, at, now), best: bestWeek(p, at) })) };
  paintPanel(fresh);
}
// The receipt glides up out of the printer at the bottom of the panel in one smooth pass, like a
// laser printer: it warms up, feeds the page out evenly, eases to a stop, then gets stamped.
export function printReceipt() {
  const sheet = curSheet();
  const wrap = panelEl?.querySelector('.rcpt-wrap'), paper = panelEl?.querySelector('.rcpt'), prn = panelEl?.querySelector('.prn');
  // The old slip's timer must not stamp the paper that replaced it.
  const stamp = () => { if (curSheet() !== sheet) return; const st = panelEl?.querySelector('.rcpt-stamp'); if (!st) return; st.classList.add('is-on'); if (!calm()) { st.classList.add('is-slam'); sfxStamp(); } };
  const done = async () => {
    // Still pushing once the paper is out: the printer's light keeps breathing until the remote answers.
    const ok = await (sheet?.sent ?? true);
    if (curSheet() !== sheet) return;
    if (!ok) return unprint();
    wrap?.classList.remove('is-printing'); prn?.classList.remove('is-on');
    if (!calm()) { sfxBeeps(0.38); prn?.classList.add('is-beep'); setTimeout(() => prn?.classList.remove('is-beep'), 1200); } setTimeout(stamp, calm() ? 0 : 1050);
  };
  // The push failed: no stamp, the paper slides back into the printer and the cart comes back.
  const unprint = () => {
    const back = () => { if (cs.panel.pushed === sheet) { cs.panel.pushed = null; paintPanel(); } };
    prn?.classList.remove('is-on');
    if (!paper || calm()) return back();
    paper.animate([{ transform: 'none' }, { transform: 'translateY(100%)' }], { duration: 420, easing: 'cubic-bezier(.5, 0, .75, 0)', fill: 'forwards' }).finished.then(back, back);
  };
  if (!paper || calm()) return done();
  // The paper starts with its top edge right at the printer's slot (the bottom of the panel), so it
  // shows the moment the motor starts. A receipt taller than the panel used to start a whole paper
  // length down, out of sight, and the motor ran for seconds before anything appeared.
  // It feeds at a steady speed (about 4.5ms a pixel), and the motor runs exactly as long as it moves.
  const from = Math.max(1, Math.round((wrap ? wrap.getBoundingClientRect().bottom : paper.getBoundingClientRect().bottom) - paper.getBoundingClientRect().top));
  const warm = 380, ms = Math.round(Math.max(900, Math.min(7000, from * 4.5)));
  sfxLaser(warm, ms);
  const a = warm / (warm + ms), z = (warm + ms) / (warm + ms + 120);
  paper.animate([{ transform: `translateY(${from}px)`, offset: 0 }, { transform: `translateY(${from}px)`, offset: a * z }, { transform: 'translateY(-3px)', offset: z }, { transform: 'none', offset: 1 }],
    { duration: warm + ms + 120, easing: 'linear', fill: 'backwards' }).finished.then(done, done);
}
// The weekly statement's card: unlit until the pushes are read, then drawn and its buttons wake.
export function openCard(sheet) {
  const el = panelEl.querySelector('.wk');
  drawCard(el);
  sheet.ready.then((week) => {
    if (stmt !== sheet || !el.isConnected) return;
    drawCard(el, week);
    for (const b of panelEl.querySelectorAll('[data-stmt-week], [data-rcpt-save]')) b.disabled = false;
    // Its old copy went with the last card, so focus comes back here.
    if (sheet.refocus && document.activeElement === document.body) panelEl.querySelector('[data-stmt-week]').focus();
  });
}
export function closeStatement() { stmt = null; paintPanel(); if (onCommitView()) draw(); }
// Done: the receipt is torn off and the panel slides away.
export function tearReceipt() {
  if (stmt) return closeStatement();
  const P = cs.panel, which = curSheet();
  const paper = panelEl?.querySelector('.rcpt');
  if (!which) return;
  if (which.tearing) return; // a second click doesn't tear it again
  which.tearing = true;
  const end = () => {
    if (curSheet() !== which) return;
    P.pushed = null; if (which.practice) setDemo(null);
    paintPanel(); if (onCommitView()) draw();
  };
  if (!paper || calm()) return end();
  sfxTear();
  paper.animate([{ transform: 'none', opacity: 1 }, { transform: 'translate(8px, -60px) rotate(5deg)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.5, 0, .75, 0)', fill: 'forwards' }).finished.then(end, end);
}
