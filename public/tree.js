// Git tree: every branch, merge and tag, drawn as lanes that grow in when you open it.
import { icon } from './icons.js';
import { emojify } from './fluent.js';
import { esc, ago, dLong, api, copy, compact, reducedMotion, modal } from './ui.js';
import { MS, EASE } from './motion.js';
import { renameLast } from './commit-view.js';
import { ART_ERROR } from './empty-art.js';

const ROW = 36;      // row height
const LANE = 16;     // lane spacing
const PAD = 14.5;    // left padding inside the graph; the half pixel puts 1px lines and odd-sized squares on whole pixels
const LANE_COLORS = ['var(--lane-0)', 'var(--t-feature)', 'var(--t-ui)', 'var(--t-fix)', 'var(--t-refactor)', 'var(--t-perf)'];

const st = { repo: null, data: null, branches: null, all: true, limit: 300, open: null, hover: null, error: '' };
let host = null, ctx = null;
// What is on the page right now: the pieces of the last draw (so the next one only touches what changed)
// and the elements by row, so hovering never has to search the page for them.
let drawn = null;
const live = () => !!(drawn && host && drawn.wrap.isConnected && drawn.wrap.parentNode === host);

// Shown on Tree only when the repo has stashes. Branches live in the header menu.
function stashCard(s) {
  if (!s?.stashes?.length) return '';
  return `<section class="h-card t-branches">
    <div class="h-head"><h2>Stashes</h2><span class="mono muted">${s.stashes.length}</span></div>
    <div class="st-list">${s.stashes.map((x) => `<div class="st-row">
        <span class="st-name">${icon('Archive02', 14)}${esc(x.ref)}</span>
        <span class="muted t-ellipsis">${emojify(esc(x.msg))}</span>
        <span class="mono muted">${ago(Date.parse(x.date))}</span>
        <span><button class="text-btn" data-copycmd="git stash show -p ${esc(x.ref)}">${icon('Copy01', 13)}Show command</button></span>
      </div>`).join('')}</div>
  </section>`;
}

export function mountTree(el, context) {
  host = el; ctx = context;
  const seg = document.getElementById('scopeSeg');
  if (seg && !seg.dataset.treeBound) {
    seg.dataset.treeBound = '1';
    seg.addEventListener('click', (e) => { const b = e.target.closest('[data-scope]'); if (!b || !host || (b.dataset.scope === 'all') === st.all) return; st.all = b.dataset.scope === 'all'; st.open = null; syncScope(); load(true, true); });
  }
  syncScope();
  if (!host.dataset.treeBound) {
    host.addEventListener('click', onClick);
    host.addEventListener('mouseover', onOver);
    host.addEventListener('mouseleave', () => { clearTimeout(hoverT); setHover(null); }); // a trace still waiting to start must not light up after the pointer has gone
    host.dataset.treeBound = '1';
  }
  if (st.repo !== ctx.repo) {
    st.repo = ctx.repo; st.data = null; st.branches = null; st.open = null; st.limit = 300; st.hover = null; drawn = null;
    // Read ahead by the page switch (prefetchTree): draw the tree at once, with no loading line and no second paint.
    const early = pre?.repo === ctx.repo && pre.graph && Date.now() - pre.at < 5000 ? pre : null;
    pre = null;
    if (early) { st.data = early.graph; st.error = ''; st.branches = early.state; draw(false); if (!early.state) loadBranches(); }
    else { load(); loadBranches(); }
  }
  else draw(false);
}

// Called just before the page switches to a repo's Tree, so the switch lands on the finished tree.
let pre = null;
export function prefetchTree(repo) {
  if (st.repo === repo && st.data) return Promise.resolve();
  if (pre?.repo === repo && Date.now() - pre.at < 5000) return pre.p;
  const me = { repo, at: Date.now(), graph: null, state: null };
  const r = encodeURIComponent(repo);
  me.p = Promise.all([
    api(`/api/x/graph?repo=${r}&limit=300&all=${st.all ? 1 : 0}`).then((d) => { me.graph = d; }).catch(() => {}),
    api(`/api/x/state?repo=${r}`).then((x) => { me.state = x; }).catch(() => {}),
  ]);
  pre = me;
  return me.p;
}

