// F-192-T24: the Summary lists a review over 3 million tokens; its number never reads as if the limit had held.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as words from '../web/src/summary-words.ts';

const millions = (words as unknown as { millionsOver: (tokens: number, lang: 'en' | 'it') => string }).millionsOver;

test('F-192-T24: a review just over the limit does not read as the limit', () => {
  assert.equal(millions(3_040_000, 'en'), '3.1');
  assert.equal(millions(3_040_000, 'it'), '3,1');
  assert.equal(millions(3_400_000, 'en'), '3.4');
  assert.equal(millions(5_000_000, 'en'), '5.0');
});
