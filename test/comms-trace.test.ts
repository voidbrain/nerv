// F-130-T26: the Comms trace and the away debrief of the workspace say what live.js says, from the same events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelledLine, filterTrace, queuedLine, traceEmpty, traceLines, traceSpeaker } from '../src/comms-trace.ts';
import { TRACE_KEEP, type TraceEvent } from '../src/trace-event.ts';
import { awayDebrief, lastReplies, seenIds } from '../src/away-view.ts';
import type { SortieRow } from '../src/dashboard-view.ts';
import { toRecipeSurface, type SavedDocument } from '../src/documents.ts';
import { toChecklistSurface } from '../src/lists.ts';
import { validateSurfaceResult } from '@voidbrain/bricks/contract';

const A = 'aaaa1111-0000-0000-0000-000000000000';
const B = 'bbbb2222-0000-0000-0000-000000000000';
const at = (m: number) => new Date(Date.UTC(2026, 11, 15, 9, m)).toISOString();
const ev = (sortieId: string, sequence: number, kind: string, payload: unknown = {}): TraceEvent => ({
  sortieId,
  sequence,
  kind,
  created: at(sequence),
  payload,
});

test('F-130-T26: sortie events become the trace lines of live.js, oldest first', () => {
  const lines = traceLines(
    [
      ev(A, 1, 'misato.request', { text: 'Plan a neutral walk' }),
      ev(A, 2, 'misato.consult', { pilot: { name: 'Rei' }, model: 'local-1', advice: 'Go at nine' }),
      ev(A, 3, 'ballot', { pattern: 'blue', outcome: 'grant', reason: 'harmless' }),
      ev(A, 4, 'action.done', { tool: 'reminders.add', executor: 'eva-01' }),
      ev(A, 5, 'approval.requested', { reason: 'sends mail' }),
      ev(A, 6, 'approval.reject', { source: 'dashboard' }),
      ev(A, 7, 'kaji.forwarded', { base: { name: 'Base Two' } }),
      ev(A, 8, 'kaji.answered', { base: {}, sortieId: 'cccc3333' }),
      ev(A, 9, 'misato.step', { step: { outcome: 'grant' } }),
      ev(A, 10, 'misato.reply', { text: 'Done.' }),
      ev(A, 11, 'sortie.done'),
    ],
    'en',
  );
  assert.deepEqual(
    lines.map((l) => [l.who, l.text, l.tone, l.sortie, l.chat]),
    [
      ['you', 'Plan a neutral walk', 'none', 'S-AAAA', true],
      ['maya', 'Pilot Rei (local-1): Go at nine', 'none', 'S-AAAA', true],
      ['magi', 'MAGI: Pattern BLUE · grant · harmless', 'ok', 'S-AAAA', false],
      ['eva-01', 'EVA-01: reminders.add done', 'ok', 'S-AAAA', false],
      ['penpen', 'Approval card: sends mail', 'warn', 'S-AAAA', false],
      ['you', 'Owner reject (dashboard)', 'danger', 'S-AAAA', false],
      ['maya', 'Kaji line · forwarded to Base Two', 'none', 'S-AAAA', false],
      ['maya', 'Kaji line · answered by the main base (its S-CCCC)', 'ok', 'S-AAAA', false],
      ['misato', 'Done.', 'ok', 'S-AAAA', true],
      ['misato', 'Debrief: done', 'ok', 'S-AAAA', false],
    ],
  );
  assert.equal(traceLines([ev(A, 1, 'sortie.failed')], 'it')[0]!.text, 'Debriefing: fallito');
  assert.equal(
    traceLines([ev(A, 1, 'action.failed', { tool: 'x', error: 'no' })], 'en')[0]!.who,
    'eva-02',
    'older events',
  );
});

