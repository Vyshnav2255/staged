// The branch switcher in a repo's header: find, switch, make, rename, delete and publish branches.
// Switching keeps your uncommitted work with you when git can; when it can't, nothing changes and you're told why.
import { icon } from './icons.js';
import { esc, api, toast, ago, confirmDialog } from './ui.js';
import { leave, MS, EASE } from './motion.js';

let menu = null;

export const branchButton = (name) => `<button class="br-pick" data-branch-pick title="Switch or make a branch" aria-haspopup="menu">${icon('GitBranch', 13)}<span>${esc(name)}</span>${icon('ArrowDown01', 12)}</button>`;

export function closeBranchMenu() {
  if (!menu) return;
  const m = menu; menu = null;
  m.opener?.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', outside, true); removeEventListener('keydown', onKey, true);
  leave(m);
}
const outside = (e) => { if (menu && !menu.contains(e.target) && !menu.opener.contains(e.target)) closeBranchMenu(); };
const onKey = (e) => { if (e.key === 'Escape' && menu && !e.target.closest?.('[data-rename]')) { e.stopPropagation(); const o = menu.opener; closeBranchMenu(); o.focus(); } };

export async function openBranchMenu(btn, repo, onChange) {
  if (menu?.opener === btn) return closeBranchMenu();
  closeBranchMenu();
  const m = menu = document.createElement('div');
  m.className = 'cm-menu br-menu'; m.setAttribute('role', 'menu'); m.opener = btn;
  btn.setAttribute('aria-expanded', 'true');
  m.innerHTML = `<label class="br-find">${icon('Search01', 14)}<input data-q placeholder="Find or make a branch" spellcheck="false" autocomplete="off"></label><div class="br-list" data-list><div class="mn-sk sk-box" aria-busy="true">${[52, 38, 46].map((w) => `<div class="sk-row"><i class="sk sk-ic"></i><i class="sk" style="width:${w}%"></i></div>`).join('')}</div></div><div class="br-foot" data-foot hidden></div>`;
  document.body.appendChild(m);
  const place = () => {
    const r = btn.getBoundingClientRect(), w = 300, x = r.left + 7; // the button text sits on the page column, and so does the menu edge
    Object.assign(m.style, { width: w + 'px', left: Math.max(12, Math.min(x, innerWidth - w - 12)) + 'px', top: r.bottom + 6 + 'px' });
  };
  place();
  addEventListener('pointerdown', outside, true); addEventListener('keydown', onKey, true);
  const q = m.querySelector('[data-q]'); q.focus();

  let st = null, renaming = '';
  const busy = (on) => m.classList.toggle('is-busy', on);
  const act = async (body, said) => {
    busy(true);
    try {
      const r = await api(`/api/x/branch?repo=${encodeURIComponent(repo)}`, body);
      st = r; if (said) toast(said(r));
      onChange && onChange(r);
      return r;
    } catch (e) {
      toast(e.message, { type: 'error' });
      throw e;
    } finally { busy(false); }
  };

  const draw = () => {
    if (!st || menu !== m) return;
    const term = q.value.trim(), low = term.toLowerCase();
    const local = st.branches.filter((b) => !b.remote);
    const localNames = new Set(local.map((b) => b.name));
    const short = (b) => b.name.replace(/^[^/]+\//, '');
    const remoteOnly = st.branches.filter((b) => b.remote && !b.bot && !localNames.has(short(b)));
    const hit = (b) => !low || b.name.toLowerCase().includes(low);
    const byDate = (a, b) => (b.current - a.current) || (Date.parse(b.date) - Date.parse(a.date));
    const age = (b) => b.date ? esc(ago(Date.parse(b.date))) : '';
    const row = (b, remote) => {
      const name = remote ? short(b) : b.name;
      if (renaming === b.name) return `<div class="br-row is-edit"><span class="br-edit-ic">${icon('PencilEdit02', 13)}</span><input data-rename="${esc(b.name)}" value="${esc(b.name)}" spellcheck="false" aria-label="New name for ${esc(b.name)}"><span class="br-key">Enter</span></div>`;
      return `<div class="br-row${b.current ? ' is-current' : ''}${b.merged && !b.current ? ' is-merged' : ''}" title="${esc(b.subject || '')}">
        <button class="br-go" role="menuitem" data-sw="${esc(name)}" ${b.current ? 'aria-current="true"' : ''}>
          <span class="cm-menu-ic">${icon(b.current ? 'Tick02' : 'GitBranch', 14)}</span><span class="br-name">${esc(name)}</span><span class="br-age">${age(b)}</span>
        </button>
        ${remote ? `<span class="br-tools"><button class="icon-btn is-danger" data-del-remote="${esc(b.name)}" title="Delete ${esc(name)} on ${esc(b.name.split('/')[0])}">${icon('Delete02', 13)}</button></span>` : b.current ? '' : `<span class="br-tools"><button class="icon-btn" data-ren="${esc(b.name)}" title="Rename ${esc(b.name)}">${icon('PencilEdit02', 13)}</button><button class="icon-btn is-danger" data-del="${esc(b.name)}" title="Delete ${esc(b.name)}">${icon('Delete02', 13)}</button></span>`}
      </div>`;
    };
    const mine = local.filter(hit).sort(byDate), theirs = remoteOnly.filter(hit).sort(byDate);
    const open = mine.filter((b) => b.current || !b.merged), done = mine.filter((b) => !b.current && b.merged);
    const make = term && !localNames.has(term) && !remoteOnly.some((b) => short(b) === term);
    m.querySelector('[data-list]').innerHTML =
      (make ? `<button class="br-make" role="menuitem" data-make="${esc(term)}"><span class="cm-menu-ic">${icon('Add01', 14)}</span><span>Make <b>${esc(term)}</b> from ${esc(st.current)}</span></button>` : '')
      + open.map((b) => row(b, false)).join('')
      + (done.length ? `<p class="cm-menu-h muted br-sec">Already in ${esc(st.current)}</p>${done.map((b) => row(b, false)).join('')}` : '')
      + (theirs.length ? `<p class="cm-menu-h muted br-sec">On ${esc((theirs[0].name.split('/')[0]))}</p>${theirs.map((b) => row(b, true)).join('')}` : '')
      + (!make && !mine.length && !theirs.length ? `<div class="br-empty">No branch called “${esc(term)}”</div>` : '');
    const enter = term && (m.querySelector('.br-go:not([aria-current])') || m.querySelector('[data-make]'));
    if (enter) { const slot = enter.querySelector('.br-age'), key = '<span class="br-key">Enter</span>'; if (slot) slot.outerHTML = key; else enter.insertAdjacentHTML('beforeend', key); }
    const foot = m.querySelector('[data-foot]');
    foot.hidden = !st.unpublished;
    foot.innerHTML = st.unpublished ? `<span>${esc(st.current)} is only on this Mac</span><button class="text-btn bordered" data-publish-branch>${icon('CloudUpload', 13)}Publish</button>` : '';
    m.querySelector('[data-rename]')?.focus();
  };

  try {
    const s = await api(`/api/x/state?repo=${encodeURIComponent(repo)}`);
    st = { ...s, current: s.branches.find((b) => b.current)?.name || '' };
    // The list replaces the loading rows: the menu eases to its real height instead of jumping to it.
    const h0 = parseFloat(getComputedStyle(m).height);
    draw();
    const h1 = parseFloat(getComputedStyle(m).height), list = m.querySelector('[data-list]');
    if (menu === m && Math.abs(h1 - h0) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      m.style.overflow = list.style.overflow = 'hidden';
      const done = () => { m.style.overflow = list.style.overflow = ''; };
      m.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: MS.snap, easing: EASE.snap }).finished.then(done, done);
    }
  } catch (e) { m.querySelector('[data-list]').innerHTML = `<div class="br-empty">${esc(e.message)}</div>`; }

  q.addEventListener('input', draw);
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); m.querySelector('.br-make, .br-go')?.focus(); }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // a branch that matches wins; with none, Enter makes the typed one
    (m.querySelector('.br-go:not([aria-current])') || m.querySelector('[data-make]'))?.click();
  });
  m.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || e.target === q) return;
    const items = [...m.querySelectorAll('.br-make, .br-go')], i = items.indexOf(document.activeElement);
    if (i < 0) return; e.preventDefault();
    (e.key === 'ArrowDown' ? items[i + 1] : items[i - 1] || q)?.focus();
  });
  m.addEventListener('keydown', async (e) => {
    const inp = e.target.closest?.('[data-rename]'); if (!inp) return;
    if (e.key === 'Escape') { e.stopPropagation(); renaming = ''; draw(); q.focus(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const to = inp.value.trim(), from = inp.dataset.rename;
    renaming = '';
    if (to && to !== from) await act({ act: 'rename', name: from, to }, () => `Renamed ${from} to ${to}`).catch(() => {});
    draw(); q.focus();
  });
  const delRemote = async (full, sure) => {
    const [rem, ...rest] = full.split('/'), br = rest.join('/');
    if (!sure && !(await confirmDialog({ title: `Delete ${esc(br)} on ${esc(rem)}?`, text: `This deletes the branch on ${esc(rem)} for everyone. Copies on this Mac stay.`, ok: `Delete on ${esc(rem)}`, danger: true }))) return;
    toast(`Deleting ${br} on ${rem}…`, { busy: true });
    await act({ act: 'delete-remote', name: full }, () => `Deleted ${br} on ${rem}`).then(draw, () => {});
  };
  m.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t || m.classList.contains('is-busy')) return;
    if (t.dataset.sw != null) {
      if (t.hasAttribute('aria-current')) return closeBranchMenu();
      await act({ act: 'switch', name: t.dataset.sw }, (r) => `On ${r.current} now`).then(closeBranchMenu, () => {});
    } else if (t.dataset.make != null) {
      await act({ act: 'create', name: t.dataset.make }, (r) => `Made ${r.current}. Your changes came with you.`).then(closeBranchMenu, () => {});
    } else if (t.dataset.ren != null) {
      renaming = t.dataset.ren; draw();
      const inp = m.querySelector('[data-rename]'); inp?.select();
    } else if (t.dataset.del != null) {
      const name = t.dataset.del;
      // Deleting here leaves the copy on the remote (it then shows under "On origin"): offer to delete that too.
      const twin = st.branches.find((b) => b.remote && !b.bot && b.name.replace(/^[^/]+\//, '') === name);
      const said = () => twin ? `Deleted ${name} on this Mac. It’s still on ${twin.name.split('/')[0]}.` : `Deleted ${name}`;
      const offer = () => { if (twin) toast(said(), { action: `Delete on ${twin.name.split('/')[0]} too`, onAction: () => delRemote(twin.name, true) }); };
      toast(`Deleting ${name}…`, { busy: true });
      try { await act({ act: 'delete', name }, said); draw(); offer(); }
      catch (err) {
        if (!/aren’t|aren't on any other branch/.test(err.message)) return;
        const go = await confirmDialog({ title: `Delete ${esc(name)} anyway?`, text: `${esc(name)} has commits that aren’t on any other branch. Deleting it loses them.`, ok: 'Delete anyway', danger: true });
        if (go) { toast(`Deleting ${name}…`, { busy: true }); await act({ act: 'delete', name, force: true }, said).then(() => { draw(); offer(); }, () => {}); }
      }
    } else if (t.dataset.delRemote != null) {
      await delRemote(t.dataset.delRemote);
    } else if (t.hasAttribute('data-publish-branch')) {
      await act({ act: 'publish' }, (r) => `Published ${r.current}`).then(draw, () => {});
    }
  });
}
