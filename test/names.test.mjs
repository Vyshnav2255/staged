// Thin subjects take what the diff shows a person (plainerSubject in commit.mjs): a heading, a list
// entry, a test's title, the comment written with the change. Grouping never depends on these names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestGroups } from '../commit.mjs';

const mod = (p, lines, head = '') => { const body = lines.join('\n'); return { path: p, status: 'M', add: lines.filter((l) => l[0] === '+').length, del: lines.filter((l) => l[0] === '-').length, binary: false, diff: `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -10,6 +10,9 @@ ${head}\n${body}\n` }; };
const fresh = (p, text) => { const lines = text.split('\n'); return { path: p, status: 'A', untracked: true, add: lines.length, del: 0, binary: false, content: text, diff: `diff --git a/${p} b/${p}\nnew file mode 100644\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}\n` }; };
const subjects = (files) => suggestGroups(files, { tense: 'past' }).map((g) => g.gitmoji);

test('a new note named only by its file takes its top heading', () => {
  const s = subjects([fresh('HANDOFF-real-book.md', '# Bookcrumbs as a real book\n\nThis is a handoff brief. It holds the idea and the outcome wanted.\n\n## The idea\n\nA printed book made from the notes.\n')]);
  assert.deepEqual(s, ['Added the handoff “Bookcrumbs as a real book”']);
});

test('a list in a note that gained and lost an entry says which', () => {
  const s = subjects([mod('_data/roadmap.md', [' - Browse by topic', '+- Step back a note', '-- Book completion', ' - Streak recovery'])]);
  assert.deepEqual(s, ['Updated the roadmap: added “Step back a note”, removed “Book completion”']);
});

test('a manifest that only gained run scripts names their families', () => {
  const s = subjects([mod('package.json', ['-    "video:prepare": "node scripts/make-video-posters.js"', '+    "video:prepare": "node scripts/make-video-posters.js",', '+    "new:post": "node scripts/new-content.js post",', '+    "new:book": "node scripts/new-content.js book",', '+    "check:links": "node scripts/check-links.js",', '+    "check:names": "node scripts/check-names.js"'])]);
  assert.deepEqual(s, ['Added “new” and “check” scripts']);
});

test('new tests beside the code they test are named for what the first one checks', () => {
  const s = subjects([
    mod('safety.mjs', ['-function pageRefs(text, file) {', '+export function pageRefs(text, file) {', '   const out = [];', '-    for (const m of t.matchAll(/include\\s+([\\w./-]+)/g)) add(m[1]);', '+    for (const m of t.matchAll(/include\\s+([\\w./-]+)(?=\\s)/g)) add(m[1]);'], 'function pageRefs(text, file) {'),
    fresh('test/safety.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { pageRefs } from '../safety.mjs';\n\ntest('a plain include is checked', () => {\n  assert.deepEqual(pageRefs('{% include footer.html %}', 'a.html').length, 1);\n});\n\ntest('an include whose name comes from a variable is not read as its folder', () => {\n  assert.deepEqual(pageRefs('{% include {{ page.part }} %}', 'a.html'), []);\n});\n"),
  ]);
  assert.deepEqual(s, ['Added tests for safety: a plain include is checked']);
});

test('a subject that is only the file name takes the comment written over most of the change', () => {
  const s = subjects([mod('public/about.js', ['   if (!host) return;', '+  // The app mounts this page on every render: a page that is already up stays.', '+  if (host.firstElementChild?.classList.contains("ab")) return;', '+  host.dataset.up = "1";', '+  host.classList.add("ab-up");', '   host.innerHTML = page();'], 'export function mountAbout(host) {')]);
  assert.deepEqual(s, ['Updated about: the app mounts this page on every render']);
});

test('a comment that leans on a code name, or covers little of the change, is left alone', () => {
  const lines = ['   if (!host) return;', '+  // Only the pick changes, so only aria-checked does.', '+  row.setAttribute("aria-checked", "true");', '+  last.setAttribute("aria-checked", "false");', '   host.innerHTML = page();'];
  const s = subjects([mod('public/about.js', lines, 'export function mountAbout(host) {')]);
  assert.ok(!/aria-checked does/.test(s[0]), s[0]);
});