test("F-130-T26: a reply carries the checklist its sortie's granted step produced", () => {
  const surface = { component: 'nerv-checklist-card', props: { listId: 'l1', name: 'Groceries', items: [] } };
  const lines = traceLines(
    [
      ev(A, 1, 'misato.step', { step: { outcome: 'grant', result: { surface } } }),
      ev(B, 2, 'misato.reply', { text: 'Other sortie' }),
      ev(A, 3, 'misato.reply', { text: 'List ready' }),
    ],
    'en',
  );
  assert.deepEqual(lines.find((l) => l.text === 'List ready')?.surface, surface);
  assert.equal(lines.find((l) => l.text === 'Other sortie')?.surface, undefined);
  const refused = traceLines(
    [
      ev(A, 1, 'misato.step', { step: { outcome: 'reject', result: { surface } } }),
      ev(A, 2, 'misato.reply', { text: 'x' }),
    ],
    'en',
  );
  assert.equal(refused[0]!.surface, undefined, 'a refused step shows no card');
});

test('B-468: a reply carries the recipe card that docs.show produced, and still no other surface', () => {
  const reply = (surface: unknown) =>
    traceLines(
      [
        ev(A, 1, 'misato.step', { step: { outcome: 'grant', result: { surface } } }),
        ev(A, 2, 'misato.reply', { text: 'Here it is' }),
      ],
      'en',
    )[0]!.surface;
  const doc = { title: 'Oat cake', category: 'recipes', body: '200 g oats' } as SavedDocument;
  const recipe = toRecipeSurface(doc, undefined, [{ id: 'p1', url: '/api/photos/p1', caption: 'Plated' }]);
  assert.deepEqual(reply(recipe), recipe);
  assert.equal(validateSurfaceResult(reply(recipe)).ok, true, 'the surface contract accepts it whole');
  assert.equal(reply({ version: 1, component: 'nerv-choice-card', props: {} }), undefined);
});

test('F-130-T26 review: the checklist the list tools produce reaches the reply whole, so bx-surface accepts it', () => {
  const now = at(0);
  const surface = toChecklistSurface({
    list: { id: 'l1', name: 'Groceries', created: now, updated: now },
    items: [{ id: 'i1', listId: 'l1', text: 'Bread', done: false, position: 0, created: now, updated: now }],
  });
  const [reply] = traceLines(
    [
      ev(A, 1, 'misato.step', { step: { outcome: 'grant', result: { list: {}, surface } } }),
      ev(A, 2, 'misato.reply', { text: 'List ready' }),
    ],
    'en',
  );
  assert.deepEqual(reply!.surface, surface);
  assert.equal(validateSurfaceResult(reply!.surface).ok, true, 'the surface contract accepts it');
});

test('F-130-T26 review: lines at the same moment keep the order the events happened in, across sorties', () => {
  const same = (sortieId: string, sequence: number, text: string): TraceEvent => ({
    sortieId,
    sequence,
    kind: 'misato.reply',
    created: at(5),
    payload: { text },
  });
  const lines = traceLines([same(A, 8, 'second'), same(B, 7, 'first'), same(A, 9, 'third')], 'en');
  assert.deepEqual(
    lines.map((l) => l.text),
    ['first', 'second', 'third'],
  );
});

test('F-130-T26: the All, This sortie and Chat only filter, as live.js', () => {
  const lines = traceLines(
    [
      ev(A, 1, 'misato.request', { text: 'one' }),
      ev(A, 2, 'ballot', { pattern: 'blue', outcome: 'grant', reason: 'r' }),
      ev(B, 3, 'ballot', { pattern: 'red', outcome: 'reject', reason: 'r' }),
      ev(B, 4, 'misato.reply', { text: 'two' }),
    ],
    'en',
  );
  assert.equal(filterTrace(lines, 'all', '').length, 4);
  assert.deepEqual(
    filterTrace(lines, 'sortie', 'S-AAAA').map((l) => l.text),
    ['one', 'MAGI: Pattern BLUE · grant · r', 'two'],
    'the picked sortie and the chat',
  );
  assert.deepEqual(
    filterTrace(lines, 'chat', 'S-AAAA').map((l) => l.text),
    ['one', 'two'],
  );
  assert.deepEqual(
    filterTrace(lines, 'sortie', '').map((l) => l.text),
    ['one', 'two'],
    'nothing picked: the chat only',
  );
  assert.match(traceEmpty('sortie', 'it'), /questa sortita/);
});

