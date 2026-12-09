// F-164-T10 (owner 2026-12-04, "1y"): a step opens as fields from its JSON: its acceptance list as a checklist and its
// PRs as links. Pure parts. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptanceOf, pullUrl } from '../src/live-index.ts';

test('the acceptance list of a step JSON, as text lines; anything else gives none', () => {
  assert.deepEqual(acceptanceOf(JSON.stringify({ acceptance: ['First check', '  Second  ', '', 7] })), [
    'First check',
    'Second',
  ]);
  assert.deepEqual(acceptanceOf(JSON.stringify({ title: 'no list' })), []);
  assert.deepEqual(acceptanceOf('not json'), []);
  assert.deepEqual(acceptanceOf(JSON.stringify({ acceptance: 'one string' })), []);
});

test('at most 40 lines of at most 2,000 characters each', () => {
  const many = acceptanceOf(JSON.stringify({ acceptance: Array.from({ length: 50 }, (_, i) => 'x'.repeat(3000) + i) }));
  assert.equal(many.length, 40);
  assert.ok(many.every((l) => l.length <= 2000));
});

test("a PR's link from the step's GitHub source; none from anything that is not a GitHub file", () => {
  const source = 'https://github.com/example/alpha/blob/0123abc/docs/work/tasks/F-001-T01.json';
  assert.equal(pullUrl(source, 12), 'https://github.com/example/alpha/pull/12');
  assert.equal(pullUrl(null, 12), null);
  assert.equal(pullUrl('https://example.org/alpha/blob/x/y.json', 12), null);
  assert.equal(pullUrl('javascript:alert(1)//github.com/a/b/blob/x', 12), null);
});
