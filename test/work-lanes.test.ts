// F-276-T02: the lanes of a stretch are a pure function of the rows; what NERV did not record is "not known".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { OutsideAgents } from '../src/outside-agents.ts';
import {
  QueueStateLog,
  laneStretch,
  workLanes,
  type LaneAgent,
  type LaneInput,
  type LaneRun,
} from '../src/work-lanes.ts';

const at = (h: number) => new Date(Date.UTC(2026, 11, 28, 0, 0) + h * 3600_000);
const run = (id: string, queue: number | null, from: number, to: number | null, agent = 'claude'): LaneRun => ({
  runId: id,
  project: 'alpha',
  step: 'F-001-T01',
  agent,
  model: 'm1',
  queue,
  started: at(from).toISOString(),
  ended: to === null ? null : at(to).toISOString(),
  result: to === null ? 'running' : 'finished',
});
const base = (over: Partial<LaneInput> = {}): LaneInput => ({
  from: at(0),
  to: at(10),
  now: at(10),
  runs: [],
  agents: [],
  changes: [],
  ...over,
});

test('an empty stretch has no lane', () => {
  assert.deepEqual(workLanes(base()).lanes, []);
});

test('overlapping jobs of one queue stay in its one lane; the gaps are not known, never idle', () => {
  const { lanes } = workLanes(base({ runs: [run('a', 1, 1, 4), run('b', 1, 3, 5)] }));
  assert.equal(lanes.length, 1);
  assert.deepEqual(
    lanes[0]!.pieces.map((p) => p.start),
    [at(1).toISOString(), at(3).toISOString()],
  );
  assert.deepEqual(lanes[0]!.unknown, [
    { from: at(0).toISOString(), to: at(1).toISOString() },
    { from: at(5).toISOString(), to: at(10).toISOString() },
  ]);
});

test('waits come with the reason NERV recorded; the state before the stretch carries in', () => {
  const reason = { en: 'Waits on x.', it: 'Attende x.' };
  const changes = [
    { queue: 2, at: at(-3).toISOString(), state: 'waiting' as const, reason },
    { queue: 2, at: at(4).toISOString(), state: 'running' as const, reason: null },
    {
      queue: 2,
      at: at(6).toISOString(),
      state: 'paused' as const,
      reason: { en: 'Paused by you.', it: 'In pausa, da te.' },
    },
  ];
  const [lane] = workLanes(base({ changes })).lanes;
  assert.deepEqual(lane!.waits, [
    { state: 'waiting', start: at(-3).toISOString(), end: at(4).toISOString(), reason },
    {
      state: 'paused',
      start: at(6).toISOString(),
      end: null,
      reason: { en: 'Paused by you.', it: 'In pausa, da te.' },
    },
  ]);
  assert.deepEqual(lane!.unknown, []);
});

test('before its first record a queue is not known', () => {
  const changes = [{ queue: 1, at: at(6).toISOString(), state: 'idle' as const, reason: null }];
  const [lane] = workLanes(base({ changes })).lanes;
  assert.deepEqual(lane!.unknown, [{ from: at(0).toISOString(), to: at(6).toISOString() }]);
});

test('a job over midnight and over the change of clocks keeps its instants, in UTC', () => {
  const start = '2026-10-24T22:30:00.000Z';
  const end = '2026-10-25T01:30:00.000Z'; // Europe/Rome ends summer time at 01:00 UTC
  const r = { ...run('n', 1, 0, 1), started: start, ended: end };
  const { lanes } = workLanes(
    base({
      from: new Date('2026-10-24T00:00:00Z'),
      to: new Date('2026-10-26T00:00:00Z'),
      now: new Date('2026-10-26T00:00:00Z'),
      runs: [r],
    }),
  );
  assert.equal(lanes[0]!.pieces[0]!.start, start);
  assert.equal(lanes[0]!.pieces[0]!.end, end);
});

