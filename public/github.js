// "Put on GitHub" in a local repo's header: makes the repo on GitHub and connects it. With gh signed
// in it's one click. Otherwise GitHub's own new-repo page opens filled in, and staged connects the
// repo the moment it exists there, then sends your commits up.
import { icon } from './icons.js';
import { esc, api, toast } from './ui.js';
import { leave } from './motion.js';

let menu = null, waiting = null;
export const githubButton = () => `${icon('Github', 16)}<span>Put on GitHub</span>`;
export function closeGithub() {
  if (!menu) return;
  const m = menu; menu = null;
  m.opener?.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', outside, true); removeEventListener('keydown', onKey, true);
  leave(m);
}
const outside = (e) => { if (menu && !menu.contains(e.target) && !menu.opener.contains(e.target)) closeGithub(); };
const onKey = (e) => { if (e.key === 'Escape' && menu) { e.stopPropagation(); const o = menu.opener; closeGithub(); o.focus(); } };

function finished(repo, r, onDone) {
  waiting = null;
  if (r.commits && !r.pushed && r.pushError) { toast(`${repo} is connected to GitHub, but sending your commits failed: ${r.pushError}`, { ms: 9000, type: 'error' }); closeGithub(); onDone && onDone(r); return; }
  const said = r.pushed ? `${repo} is on GitHub, with your ${r.commits === 1 ? 'commit' : `${r.commits} commits`}.` : r.commits ? `${repo} is connected to GitHub. Push from the cart when you’re ready.` : `${repo} is connected to GitHub. Make a first commit, then push it from the cart.`;
  toast(said, { type: 'success', action: 'Open', onAction: () => open(r.url, '_blank', 'noopener') });
  closeGithub(); onDone && onDone(r);
}
// Asks every few seconds (and right away when you come back to staged) until the GitHub repo exists.
function watch(repo, body, onDone, paint) {
  const w = waiting = { repo, page: body.page, until: Date.now() + 10 * 60 * 1000 };
  const tick = async () => {
    if (waiting !== w) return;
    if (Date.now() > w.until) { waiting = null; paint && paint('gave-up'); return; }
    try {
      const r = await api(`/api/x/github?repo=${encodeURIComponent(repo)}`, { ...body, act: 'connect' });
      if (r.connected) return finished(repo, r, onDone);
      w.problem = r.problem || ''; paint && paint();
    } catch (e) { waiting = null; toast(e.message, { type: 'error' }); return; }
    w.t = setTimeout(tick, 3000);
  };
  w.kick = () => { clearTimeout(w.t); tick(); };
  addEventListener('focus', () => waiting === w && w.kick(), { once: true });
  w.t = setTimeout(tick, 2500);
}

