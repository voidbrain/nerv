// B-394: the note after Generate queue says '1 step' / '1 passo' for one step and 'N steps' / 'N passi' for more, read
// from the real Italian and English bundles. Invented numbers only.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { messages } from '../web/src/i18n.ts';
import { generatedQueueNote, type GeneratedQueue } from '../src/generated-queue.ts';

const queue = (steps: number, target: number | null): GeneratedQueue => ({
  queue: 3,
  steps: Array.from({ length: steps }, (_, i) => `alpha:F-001-T0${i + 1}`),
  hours: 2,
  target,
  notes: [],
});

const CASES = {
  en: { one: ': 1 step,', many: ': 4 steps,' },
  it: { one: ': 1 passo,', many: ': 4 passi,' },
} as const;

for (const language of ['en', 'it'] as const) {
  it(`names one step in the singular and more in the plural (${language})`, () => {
    const t = messages[language];
    for (const target of [null, 3]) {
      const one = generatedQueueNote(queue(1, target), t);
      assert.ok(one.includes(CASES[language].one), one);
      const many = generatedQueueNote(queue(4, target), t);
      assert.ok(many.includes(CASES[language].many), many);
    }
    assert.equal(generatedQueueNote(queue(0, null), t), t.wgQueueGeneratedNone);
  });
}
