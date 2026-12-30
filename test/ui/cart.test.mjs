// The cart, used for real: committing, renaming, moving and discarding in scratch repos, and what staged
// remembers of each. These run in order and change the scratch repos as they go.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, startApp, waitFor, git } from './harness.mjs';

let app;
before(async () => { if (!SKIP) app = await startApp(); });
after(async () => { await app?.stop(); });
const ui = (name, fn) => test(name, { skip: SKIP }, fn);
const subjects = (dir) => git(dir, ['log', '--format=%s']).trim().split('\n');
const cardFor = (page, subject) => page.locator('.cm-card').filter({ has: page.locator(`[data-subject][value="${subject.replace(/"/g, '\\"')}"]`) });
const events = (kind, repo) => app.corrections().filter((e) => e.kind === kind && e.repo === repo);

ui('committing one card makes exactly that commit and leaves the rest of the cut chunks alone', async () => {
  const page = await app.newPage();
  await page.go('repo=site&view=commit', '.cm-card');
  const before = subjects(app.repos.site).length;
  const group = (await app.api('/api/changes?repo=site')).groups.find((g) => Object.values(g.hunks).every((ids) => ids.length === 1));
  assert.ok(group, 'one of the two commits takes one part of each file');
  await cardFor(page, group.gitmoji).locator('[data-commit]').click();
  await waitFor(() => subjects(app.repos.site).length === before + 1);
  assert.equal(subjects(app.repos.site)[0], group.gitmoji);
  // One part of each file went in: the six lines of sideLabel() and the six of its styles.
  const stat = git(app.repos.site, ['show', '--stat', '--format=', 'HEAD']);
  assert.match(stat, /app\.js\s+\|\s+6 \+/); assert.match(stat, /style\.css\s+\|\s+6 \+/); assert.match(stat, /2 files changed, 12 insertions/);
  assert.match(git(app.repos.site, ['show', 'HEAD']), /\+export function sideLabel/);
  // The other parts of both chunks are still waiting, uncommitted.
  assert.deepEqual(git(app.repos.site, ['status', '--short']).trim().split('\n').map((l) => l.trim()), ['M app.js', 'M style.css']);
  assert.match(git(app.repos.site, ['diff']), /\+export function portRows/);
  assert.doesNotMatch(git(app.repos.site, ["diff"]), /^\+.*sideLabel/m);
  // staged remembers it as a commit accepted as suggested.
  await waitFor(() => events('commit', 'site').length === 1);
  const [ev] = events('commit', 'site');
  assert.equal(ev.subject, group.gitmoji); assert.equal(ev.renamed, false); assert.equal(ev.touched, false);
  assert.equal(ev.sha, git(app.repos.site, ['rev-parse', 'HEAD']).trim());
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

ui('discarding a file takes its changes out of the repo', async () => {
  const page = await app.newPage();
  await page.go('repo=site&view=commit', '.cm-card');
  await page.locator('[data-discard="style.css"]').first().click();
  await waitFor(() => !/style\.css/.test(git(app.repos.site, ['status', '--short'])));
  assert.equal(git(app.repos.site, ['status', '--short']).trim(), 'M app.js', 'only style.css was discarded');
  await page.context().close();
});

ui('moving a file to another commit is remembered as a fix', async () => {
  const page = await app.newPage();
  await page.go('repo=folders&view=commit', '.cm-card');
  assert.equal(await page.locator('.cm-card').count(), 2);
  const file = 'prototypes/flip/sound.js';
  const from = page.locator('.cm-card').filter({ has: page.locator(`.cm-file[data-row="${file}"]`) });
  const other = await page.evaluate((f) => [...document.querySelectorAll('.cm-card')].find((c) => !c.querySelector(`.cm-file[data-row="${f}"]`)).dataset.group, file);
  await from.locator(`[data-moveopen="${file}"]`).first().click();
  await page.locator(`[data-moveto="${other}"]`).click();
  await waitFor(async () => (await page.locator(`.cm-card[data-group="${other}"] .cm-file[data-row="${file}"]`).count()) === 1);
  await waitFor(() => app.corrections().some((e) => e.repo === 'folders' && ['move', 'merge', 'split'].includes(e.kind)));
  const ev = app.corrections().find((e) => e.repo === 'folders' && ['move', 'merge', 'split'].includes(e.kind));
  assert.equal(ev.kind, 'move'); assert.deepEqual(ev.units, [file]);
  assert.ok(ev.from.units.includes(file)); assert.ok(!ev.to.units.includes(file));
  // Nothing is committed by a move.
  assert.deepEqual(subjects(app.repos.folders), ['Initial commit']);
  await page.context().close();
});

ui('a subject you rewrite is what gets committed, and is remembered as renamed', async () => {
  const page = await app.newPage();
  await page.go('repo=folders&view=commit', '.cm-card');
  const card = page.locator('.cm-card').first();
  const was = await card.locator('[data-subject]').inputValue();
  const mine = 'Tried a page that turns like paper';
  await card.locator('[data-subject]').fill(mine);
  await card.locator('[data-subject]').blur();
  await waitFor(() => events('rename', 'folders').some((e) => e.subject === mine));
  assert.equal(events('rename', 'folders').find((e) => e.subject === mine).engineSubject, was);
  await card.locator('[data-commit]').click();
  await waitFor(() => subjects(app.repos.folders)[0] === mine);
  await waitFor(() => events('commit', 'folders').length === 1);
  const [ev] = events('commit', 'folders');
  assert.equal(ev.renamed, true); assert.equal(ev.subject, mine); assert.equal(ev.engineSubject, was);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});
