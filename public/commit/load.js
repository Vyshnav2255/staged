// Reading a repo's changes from the server, ahead of time or again, and starting the redraw.
import { api } from '../ui.js';
import { formatFor, cs, host, ctx } from './state.js';
import { restore, adoptGroups, mergeFiles } from './plan.js';
import { draw, setPaintedNode } from './cards.js';
import { pd } from './panel.js';

// hold: read and apply the changes but leave the painting to the caller (a focus refresh paints the
// whole page once when the repos are read too).
export async function loadChanges(repo, { keep, hold } = {}) {
  const same = cs.repo === repo;
  // A read started ahead of time (switching repo onto the Commit tab) is used instead of a new one.
  // If it has already landed, the cards draw straight away: no skeleton, no second animation.
  const early = !keep && pre?.repo === repo && Date.now() - pre.at < 5000 ? pre : null;
  if (early || pre?.repo !== repo) pre = null;
  const ready = early && early.data ? early : null;
  cs.repo = repo;
  cs.loading = !same || !cs.data;
  if (!same) { setPaintedNode(null); cs.data = null; cs.groups = []; cs.off.clear(); cs.open.clear(); cs.bodyOpen.clear(); cs.hunksOff.clear(); cs.hunkOpen.clear(); cs.panel = { mode: null, order: [], state: new Map(), pushed: null, fresh: null }; cs.banner = null; cs.error = ''; }
  if (!ready && (!hold || cs.loading)) draw();
  try {
    const data = ready ? ready.data : early ? await early.p.then(() => { if (early.err) throw early.err; return early.data; }) : await api(`/api/changes?repo=${encodeURIComponent(repo)}`);
    if (cs.repo !== repo) return;
    cs.data = data;
    if (pd.repo === repo) Object.assign(pd, { branch: data.branch, canUndo: data.canUndo, outgoing: data.outgoing, at: Date.now() });
    cs.format = formatFor(repo, data.grouping?.style?.format);
    cs.files = new Map(data.files.map((f) => [f.path, f]));
    let restored = false;
    if (keep && cs.groups.length) mergeFiles(data.files);
    else if (!(restored = restore(repo, data.files))) adoptGroups(data.groups);
    cs.error = '';
  } catch (e) {
    cs.error = e.message;
  }
  cs.loading = false;
  if ((!same || !keep) && !ready) intro();
  if (!hold) draw();
}
// Start reading a repo's changes before its Commit tab shows, so the page can switch once, cards and all.
let pre = null;
export function prefetchChanges(repo) {
  if (cs.repo === repo && cs.data) return Promise.resolve();
  if (pre?.repo === repo) return pre.p;
  const me = { repo, at: Date.now() };
  me.p = api(`/api/changes?repo=${encodeURIComponent(repo)}`).then((d) => { me.data = d; }, (e) => { me.err = e; });
  pre = me;
  return me.p;
}
// Cards rise in one after another only when a repo's changes first show up, not on every redraw.
let introT;
function intro() { host?.classList.add('is-intro'); clearTimeout(introT); introT = setTimeout(() => host?.classList.remove('is-intro'), 900); }

// One re-read at a time: a second ask while one is out shares it instead of reading (and painting) again.
let rereading = null;
export function refreshCommit({ hold } = {}) {
  if (!(host && ctx && ctx.repo !== 'all' && cs.repo === ctx.repo && !cs.busy)) return Promise.resolve();
  if (rereading) return rereading;
  rereading = loadChanges(ctx.repo, { keep: true, hold }).finally(() => { rereading = null; });
  return rereading;
}
