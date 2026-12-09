// F-130-T11: Lilith's rows and words on the workspace, as the old dashboard showed them. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factText, lilithEpisodes, lilithFacts, lilithHistory, lilithWords } from '../src/lilith-view.ts';

const WHEN = { timeZone: 'Europe/Rome', now: new Date('2026-12-09T03:00:00Z') };

test('active facts become rows with who wrote them; forgotten or malformed ones are left out', () => {
  const rows = lilithFacts(
    [
      { id: 'a', text: 'Prefers tea', status: 'active', source: 'owner', tainted: false, shareable: true },
      { id: 'b', text: 'Read on a page', status: 'active', source: 'misato', tainted: true, shareable: false },
      { id: 'c', text: 'Old', status: 'forgotten', source: 'owner' },
      null,
      { id: 1, text: 'x' },
    ],
    'en',
  );
  assert.deepEqual(rows, [
    { id: 'a', text: 'Prefers tea', origin: 'owner', shareable: true },
    { id: 'b', text: 'Read on a page', origin: 'misato · tainted', shareable: false },
  ]);
  assert.equal(
    lilithFacts([{ id: 'b', text: 't', source: 'misato', tainted: true }], 'it')[0]!.origin,
    'misato · non affidabile',
  );
  assert.deepEqual(lilithFacts({ error: 'x' }, 'en'), []);
});

test('the three newest summaries and a fact history, dated through src/dates.ts', () => {
  const eps = [
    { until: '2026-12-02T10:05:00Z', summary: 'Planned the week' },
    { until: '2026-12-01T10:05:00Z', summary: '' },
    { until: '2026-11-30T10:05:00Z', summary: 'Tidied notes' },
    { until: '2026-11-29T10:05:00Z', summary: 'Sorted mail' },
    { until: '2026-11-28T10:05:00Z', summary: 'Too old to show' },
  ];
  assert.deepEqual(lilithEpisodes(eps, 'en', WHEN), [
    '2 Dec · Planned the week',
    '30 Nov · Tidied notes',
    '29 Nov · Sorted mail',
  ]);
  const history = [
    { kind: 'created', text: 'Prefers tea', source: 'owner', created: '2026-12-02T10:05:00Z' },
    { kind: 'local-only', text: 'Prefers tea', source: 'owner', created: '2026-12-02T10:06:00Z' },
  ];
  assert.deepEqual(lilithHistory(history, 'en', WHEN), [
    '2 Dec 11:05 · created · owner · Prefers tea',
    '2 Dec 11:06 · local-only · owner · Prefers tea',
  ]);
  assert.equal(lilithHistory(history, 'it', WHEN)[0], '2 dic 11:05 · creato · owner · Prefers tea');
});

test('a fact is 1 to 500 characters, trimmed; the title follows the theme', () => {
  assert.equal(factText('  Likes walks  '), 'Likes walks');
  assert.equal(factText('   '), null);
  assert.equal(factText('x'.repeat(501)), null);
  assert.equal(factText('x'.repeat(500))?.length, 500);
  assert.equal(lilithWords('en', true).title, 'Terminal Dogma · Lilith');
  assert.equal(lilithWords('en', false).title, 'Memory');
  assert.equal(lilithWords('it', false).title, 'Memoria');
});
