// F-164-T54 (owner 2026-12-04, "Kanban"): the layout that sorts cards into Planned, In progress, In PR and Done is
// named Kanban in both languages, its stored choice keeps the old key so no owner loses it, and the column preset that
// used to share the name is called Stages, so each name has one meaning. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { messages } from '../web/src/i18n.ts';

describe('F-164-T54 the Matrix layout is called Kanban', () => {
  it('names the layout Kanban and the column preset Stages, in English and Italian', () => {
    assert.equal(messages.en.wgLayoutKanban, 'Kanban');
    assert.equal(messages.it.wgLayoutKanban, 'Kanban');
    assert.equal(messages.en.wgKanban, 'Stages');
    assert.equal(messages.it.wgKanban, 'Fasi');
    for (const lang of [messages.en, messages.it])
      assert.ok(!Object.values(lang).some((v) => /^(Matrix|Matrice)$/.test(String(v))), 'no Matrix label is left');
  });
});
