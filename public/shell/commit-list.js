// The list under the cards: commit rows, groups by week, releases that unfold, and the notes you can copy.
import { icon } from '../icons.js';
import { emojify } from '../fluent.js';
import { MS, EASE as M_EASE } from '../motion.js';
import { releasePanel, paintPending } from '../release.js';
import { esc, compact, ago, dShort, dLong, toast } from '../ui.js';
import { ART_NO_RELEASES, ART_NO_MATCH } from '../empty-art.js';
import { TYPES, TYPE_LABEL, NOTES_LABEL, DAY, dTime, weekStart, weekLabel, state, currentRepos } from './core.js';

// ---------- render: rows ----------
function mixBar(counts, w = 72) {
  const total = TYPES.reduce((s, t) => s + (counts[t] || 0), 0);
  if (!total) return '';
  let x = 0, out = '';
  const present = TYPES.filter((t) => counts[t]);
  present.forEach((t, i) => {
    const cw = (counts[t] / total) * w;
    const gap = 0;
    out += `<rect x="${x}" y="0" width="${Math.max(1, cw - gap)}" height="6" fill="var(--t-${t})"/><rect class="st-diag" x="${x}" y="0" width="${Math.max(1, cw - gap)}" height="6" fill="url(#st-diag)"/>`;
    x += cw;
  });
  const title = present.map((t) => `${TYPE_LABEL[t]} ${counts[t]}`).join(' · ');
  return `<svg class="mix" width="${w}" height="6" viewBox="0 0 ${w} 6" preserveAspectRatio="none"><title>${title}</title>${out}</svg>`;
}
function countTypes(list) {
  const c = {};
  for (const x of list) c[x.type] = (c[x.type] || 0) + 1;
  return c;
}

