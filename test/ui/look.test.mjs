// What a person sees: every page loads clean, and the sidebar, Home and the Commit page say true things.
// Nothing here changes a repo. One private copy of the app serves the whole file.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, SKIP, REPOS, startApp, waitFor } from './harness.mjs';
import { topLevel, firstDropped } from './css.mjs';

let app;
before(async () => { if (!SKIP) app = await startApp(); });
after(async () => { await app?.stop(); });
const ui = (name, fn) => test(name, { skip: SKIP }, fn);
const sideRows = (page) => page.evaluate(() => [...document.querySelectorAll('.repo[data-repo]')].map((r) => ({ name: r.dataset.repo, hidden: r.hidden, dirty: !!r.querySelector('.repo-end.is-dirty'), end: r.querySelector('.repo-end')?.textContent.trim() || '', title: r.querySelector('.repo-end')?.title || '' })));

// This failed until 30 Dec 2026 because of the app, not the check (since fixed). In public/style.css the comment that opens "One motion
// language" contains "--dur-*/--ease-*", and that "*/" ends the comment early. The browser then reads the rest of
// the comment plus ":root { --dur-quick: … }" as one rule with a selector it cannot parse, and drops it, so the
// stylesheet's own motion durations and easings never apply (motion.js sets them from script later, which hides it).
test('the browser keeps every rule in style.css', { skip: SKIP }, async () => {
  const page = await app.newPage();
  await page.go('', '.repo[data-repo]');
  const { heads } = topLevel(fs.readFileSync(path.join(APP, 'public', 'style.css'), 'utf8'));
  const kept = await page.evaluate(() => [...[...document.styleSheets].find((s) => (s.href || '').endsWith('/style.css')).cssRules].map((r) => r.selectorText || '@'));
  await page.context().close();
  const lost = firstDropped(heads, kept);
  assert.equal(lost, null, lost ? `style.css line ${lost.line}: the browser did not keep the rule that starts "${lost.text.slice(0, 90)}"` : '');
  assert.equal(kept.length, heads.length);
});