// "All branches / This branch" sits in the top controls row, beside the view tabs.
function syncScope() {
  for (const b of document.querySelectorAll('#scopeSeg [data-scope]')) b.setAttribute('aria-selected', (b.dataset.scope === 'all') === st.all);
}

async function loadBranches() {
  const repo = st.repo;
  const s = await api(`/api/x/state?repo=${encodeURIComponent(repo)}`).catch(() => null);
  if (repo !== st.repo) return;
  st.branches = s; if (st.data) draw(false);
}
// keep: the tree on the page is this repo's (a scope switch, older commits, a rename), so it stays where it is
// until the new one is read. No loading line flashes in between and the page keeps its scroll position.
let loadSeq = 0;
async function load(animate = true, keep = false) {
  const seq = ++loadSeq, repo = st.repo;
  if (!(keep && live())) { host.innerHTML = '<div class="loading mono">Growing the tree…</div>'; drawn = null; }
  let data = null, error = '';
  try { data = await api(`/api/x/graph?repo=${encodeURIComponent(repo)}&limit=${st.limit}&all=${st.all ? 1 : 0}`); }
  catch (e) { error = e.message; }
  // a newer request (two quick clicks on the scope switch) or another repo has taken over
  if (seq !== loadSeq || repo !== st.repo) return;
  if (error) st.error = error; else { st.data = data; st.error = ''; }
  draw(animate);
}

