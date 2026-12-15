// F-130-T26: the Misato and Maya trace, its filter, the queue line and the away debrief, worded as the old
// dashboard's live.js. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  awayDebrief,
  cancelLine,
  filterTrace,
  mergeTrace,
  queueLine,
  traceLine,
  traceLines,
  tracedSorties,
  TRACE_LIMIT,
  type TraceEvent,
  type TraceLine,
} from '../src/comms-trace.ts';
import { speaker } from '../src/comms-view.ts';
import type { SortieRow } from '../src/dashboard-view.ts';

const S = 'abcd1234-0000-4000-8000-000000000001';
const ev = (sequence: number, kind: string, payload: Record<string, unknown> = {}): TraceEvent => ({
  sequence,
  kind,
  created: new Date(Date.UTC(2026, 11, 15, 9, 0, sequence)).toISOString(),
  payload,
});

test('each event kind reads as live.js words it, with its speaker and tone', () => {
  const said = (e: TraceEvent) => {
    const l = traceLine(S, e, 'en');
    return l && [l.who, l.text, l.tone, l.chat];
  };
  assert.deepEqual(said(ev(1, 'misato.request', { text: 'plan the week' })), [
    'you',
    'Owner: plan the week',
    'none',
    true,
  ]);
  assert.deepEqual(said(ev(2, 'ballot', { pattern: 'blue', outcome: 'grant', reason: 'reads only' })), [
    'magi',
    'MAGI: Pattern BLUE · grant · reads only',
    'ok',
    false,
  ]);
  assert.deepEqual(said(ev(3, 'approval.requested', { reason: 'sends mail' })), [
    'penpen',
    'Approval card: sends mail',
    'warn',
    false,
  ]);
  const done = traceLine(S, ev(4, 'action.done', { tool: 'notes.save', executor: 'eva-01' }), 'en')!;
  assert.equal(done.text, 'EVA-01: notes.save done');
  assert.equal(done.name, 'EVA-01');
  assert.equal(
    traceLine(S, ev(5, 'action.failed', { tool: 'x', error: 'boom' }), 'en')!.text,
    'EVA-02: x failed · boom',
  );
  assert.equal(
    traceLine(S, ev(6, 'kaji.forwarded', { base: { name: 'Base One' } }), 'en')!.text,
    'Kaji line · forwarded to Base One',
  );
  assert.equal(
    traceLine(S, ev(7, 'kaji.answered', { base: { name: 'Base One' }, sortieId: 'ffee0000' }), 'en')!.text,
    'Kaji line · answered by Base One (its S-FFEE)',
  );
  assert.equal(traceLine(S, ev(8, 'kaji.result', { text: 'ok', outcome: 'refused' }), 'en')!.tone, 'danger');
  assert.equal(
    traceLine(S, ev(9, 'misato.consult', { pilot: { name: 'Ada' }, model: 'm1', advice: 'go' }), 'en')!.text,
    'Pilot Ada (m1): go',
  );
  assert.equal(traceLine(S, ev(10, 'sortie.failed'), 'en')!.text, 'Debrief: failed');
  assert.equal(
    traceLine(S, ev(11, 'misato.asked', { text: 'which day?' }), 'it')!.text,
    'Misato chiede: which day? · aspetta la tua risposta',
  );
  assert.equal(traceLine(S, ev(12, 'misato.step'), 'en'), null);
  assert.equal(traceLine(S, ev(13, 'unknown.kind'), 'en'), null);
  assert.equal(done.key, `${S}:4`);
  assert.deepEqual(
    (['magi', 'penpen', 'eva'] as const).map((w) => speaker(w, 'en')),
    ['MAGI', 'Pen Pen', 'EVA'],
  );
});

test("a granted step's checklist card rides on Misato's next reply", () => {
  const card = { version: 1, component: 'nerv-checklist-card', props: { listId: 'l1', name: 'Shopping', items: [] } };
  const lines = traceLines(
    S,
    [
      ev(1, 'misato.request', { text: 'list' }),
      ev(2, 'misato.step', { step: { outcome: 'grant', result: { surface: card } } }),
      ev(3, 'misato.reply', { text: 'Here it is.' }),
    ],
    'en',
  );
  assert.equal(lines.length, 2);
  assert.equal(lines[1].surface, card);
  assert.equal(lines[0].surface, undefined);
});

