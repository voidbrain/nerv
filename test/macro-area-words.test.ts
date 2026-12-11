// F-198-T01: the macro-areas' words, in full for the filter and short for a card's tag; none for a step with no
// macro-area. Read from the real Italian and English bundles.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { MACRO_AREAS, macroAreaWords } from '../src/live-index-charts.ts';
import { messages } from '../web/src/i18n.ts';

it('names every macro-area in full and short, in Italian and English', () => {
  for (const t of [messages.it, messages.en]) {
    const w = macroAreaWords(t);
    assert.deepEqual(Object.keys(w).sort(), [...MACRO_AREAS].sort());
    for (const k of MACRO_AREAS) assert.ok(w[k].full, k);
    for (const k of MACRO_AREAS.filter((m) => m !== 'unmapped')) assert.ok(w[k].short.length <= 8, k);
    assert.equal(w.unmapped.short, '', 'no tag without a macro-area');
  }
  assert.deepEqual(macroAreaWords(messages.en)['index-planning'], {
    full: 'Index, Planning & Harness',
    short: 'Index',
  });
  assert.deepEqual(macroAreaWords(messages.it)['index-planning'], {
    full: 'Indice, Pianificazione & Harness',
    short: 'Indice',
  });
});
