// The weekly statement on Home: the same black card as the side panel's, with "Last week" and "Save image"
// under it. This file only decides which week shows and keeps it true; the card itself is week-card.js.
import { api, toast, reducedMotion } from './ui.js';
import { icon } from './icons.js';
import { weekOf, statementSpec, bestWeek } from './receipt.js';
import { shareSpec } from './receipt-image.js';
import { cardHtml, drawCard } from './week-card.js';

// Last week shows first only when this week is still empty and last week is not.
// pushes null: statementSpec reads the pushes saved in the browser, so ask it rather than filter here.
export function pickWeek(pushes, now = Date.now()) {
  const has = (at) => statementSpec(pushes, at, now).share.n > 0;
  return !has(now) && has(weekOf(now).start - 1);
}

// Fresh reads replace everything from `since` on; older pushes stay as they were.
export function mergePushes(old, fresh, since) {
  if (!fresh) return old;
  if (!old) return fresh;
  return [...old.filter((p) => p.at < since), ...fresh];
}

// Would these two draw the same card?
export const sameWeek = (a, b) => !!a && !!b && JSON.stringify([a.spec.share, a.spec.file, a.best]) === JSON.stringify([b.spec.share, b.spec.file, b.best]);

let kept = null, keptAt = 0; // the pushes read so far, kept between visits: reading half a year of them takes seconds; and when
const lastMonday = () => weekOf(weekOf(Date.now()).start - 1).start;
const readPushes = (since) => api('/api/changes/pushes?since=' + since).then((d) => d.pushes);

export function mountWeek(el) {
  el.innerHTML = `<div class="home-head"><h3 class="h-sub"></h3></div><div class="hx-week">${cardHtml()}<div class="hx-week-foot"><button class="text-btn bordered sm" data-wk-swap></button><button class="text-btn bordered sm" data-wk-save>${icon('Image01', 13)}Save image</button></div></div>`;
  const head = el.querySelector('.h-sub'), box = el.querySelector('.hx-week'), cardEl = el.querySelector('.wk'), foot = el.querySelector('.hx-week-foot'), swapBtn = el.querySelector('[data-wk-swap]'), saveBtn = el.querySelector('[data-wk-save]');
  let shown = null, drawn = 0; // the week on the card, and the width it was drawn at
  let last = false, chosen = 0; // which week; and the Monday the user picked it in, if they did: a new week starts afresh
  let stopped = false, reading = false, asked = false, saving = false, failed = false;

  // "this week" is read at the moment of drawing, so a page left open over Monday moves on by itself
  const weekSpec = (prev) => { const now = Date.now(), at = prev ? weekOf(now).start - 1 : now; return { spec: statementSpec(kept, at, now), best: bestWeek(kept, at) }; };
  function buttons() {
    swapBtn.textContent = failed ? 'Try again' : last ? 'This week' : 'Last week';
    swapBtn.disabled = !shown && !failed;
    saveBtn.disabled = saving || !shown?.spec.share.n;
    saveBtn.hidden = failed;
    // nothing pushed in either week: there is nothing to switch to or to save
    foot.hidden = !!shown && !shown.spec.share.n && !weekSpec(!last).spec.share.n;
  }
  function show() {
    if (kept) shown = weekSpec(last);
    drawn = box.clientWidth;
    head.textContent = `${last ? 'Last' : 'This'} week's statement`;
    drawCard(cardEl, shown);
    if (failed) cardEl.querySelector('.wk-words').innerHTML = `<div class="wk-m">Couldn't read your pushes.</div>`; // no numbers are made up
    buttons();
  }

  // Half a year the first time, for the best week the bar is measured against; after that only from last week's
  // Monday, or the week of the last read if that is further back. The card is redrawn only if it would differ.
  function refresh() {
    if (stopped) return;
    if (reading) { asked = true; return; }
    asked = false; reading = true;
    const since = kept ? Math.min(lastMonday(), weekOf(keptAt).start) : weekOf(lastMonday() - 182 * 864e5).start;
    readPushes(since).then((fresh) => { kept = mergePushes(kept, fresh, since); keptAt = Date.now(); }, () => {}).then(() => { // a failed read keeps the last good card
      reading = false;
      if (stopped) return;
      failed = !kept;
      const was = last;
      if (kept && chosen !== lastMonday()) last = pickWeek(kept);
      if (failed || last !== was || !sameWeek(weekSpec(last), shown)) show(); else buttons();
      if (asked) refresh();
    });
  }
  const showWeek = (prev) => { if (!shown || prev === last) return; last = prev; chosen = lastMonday(); show(); };

  async function save() {
    const now = shown; // the week on screen when the button was pressed
    saving = true; buttons();
    try {
      const { copied } = await shareSpec(now.spec, now.best);
      toast(copied ? 'Saved to Downloads and copied. Paste it into a post.' : 'Saved to Downloads');
    } catch (err) { toast(err.message, { type: 'error' }); }
    saving = false;
    if (!stopped) buttons();
  }

  swapBtn.addEventListener('click', () => { if (failed) { failed = false; show(); refresh(); } else showWeek(!last); });
  saveBtn.addEventListener('click', save);
  // Drawn while Home was hidden, or resized since: draw it again at its real width, so the squares stay crisp.
  const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (box.clientWidth && box.clientWidth !== drawn) show(); });
  watch?.observe(box);
  if (kept) last = pickWeek(kept);
  show(); refresh();
  return {
    refresh,
    show(prev) { box.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); showWeek(prev); },
    stop() { stopped = true; watch?.disconnect(); },
  };
}