test('merging keeps each line once, oldest first, and the newest lines up to the limit', () => {
  const a = traceLines(S, [ev(2, 'misato.reply', { text: 'b' }), ev(1, 'misato.request', { text: 'a' })], 'en');
  const shown = mergeTrace([], a);
  assert.deepEqual(
    shown.map((l) => l.key),
    [`${S}:1`, `${S}:2`],
  );
  assert.equal(mergeTrace(shown, a), shown, 'nothing new keeps the same array, so the DOM stays');
  const many: TraceLine[] = Array.from({ length: TRACE_LIMIT + 5 }, (_, i) => ({
    ...a[0],
    key: `k${i}`,
    at: i,
  }));
  const capped = mergeTrace([], many);
  assert.equal(capped.length, TRACE_LIMIT);
  assert.equal(capped[0].key, 'k5');
});

test('the filter: All, This sortie (with the chat), Chat', () => {
  const other = 'ffff0000-0000-4000-8000-000000000002';
  const lines = [
    ...traceLines(S, [ev(1, 'ballot', { pattern: 'green', outcome: 'grant', reason: '' })], 'en'),
    ...traceLines(other, [ev(1, 'ballot', { pattern: 'green', outcome: 'grant', reason: '' })], 'en'),
    { key: 'local-1', at: 5, sortie: '', chat: true, who: 'you' as const, text: 'hi', tone: 'none' as const },
  ];
  assert.equal(filterTrace(lines, 'all', null).length, 3);
  assert.deepEqual(
    filterTrace(lines, 'sortie', S).map((l) => l.key),
    [`${S}:1`, 'local-1'],
  );
  assert.deepEqual(
    filterTrace(lines, 'chat', S).map((l) => l.key),
    ['local-1'],
  );
});

const row = (realId: string, status: SortieRow['status'], ended: number | null, title = 'Sortie'): SortieRow => ({
  id: realId.slice(0, 4),
  realId,
  title,
  pilot: 'owner',
  status,
  trust: 'green',
  why: '',
  created: '2026-12-15T08:00:00.000Z',
  started: 0,
  ended,
  actions: 0,
  waiting: status === 'waiting' ? 1 : 0,
});

test('the first read traces the five newest sorties, later the running ones; the picked one always', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => row(id, i === 5 ? 'active' : 'done', 1));
  assert.deepEqual(tracedSorties(list, true, null), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(tracedSorties(list, false, 'b'), ['f', 'b']);
  assert.deepEqual(tracedSorties(list, false, 'f'), ['f']);
});

test('the queue line and its Cancel outcome', () => {
  assert.deepEqual(queueLine(2, 'en'), { who: 'misato', text: 'Queued, 2 ahead.', tone: 'warn' });
  assert.equal(queueLine(1, 'it').text, 'In coda, 1 prima.');
  assert.equal(cancelLine(null, 'en').text, 'Queued request cancelled.');
  assert.deepEqual(cancelLine('not found', 'en'), {
    who: 'misato',
    text: 'Cancel queued failed: not found',
    tone: 'danger',
  });
});

test('the away debrief counts what ended since the last visit and lists up to eight, newest first', () => {
  const since = Date.UTC(2026, 11, 15, 6);
  const now = Date.UTC(2026, 11, 15, 12);
  const sorties = [
    row('old', 'done', since - 1),
    row('d1', 'done', since + 1000, 'Tidy notes'),
    row('f1', 'failed', since + 3000, 'Send mail'),
    row('s1', 'stood-down', since + 2000),
    row('run', 'active', null),
    ...Array.from({ length: 8 }, (_, i) => row(`x${i}`, 'done', since + 100 + i)),
  ];
  const d = awayDebrief(sorties, since, 3, 'en', now);
  assert.equal(d.summary, 'Since your last visit: 9 done, 1 failed, 1 stopped, and Pen Pen delivered 3 reminders.');
  assert.equal(d.rows.length, 8);
  assert.deepEqual(
    d.rows.slice(0, 3).map((r) => [r.id, r.tone]),
    [
      ['f1', 'danger'],
      ['s1', 'warn'],
      ['d1', 'ok'],
    ],
  );
  assert.ok(!d.rows.some((r) => r.id === 'old' || r.id === 'run'));
  assert.match(awayDebrief([], since, 0, 'it', now).summary, /^Dalla tua ultima visita: 0 fatte/);
});