export function openGithub(btn, repo, onDone) {
  if (menu?.opener === btn) return closeGithub();
  closeGithub();
  const m = menu = document.createElement('div');
  m.className = 'cm-menu gh-menu'; m.setAttribute('role', 'dialog'); m.opener = btn;
  btn.setAttribute('aria-expanded', 'true');
  let priv = true, info = null, first = true;
  const firstRow = () => (info && !info.commits && info.files ? `<label class="gh-first"><input type="checkbox" data-gh-first ${first ? 'checked' : ''}><span>Send the ${info.files === 1 ? 'file' : `${info.files} files`} in this folder as the first commit</span></label>` : '');
  const form = () => `<div class="nr-head"><b>Put ${esc(repo)} on GitHub</b><span>staged makes the repo there and connects it. Your commits go up with it.</span></div>
    <label class="gh-field"><span>Name</span><input data-gh-name value="${esc(repo)}" spellcheck="false" autocomplete="off"></label>
    <div class="gh-vis" role="radiogroup"><button role="radio" aria-checked="${priv}" data-gh-vis="1">${icon('SquareLock02', 14)}Private</button><button role="radio" aria-checked="${!priv}" data-gh-vis="0">${icon('Globe02', 14)}Public</button></div>
    ${firstRow()}
    <button class="btn-primary gh-go" data-gh-go>${icon('Github', 15)}Make it on GitHub</button>`;
  const wait = (state) => `<div class="nr-head"><b>${state === 'gave-up' ? 'Still not on GitHub' : 'Finish on GitHub'}</b><span>${state === 'gave-up' ? 'staged stopped looking. Make the repo on the page, then try again.' : 'GitHub’s page is open and filled in. Click Create repository there, and staged connects it here by itself.'}</span></div>
    ${state === 'gave-up' ? '' : `<div class="gh-wait"><i class="gh-spin" aria-hidden="true"></i><span>Waiting for GitHub…</span></div>`}
    ${waiting?.problem ? `<p class="gh-problem">${icon('Alert02', 13)}<span>Found nothing yet: ${esc(waiting.problem)}.</span></p>` : ''}
    <div class="nr-foot gh-foot">${waiting?.page ? `<a class="text-btn" href="${esc(waiting.page)}" target="_blank" rel="noopener">${icon('Github', 14)}Open GitHub’s page</a>` : ''}<button class="text-btn" data-gh-check>${icon('Refresh01', 14)}${state === 'gave-up' ? 'Try again' : 'Check now'}</button></div>`;
  m.innerHTML = waiting?.repo === repo ? wait() : form();
  document.body.appendChild(m);
  const r = btn.getBoundingClientRect(), w = 320;
  Object.assign(m.style, { width: w + 'px', left: Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px', top: r.bottom + 6 + 'px' });
  addEventListener('pointerdown', outside, true); addEventListener('keydown', onKey, true);
  m.querySelector('[data-gh-name]')?.select();
  // A repo with no commits yet: offer to send what's in the folder, so GitHub doesn't end up empty.
  if (!(waiting?.repo === repo)) api(`/api/x/github?repo=${encodeURIComponent(repo)}`, { act: 'info' }).then((i) => {
    info = i;
    // Only the one new row goes in. Drawing the whole form again dropped the focus and the selection in the name box.
    const go = menu === m ? m.querySelector('[data-gh-go]') : null;
    if (go && !m.querySelector('[data-gh-first]')) go.insertAdjacentHTML('beforebegin', firstRow());
  }, () => {});
  // The wait screen is asked to paint every few seconds; it is only drawn again when it says something
  // new, so the spinner turns evenly instead of starting over on every check.
  let waitHtml = '';
  const paint = (state) => { if (menu !== m) return; const h = wait(state); if (h !== waitHtml || !m.querySelector('[data-gh-check]')) { m.innerHTML = h; waitHtml = h; } };
  const start = async () => {
    const name = m.querySelector('[data-gh-name]')?.value.trim() || repo;
    m.classList.add('is-busy');
    // Open the tab now, while the click still counts: a tab opened after waiting on the server gets
    // blocked as a pop-up (Safari always does).
    const tab = open('about:blank', '_blank');
    try {
      first = !!m.querySelector('[data-gh-first]')?.checked;
      const res = await api(`/api/x/github?repo=${encodeURIComponent(repo)}`, { act: 'start', name, private: priv, firstCommit: first });
      if (res.connected) { tab?.close(); return finished(repo, res, onDone); }
      if (tab) { tab.opener = null; tab.location.href = res.page; } else open(res.page, '_blank', 'noopener');
      watch(repo, { name, owner: res.owner, page: res.page, firstCommit: first }, onDone, paint); paint();
    } catch (e) { tab?.close(); toast(e.message, { type: 'error' }); } finally { m.classList.remove('is-busy'); }
  };
  m.addEventListener('click', (e) => {
    const v = e.target.closest('[data-gh-vis]');
    if (v) { priv = v.dataset.ghVis === '1'; for (const b of m.querySelectorAll('[data-gh-vis]')) b.setAttribute('aria-checked', String(b === v)); return; }
    if (e.target.closest('[data-gh-go]')) return start();
    if (e.target.closest('[data-gh-check]')) { if (waiting?.repo === repo) waiting.kick(); else { m.innerHTML = form(); } }
  });
  m.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-gh-name]')) start(); });
}