test('a piece with no end is open since its start, with its last sign of life; a lost agent is known to its last beat', () => {
  const agents: LaneAgent[] = [
    {
      name: 'Reader',
      step: 'beta:F-002-T01',
      since: at(1).toISOString(),
      heard: at(2).toISOString(),
      ended: null,
      how: 'lost',
    },
    { name: 'Live', step: null, since: at(8).toISOString(), heard: at(9).toISOString(), ended: null, how: 'running' },
  ];
  const { lanes } = workLanes(base({ agents }));
  const lost = lanes.find((l) => l.id === 'agent-Reader')!;
  assert.deepEqual(lost.pieces[0]!.open, { since: at(1).toISOString(), lastSeen: at(2).toISOString() });
  assert.equal(lost.pieces[0]!.end, null);
  assert.equal(lost.pieces[0]!.result, 'lost');
  assert.deepEqual(lost.unknown, [
    { from: at(0).toISOString(), to: at(1).toISOString() },
    { from: at(2).toISOString(), to: at(10).toISOString() },
  ]);
  assert.equal(lanes.find((l) => l.id === 'agent-Live')!.unknown.at(-1)!.to, at(8).toISOString());
});

test('an Antigravity job has a lane of its own; a queue-less run of another agent has none', () => {
  const { lanes } = workLanes(base({ runs: [run('x', null, 1, 2, 'antigravity'), run('y', null, 1, 2, 'claude')] }));
  assert.deepEqual(
    lanes.map((l) => l.id),
    ['antigravity-x'],
  );
});

test('a stretch after now is not known as far as now ends', () => {
  const { lanes } = workLanes(base({ now: at(5), runs: [run('a', 1, 1, null)] }));
  assert.deepEqual(lanes[0]!.unknown, [{ from: at(0).toISOString(), to: at(1).toISOString() }]);
});

test('the stretch is at most seven days', () => {
  const now = at(0);
  const ask = (q: string) => laneStretch(new URLSearchParams(q), now);
  assert.equal(ask('').to.getTime(), now.getTime());
  assert.doesNotThrow(() => ask('from=2026-12-21T00:00:00Z&to=2026-12-28T00:00:00Z'));
  assert.throws(() => ask('from=2026-12-20T23:59:59Z&to=2026-12-28T00:00:00Z'), /at most 7 days/);
  assert.throws(() => ask('from=2026-12-28T00:00:00Z&to=2026-12-27T00:00:00Z'), /before/);
  assert.throws(() => ask('from=soon'), /time/);
  assert.throws(() => ask('x=1'), /Unknown/);
});

test('the state log writes one row a change, also across a restart of NERV, and the answer joins the tables', () => {
  const db = new DatabaseSync(':memory:');
  const log = new QueueStateLog(db);
  const words = { en: 'Waits on y.', it: 'Attende y.' };
  log.record(1, 'idle', null, at(0));
  log.record(1, 'idle', null, at(1));
  log.record(1, 'waiting', words, at(2));
  const restarted = new QueueStateLog(db);
  restarted.record(1, 'waiting', words, at(3));
  restarted.record(1, 'running', null, at(4));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM queue_state_changes').get() as { n: number }).n, 3);
  db.exec(
    'CREATE TABLE coding_runs(run_id TEXT, repo_id TEXT, step_id TEXT, agent TEXT, model TEXT, queue INTEGER, started TEXT, ended TEXT, result TEXT)',
  );
  db.prepare('INSERT INTO coding_runs VALUES(?,?,?,?,?,?,?,?,?)').run(
    'r',
    'alpha',
    'F-1',
    'claude',
    null,
    1,
    at(4).toISOString(),
    at(6).toISOString(),
    'finished',
  );
  const { lanes } = new OutsideAgents(db).lanes(at(0), at(10), at(10));
  assert.equal(lanes[0]!.pieces.length, 1);
  assert.deepEqual(lanes[0]!.waits, [
    { state: 'waiting', start: at(2).toISOString(), end: at(4).toISOString(), reason: words },
  ]);
  // No prompt, output or secret is in the answer.
  assert.doesNotMatch(JSON.stringify(lanes), /prompt|output/);
});
