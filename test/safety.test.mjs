import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageRefs } from '../safety.mjs';

const specs = (t) => pageRefs(t, '_includes/page-title.html').filter((r) => r.kind === 'include').map((r) => r.spec);

test('a plain include is checked', () => {
  assert.deepEqual(specs('{% include footer.html %}'), ['_includes/footer.html']);
  assert.deepEqual(specs('{%- include svg/logo.svg -%}'), ['_includes/svg/logo.svg']);
  assert.deepEqual(specs('{% include card.html title="x" %}'), ['_includes/card.html']);
});

test('an include whose name comes from a variable is not read as its folder', () => {
  assert.deepEqual(specs('{% if include.trinket %}{% include svg/{{ include.trinket }}.svg %}{% endif %}'), []);
  assert.deepEqual(specs('{% include {{ page.part }} %}'), []);
});