function layout(commits) {
  const index = new Map(commits.map((c, i) => [c.sha, i]));
  const lanes = [];
  const rows = [];
  let maxW = 1;
  for (const c of commits) {
    let L = lanes.indexOf(c.sha);
    if (L < 0) { L = lanes.indexOf(null); if (L < 0) { L = lanes.length; lanes.push(null); } }
    for (let k = 0; k < lanes.length; k++) if (lanes[k] === c.sha) lanes[k] = null;
    const parentLanes = [];
    c.parents.forEach((p, pi) => {
      let pl = lanes.indexOf(p);
      if (pl < 0) {
        if (pi === 0 && lanes[L] === null) pl = L;
        else { pl = lanes.indexOf(null); if (pl < 0) { pl = lanes.length; lanes.push(null); } }
        lanes[pl] = p;
      }
      parentLanes.push(pl);
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    maxW = Math.max(maxW, lanes.length, L + 1);
    rows.push({ L, parentLanes });
  }
  const edges = [];
  commits.forEach((c, i) => {
    c.parents.forEach((p, pi) => {
      const j = index.has(p) ? index.get(p) : null;
      edges.push({ from: i, fromLane: rows[i].L, lane: rows[i].parentLanes[pi], to: j, merge: pi > 0 });
    });
  });
  return { rows, edges, width: maxW, index };
}

const x = (lane) => PAD + lane * LANE;
const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
function dayLabel(iso) {
  const d = new Date(iso); const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((t - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return dayFmt.format(d) + (d.getFullYear() !== t.getFullYear() ? ` '${String(d.getFullYear()).slice(2)}` : '');
}
// Rows are not all one height: a release is a taller milestone row. draw() fills these in.
const REL = ROW;     // a release row is an ordinary row: a version pill, then a rule to the date
let TOPS = [], HS = [], HT = 0;
const y = (row) => TOPS[row] + HS[row] / 2 + 0.5;

let edgeLen = 0;
function edgePath(e, total) {
  const x1 = x(e.fromLane), y1 = y(e.from), x2 = x(e.lane);
  const endRow = e.to === null ? total : e.to;
  const yEnd = e.to === null ? HT : y(e.to);
  const xEnd = e.to === null ? x2 : x2;
  // len: never shorter than the path (a curve is at most its control polygon), so the line can draw
  // in without measuring every path in the page.
  edgeLen = Math.ceil(yEnd - y1 + Math.abs(x2 - x1)) + 1;
  if (x1 === x2) return `M${x1},${y1} L${xEnd},${yEnd}`;
  // bend into the lane within the next row, then run straight
  const yb = Math.min(y1 + ROW, yEnd);
  const mid = (y1 + yb) / 2;
  let d = `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${yb}`;
  if (yb < yEnd) d += ` L${xEnd},${yEnd}`;
  void endRow;
  return d;
}

function refPills(refs, isHead) {
  const out = [];
  // Fewer pills: origin/HEAD only repeats origin's main branch, and a remote branch sitting on the same
  // commit as its local twin says "in sync", which the local pill's tooltip now says instead.
  const local = new Set(refs.filter((r) => !r.startsWith('tag: ') && r !== 'HEAD').map((r) => r.replace(/^HEAD -> /, '')).filter((r) => !r.includes('/')));
  const twin = (name) => refs.find((r) => r.includes('/') && !r.startsWith('tag: ') && r.slice(r.indexOf('/') + 1) === name);
  const tip = (name) => (twin(name) ? ` title="Same as ${esc(twin(name))}"` : '');
  for (const r of refs) {
    if (!r.startsWith('tag: ') && /^[^/]+\/HEAD$/.test(r)) continue;
    if (!r.startsWith('tag: ') && !r.startsWith('HEAD -> ') && r.includes('/') && local.has(r.slice(r.indexOf('/') + 1))) continue;
    if (r.startsWith('HEAD -> ')) out.push(`<span class="ref is-head"${tip(r.slice(8))}>${icon('GitBranch', 12)}${esc(r.slice(8))}</span>`);
    else if (r === 'HEAD') out.push(`<span class="ref is-head">HEAD</span>`);
    else if (r.startsWith('tag: ')) out.push(`<span class="ref is-tag">${icon('Tag01', 12)}${esc(r.slice(5))}</span>`);
    else if (r.includes('/')) out.push(`<span class="ref is-remote">${esc(r)}</span>`);
    else out.push(`<span class="ref"${tip(r)}>${icon('GitBranch', 12)}${esc(r)}</span>`);
  }
  void isHead;
  return out.join('');
}

function draw(animate) {
  if (!host || ctx.view !== 'tree') return;
  if (st.error) { host.innerHTML = `<div class="empty">${ART_ERROR}<h3>Couldn't read the tree</h3><p>${esc(st.error)}</p></div>`; drawn = null; return; }
  if (!st.data) return;
  // The page asks for a redraw on every refresh. When nothing the tree shows has changed (same history,
  // same stashes, same search, same minute for the "2h ago" labels), there is nothing to work out.
  const sig = [(ctx.q || '').trim(), st.limit, Math.floor(Date.now() / 60000)].join('\n');
  if (!animate && live() && drawn.data === st.data && drawn.branches === st.branches && drawn.sig === sig) { setOpen(st.open); return; }
  const { commits, head } = st.data;
  const q = (ctx.q || '').trim().toLowerCase();
  const { rows, edges, width } = layout(commits);
  const total = commits.length;
  const gw = PAD * 2 + (width - 1) * LANE;
  // A commit with a version tag is a release: a milestone on the line, with what went into it.
  const relAt = commits.map((c) => { const t = c.refs.find((r) => /^tag: v?\d/.test(r)); return t ? t.slice(5) : ''; });
  HS = commits.map((_, i) => (relAt[i] ? REL : ROW)); TOPS = []; HT = 0;
  HS.forEach((h, i) => { TOPS[i] = HT; HT += h; });
  const H = HT;
  const firstRel = relAt.findIndex(Boolean);
  const relInfo = (i) => {
    let j = i + 1; while (j < total && !relAt[j]) j++;
    const n = j - i - 1, open = j >= total && total >= st.limit;
    return { n, open };
  };
  const motion = animate && !reducedMotion();

  // The drawing is the same text whether or not it grows in: growing is a class on the graph (see below),
  // so a plain redraw that lands while the lines are still drawing leaves them alone.
  let paths = '';
  edges.forEach((e, k) => {
    const color = LANE_COLORS[e.lane % LANE_COLORS.length];
    const fade = e.to === null ? ' stroke-dasharray="3 4"' : '';
    const d = edgePath(e, total);
    paths += `<path class="edge" data-e="${k}" data-from="${e.from}" data-to="${e.to ?? ''}" d="${d}" stroke="${color}"${fade} style="--d:${Math.min(e.from * 8, 320)}ms;--len:${edgeLen}"/>`;
  });
  let nodes = '';
  commits.forEach((c, i) => {
    const L = rows[i].L;
    // One colour per line (branch), not per commit type: the emoji already says the type.
    const color = LANE_COLORS[L % LANE_COLORS.length];
    const isHead = c.sha === head;
    const merge = c.parents.length > 1;
    const tag = c.refs.some((r) => r.startsWith('tag: '));
    // Dots on the line: a thin ring for a commit, solid for a merge or a tag, a bigger green dot with
    // a soft ring for a release.
    const dot = (r, fill, extra = '') => `<circle cx="${x(L)}" cy="${y(i)}" r="${r}" fill="${fill}"${extra}/>`;
    const shape = relAt[i]
      ? dot(3.5, 'var(--logo-2)')
      : tag || merge
        ? dot(merge && !tag ? 2.5 : 3.5, color)
        : dot(4, 'var(--surface)', ` stroke="${color}" stroke-width="1"`);
    nodes += `<g class="node" data-row="${i}" style="--d:${Math.min(i * 8, 320) + 80}ms; transform-origin:${x(L)}px ${y(i)}px">
      ${isHead && !relAt[i] ? `<circle class="halo" cx="${x(L)}" cy="${y(i)}" r="8" fill="none" stroke="var(--ink)" stroke-width="1"/>${dot(4.5, 'var(--ink)')}` : shape}
    </g>`;
  });

  const dayKey = (c) => new Date(c.date).toDateString();
  // With only one author, the author column says nothing, so it goes.
  const oneAuthor = new Set(commits.map((c) => c.author)).size <= 1;
  // Search lights up the matching rows and dims the rest; the graph keeps every commit so the lines stay true.
  const hits = new Set();
  if (q) commits.forEach((c, i) => { if (c.subject.toLowerCase().includes(q) || c.sha.startsWith(q) || c.author.toLowerCase().includes(q) || c.refs.some((r) => r.toLowerCase().includes(q))) hits.add(i); });
  // A row is its classes and its contents, kept apart: a search mostly changes the classes (lit or dimmed),
  // and those are set on the row that is already there, so the change can fade. The open row and the traced
  // rows are marked on the elements afterwards (setOpen, the trace), so they never make a row differ.
  const list = commits.map((c, i) => {
    const newDay = i === 0 || dayKey(c) !== dayKey(commits[i - 1]);
    const hit = hits.has(i);
    if (relAt[i]) {
      const r = relInfo(i), ver = relAt[i].replace(/^v/, '');
      const plain = new RegExp(`^\\W*(released?|version|v)?\\s*v?${ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\W*$`, 'i').test(c.subject);
      const rest = c.refs.filter((x) => x !== 'tag: ' + relAt[i]);
      return { i, sha: c.sha, cls: `t-row is-release ${hit ? 'is-hit' : q ? 'is-dim' : ''} ${c.sha === head ? 'is-headrow' : ''}`, body: `
      <span class="t-subj t-rel"><span class="ref is-ver${i === firstRel ? ' is-latest' : ''}"${i === firstRel ? ' title="Latest release"' : ''}>v${esc(ver)}</span>${refPills(rest, c.sha === head)}${plain && !hit ? '' : `<span class="t-text">${emojify(hit ? markQ(c.subject, q) : esc(c.subject))}</span>`}<span class="t-rule"><span class="t-rel-n mono">${r.n ? `${r.n}${r.open ? '+' : ''} commit${r.n === 1 ? '' : 's'}` : 'Tagged on its own'}</span></span></span>
      ${oneAuthor ? '' : `<span class="t-author">${esc(c.author)}</span>`}
      <span class="t-when mono is-day" title="${dLong.format(new Date(c.date))}">${dayLabel(c.date)}</span>
      <span class="t-sha mono">${c.sha.slice(0, 7)}</span>
    ` };
    }
    return { i, sha: c.sha, cls: `t-row ${newDay && i ? 'day-start' : ''} ${hit ? 'is-hit' : q ? 'is-dim' : ''} ${c.sha === head ? 'is-headrow' : ''}`, body: `
      <span class="t-subj">${refPills(c.refs, c.sha === head)}<span class="t-text">${emojify(hit ? markQ(c.subject, q) : esc(c.subject))}</span></span>
      ${oneAuthor ? '' : `<span class="t-author">${esc(c.author)}</span>`}
      <span class="t-when mono ${newDay ? 'is-day' : ''}" title="${dLong.format(new Date(c.date))}">${newDay ? dayLabel(c.date) : ''}</span>
      <span class="t-sha mono">${c.sha.slice(0, 7)}</span>
    ` };
  });

  const next = {
    head: `${stashCard(st.branches)}
    ${q ? `<div class="t-bar">${`<span class="t-qbar mono">${hits.size ? `${hits.size} of ${total} commits match<button class="icon-btn sm" data-qjump="-1" title="Previous match" aria-label="Previous match">${icon('ArrowUp01', 14)}</button><button class="icon-btn sm" data-qjump="1" title="Next match" aria-label="Next match">${icon('ArrowDown01', 14)}</button>` : `No commits match “${esc(ctx.q.trim())}”${commits.length >= st.limit ? ` in the last ${total}` : ''}`}</span>`}</div>` : ''}`,
    svg: `<svg class="t-graph" width="${gw}" height="${H}" viewBox="0 0 ${gw} ${H}" aria-hidden="true">
        <g class="edges">${paths}</g><g class="nodes">${nodes}</g>
      </svg>`,
    rows: list,
    more: commits.length >= st.limit ? `<div class="more"><button class="text-btn bordered" data-more>Show ${Math.min(500, 2000 - st.limit)} older commits</button></div>` : '',
    gw, solo: oneAuthor, data: st.data, branches: st.branches, sig, edges,
  };
  paint(next, motion);

  // A new search scrolls to its first match.
  if (q && q !== st.qSeen && hits.size) { st.qAt = -1; jump(1); }
  st.qSeen = q;
}

const rowHtml = (r) => `<div class="${r.cls}" data-row="${r.i}" data-sha="${r.sha}">${r.body}</div>`;
// Put a draw on the page. The first time everything is written; after that only the pieces whose text
// changed are: the graph when the history did, single rows when a search lights them up, nothing at
// all when the page just refreshed. So the trace, the hover and the scroll position survive a redraw.
function paint(next, motion) {
  const old = live() ? drawn : null;
  let wrap, graphNew = true, rowsNew = true;
  if (!old) {
    host.innerHTML = `${next.head}
    <div class="t-wrap${next.solo ? ' is-solo' : ''}" style="--gw:${next.gw}px">
      ${next.svg}
      <div class="t-rows">${next.rows.map(rowHtml).join('')}</div>
    </div>
    ${next.more}`;
    wrap = host.querySelector(':scope > .t-wrap');
  } else {
    wrap = old.wrap;
    if (old.head !== next.head) { while (wrap.previousSibling) wrap.previousSibling.remove(); wrap.insertAdjacentHTML('beforebegin', next.head); }
    if (old.more !== next.more) { while (wrap.nextSibling) wrap.nextSibling.remove(); wrap.insertAdjacentHTML('afterend', next.more); }
    if (old.solo !== next.solo) wrap.classList.toggle('is-solo', next.solo);
    if (old.gw !== next.gw) wrap.style.setProperty('--gw', next.gw + 'px');
    if (old.svg !== next.svg || motion) wrap.querySelector('.t-graph').outerHTML = next.svg; else graphNew = false;
    const rowsEl = wrap.querySelector('.t-rows');
    if (old.rows.length !== next.rows.length) rowsEl.innerHTML = next.rows.map(rowHtml).join('');
    else {
      const changed = [];
      for (let i = 0; i < next.rows.length; i++) {
        const a = old.rows[i], b = next.rows[i];
        if (a.body !== b.body || a.sha !== b.sha) changed.push(i);
        else if (a.cls !== b.cls) {
          // same contents, other classes: keep the element (and what the trace and the search jump put on it)
          const el = old.rowEls[i], on = el.classList.contains('on'), cur = el.classList.contains('is-current');
          el.className = b.cls + (on ? ' on' : '') + (cur && b.cls.includes('is-hit') ? ' is-current' : '');
        }
      }
      if (!changed.length) rowsNew = false;
      else if (changed.length > next.rows.length / 2) rowsEl.innerHTML = next.rows.map(rowHtml).join('');
      else {
        const t = document.createElement('template');
        t.innerHTML = changed.map((i) => rowHtml(next.rows[i])).join('');
        const fresh = [...t.content.children];
        changed.forEach((i, k) => old.rowEls[i].replaceWith(fresh[k]));
      }
    }
  }
  // The same drawing means the same history (the lines are the parents), even when it was read again.
  const sameData = !!old && (old.data === next.data || old.svg === next.svg);
  if (old && !graphNew && old.at != null) old.nodeEls[old.at]?.classList.remove('at');
  if (old && !sameData && !rowsNew) for (const k of old.keep) old.rowEls[k]?.classList.remove('on');
  drawn = {
    ...next, wrap,
    rowEls: rowsNew ? [...wrap.querySelectorAll('.t-row')] : old.rowEls,
    nodeEls: graphNew ? [...wrap.querySelectorAll('.t-graph .node')] : old.nodeEls,
    edgeEls: graphNew ? [...wrap.querySelectorAll('.t-graph path.edge')] : old.edgeEls,
    // what the trace has lit: carried over while the history is the same, so new elements can be lit to match
    keep: sameData ? old.keep : new Set(), at: null, openEl: old ? old.openEl : null,
  };
  if (!sameData) { st.hover = null; wrap.classList.remove('is-tracing'); }
  else if (graphNew || rowsNew) {
    const { keep } = drawn;
    if (rowsNew) for (const k of keep) drawn.rowEls[k]?.classList.add('on');
    if (graphNew) {
      for (const k of keep) drawn.nodeEls[k]?.classList.add('on');
      drawn.edges.forEach((e, k) => { if (keep.has(e.from) && (e.to === null || keep.has(e.to))) drawn.edgeEls[k]?.classList.add('on'); });
    }
  }
  if (st.hover != null) { drawn.at = st.hover; drawn.nodeEls[st.hover]?.classList.add('at'); }
  setOpen(st.open);
  if (motion) grow(wrap.querySelector('.t-graph'));
}

// The lines draw in and the dots pop, once. When they have, the class comes off, so the dots are free
// to scale under the pointer again and the dashed tails of cut-off lines show as dashes.
function grow(svg) {
  svg.classList.add('is-growing');
  const once = svg.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity); // not HEAD's halo, which never ends
  Promise.allSettled(once.map((a) => a.finished)).then(() => svg.classList.remove('is-growing'));
}

// The row whose commit is open beside the page.
function setOpen(sha) {
  if (!drawn) return;
  const el = sha ? drawn.rowEls.find((r) => r.dataset.sha === sha) || null : null;
  if (drawn.openEl && drawn.openEl !== el) drawn.openEl.classList.remove('is-open');
  el?.classList.add('is-open');
  drawn.openEl = el;
}

function detailHtml(c, d) {
  const body = d ? d.message.split('\n').slice(1).join('\n').trim() : '';
  const files = d ? d.files : [];
  const add = files.reduce((s, f) => s + f.add, 0), del = files.reduce((s, f) => s + f.del, 0);
  return `<div class="t-detail">
    <div class="t-detail-title">${emojify(esc(c.subject))}</div>
    <div class="mono muted">${esc(c.author)} · ${dLong.format(new Date(c.date))}</div>
    <div class="t-detail-refs">${refPills(c.refs)}</div>
    ${body ? `<pre class="t-body">${esc(body)}</pre>` : ''}
    <div class="t-detail-tools">
      ${c.sha === st.data?.head ? `<button class="text-btn bordered" data-rename title="Change this commit's message, even after a push">${icon('PencilEdit02', 14)}Rename</button>` : ''}
      <button class="text-btn bordered" data-copysha="${c.sha}">${icon('Copy01', 14)}${c.sha.slice(0, 7)}</button>
      ${ctx.remote ? `<a class="text-btn bordered" href="${esc(ctx.commitUrl(c.sha))}" target="_blank" rel="noopener">${icon(ctx.host.icon, 14)}Open on ${esc(ctx.host.name)}</a>` : ''}
      ${c.parents.length > 1 ? `<span class="mono muted">merge of ${c.parents.length} lines</span>` : ''}
    </div>
    <div class="t-files-head mono muted">${d ? `${files.length} file${files.length === 1 ? '' : 's'} · <span class="a">+${compact(add)}</span> <span class="d">−${compact(del)}</span>` : '<i class="sk" style="display:inline-block;width:140px;vertical-align:middle"></i>'}</div>
    <div class="t-files">${files.slice(0, 120).map((f) => `<div class="t-file"><span class="cm-path"><span class="dir">${esc(f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '')}</span>${esc(f.path.split('/').pop())}</span><span class="lines mono"><span class="a">+${compact(f.add)}</span> <span class="d">−${compact(f.del)}</span></span></div>`).join('')}${files.length > 120 ? `<div class="muted mono">+${files.length - 120} more files</div>` : ''}</div>
  </div>`;
}

// ---------- hover: light up a commit's whole line of history ----------
// Who descends from whom, worked out once per history instead of on every hover.
const kin = new WeakMap();
function kinOf(data) {
  let k = kin.get(data);
  if (!k) {
    const { commits } = data;
    const index = new Map(commits.map((c, i) => [c.sha, i]));
    const parents = commits.map((c) => c.parents.map((p) => index.get(p)).filter((j) => j != null));
    const children = commits.map(() => []);
    parents.forEach((ps, i) => { for (const j of ps) children[j].push(i); });
    kin.set(data, (k = { parents, children }));
  }
  return k;
}
function lineage(i) {
  const { parents, children } = kinOf(st.data);
  const keep = new Set([i]);
  for (const next of [parents, children]) {
    const todo = [i];
    while (todo.length) { const k = todo.pop(); for (const j of next[k]) if (!keep.has(j)) { keep.add(j); todo.push(j); } }
  }
  return keep;
}
// Only what changes between two traces is touched: moving along one branch re-marks a single dot, and
// moving to another branch re-marks the rows that differ, not all of them.
function setHover(i) {
  if (!host || st.hover === i) return;
  if (!live() || drawn.data !== st.data || (i != null && !drawn.rowEls[i])) { st.hover = null; return; }
  st.hover = i;
  const { wrap, rowEls, nodeEls, edgeEls, edges, keep: prev } = drawn;
  if (drawn.at != null && drawn.at !== i) nodeEls[drawn.at]?.classList.remove('at');
  drawn.at = i;
  if (i == null) { wrap.classList.remove('is-tracing'); return; }
  const keep = lineage(i);
  for (const k of prev) if (!keep.has(k)) { rowEls[k]?.classList.remove('on'); nodeEls[k]?.classList.remove('on'); }
  for (const k of keep) if (!prev.has(k)) { rowEls[k]?.classList.add('on'); nodeEls[k]?.classList.add('on'); }
  const lit = (set, e) => set.has(e.from) && (e.to === null || set.has(e.to));
  for (let k = 0; k < edges.length; k++) { const on = lit(keep, edges[k]); if (on !== lit(prev, edges[k])) edgeEls[k]?.classList.toggle('on', on); }
  drawn.keep = keep;
  nodeEls[i]?.classList.add('at');
  wrap.classList.add('is-tracing');
}
let hoverT;
function onOver(e) {
  const r = e.target.closest('.t-row');
  clearTimeout(hoverT);
  hoverT = setTimeout(() => setHover(r ? +r.dataset.row : null), r ? 60 : 120);
}

function markQ(text, q) {
  const t = esc(text);
  if (q.length < 2) return t;
  return t.replace(new RegExp(`(${esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark class="q-hit">$1</mark>');
}
function jump(dir) {
  const rows = [...host.querySelectorAll('.t-row.is-hit')];
  if (!rows.length) return;
  st.qAt = ((st.qAt ?? -1) + dir + rows.length) % rows.length;
  const r = rows[st.qAt];
  r.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  for (const x of rows) x.classList.toggle('is-current', x === r);
}
async function onClick(e) {
  { const j = e.target.closest('[data-qjump]'); if (j) return jump(Number(j.dataset.qjump)); }
  const cc = e.target.closest('[data-copycmd]'); if (cc) return copy(cc.dataset.copycmd, 'Command copied');
  let b;
  if ((b = e.target.closest('[data-scope]'))) { st.all = b.dataset.scope === 'all'; st.open = null; return load(true, true); }
  if ((b = e.target.closest('[data-more]'))) { st.limit = Math.min(2000, st.limit + 500); return load(false, true); }
  if ((b = e.target.closest('[data-copysha]'))) return copy(b.dataset.copysha, 'Commit id copied');
  if ((b = e.target.closest('.t-row'))) {
    const sha = b.dataset.sha;
    const c = st.data.commits.find((x) => x.sha === sha);
    st.open = sha; setOpen(sha);
    const m = modal({ title: 'Commit', body: detailHtml(c, null), side: true, repo: st.repo, onClose: () => { if (st.open !== sha) return; st.open = null; setOpen(null); } });
    m.el.addEventListener('click', (ev) => {
      const cb = ev.target.closest('[data-copysha]'); if (cb) copy(cb.dataset.copysha, 'Commit id copied');
      // Only the newest commit can be renamed; the tree redraws with the new message once it's saved.
      if (ev.target.closest('[data-rename]')) { m.close(); renameLast(st.repo, () => load(false, true)); }
    });
    let d;
    try { d = await api(`/api/x/commit?repo=${encodeURIComponent(st.repo)}&sha=${sha}`); } catch (err) { d = { sha, message: c.subject + '\n\n' + err.message, files: [] }; }
    // Only what was waiting is filled in (the message body, the file count, the files): the title and the
    // buttons stay as they are, so nothing under the pointer is swapped and a selection survives.
    const body = m.el.querySelector('.modal-body');
    if (!body || !m.el.isConnected) return;
    const t = document.createElement('template');
    t.innerHTML = detailHtml(c, d);
    const fresh = [];
    const pre = t.content.querySelector('.t-body'), refs = body.querySelector('.t-detail-refs');
    if (pre && refs && !body.querySelector('.t-body')) { refs.after(pre); fresh.push(pre); }
    for (const sel of ['.t-files-head', '.t-files']) {
      const now = body.querySelector(sel), next = t.content.querySelector(sel);
      if (now && next) { now.replaceWith(next); fresh.push(next); }
    }
    if (!fresh.length) body.innerHTML = detailHtml(c, d);
    else if (!reducedMotion()) for (const el of fresh) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS.quick, easing: EASE.quick });
  }
}
