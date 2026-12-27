// F-130-T01: framework-free feed parsing and keyed merging for the workspace dashboard, and its parity with live.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DASHBOARD_PARTS,
  healthGlance,
  keyed,
  mapStatus,
  nextPick,
  readStream,
  sameValue,
  STREAM_BOUND,
  toApproval,
  toSortie,
  type FeedSortie,
} from '../src/dashboard-view.ts';

const sortie = (over: Partial<FeedSortie> = {}): FeedSortie => ({
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  source: 'owner',
  title: 'Water the plants',
  trust: 'trusted',
  status: 'open',
  created: '2026-11-25T08:00:00.000Z',
  closed: null,
  actions: 1,
  waiting: 0,
  patterns: [],
  why: '',
  ...over,
});

test('F-130-T01: mapStatus matches the live.js rule for every status', () => {
  const src = readFileSync('web/public/dashboard/live.js', 'utf8');
  const start = src.indexOf('  function mapStatus(');
  const live = new Function(`${src.slice(start, src.indexOf('\n', start))};return mapStatus;`)() as typeof mapStatus;
  for (const s of [
    sortie(),
    sortie({ waiting: 1 }),
    sortie({ question: { text: 'Which one?', expires: '2026-11-25T09:00:00.000Z' } }),
    sortie({ status: 'done' }),
    sortie({ status: 'failed' }),
    sortie({ status: 'stood-down' }),
    sortie({ status: 'cancelled' }),
  ])
    assert.equal(mapStatus(s), live(s), s.status);
});

test('F-130-T01: a sortie and an approval map to the rows the dashboard shows', () => {
  const row = toSortie(sortie({ source: 'misato', status: 'done', closed: '2026-11-25T08:05:00.000Z', why: 'asked' }));
  assert.equal(row.id, 'S-A1B2');
  assert.equal(row.pilot, 'misato');
  assert.equal(row.status, 'done');
  assert.equal(row.ended, Date.parse('2026-11-25T08:05:00.000Z'));
  const approval = toApproval({
    id: 'ap-1',
    card: {
      sortieId: 'ffee0000-0000-4000-8000-000000000002',
      actionId: 'x',
      tool: 'reminders.add',
      args: { title: 'Neutral' },
      effect: 'write',
      pattern: 'reminders.*',
      reason: 'new tool',
      expires: '2026-11-25T09:00:00.000Z',
    },
    expires: '2026-11-25T09:00:00.000Z',
    decision: null,
  });
  assert.deepEqual(approval, {
    id: 'ap-1',
    sortie: 'S-FFEE',
    sortieId: 'ffee0000-0000-4000-8000-000000000002',
    tool: 'reminders.add',
    args: { title: 'Neutral' },
    effect: 'write',
    pattern: 'reminders.*',
    reason: 'new tool',
    expires: Date.parse('2026-11-25T09:00:00.000Z'),
    sync: null,
    verdicts: [],
  });
});

test('F-130-T01: health at a glance follows the live.js rule', () => {
  assert.equal(healthGlance(null), 'unknown');
  assert.equal(healthGlance({ processes: { nervous: true, brainAlive: true }, degraded: [] }), 'ok');
  assert.equal(healthGlance({ processes: { nervous: true }, degraded: [{ check: 'disk' }] }), 'degraded');
  assert.equal(healthGlance({ processes: { nervous: false } }), 'issue');
  assert.equal(healthGlance({ processes: { nervous: true, brainAlive: false } }), 'issue');
});

test('F-130-T01: keyed merge keeps the same list and rows when a poll changes nothing (B-144)', () => {
  const key = (r: { id: string }) => r.id;
  const first = keyed(
    [],
    [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
    ],
    key,
  );
  const again = keyed(
    first,
    [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
    ],
    key,
  );
  assert.equal(again, first, 'an unchanged poll returns the previous list itself');
  const changed = keyed(
    first,
    [
      { id: 'a', n: 1 },
      { id: 'b', n: 3 },
      { id: 'c', n: 4 },
    ],
    key,
  );
  assert.notEqual(changed, first);
  assert.equal(changed[0], first[0], 'an unchanged row keeps its object');
  assert.notEqual(changed[1], first[1], 'a changed row is a new object');
  const moved = keyed(first, [first[1]!, first[0]!], key);
  assert.notEqual(moved, first, 'a move is a change of the list');
  assert.equal(moved[0], first[1]);
  assert.equal(keyed(first, [{ id: 'a', n: 1 }], key)[0], first[0], 'a removal keeps the rest');
});

