// F-130-T29: the pilots, who is thinking now and the tools, as the old dashboard showed them. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elapsed, namePatch, pilotsView, pilotsWords, thinkingRows, toolsView } from '../src/pilots-view.ts';

const PILOTS = {
  pilots: [
    { id: 'ada', name: 'Ada', domain: 'notes', keywords: [], model: 'small:1b', stage: 'production', pinned: true },
    { id: 'bo', name: 'Bo', domain: 'mail', keywords: [], model: 'small:1b', stage: 'test' },
    { id: 'cy', name: 'Cy', domain: 'old', keywords: [], model: 'small:1b', stage: 'production', retired: true },
  ],
  generic: { id: 'generic', name: 'Generic pilot', model: 'mid:7b' },
};
const THINKING = {
  thinking: [
    {
      id: 't1',
      pilot: 'Ada',
      role: 'consultant',
      model: 'small:1b',
      sortieId: 'abcd1234',
      startedAt: '2026-12-09T03:00:00Z',
    },
    { id: 't2', pilot: 'Misato', role: 'planner', model: 'mid:7b', startedAt: '2026-12-09T03:00:30Z' },
    { id: 't3', pilot: 'Zed', role: 'consultant', model: 'mid:7b', startedAt: '2026-12-09T03:01:00Z' },
  ],
};

test('pilots sit under their stage tab with a THINKING mark while they think', () => {
  const v = pilotsView(PILOTS, THINKING, 'en');
  assert.deepEqual(v.counts, { prototype: 0, test: 1, production: 1, retired: 1 });
  assert.deepEqual(v.rows.production, [
    { id: 'ada', name: 'Ada', secondName: '', line: 'notes · small:1b · pinned', badge: 'PROD', thinking: true },
  ]);
  assert.equal(v.rows.test[0]!.thinking, false);
  assert.equal(v.rows.retired[0]!.badge, 'RETIRED');
  assert.deepEqual(
    v.generic,
    { line: 'anything no specialist covers · mid:7b', thinking: true },
    'Zed is not on the roster',
  );
  assert.equal(pilotsView({ pilots: [] }, null, 'en').empty, true);
  assert.equal(pilotsView({ pilots: [] }, null, 'it').generic.line, 'tutto ciò che nessuno specialista copre · spento');
});

test('who is thinking: pilot, role and model, sortie code; time counted from the start', () => {
  assert.deepEqual(
    thinkingRows(THINKING, 'en', false).map((r) => r.text),
    ['Ada · Pilot Ada (small:1b) · S-ABCD', 'Planner (mid:7b)', 'Zed · Pilot Zed (mid:7b)'],
  );
  assert.equal(thinkingRows(THINKING, 'en', true)[1]!.text, 'Misato · Planner (mid:7b)');
  assert.equal(thinkingRows(THINKING, 'it', false)[1]!.text, 'Pianificatore (mid:7b)');
  const start = Date.parse('2026-12-09T03:00:00Z');
  assert.equal(elapsed('2026-12-09T03:00:00Z', start + 12_000), '12 s');
  assert.equal(elapsed('2026-12-09T03:00:00Z', start + 184_000), '3 min 4 s');
  assert.equal(
    elapsed('2026-12-09T03:00:00Z', start - 5_000),
    '0 s',
    'a clock behind the service never reads negative',
  );
});

test('tools: granted MCP tools, suspended ones (granted again when changed), NERV own', () => {
  const v = toolsView(
    {
      tools: [
        { name: 'reminders.add', source: 'nerv', effect: 'write', version: 'abc', grant: 'built-in' },
        {
          name: 'notes.read',
          source: 'notes',
          effect: 'read',
          version: '1234567890abcdef',
          grant: 'granted',
          eva: '01',
        },
      ],
      suspended: [
        { name: 'mail.send', why: 'Its definition changed since it was granted.' },
        { name: 'web.get', why: 'Its server is offline.' },
      ],
    },
    'en',
  );
  assert.deepEqual(v.granted, [
    { name: 'notes.read', line: 'granted · notes · EVA-01', detail: 'read · version 1234567890ab' },
  ]);
  assert.deepEqual(
    v.suspended.map((s) => s.regrant),
    [true, false],
  );
  assert.deepEqual(v.own, [{ name: 'reminders.add', line: '', detail: 'write · version abc' }]);
  assert.equal(v.none, false);
  assert.equal(toolsView({ tools: [], suspended: [] }, 'en').none, true);
  assert.equal(pilotsWords('en', true).pilotsTitle, 'Marduk Institute · Pilots');
  assert.equal(pilotsWords('it', false).toolsTitle, 'Strumenti');
});

test('F-130-T31: only what changed in a name goes out, and a name that does not fit does not', () => {
  const ada = { ...pilotsView(PILOTS, null, 'en').rows.production[0]!, secondName: 'Two' };
  assert.equal(namePatch(ada, ' Ada ', 'Two'), null, 'nothing changed');
  assert.deepEqual(namePatch(ada, 'Adele', 'Two'), { name: 'Adele' });
  assert.deepEqual(namePatch(ada, 'Ada', ''), { secondName: '' }, 'an empty second name clears it');
  assert.equal(namePatch(ada, '  ', 'Two'), null);
  assert.equal(namePatch(ada, 'a'.repeat(41), 'Two'), null);
  assert.equal(namePatch(ada, 'Ada', 'b'.repeat(41)), null);
});