for (const [name, hash, ready] of [
  ['Home', '', '.hx-heat'],
  ["a repo's Overview", 'repo=calm&view=week', '.stats'],
  ["a repo's Tree", 'repo=calm&view=tree', '.main'],
  ["a repo's Commit page", 'repo=site&view=commit', '.cm-card'],
  ['Settings', 'repo=all&view=settings', '.set'],
  ['About', 'repo=all&view=about', '.ab'],
]) {
  ui(`${name} loads with no errors and no failed requests`, async () => {
    const page = await app.newPage();
    await page.go(hash, ready);
    await page.waitForLoadState('networkidle');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

ui('the sidebar lists every repo, and counts commits ready, not git entries', async () => {
  const page = await app.newPage();
  await page.go('', '.repo[data-repo]');
  const rows = await sideRows(page);
  assert.deepEqual(rows.map((r) => r.name).sort(), REPOS);
  // A repo with changes shows its dot at once, then the number of commits staged would make.
  for (const name of ['site', 'folders']) assert.ok(rows.find((r) => r.name === name).dirty, `${name} has changes, so it should show a dot`);
  for (const name of ['site', 'folders']) {
    const groups = (await app.api('/api/changes?repo=' + name)).groups.length;
    await waitFor(async () => (await sideRows(page)).find((r) => r.name === name).end === String(groups));
    assert.match((await sideRows(page)).find((r) => r.name === name).title, new RegExp(`^${groups} commits? ready$`));
  }
  // folders is the case that tells the two counts apart: one new folder is one entry to git, two commits here.
  const folders = (await app.api('/api/repos')).repos.find((r) => r.name === 'folders');
  assert.equal(folders.dirty, 1);
  assert.equal((await sideRows(page)).find((r) => r.name === 'folders').end, '2');
  // A clean repo shows how long ago it last changed.
  const calm = (await sideRows(page)).find((r) => r.name === 'calm');
  assert.equal(calm.dirty, false);
  assert.match(calm.end, /^(now|\d+\s?(s|m|h|d|w|mo|y)\w*)$/);
  await page.context().close();
});

ui('with more than six repos the Repos label is a search field that filters, and Escape clears it', async () => {
  const page = await app.newPage();
  await page.go('', '#repoFilter');
  const field = page.locator('#repoFilter');
  assert.equal(await field.getAttribute('placeholder'), 'Repos');
  await field.fill('notes');
  await waitFor(async () => (await sideRows(page)).filter((r) => !r.hidden).length === 3);
  assert.deepEqual((await sideRows(page)).filter((r) => !r.hidden).map((r) => r.name).sort(), ['notes-a', 'notes-b', 'notes-c']);
  await field.press('Escape');
  await waitFor(async () => (await sideRows(page)).every((r) => !r.hidden));
  assert.equal(await page.locator('#repoFilter').inputValue(), '');
  await page.context().close();
});

ui('Home shows what is waiting, the activity heatmap and the weekly statement', async () => {
  const page = await app.newPage();
  await page.go('', '.hx-heat');
  await page.waitForSelector('[data-part="wait"] .hv-wname');
  const waiting = await page.evaluate(() => [...document.querySelectorAll('[data-part="wait"] .hv-wname')].map((b) => b.textContent.trim()));
  assert.deepEqual(waiting.sort(), ['folders', 'site'], 'Waiting on you should list the repos with changes, and only those');
  assert.ok(await page.locator('.hx-heat *').count() > 100, 'the heatmap should be drawn as cells');
  await page.waitForSelector('[data-part="stmt"] :is(canvas, svg, .wk-wrap, div)');
  assert.ok((await page.locator('[data-part="stmt"]').innerText()).trim().length > 0, 'the weekly statement should render');
  await page.locator('.hx button', { hasText: 'Save image' }).first().waitFor({ state: 'attached' });
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

ui('the Commit page counts its cards, names cut chunks and explains its doubt', async () => {
  const page = await app.newPage();
  await page.go('repo=site&view=commit', '.cm-card');
  const cards = await page.locator('.cm-card').count();
  const groups = (await app.api('/api/changes?repo=site')).groups.length;
  assert.equal(cards, groups);
  const head = await page.evaluate(() => [...document.querySelectorAll('h1, h2, h3')].map((h) => h.textContent.trim()).find((t) => /commits? ready/.test(t)));
  assert.equal(head, `${cards} commit${cards === 1 ? '' : 's'} ready`);
  // Each changed file is one git chunk that the engine cut into three parts, shared between the two commits.
  const chips = await page.evaluate(() => [...document.querySelectorAll('.cm-card [data-chunks]')].map((b) => b.textContent.trim()));
  assert.deepEqual(chips.sort(), ['1 of 3 chunks', '1 of 3 chunks', '2 of 3 chunks', '2 of 3 chunks']);
  const doubts = await page.evaluate(() => [...document.querySelectorAll('.cm-badge.is-review')].map((b) => b.title));
  assert.ok(doubts.length > 0, 'these weakly linked commits should carry a Check grouping badge');
  for (const t of doubts) assert.ok(t.startsWith("staged isn't sure"), 'the badge should say why in plain words, got: ' + t);
  await page.context().close();
});

ui('Home, Commit, Settings and About share one column at a wide window', async () => {
  const boxes = {};
  for (const [name, hash, ready] of [['Home', '', '.hx'], ['Commit', 'repo=site&view=commit', '.cm-card'], ['Settings', 'repo=all&view=settings', '.set'], ['About', 'repo=all&view=about', '.ab']]) {
    const page = await app.newPage({ width: 1800, height: 1000 });
    await page.go(hash, ready);
    boxes[name] = await page.evaluate((sel) => {
      const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; };
      const inner = document.querySelector(sel).closest('.main > *') || document.querySelector(sel);
      return { main: box(document.querySelector('.main')), content: box(inner) };
    }, ready === '.cm-card' ? '.cm-card' : ready);
    await page.context().close();
  }
  for (const name of ['Commit', 'Settings', 'About']) assert.deepEqual(boxes[name], boxes.Home, `${name} is not on the same column as Home: ${JSON.stringify(boxes)}`);
});

ui('the compact sidebar has no bar beside the open repo', async () => {
  const page = await app.newPage({ storage: { 'staged.sidebar': 'compact' } });
  await page.go('repo=site&view=commit', '.repo[data-repo="site"][aria-current="true"]');
  assert.ok(await page.evaluate(() => document.body.classList.contains('side-compact')));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.repo[data-repo="site"]'), '::before').content), 'none');
  await page.context().close();
});