test('F-130-T01: structural equality for poll replies', () => {
  assert.ok(sameValue({ a: [1, { b: null }] }, { a: [1, { b: null }] }));
  assert.ok(!sameValue({ a: 1 }, { a: 1, b: undefined }));
  assert.ok(!sameValue([1], { 0: 1 }));
  assert.ok(!sameValue({ a: 1 }, { a: '1' }));
});

test('F-130-T01: the stream reader finds refresh events across chunks and bounds what it holds', () => {
  let r = readStream('', ': connected\n\nevent: ref');
  assert.deepEqual(r.parts, [], 'no refresh yet');
  // B-300-T02: an older server sends `{}`: every part.
  r = readStream(r.pending, 'resh\ndata: {}\n\n: heartbeat\n\n');
  assert.deepEqual(r.parts, [...DASHBOARD_PARTS]);
  assert.equal(r.pending, '');
  assert.throws(() => readStream('', 'x'.repeat(STREAM_BOUND + 1)), /exceeds bound/);
});

test('B-300-T02: the stream reader unions the parts of every refresh in a chunk; anything unknown reads all', () => {
  const event = (data: string) => `event: refresh\ndata: ${data}\n\n`;
  assert.deepEqual(
    readStream('', event('{"parts":["approvals"]}') + ': heartbeat\n\n' + event('{"parts":["history","approvals"]}'))
      .parts,
    ['approvals', 'history'],
  );
  for (const data of ['{"parts":["approvals","weather"]}', 'not json', '{"parts":"approvals"}', '[]', 'null'])
    assert.deepEqual(readStream('', event(data)).parts, [...DASHBOARD_PARTS], data);
  assert.deepEqual(readStream('', 'event: refresh\n\n').parts, [...DASHBOARD_PARTS], 'no data line');
});

test('F-130-T49: the page picks what runs and what was just sent; what the owner picks or lets go stays', () => {
  const row = (id: string, over: Partial<FeedSortie> = {}) => toSortie(sortie({ id, ...over }));
  const none = { id: null, by: 'page' } as const;
  assert.deepEqual(nextPick(none, [row('a', { status: 'done' })]), none, 'nothing runs');
  const a = nextPick(none, [row('b', { waiting: 1 }), row('a')]);
  assert.deepEqual(a, { id: 'a', by: 'page' });
  assert.deepEqual(nextPick(a, [row('b'), row('a')]), a, 'it stays while it runs');
  assert.deepEqual(nextPick(a, [row('b'), row('a', { status: 'done' })]), { id: 'b', by: 'page' });
  assert.deepEqual(nextPick(a, [row('a', { waiting: 1 })]), none, 'one that waits for the owner is let go');
  const own = { id: 'c', by: 'owner' } as const;
  const letGo = { id: null, by: 'owner' } as const;
  for (const pick of [own, letGo]) assert.deepEqual(nextPick(pick, [row('a')]), pick);

  // A request just sent: its sortie is the one that was not there, and not one that came from elsewhere.
  const before = new Set(['a']);
  const rows = [
    row('t', { origin: 'telegram' }),
    row('p', { origin: 'panel' }),
    row('u'), // its channel is not known (yet)
    row('n', { status: 'done', origin: 'page' }),
    row('a'),
  ];
  for (const pick of [none, a, letGo, { id: 'z', by: 'sent' } as const])
    assert.deepEqual(nextPick(pick, rows, before), { id: 'n', by: 'sent' });
  assert.deepEqual(nextPick(own, rows, before), own, 'a sortie the owner picked is not taken away');
  assert.deepEqual(nextPick({ id: 'n', by: 'sent' }, rows), { id: 'n', by: 'sent' }, 'it stays after its end');
  assert.deepEqual(nextPick(letGo, [row('a')], before), letGo, 'not there yet');
});
