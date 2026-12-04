// "New repo" on Home: turns a plain folder into a git repo, right from the header. Folders inside your
// folders are listed; any other folder can be picked, and it's added to staged once git is on.
import { icon } from './icons.js';
import { esc, api, toast } from './ui.js';
import { leave } from './motion.js';
import { MINI_FOLDER } from './empty-art.js';

let menu = null;
export function closeNewRepo() {
  if (!menu) return;
  const m = menu; menu = null;
  m.opener?.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', outside, true); removeEventListener('keydown', onKey, true);
  leave(m);
}
const outside = (e) => { if (menu && !menu.contains(e.target) && !menu.opener.contains(e.target)) closeNewRepo(); };
const onKey = (e) => { if (e.key === 'Escape' && menu) { e.stopPropagation(); const o = menu.opener; closeNewRepo(); o.focus(); } };
const nameOf = (p) => p.replace(/\/+$/, '').split('/').pop();

export async function openNewRepo(btn, onDone) {
  if (menu?.opener === btn) return closeNewRepo();
  closeNewRepo();
  const m = menu = document.createElement('div');
  m.className = 'cm-menu nr-menu'; m.setAttribute('role', 'menu'); m.opener = btn;
  btn.setAttribute('aria-expanded', 'true');
  m.innerHTML = `<div class="nr-head"><b>Turn a folder into a repo</b><span>staged starts git in it. Your files stay as they are.</span></div><div class="nr-list" data-list><div class="mn-sk sk-box" aria-busy="true">${[56, 42, 50].map((w) => `<div class="sk-row"><i class="sk sk-ic"></i><i class="sk" style="width:${w}%"></i></div>`).join('')}</div></div><div class="nr-foot"><button class="text-btn" data-nr-pick>${icon('Folder01', 14)}Choose another folder…</button></div>`;
  document.body.appendChild(m);
  const r = btn.getBoundingClientRect(), w = 320;
  Object.assign(m.style, { width: w + 'px', left: Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px', top: r.bottom + 6 + 'px' });
  addEventListener('pointerdown', outside, true); addEventListener('keydown', onKey, true);

  const busy = (on) => m.classList.toggle('is-busy', on);
  const done = (name) => { toast(`${name} is a git repo now. Make its first commit from the Commit tab.`, { type: 'success' }); closeNewRepo(); onDone && onDone(name); };
  const draw = (info) => {
    if (menu !== m) return;
    const plain = info.plain || [], roots = (info.folders || []).filter((f) => f.kind === 'folder').map((f) => f.path);
    m.querySelector('[data-list]').innerHTML = plain.length
      ? plain.map((f) => `<button class="nr-row" role="menuitem" data-nr-init="${esc(f.path)}">${icon('Folder01', 15)}<span class="nr-name">${esc(f.name)}</span><span class="nr-path">${roots.length > 1 ? esc(f.path.replace(/\/[^/]+$/, '')) : ''}</span><span class="nr-go">Turn on git</span></button>`).join('')
      : `<div class="nr-empty">${MINI_FOLDER}<span>Every folder in ${esc(roots.join(', ') || 'your folders')} is a git repo already.</span></div>`;
    m.querySelector('[data-nr-init]')?.focus();
  };
  try { draw(await api('/api/repos/manage')); } catch (e) { toast(e.message, { type: 'error' }); closeNewRepo(); return; }

  m.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-nr-init]'), pick = e.target.closest('[data-nr-pick]');
    if (row) {
      busy(true);
      try { await api('/api/repos/manage', { action: 'init', path: row.dataset.nrInit }); done(nameOf(row.dataset.nrInit)); }
      catch (err) { toast(err.message, { type: 'error' }); } finally { busy(false); }
    } else if (pick) {
      busy(true);
      try {
        const p = await api('/api/repos/pick', { kind: 'new' });
        if (p.error) throw new Error(p.error);
        if (!p.path) return;
        await api('/api/repos/manage', { action: 'init', path: p.path, add: true });
        done(nameOf(p.path));
      } catch (err) { toast(err.message, { type: 'error' }); } finally { busy(false); }
    }
  });
}
