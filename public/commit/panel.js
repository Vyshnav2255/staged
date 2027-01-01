// The cart: the panel docked beside the page, what is waiting to be pushed, and its own buttons.
import { icon } from '../icons.js';
import { emojify } from '../fluent.js';
import { MS, EASE as M_EASE } from '../motion.js';
import { sfxTick, sfxLand } from '../sfx.js';
import { toast, ago, api } from '../ui.js';
import { shareSpec } from '../receipt-image.js';
import { cardHtml } from '../week-card.js';
import { MARK, specHtml } from '../receipt.js';
import { esc, cs, host, ctx, subjectFor, calm } from './state.js';
import { isOn } from './plan.js';
import { loadChanges } from './load.js';
import { patch } from './patch.js';
import { draw } from './cards.js';
import { makeAll, run } from './actions.js';
import { charge, startCharge } from './push.js';
import { stmt, curSheet, openStatement, printReceipt, openCard, closeStatement, tearReceipt } from './sheet.js';

// ---------- side panel ----------
// Docked on the right, not a dialog: the commits you're about to make, then every commit that is
// waiting to be pushed (not just the last one), and once they're pushed it empties and goes away.
// It isn't tied to the Commit tab: while a repo has commits to push, the panel stays docked on every
// view of that repo, and swaps to the next repo's commits when you switch. Closing it hides it for
// that repo until you open it again from the "N to push" button in the header.
export let panelEl = null;
export const pd = { repo: null, branch: '', canUndo: false, outgoing: null, at: 0 };
export const closedRepos = new Set();
export let route = { repo: null, view: null }, onPushed = null;
const NO_PANEL = ['readme', 'settings'];
const onRepoView = () => !!route.repo && route.repo !== 'all' && !NO_PANEL.includes(route.view) && pd.repo === route.repo;
// The practice cart was removed; demo stays null, so the cart always shows the repo's real commits.
export let demo = null;
export function setDemo(v) { demo = v; }
export const cartKey = () => (demo ? '__practice' : route.repo);
export const outgoing = () => (demo ? demo.items : onRepoView() ? pd.outgoing?.commits || [] : []);
export const onCommitView = () => onRepoView() && route.view === 'commit' && !!host?.isConnected && ctx?.view === 'commit' && cs.repo === route.repo;
const panelOpen = () => !!(stmt || demo || ((cs.panel.mode && onCommitView()) || (cs.panel.pushed && cs.panel.pushed.repo === route.repo)) || (outgoing().length && !closedRepos.has(route.repo)));
export function setPanelRoute(r, pushed) {
  onPushed = pushed;
  const was = route.repo;
  route = { repo: r.repo, view: r.view, remote: r.remote || '', provider: r.provider || '' };
  if (stmt && r.repo === 'all' && r.view === 'week') closeStatement(); // Home has the statement on the page itself
  if (was !== r.repo && !cs.panel.pushed && cs.panel.mode !== 'run') { cs.panel.mode = null; cs.panel.order = []; }
  if (r.repo && r.repo !== 'all' && !NO_PANEL.includes(r.view)) {
    if (pd.repo !== r.repo) Object.assign(pd, { repo: r.repo, branch: '', canUndo: false, outgoing: null, at: 0 });
    if (Date.now() - pd.at > 4000) refreshOutgoing();
  }
  paintPanel();
}
// The cart's check follows your files: coming back to staged re-reads it right away.
export function refreshCart() { if (pd.repo && onRepoView()) refreshOutgoing(); }
export function openPanel() { closedRepos.delete(route.repo); paintPanel(true); if (onCommitView()) draw(); }
export async function refreshOutgoing() {
  const repo = pd.repo; pd.at = Date.now();
  try {
    const d = await api(`/api/changes/outgoing?repo=${encodeURIComponent(repo)}`);
    if (pd.repo !== repo) return;
    Object.assign(pd, { branch: d.branch, canUndo: d.canUndo, outgoing: d.outgoing, at: Date.now() });
  } catch {}
  paintPanel();
}
// The panel and the page move together on one curve: it slides in from the edge while the page
// makes room, and slides back out while the page settles. Rows keep their place across redraws
// (FLIP), so a new commit pushes the others down instead of the list blinking.
export const SLIDE = M_EASE.smooth;
let lastMode = '';
// The cart on its way out. Opening it again while it is still sliding catches that same panel and
// brings it back from where it is, rather than a second one sliding in over the first.
let leaving = null;
const slideX = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
export function landTarget() {
  const dot = panelEl?.querySelector('.cmp-item .cmp-dot');
  if (!dot) return null;
  // While the panel is still sliding in, aim for where the dot will be, not where it is now.
  return { isConnected: true, getBoundingClientRect() {
    const r = dot.getBoundingClientRect();
    const dx = panelEl ? document.documentElement.clientWidth - panelEl.offsetWidth - panelEl.getBoundingClientRect().left : 0;
    return new DOMRect(r.left + dx, r.top, r.width, r.height);
  } };
}
export function paintPanel(animate = false) {
  const show = stmt || demo || (onRepoView() && pd.outgoing && panelOpen());
  document.body.classList.toggle('has-cmp', !!show);
  if (!show) {
    lastMode = '';
    if (panelEl && !panelEl.classList.contains('is-leaving')) {
      const el = panelEl; panelEl = null;
      if (calm()) el.remove();
      else {
        // Out on the close curve (shorter than the way in, the same pair the page settles on), starting
        // from wherever the panel is: closed while it was still sliding in, it turns round mid-way.
        const x = slideX(el);
        for (const a of el.getAnimations()) if (a.id === 'cmp-slide') a.cancel();
        el.classList.add('is-leaving');
        const out = el.animate([{ transform: `translateX(${x}px)` }, { transform: 'translateX(100%)' }], { duration: MS.close, easing: M_EASE.close, fill: 'forwards', id: 'cmp-slide' });
        leaving = { el, out };
        out.finished.then(() => { if (leaving?.el === el) leaving = null; el.remove(); }, () => {});
      }
    }
    return;
  }
  // The panel only slides in when it arrives. Asked to open while it is already there (Add all with the
  // cart showing), it used to jump off the edge and slide back in; now just its rows change.
  let from = null, arrives = !panelEl;
  if (!panelEl && leaving) {
    panelEl = leaving.el; from = slideX(panelEl); leaving.out.cancel(); leaving = null;
    panelEl.classList.remove('is-leaving'); panelEl.__html = null;
    animate = true;
  }
  if (!panelEl) {
    panelEl = document.createElement('aside');
    panelEl.className = 'cmp';
    panelEl.setAttribute('aria-label', 'Commits');
    panelEl.addEventListener('click', onPanelClick);
    // Keep a "Why?" open across redraws.
    panelEl.addEventListener('toggle', (e) => {
      const k = e.target?.dataset?.why; if (!k) return;
      const P = cs.panel; P.why ??= new Set();
      e.target.open ? P.why.add(k) : P.why.delete(k);
      if (panelEl) panelEl.__html = null;
    }, true);
    panelEl.addEventListener('dragstart', onPanelDrag);
    panelEl.addEventListener('dragover', onPanelDrag);
    panelEl.addEventListener('drop', onPanelDrag);
    panelEl.addEventListener('dragend', onPanelDrag);
    // The panel scrolls on its own: wheeling over the receipt (or the cart list) never moves the page behind it,
    // even when the paper is shorter than the panel or still printing.
    panelEl.addEventListener('wheel', (e) => {
      const box = e.target.closest('.rcpt-wrap, .wk-wrap, .cmp-list');
      if (!box) return e.preventDefault();
      const up = e.deltaY < 0;
      const can = !box.classList.contains('is-printing') && (up ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight - 1);
      if (!can) e.preventDefault();
    }, { passive: false });
    panelEl.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-cmp-push]'); if (b && e.button === 0) { e.preventDefault(); b.focus(); startCharge(b, e.clientX); } });
    panelEl.addEventListener('keydown', (e) => { const b = e.target.closest('[data-cmp-push]'); if (b && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); if (!e.repeat) startCharge(b); } });
    // Reorder from the keyboard: Alt + up or down on a focused row.
    panelEl.addEventListener('keydown', (e) => {
      const li = e.target.closest?.('.cmp-item[draggable="true"]'); if (!li || !e.altKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
      const i = +li.dataset.i, j = i + (e.key === 'ArrowUp' ? -1 : 1); if (j < 0 || j >= P.order.length) return;
      e.preventDefault(); [P.order[i], P.order[j]] = [P.order[j], P.order[i]]; paintPanel();
      panelEl.querySelector(`.cmp-item[data-i="${j}"]`)?.focus();
    });
    panelEl.addEventListener('keyup', (e) => { if ((e.key === ' ' || e.key === 'Enter') && charge) charge.finish(false); });
    document.body.appendChild(panelEl);
    animate = true;
  }
  const P = cs.panel, out = outgoing(), remote = demo ? true : pd.outgoing?.remote;
  const mode = curSheet() ? 'sheet' : (!demo && onCommitView() && P.mode) || 'out', prevMode = lastMode, switched = !animate && mode !== prevMode;
  lastMode = mode;
  // A printing receipt must not be redrawn halfway through, so later repaints leave it alone.
  if (mode === 'sheet' && prevMode === 'sheet' && panelEl.dataset.rcpt === curSheet().id) return;
  // Nor the cart while its push button is being held: a refresh landing mid-hold would swap the button
  // out from under the finger and the charge with it. It is painted when the hold ends.
  if (charge && !animate && !switched) { charge.stale = true; return; }
  const before = new Map();
  if (!animate) for (const li of panelEl.querySelectorAll('.cmp-item[data-k]')) before.set(li.dataset.k, li.getBoundingClientRect().top);
  const prevProg = P.prog ?? 0;
  let prog = null;
  const branch = esc(demo ? 'practice' : pd.branch || 'HEAD'), upstream = esc(demo ? 'nowhere (practice)' : pd.outgoing?.upstream || 'the remote');
  let title, sub, list, foot = '', body = null;
  const sheet = curSheet();
  if ((P.mode === 'review' || P.mode === 'run') && onCommitView() && !demo) {
    const n = P.order.length, done = [...P.state.values()].filter((x) => x === 'done').length;
    if (P.mode === 'run') prog = n ? done / n : 0;
    title = P.mode === 'run' ? `Adding ${Math.min(done + 1, n)} of ${n} to the cart` : `Add ${n} to the cart`;
    sub = P.mode === 'run' ? 'Hang on, this takes a moment' : '';
    list = P.order.map((g, i) => {
      const k = P.state.get(g.id), files = P.mode === 'run' && P.count?.has(g.id) ? P.count.get(g.id) : g.files.filter((p) => isOn(g, p)).length;
      const mark = k === 'done' ? `<i class="cmp-dot is-done">${icon('Tick02', 11)}</i>` : k === 'busy' ? '<i class="cmp-dot is-busy"></i>' : `<span class="cm-num mono">${i + 1}</span>`;
      return `<li class="cmp-item ${k ? 'is-' + k : ''} ${P.tick === g.id ? 'is-tick' : ''}" ${P.mode === 'review' ? 'draggable="true" tabindex="0" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="Drag, or Alt + arrow keys, to reorder"' : ''} data-i="${i}" data-k="${esc(P.shaOf?.get(g.id) || g.id)}">
        ${P.mode === 'review' ? `<span class="rv-grip" aria-hidden="true">${icon('DragDropVertical', 14)}</span>` : ''}${mark}
        <span class="cmp-main"><span class="cmp-subj">${esc(subjectFor(g))}</span><span class="mono muted">${files} file${files === 1 ? '' : 's'}</span></span>
        ${P.mode === 'review' ? `<span class="cmp-tools">
          <button class="icon-btn sm" data-cmp-merge="${i}" ${i ? '' : 'disabled'} title="Fold into the commit above" aria-label="Merge into the commit above">${icon('GitMerge', 13)}</button>
        </span>` : ''}
      </li>`;
    }).join('');
    foot = P.mode === 'review'
      ? `<button class="text-btn bordered" data-cmp-cancel>Cancel</button><button class="btn-primary" data-cmp-go>${icon('ShoppingCartAdd01', 15)}Add ${n} to cart</button>`
      : `<button class="btn-primary" disabled>Committing…</button>`;
  } else if (sheet) {
    // Pushed: no header, the paper says it all. Just a save and a close floating in the corner, and the
    // printer the paper comes out of. A weekly statement has a week switch too, and its card instead of the printer.
    const arrive = sheet.printed ? '' : ' is-arrive', week = sheet === stmt;
    body = `<div class="cmp-float">
        ${week ? `<button class="cmp-fbtn" data-stmt-week title="Show ${sheet.last ? 'this' : 'last'} week" disabled>${icon('Calendar03', 15)}<span>${sheet.last ? 'This' : 'Last'} week</span></button>` : ''}
        <button class="cmp-fbtn" data-rcpt-save title="Save as image" ${week ? 'disabled' : ''}>${icon('Image01', 15)}<span>Save image</span></button>
        <button class="cmp-fbtn is-icon" data-cmp-close title="Close" aria-label="Close">${icon('Cancel01', 14)}</button>
      </div>${week ? `
      <div class="wk-wrap">${cardHtml()}</div>` : `
      <div class="rcpt-wrap ${arrive ? 'is-printing' : ''}"><div class="rcpt-feed">${specHtml(sheet.spec)}</div></div>
      <div class="prn ${arrive ? 'is-on' : ''}" aria-hidden="true"><span class="prn-slot"><i></i></span><span class="prn-face">${MARK.replace('<svg ', '<svg class="prn-mark" ').replace('width="22" height="22"', 'width="14" height="14"')}<span class="prn-name">staged</span><span class="prn-grille"></span><i class="prn-led"></i></span></div>`}`;
  } else {
    const n = out.length;
    // The panel is your cart: commits drop in as you make them, and pushing is checking out.
    const bump = n > (P.lastN ?? n) ? ' is-bump' : '';
    P.lastN = n;
    title = `Cart<span class="cmp-count${bump}"${bump ? ' data-re' : ''}>${n}</span>`;
    sub = remote ? `${branch} → ${upstream}` : `${branch} · no remote yet`;
    const tf = out.reduce((s, c) => s + (c.files || 0), 0), ta = out.reduce((s, c) => s + (c.add || 0), 0), td = out.reduce((s, c) => s + (c.del || 0), 0);
    // A commit that needs something you haven't committed gets that file as a ghost row just above it,
    // tied to it by a dashed line, with "Add to commit" to fold it in (only the needed chunk, when
    // the file has other changes too). Problems with no file to add stay as a quiet line on the row.
    const ghosts = (c) => {
      const seen = new Set();
      return (c.risks || []).filter((r) => !r.soft && r.fix).filter((r) => { const k = r.fix.path + '#' + (r.fix.hunk || ''); return !seen.has(k) && seen.add(k); });
    };
    // Two short lines: the path, then how much of it and a "Why?" that opens the reason. While it's
    // going in, the dot on the rail spins and the button steps aside.
    P.why ??= new Set();
    const cap = (t) => t[0].toUpperCase() + t.slice(1);
    const ghostRow = (c, r) => {
      const busy = P.fixing === c.sha + '|' + r.fix.path;
      const k = c.sha + '|' + r.fix.path, open = P.why.has(k);
      const part = r.fix.hunk ? `1 of ${r.fix.hunks} chunks` : 'Whole file';
      return `<li class="cmp-ghost${busy ? ' is-busy' : ''}" data-k="g:${esc(k)}#${esc(r.fix.hunk || '')}">
        <i class="cmp-ring" aria-hidden="true"></i>
        <span class="cmp-gmain"><span class="mono" title="${esc(r.fix.path)}">${esc(r.fix.path)}</span>${busy
          ? `<small>Adding to “${esc(c.subject)}”…</small>`
          : `<details class="cmp-why" data-why="${esc(k)}"${open ? ' open' : ''}><summary>${part} · <u>Why?</u>${icon('ArrowDown01', 11)}</summary><p>“${esc(c.subject)}” ${esc(r.why)}.</p></details>`}</span>
        ${busy ? '' : `<button class="icon-btn sm bordered cmp-gadd" data-fix="${esc(c.sha)}" data-fix-path="${esc(r.fix.path)}" data-fix-hunk="${esc(r.fix.hunk || '')}" ${P.fixing || demo ? 'disabled' : ''} aria-label="Add to “${esc(c.subject)}”" title="Add to “${esc(c.subject)}”">${icon('Add01', 14)}</button>`}
      </li>`;
    };
    list = out.map((c, i) => `${ghosts(c).map((r) => ghostRow(c, r)).join('')}<li class="cmp-item is-out ${c.sha === P.fresh ? 'is-fresh' : ''} ${ghosts(c).length ? 'is-tied' : ''}" data-k="${c.sha}">
        <i class="cmp-dot" aria-hidden="true"></i>
        <span class="cmp-main"><span class="cmp-srow"><span class="cmp-subj" title="${esc(c.subject)}">${emojify(esc(c.subject))}</span>${(() => {
          const g = ghosts(c);
          if (g.length) { const w = g.length === 1 ? (g[0].fix.hunk ? '1 chunk' : '1 file') : `${g.length} files`; return `<i class="cmp-mark" title="Needs ${w}">${icon('Link01', 13)}</i>`; }
          return ''; // a heads-up says so once, in its own line under the commit
        })()}</span><span class="mono muted">${c.sha.slice(0, 7)}${c.files ? ` · ${c.files} file${c.files === 1 ? '' : 's'}` : ''} · ${ago(c.at)}</span></span>
        ${(() => {
          // what the ghost rows above don't cover: hard problems with nothing to add, then heads-ups
          const hard = (c.risks || []).filter((x) => !x.soft && !x.fix), soft = (c.risks || []).filter((x) => x.soft);
          let h = '';
          if (hard.length) h += `<span class="sp-why">${esc(cap(hard[0].why))}.${hard.length > 1 ? ` And ${hard.length - 1} more.` : ''}</span>`;
          if (soft.length) {
            const k = c.sha + '|soft';
            h += `<details class="cmp-why is-soft" data-why="${esc(k)}"${P.why.has(k) ? ' open' : ''}><summary>${icon('InformationCircle', 12)}<u>Heads-up</u>${icon('ArrowDown01', 11)}</summary>${soft.map((x) => `<p>${esc(cap(x.why))}.</p>`).join('')}</details>`;
          }
          return h;
        })()}
        ${i === 0 && c.undo && pd.canUndo && onCommitView() && !demo ? `<button class="text-btn sm" data-cmp-undo ${cs.busy ? 'disabled' : ''} title="Put this commit's changes back">Undo</button>` : ''}
      </li>`).join('');
    // Pushing is a big moment, so it's a hold, not a click: the bar charges, each commit lights up
    // from the oldest, and letting go early drains it back.
    const risky = out.filter((c) => c.safe === false).length;
    const missing = new Set(out.flatMap((c) => ghosts(c).map((r) => r.fix.path))).size;
    // One inset note: what's wrong, what it means, and one button that adds every missing piece.
    // Once the last one goes in, it turns green for a moment, then the footer is plain again.
    const needy = out.filter((c) => ghosts(c).length);
    const pieces = needy.reduce((s, c) => s + ghosts(c).length, 0);
    let verdict = '';
    if (needy.length) {
      const one = needy.length === 1, g1 = ghosts(needy[0]);
      const head = one ? `1 commit is missing ${g1.length === 1 ? (g1[0].fix.hunk ? 'a chunk' : 'a file') : 'files'}` : `${needy.length} commits are missing files`;
      const line = one ? `“${esc(needy[0].subject)}” needs ${g1.length === 1 ? (g1[0].fix.hunk ? '1 chunk' : '1 file') : `${g1.length} files`}.` : 'They work here, but not on GitHub yet.';
      const btn = pieces === 1 ? 'Add it' : pieces === 2 ? 'Add both' : `Add all ${pieces}`;
      verdict = `<div class="sp-sum"><i class="sp-sum-ic">${icon('Link01', 15)}</i><span class="sp-sum-tx"><b>${head}</b>${line}</span><button class="text-btn sm bordered" data-fix-all ${P.fixing || demo ? 'disabled' : ''}>${P.fixing === 'all' ? 'Adding…' : btn}</button></div>`;
    } else if (risky) {
      verdict = `<div class="sp-sum"><i class="sp-sum-ic">${icon('Link01', 15)}</i><span class="sp-sum-tx"><b>${risky === 1 ? '1 commit needs' : `${risky} commits need`} something you haven’t committed yet</b>Push anyway, or commit it first.</span></div>`;
    } else if (P.allIn && Date.now() - P.allIn < 5000) {
      verdict = `<div class="sp-sum is-ok"><i class="sp-sum-ic">${icon('Tick02', 14)}</i><span class="sp-sum-tx"><b>Every commit has what it needs</b>Safe to push.</span></div>`;
    }
    void missing;
    const total = verdict + `<div class="cmp-total"><span>Total</span><span class="mono">${tf} file${tf === 1 ? '' : 's'} · <b class="a">+${ta}</b> <b class="d">−${td}</b></span></div>`;
    if (remote) foot = total + (P.pushing
      ? `<button class="btn-primary cmp-push is-pushing is-approved" disabled>${icon('ArrowUp02', 15)}<span class="cmp-lbl">Pushing…</span></button>`
      : `<button class="btn-primary cmp-push" data-cmp-push ${cs.busy ? 'disabled' : ''} aria-label="Hold to push ${n} commit${n === 1 ? '' : 's'}"><i class="cmp-charge" aria-hidden="true"></i><span class="cmp-lbl"><span class="cmp-lbl-idle">${risky ? 'Hold to push anyway' : 'Hold to push'}</span><span class="cmp-lbl-hold">Keep holding…</span></span></button>`);
  }
  const html = `${sheet ? '' : `<header class="cmp-head">
      <div class="cmp-titles"><h3>${title}</h3>${sub ? `<p class="mono">${sub}</p>` : ''}</div>
      ${P.mode === 'run' ? '' : `<button class="icon-btn sm cmp-x" data-cmp-close aria-label="Close">${icon('Cancel01', 14)}</button>`}
      ${prog != null ? '<i class="cmp-prog" aria-hidden="true"></i>' : ''}</header>`}
    ${body ?? `<ol class="cmp-list scroll-fade">${list}</ol>`}
    ${foot ? `<footer class="cmp-foot">${foot}</footer>` : ''}`;
  // Nothing changed (several refreshes land after a commit): leave the DOM alone so running animations finish.
  if (!animate && !switched && html === panelEl.__html) return;
  // Same kind of list as before: patch it in place, so the list keeps its scroll, an open "Why?" and
  // the row under the pointer stay as they are. A different one (or the panel arriving) is drawn whole.
  const inPlace = !animate && !switched && !sheet && !!panelEl.firstElementChild;
  panelEl.__html = html;
  panelEl.classList.toggle('is-sheet', !!sheet);
  if (inPlace) patch(panelEl, html); else panelEl.innerHTML = html;
  if (P.fresh && P.freshShown === P.fresh) panelEl.querySelector('.cmp-item.is-fresh')?.classList.add('is-settled');
  if ((animate || switched) && P.fresh) P.freshShown = P.fresh; // it came in with the panel itself
  P.prog = prog;
  panelEl.dataset.rcpt = sheet ? sheet.id : '';
  if (sheet && sheet === stmt) openCard(sheet);
  else if (sheet && !sheet.printed) { sheet.printed = true; printReceipt(); }
  else if (sheet) panelEl.querySelector('.rcpt-stamp')?.classList.add('is-on');
  const bar = panelEl.querySelector('.cmp-prog');
  if (bar) { bar.style.transform = `scaleX(${prog})`; if (!calm()) bar.animate([{ transform: `scaleX(${prevProg})` }, { transform: `scaleX(${prog})` }], { duration: MS.smooth, easing: SLIDE }); }
  if (!calm()) {
    if (animate && arrives) panelEl.animate([{ transform: from == null ? 'translateX(100%)' : `translateX(${from}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: SLIDE, id: 'cmp-slide' });
    let n = 0;
    // A commit just made (hand over): its row opens a slot at the top, pushing the rows below down,
    // and slides out of the cart's left edge as the card slides off toward it. A thin green mark
    // on the edge shows where it came through.
    // (a later repaint redraws the row already settled, so its entrance never plays twice)
    const fresh = !animate && !switched && P.freshShown !== P.fresh ? panelEl.querySelector('.cmp-item.is-fresh') : null;
    if (fresh) {
      P.freshShown = P.fresh;
      // measure first, then start: reading the row's place after its height began to animate laid the panel out twice
      const h = fresh.offsetHeight, top = fresh.getBoundingClientRect().top - panelEl.getBoundingClientRect().top;
      fresh.style.overflow = 'hidden';
      fresh.animate([{ height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' }, { height: h + 'px' }], { duration: MS.smooth, easing: SLIDE, fill: 'backwards' }).finished.then(() => { fresh.style.overflow = ''; }, () => {});
      fresh.animate([{ opacity: 0, transform: 'translateX(-44px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: 40, easing: SLIDE, fill: 'backwards' });
      const slot = document.createElement('i');
      slot.className = 'cmp-slot';
      Object.assign(slot.style, { top: top + 6 + 'px', height: Math.max(12, h - 12) + 'px' });
      panelEl.append(slot);
      slot.animate([{ opacity: 0, transform: 'scaleY(.3)' }, { opacity: 1, transform: 'none', offset: .35 }, { opacity: 0, transform: 'none' }], { duration: 420, easing: 'ease-out', fill: 'both' }).finished.then(() => slot.remove(), () => slot.remove());
      setTimeout(sfxLand, 120);
    }
    // read every row's new place first, then start the animations
    const lis = fresh ? [] : [...panelEl.querySelectorAll('.cmp-item')];
    const tops = before.size ? lis.map((li) => (before.has(li.dataset.k) ? li.getBoundingClientRect().top : 0)) : [];
    for (const [i, li] of lis.entries()) {
      const was = before.get(li.dataset.k);
      if (was != null) {
        const dy = was - tops[i];
        if (Math.abs(dy) > 1) li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MS.smooth, easing: SLIDE });
      } else if ((animate || switched) && !li.classList.contains('is-fresh')) {
        li.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: MS.smooth, delay: (animate ? 120 : 30) + n++ * 35, easing: SLIDE, fill: 'backwards' });
      }
    }
  }
  // keep the new row marked for a moment, so a repaint right after a commit doesn't restart its entrance
  if (P.fresh && !P.freshT) P.freshT = setTimeout(() => { P.fresh = null; P.freshT = null; }, 1600);
}
let dragI = null;
function onPanelDrag(e) {
  const P = cs.panel; if (P.mode !== 'review') return;
  const li = e.target.closest?.('.cmp-item');
  if (e.type === 'dragstart') {
    dragI = +li.dataset.i; li.classList.add('is-drag'); e.dataTransfer.effectAllowed = 'move';
    // A clear card follows the pointer instead of the browser's faint copy of the row.
    const ghost = document.createElement('div');
    ghost.className = 'cm-ghost'; ghost.style.cssText = 'left:-9999px;top:-9999px;transform:none';
    ghost.innerHTML = `<span class="cm-ghost-grip"><i></i></span><span class="cm-ghost-name">${esc(li.querySelector('.cmp-subj')?.textContent || '')}</span>`;
    document.body.appendChild(ghost); e.dataTransfer.setDragImage(ghost, 18, 18); setTimeout(() => ghost.remove(), 0);
  }
  else if (e.type === 'dragover') { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; for (const x of panelEl.querySelectorAll('.cmp-item')) x.classList.toggle('is-over', x === li && +x.dataset.i !== dragI); }
  else if (e.type === 'drop') { e.preventDefault(); if (!li || dragI == null) return; const [g] = P.order.splice(dragI, 1); P.order.splice(+li.dataset.i, 0, g); dragI = null; paintPanel(); }
  else { dragI = null; for (const x of panelEl.querySelectorAll('.is-drag, .is-over')) x.classList.remove('is-drag', 'is-over'); paintPanel(); } // let go outside the list: nothing changed, so nothing is redrawn and the marks are lifted by hand
}
function onPanelClick(e) {
  const P = cs.panel, t = (q) => e.target.closest(q);
  let b;
  if (t('[data-cmp-close]') && curSheet()) return tearReceipt();
  if (t('[data-cmp-close]')) { if (P.mode === 'review') { P.mode = null; P.order = []; } P.pushed = null; if (demo) demo = null; else closedRepos.add(route.repo); paintPanel(); return onCommitView() ? draw() : undefined; }
  if ((b = t('[data-stmt-week]')) && stmt) { b.disabled = true; return openStatement(!stmt.last, stmt); }
  if ((b = t('[data-rcpt-save]')) && curSheet()) {
    b.disabled = true;
    const sheet = curSheet();
    return Promise.resolve(sheet.ready || sheet).then(({ spec, best }) => shareSpec(spec, best)).then(({ copied }) => toast(copied ? 'Saved to Downloads and copied. Paste it into a post.' : 'Saved to Downloads'), (err) => toast(err.message, { type: 'error' })).finally(() => { b.disabled = false; });
  }
  if (t('[data-cmp-cancel]')) { P.mode = null; P.order = []; paintPanel(); return draw(); }
  if (t('[data-cmp-go]')) return makeAll();
  if ((b = t('[data-cmp-merge]'))) {
    const i = +b.dataset.cmpMerge; const [g] = P.order.splice(i, 1);
    P.order[i - 1].files.push(...g.files); cs.groups = cs.groups.filter((x) => x !== g);
    if (P.order.length < 2) { P.mode = null; P.order = []; }
    paintPanel(); return draw();
  }
  if ((b = t('[data-fix]'))) return addToCommit(b.dataset.fix, b.dataset.fixPath, b.dataset.fixHunk);
  if (t('[data-fix-all]')) return addAllMissing();
  if (t('[data-cmp-undo]')) {
    return run('undo', async () => {
      await api(`/api/changes/undo?repo=${encodeURIComponent(cs.repo)}`, {});
      toast('Undid the last commit. Its files are back in your changes.');
    });
  }
}

// Fold a file you haven't committed (or the one chunk that's needed) into a commit in the cart.
async function addToCommit(sha, path, hunk) {
  const repo = pd.repo, P = cs.panel;
  if (!repo || P.fixing) return;
  P.fixing = sha + '|' + path; paintPanel();
  try {
    const r = await api(`/api/changes/fixup?repo=${encodeURIComponent(repo)}`, { sha, path, hunk: hunk || undefined });
    P.fixing = null;
    try { if (!calm()) sfxTick(0); } catch {}
    toast(`Added ${path.split('/').pop()} to “${r.subject}”`, { type: 'success', action: 'Undo', onAction: async () => {
      try { await api(`/api/changes/fixup-undo?repo=${encodeURIComponent(repo)}`, {}); toast('Put back as it was'); } catch (e) { toast(e.message, { type: 'error' }); }
      await refreshOutgoing();
      if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
    } });
  } catch (e) { P.fixing = null; toast(e.message, { type: 'error' }); }
  await refreshOutgoing();
  markAllIn();
  if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
}
// Nothing missing any more: the footer note turns green for a moment.
function markAllIn() {
  const P = cs.panel;
  if ((pd.outgoing?.commits || []).some((c) => (c.risks || []).some((r) => !r.soft && r.fix))) return;
  P.allIn = Date.now(); paintPanel();
  setTimeout(() => paintPanel(), 5100);
}
// "Add both": fold every missing piece in, one at a time (each one rewrites the commits after it,
// so the list is read again between them). Stops at the first one that can't go in.
async function addAllMissing() {
  const repo = pd.repo, P = cs.panel;
  if (!repo || P.fixing) return;
  P.fixing = 'all'; paintPanel();
  let n = 0, err = null, last = null;
  for (let i = 0; i < 12; i++) {
    const c = (pd.outgoing?.commits || []).find((x) => (x.risks || []).some((r) => !r.soft && r.fix));
    if (!c) break;
    const r = c.risks.find((x) => !x.soft && x.fix);
    try {
      const res = await api(`/api/changes/fixup?repo=${encodeURIComponent(repo)}`, { sha: c.sha, path: r.fix.path, hunk: r.fix.hunk || undefined });
      last = { path: r.fix.path, subject: res.subject }; n++;
    } catch (e) { err = e; break; }
    await refreshOutgoing();
    if (pd.repo !== repo) break;
  }
  P.fixing = null;
  try { if (n && !calm()) sfxTick(0); } catch {}
  if (err) toast(n ? `Added ${n}, then: ${err.message}` : err.message, { type: 'error' });
  else if (n) toast(n === 1 ? `Added ${last.path.split('/').pop()} to “${last.subject}”` : `Added all ${n} missing pieces`, { type: 'success' });
  await refreshOutgoing();
  markAllIn();
  if (onCommitView() && cs.repo === repo) loadChanges(cs.repo, { keep: true });
}