test('F-130-T26: at most TRACE_KEEP lines are kept', () => {
  const many = Array.from({ length: TRACE_KEEP + 10 }, (_, i) => ev(A, i + 1, 'misato.reply', { text: String(i) }));
  const lines = traceLines(many, 'en');
  assert.equal(lines.length, TRACE_KEEP);
  assert.equal(lines.at(-1)!.text, String(TRACE_KEEP + 9));
});

test('F-130-T26: speakers, the queue position and Cancel', () => {
  assert.deepEqual(
    ['you', 'magi', 'penpen', 'eva-01'].map((w) => traceSpeaker(w, 'it')),
    ['Tu', 'MAGI', 'Pen Pen', 'EVA-01'],
  );
  const queue = {
    queued: [
      { id: 'r1', ahead: 2 },
      { id: 'r2', ahead: 0 },
    ],
  };
  assert.equal(queuedLine(queue, 'r1', 'en'), 'Queued, 2 ahead.');
  assert.equal(queuedLine(queue, 'r2', 'en'), null, 'next in line says nothing');
  assert.equal(queuedLine(null, 'r1', 'en'), null);
  assert.deepEqual(cancelledLine('en'), { text: 'Queued request cancelled.', tone: 'warn' });
  assert.deepEqual(cancelledLine('it', 'not found'), { text: 'Annullamento non riuscito: not found', tone: 'danger' });
});

const row = (realId: string, status: SortieRow['status'], ended: number | null): SortieRow => ({
  id: 'S-' + realId.slice(0, 4).toUpperCase(),
  realId,
  title: 'Neutral ' + realId.slice(0, 4),
  pilot: 'owner',
  status,
  trust: 'trusted',
  why: '',
  created: at(0),
  started: 0,
  ended,
  actions: 0,
  waiting: 0,
  patterns: [],
});

test('F-130-T26: the away debrief counts what ended since the visit, newest first, with the last reply', () => {
  const since = 1_000;
  const debrief = awayDebrief(
    [
      row(A, 'done', 2_000),
      row(B, 'failed', 3_000),
      row('cccc', 'stood-down', 500),
      row('dddd', 'active', null),
      row('eeee', 'stood-down', 4_000),
    ],
    since,
    3,
    lastReplies([ev(A, 1, 'misato.reply', { text: 'first' }), ev(A, 2, 'misato.reply', { text: 'Walk planned' })]),
    'en',
  );
  assert.equal(
    debrief.summary,
    'Since your last visit: 1 done, 1 failed, 1 stopped, and Pen Pen delivered 3 reminders.',
  );
  assert.deepEqual(
    debrief.rows.map((r) => [r.realId.slice(0, 4), r.status, r.outcome]),
    [
      ['eeee', 'stood-down', ''],
      ['bbbb', 'failed', ''],
      ['aaaa', 'done', 'Walk planned'],
    ],
  );
  assert.match(awayDebrief([], since, 0, new Map(), 'it').summary, /^Dalla tua ultima visita: 0 fatte/);
});

test('F-130-T26 review: an ended sortie says its outcome in words, not by colour alone', () => {
  const rows = (language: 'en' | 'it') =>
    awayDebrief(
      [row(A, 'done', 2_000), row(B, 'failed', 3_000), row('eeee', 'stood-down', 4_000)],
      1_000,
      0,
      new Map(),
      language,
    ).rows.map((r) => r.said);
  assert.deepEqual(rows('en'), ['stopped', 'failed', 'done']);
  assert.deepEqual(rows('it'), ['fermata', 'fallita', 'fatta']);
});

test('F-130-T26: Mark as read reads the reminders delivered after the visit', () => {
  assert.deepEqual(
    seenIds(
      [
        { id: 'r1', kind: 'reminder', created: at(30) },
        { id: 'b1', kind: 'brief', created: at(30) },
        { id: 'r0', kind: 'reminder', created: at(1) },
      ],
      Date.parse(at(10)),
    ),
    ['r1'],
  );
});
