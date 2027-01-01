// Diffs and chunk pickers: their markup, and opening and closing them.
import { icon } from '../icons.js';
import { esc, compact, cs, host, EASE, calm } from './state.js';
import { ownedHunks } from './plan.js';
import { draw } from './cards.js';

// Diffs and chunk pickers open and close with their real height, so the cards below glide instead of jumping.
function boxFrames(el, open) {
  const cs2 = getComputedStyle(el);
  const full = { height: el.offsetHeight - parseFloat(cs2.paddingTop) - parseFloat(cs2.paddingBottom) - parseFloat(cs2.borderTopWidth) - parseFloat(cs2.borderBottomWidth) + 'px', paddingTop: cs2.paddingTop, paddingBottom: cs2.paddingBottom, marginTop: cs2.marginTop, marginBottom: cs2.marginBottom, opacity: 1, transform: 'none' };
  const none = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0, transform: 'translateY(-4px)' };
  return { frames: open ? [none, full] : [full, none], ms: Math.round(Math.min(open ? 420 : 300, (open ? 240 : 170) + el.offsetHeight * 0.12)) };
}
// Opening and closing can be caught: a second click while a panel is still moving sends it the other
// way on a new spring from exactly where it is, instead of waiting for it to finish or jumping.
const folds = new Map(); // key -> { el, anim, open }
const FOLD = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'opacity', 'transform'];
export async function togglePanel(set, p, btn) {
  const key = (set === cs.open ? 'd' : 'h') + p;
  const live = folds.get(key);
  if (live) {
    const c = getComputedStyle(live.el), now = Object.fromEntries(FOLD.map((k) => [k, c[k]]));
    live.open = !live.open; btn.setAttribute('aria-expanded', live.open);
    live.anim.cancel();
    const { frames, ms } = boxFrames(live.el, live.open);
    live.anim = live.el.animate([now, frames[1]], { duration: ms, easing: EASE, fill: 'both' });
    return;
  }
  let el = null, open = !set.has(p);
  if (open) { set.add(p); cs.justOpened = p; draw(); cs.justOpened = null; el = host.querySelector('.cm-diff.is-new, .cm-chunks.is-new'); }
  else { const next = btn.closest('.cm-file')?.nextElementSibling; el = next?.matches('.cm-diff, .cm-chunks') ? next : null; }
  if (el && !calm()) {
    const { frames, ms } = boxFrames(el, open);
    el.style.overflow = 'hidden';
    const rec = { el, open, anim: el.animate(frames, { duration: ms, easing: EASE, fill: 'both' }) };
    folds.set(key, rec);
    if (!open) btn.setAttribute('aria-expanded', 'false');
    for (let a; a !== rec.anim;) { a = rec.anim; await a.finished.catch(() => {}); } // a caught one carries on with its new animation
    folds.delete(key);
    open = rec.open;
    if (open) { rec.anim.cancel(); el.style.overflow = ''; } // open: back to its own height
  }
  if (open) { if (!set.has(p)) { set.add(p); draw(); } return; }
  set.delete(p); draw();
}

// The panel you just opened slides in; the ones already open stay still on redraws.
export const fresh = (html, p) => (cs.justOpened === p ? html.replace(/class="(cm-chunks|cm-diff)/, 'class="$1 is-new') : html);
// Names the panel for patch(), so a redraw keeps the one that is open (its scroll, its animation) instead of making it again.
export const keyed = (html, k) => html.replace('<div class="', () => `<div data-k="${esc(k)}" class="`);

export function chunkView(f, offH, g) {
  const own = new Set(ownedHunks(g, f.path).map((h) => h.id));
  return `<div class="cm-chunks">${f.hunks.map((h, i) => {
    if (!own.has(h.id)) return '';
    const on = !offH.has(h.id);
    return `<div class="cm-chunk ${on ? '' : 'is-off'}" data-k="${esc(h.id)}">
      <label class="cm-chunk-head"><span class="cm-check"><input type="checkbox" data-hunk="${esc(f.path)}" data-g="${esc(g.id)}" data-hid="${h.id}" ${on ? 'checked' : ''}><span></span></span>
        <span class="mono">Chunk ${i + 1}</span><span class="mono muted">${esc(h.head.replace(/^@@[^@]*@@\s?/, '') || 'line ' + (h.head.match(/\+(\d+)/) || [])[1])}</span>
        <span class="lines mono"><span class="a">+${h.add}</span> <span class="d">−${h.del}</span></span>
        <button class="cm-discard" data-discardhunk="${esc(f.path)}" data-hid="${h.id}" title="Discard this chunk" aria-label="Discard chunk ${i + 1}">${icon('Delete02', 13)}</button></label>
      <div class="cm-dv mono">${diffRows([h.head, ...h.lines], { heads: false, max: 40 })}</div>
    </div>`;
  }).join('')}</div>`;
}

// A diff as rows: old and new line numbers, the sign, then the code. Long lines wrap instead of scrolling sideways.
function diffRows(lines, { heads = true, max = 400 } = {}) {
  let o = 0, n = 0, out = '', shown = 0;
  for (const l of lines) {
    if (l.startsWith('@@')) {
      const m = l.match(/-(\d+)(?:,\d+)?\s+\+(\d+)/); if (m) { o = +m[1]; n = +m[2]; }
      if (heads) out += `<div class="dl h"><span>From line ${n}</span></div>`;
      continue;
    }
    if (l.startsWith('\\') || (shown >= max)) continue;
    const k = l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : '';
    const on = k === 'a' ? '' : o++, nn = k === 'd' ? '' : n++;
    out += `<div class="dl ${k}"><i>${on}</i><i>${nn}</i><b>${k === 'a' ? '+' : k === 'd' ? '−' : ''}</b><code>${esc(l.slice(1)) || ' '}</code></div>`;
    shown++;
  }
  const more = lines.filter((l) => !l.startsWith('@@')).length - shown;
  return out + (more > 0 ? `<div class="dl h"><span>${more} more line${more > 1 ? 's' : ''}</span></div>` : '');
}
export function diffView(f) {
  if (f.binary) return `<div class="cm-diff cm-dv is-note">Binary file${f.bytes ? ` · ${compact(Math.round(f.bytes / 1024))} KB` : ''}</div>`;
  if (!f.diff) return `<div class="cm-diff cm-dv is-note">No text changes</div>`;
  return `<div class="cm-diff cm-dv mono">${diffRows(f.diff.replace(/\n$/, '').split('\n'))}</div>`;
}
