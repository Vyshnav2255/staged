// Everything the command palette can offer for what is typed.
import { openStatement, renameLast } from '../commit-view.js';
import { openMedia } from '../health.js';
import { showWeek } from '../today.js';
import { openRun, runCache, runCommand } from '../run.js';
import { openNotes, replayUpdate } from '../update.js';
import { soundOn, setSound } from '../sfx.js';
import { openRelease, openChangelog } from '../release.js';
import { ago, toast } from '../ui.js';
import { $, GLOBAL_VIEWS, isHome, state } from './core.js';
import { load, refreshRepoState, ctxFor, render, openSettings, openAbout, projectSettings, goHome } from './view.js';

export function paletteItems(q) {
  const items = [];
  const repos = state.data ? state.data.repos : [];
  const goRepo = (name, view) => () => { state.repo = name; if (view) state.view = view; else if (GLOBAL_VIEWS.includes(state.view)) state.view = 'week'; state.repoState = null; render(); refreshRepoState(); scrollTo({ top: 0 }); };
  items.push({ group: 'Go to', label: 'Home', hint: 'what is waiting, across every repo', run: goHome });
  items.push({ group: 'Actions', label: "Open this week's statement", hint: 'every push this week, added up', run: () => setTimeout(() => (isHome() ? showWeek() : openStatement()), 200) });
  items.push({ group: 'Actions', label: soundOn() ? 'Turn sounds off' : 'Turn sounds on', hint: 'commit and push sounds', run: () => { setSound(!soundOn()); toast(soundOn() ? 'Sounds on' : 'Sounds off'); } });
  items.push({ group: 'Go to', label: 'Settings', hint: 'Repos, sound, updates', run: () => openSettings() });
  items.push({ group: 'Actions', label: "What's new", hint: 'what changed in this version', run: () => setTimeout(openNotes, 200) });
  items.push({ group: 'Actions', label: 'Replay the last update', hint: 'watch the update screen again, nothing is installed', run: () => setTimeout(replayUpdate, 200) });
  if (state.repo !== 'all') {
    items.push({ group: 'Actions', label: 'Shrink media', hint: `${state.repo}: heavy images and videos`, run: () => setTimeout(() => openMedia(state.repo, ctxFor('week')), 200) });
    items.push({ group: 'Run', label: 'Run…', hint: `${state.repo}: all its commands`, run: () => setTimeout(() => openRun(state.repo), 200) });
    for (const c of runCache(state.repo)?.commands || []) items.push({ group: 'Run', label: `Run ${c.label}`, hint: c.cmd, run: () => { runCommand(state.repo, c.id); toast(`Running ${c.label}${c.kind === 'serve' ? '. The page opens when it’s ready.' : ''}`); } });
  }
  if (state.repo !== 'all') items.push({ group: 'Actions', label: 'Rename last commit', hint: `${state.repo}: change its message, even after a push`, run: () => setTimeout(() => renameLast(state.repo), 200) });
  if (state.repo !== 'all') items.push({ group: 'Go to', label: 'Project settings', hint: `${state.repo}: commit message style`, run: projectSettings });
  items.push({ group: 'Go to', label: 'README', hint: 'how staged works', run: () => { state.view = 'readme'; render(); scrollTo({ top: 0 }); } });
  items.push({ group: 'Go to', label: 'About', hint: 'who makes staged, and buy me a coffee', run: openAbout });
  for (const r of repos) items.push({ group: 'Repos', label: r.name, hint: r.dirty ? `${r.dirty} uncommitted` : r.last ? ago(r.last) : '', run: goRepo(r.name) });
  const views = [['week', 'Overview'], ['tree', 'Tree'], ['commit', 'Commit']];
  for (const [v, label] of views) items.push({ group: 'Views', label, hint: state.repo === 'all' ? '' : state.repo, run: () => { state.view = v; render(); } });
  const cur = repos.find((r) => r.name === state.repo);
  if (cur) {
    items.push({ group: 'Actions', label: `New release of ${cur.name}`, run: () => openRelease(cur, () => load(false)) });
    items.push({ group: 'Actions', label: `Write changelog for ${cur.name}`, run: () => openChangelog(cur, () => load(false)) });
    if (state.repoState?.ahead) items.push({ group: 'Actions', label: `Push ${cur.name}`, hint: `${state.repoState.ahead} to push`, boost: 1, run: () => $('#pushBtn').click() });
  }
  for (const r of repos.filter((x) => x.dirty)) items.push({ group: 'Actions', label: `Commit changes in ${r.name}`, hint: `${r.dirty} files`, run: goRepo(r.name, 'commit') });
  if (q.length >= 2) {
    let n = 0;
    for (const r of repos) for (const c of r.commits) {
      if (n >= 30) break;
      if (c.subject.toLowerCase().includes(q) || c.sha.startsWith(q)) { n++; items.push({ group: 'Commits', label: c.subject, hint: `${r.name} · ${ago(c.t)}`, run: () => { state.repo = r.name; state.view = 'week'; state.range = 'all'; state.q = c.sha.slice(0, 7); $('#q').value = state.q; render(); } }); }
    }
  }
  return items;
}