// Search matches are marked in lime, so you can see why a row is in the list.
export function hit(text) {
  const t = esc(text);
  if (!state.q || state.q.length < 2) return t;
  const q = esc(state.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t.replace(new RegExp(`(${q})`, 'gi'), '<mark class="q-hit">$1</mark>');
}

function row(c) {
  const showRepo = state.repo === 'all';
  const areas = c.areas.slice(0, 3).map((a, i) => `<span class="area${i ? ' is-more' : ''}">${esc(a)}</span>`).join('') + (c.areas.length > 3 ? `<span class="area is-more">+${c.areas.length - 3}</span>` : '');
  const d = new Date(c.t);
  const when = Date.now() - c.t < 6 * DAY ? ago(c.t) : dShort.format(d);
  const sha = c.sha.slice(0, 7);
  return `<div class="row" data-k="${esc(c.repo + ':' + c.sha)}">
    <span class="type ${c.guessed ? 'guessed' : ''}" style="--c:var(--t-${c.type})" title="${c.guessed ? 'Guessed from the message' : esc(c.mark || TYPE_LABEL[c.type])}"><span class="dot" style="background:var(--t-${c.type})"></span>${TYPE_LABEL[c.type]}</span>
    <span class="subject"><span class="subject-text">${emojify(hit(c.text || c.subject))}</span>${areas ? `<span class="areas">${areas}</span>` : ''}</span>
    ${showRepo ? `<span class="repo-tag">${esc(c.repo)}</span>` : ''}
    <span class="lines mono"><span class="a">+${compact(c.add)}</span> <span class="d">−${compact(c.del)}</span></span>
    ${c.url ? `<a class="sha mono" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.author)} · ${dLong.format(d)} ${dTime.format(d)}">${sha}</a>` : `<span class="sha mono" title="${esc(c.author)}">${sha}</span>`}
    <span class="when mono" title="${dLong.format(d)} ${dTime.format(d)}">${when}</span>
  </div>`;
}

const PAGE = 8;
function group(id, title, sub, commits, opts = {}) {
  const open = state.open.has(id);
  const shown = open ? commits : commits.slice(0, PAGE);
  const add = commits.reduce((s, c) => s + c.add, 0), del = commits.reduce((s, c) => s + c.del, 0);
  return `<section class="group" id="${id}">
    <div class="group-head">
      <span class="group-title">${esc(title)}</span>
      <span class="group-sub mono">${sub ? esc(sub) + ' · ' : ''}${commits.length} commit${commits.length === 1 ? '' : 's'} · +${compact(add)} −${compact(del)}</span>
      ${mixBar(countTypes(commits)).replace('class="mix"', 'class="group-mix"')}
    </div>
    ${shown.map(row).join('')}
    ${commits.length > PAGE ? `<div class="more"><button class="text-btn" data-toggle="${id}">${open ? 'Show less' : `Show ${commits.length - PAGE} more`}</button></div>` : ''}
  </section>`;
}

let notesSource = new Map();
export let featureIndex = new Map();
export function resetNotes() { notesSource = new Map(); }

export function renderWeek(list) {
  if (!list.length) return emptyState();
  const weeks = new Map();
  for (const c of list) {
    const k = weekStart(c.t);
    if (!weeks.has(k)) weeks.set(k, []);
    weeks.get(k).push(c);
  }
  let html = '';
  for (const [k, commits] of weeks) {
    const id = 'w' + k;
    notesSource.set(id, { title: weekLabel(k), commits });
    html += group(id, weekLabel(k), '', commits);
  }
  return html;
}

export function renderRelease(list) {
  const repos = currentRepos();
  const tagged = repos.filter((r) => r.tags.length);
  const panel = state.repo !== 'all' ? releasePanel(repos[0]) : '';
  if (panel) setTimeout(() => paintPending(repos[0]));
  if (!tagged.length) {
    if (panel) return panel;
    return `<div class="empty">${ART_NO_RELEASES}
      <h3>No releases yet</h3>
      <p>${state.repo === 'all' ? 'None of these repos has tags.' : `${esc(state.repo)} has no tags.`} Tag a commit when you ship and it shows up here as a release, with notes written from the commits since the last one.</p>
      ${state.repo === 'all' ? '' : '<p style="margin-top:10px"><code>git tag v0.1 &amp;&amp; git push --tags</code></p>'}
    </div>`;
  }
  const keep = new Set(list.map((c) => c.sha + c.repo));
  let html = panel, rows = '';
  const seenLatest = new Set();
  for (const r of tagged) {
    const sections = [];
    let cur = { name: 'Unreleased', date: null, commits: [] };
    for (const c of r.commits) {
      if (c.tags.length) {
        if (cur.commits.length || cur.name !== 'Unreleased') sections.push(cur);
        // Several tags on one commit: the newest is its own release with nothing new in it.
        const names = [...c.tags].sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
        for (const n of names.slice(0, -1)) sections.push({ name: n, date: c.t, commits: [], same: names[names.length - 1] });
        cur = { name: names[names.length - 1], date: c.t, commits: [] };
      }
      cur.commits.push(c);
    }
    sections.push(cur);
    for (const s of sections) {
      const commits = s.commits.filter((c) => keep.has(c.sha + c.repo));
      if (s.name === 'Unreleased') continue; // the panel above already says what's waiting
      if (!commits.length && !(s.same && !state.q && !state.off.size)) continue;
      const id = 'r' + hash(r.name + s.name);
      const title = (state.repo === 'all' ? r.name + ' ' : '') + s.name;
      const open = state.expanded.has(id) || (!!state.q && commits.length > 0); // a search opens the releases it found something in
      const isNew = s.name === 'Unreleased', latest = !isNew && !seenLatest.has(r.name);
      if (!isNew) seenLatest.add(r.name);
      notesSource.set(id, { title, commits });
      rows += `<div class="rl-item${open ? ' is-open' : ''}${isNew ? ' is-new' : ''}">
        <button class="rl-row" data-feat="${id}" aria-expanded="${open}" ${commits.length ? '' : 'disabled'}>
          <span class="rl-name">${esc(title)}</span>${latest ? '<span class="rl-badge mono">Latest</span>' : ''}
          <span class="rl-date mono">${s.date ? esc(dLong.format(s.date)) : ''}</span>
          ${commits.length ? icon('ArrowRight01', 14) : '<i></i>'}
        </button>
        ${open ? relBody(id, commits) : ''}
      </div>`;
    }
  }
  if (rows) html += `<div class="rl-list">${rows}</div>`;
  else if (state.q) html += emptyState();
  const untagged = repos.length - tagged.length;
  if (state.repo === 'all' && untagged) html += `<p class="note" style="margin-top:0">${untagged} other repos have no tags yet.</p>`;
  return html || emptyState();
}

const relBody = (id, commits) => `<div class="rl-body">${commits.map(row).join('')}<div class="more"><button class="text-btn" data-notes="${id}">${icon('Copy01', 14)}Copy notes</button></div></div>`;
// Opening or closing one release changes only that row: its commits unfold under it (and fold away faster),
// the arrow turns, and a second click mid-way turns it round from where it is. The rest of the page is not redrawn.
export function toggleRelease(btn) {
  const id = btn.dataset.feat, item = btn.closest('.rl-item'), src = notesSource.get(id);
  if (!item || !src) return false;
  const open = state.expanded.has(id) || (!!state.q && src.commits.length > 0); // same rule as renderRelease
  if (open === item.classList.contains('is-open')) return true;
  item.classList.toggle('is-open', open);
  btn.setAttribute('aria-expanded', open);
  let body = item.querySelector(':scope > .rl-body');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || !item.animate;
  // where it stands now, if it is already moving
  const moving = body?.__fold, at = moving ? getComputedStyle(body) : null;
  const from = at ? { height: at.height, opacity: at.opacity, paddingBottom: at.paddingBottom, borderTopWidth: at.borderTopWidth } : null;
  moving?.cancel();
  if (open && !body) { btn.insertAdjacentHTML('afterend', relBody(id, src.commits)); body = btn.nextElementSibling; }
  if (!body) return true;
  if (calm) { if (!open) body.remove(); return true; }
  const cs = getComputedStyle(body);
  const full = { height: body.offsetHeight + 'px', opacity: 1, paddingBottom: cs.paddingBottom, borderTopWidth: cs.borderTopWidth };
  const shut = { height: '0px', opacity: 0, paddingBottom: '0px', borderTopWidth: '0px' };
  body.style.overflow = 'hidden';
  const an = body.animate(open ? [from || shut, full] : [from || full, shut], open ? { duration: MS.quick, easing: M_EASE.quick } : { duration: MS.exit, easing: M_EASE.exit, fill: 'forwards' });
  body.__fold = an;
  an.onfinish = () => { body.__fold = null; body.style.overflow = ''; if (!open) body.remove(); };
  return true;
}

function emptyState() {
  return `<div class="empty">${ART_NO_MATCH}<h3>No commits match</h3><p>No commits in this range${state.q ? ' for that search' : ''}${state.off.size ? ' with those types hidden' : ''}.</p></div>`;
}
function hash(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }

// ---------- notes ----------
export function notes(id) {
  const src = notesSource.get(id);
  if (!src) return;
  let md = `## ${src.title}\n`;
  for (const t of TYPES) {
    const cs = src.commits.filter((c) => c.type === t);
    if (!cs.length) continue;
    md += `\n### ${NOTES_LABEL[t]}\n`;
    for (const c of cs) md += `- ${c.text || c.subject}${state.repo === 'all' ? ` (${c.repo})` : ''} \`${c.sha.slice(0, 7)}\`\n`;
  }
  navigator.clipboard.writeText(md).then(() => toast('Release notes copied'), () => toast('Couldn’t copy', { type: 'error' }));
}
