// B-647-T06: a character that turns the direction of the text around it is written out, so that a name reads as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownName } from '../src/files-view.ts';

test('a character that turns the direction of a name is written out', () => {
  assert.equal(shownName('plan\u202Egnp.html'), 'plan\u2039U+202E\u203Agnp.html');
  for (const c of '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069')
    assert.match(shownName(`a${c}b`), /^a\u2039U\+[0-9A-F]{4}\u203Ab$/);
  for (const name of ['plan.md', 'perché.md', 'תוכנית.md', 'مخطط.md', '計画.md', '👩‍🚀.png'])
    assert.equal(shownName(name), name);
});
