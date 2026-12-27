// F-181-T10: one group of steps for the one group panel: a river batch, an owner session or a night run, each with
// its kind, start and length and its steps in order. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchGroup, checksDone, groupItems, nightGroup, sessionGroup, slotFill } from '../src/step-groups.ts';
import type { RiverPlanBatch } from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { ForecastNight } from '../src/forecast.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: 'alpha:' + id,
    repo: 'alpha',
    stepId: id,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    remainingHours: null,
    agentHours: 2,
    ownerHours: null,
    state: 'available',
    ...over,
  }) as WorkGraphNode;

const at = (day: string, hour: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!, hour).getTime();
};

test('F-181-T10: a batch keeps its queue, round, start, counts and steps as the river plans them', () => {
  const batch: RiverPlanBatch = {
    id: 'q1-b2',
    queue: 1,
    round: 2,
    number: 7,
    zone: 'queued',
    status: 'waiting',
    steps: [
      {
        id: 'alpha:S1',
        title: 'Step S1',
        area: 'misc',
        hours: 2,
        next: true,
        verify: false,
        done: false,
        skipped: false,
        reason: null,
        waiting: false,
        owner: false,
        ownerKind: null,
        waitsOnOwner: false,
        category: null,
      },
    ],
    done: 0,
    hoursLeft: 2,
    start: 1000,
    since: null,
    dependsOn: [],
    needs: [],
  };
  const g = batchGroup(batch);
  assert.equal(g.kind, 'batch');
  assert.equal(g.id, 'q1-b2');
  assert.deepEqual([g.queue, g.round, g.start, g.done, g.hoursLeft], [1, 2, 1000, 0, 2]);
  // B-435-T02: the queue's own batch number, for the panel's heading.
  assert.equal(g.kind === 'batch' && g.number, 7);
  assert.deepEqual(g.steps, [
    { id: 'alpha:S1', title: 'Step S1', hours: 2, done: false, next: true, verify: false, waiting: false },
  ]);
});

test("F-181-T10: a session starts at its kept time, else the evening's, and lists its steps from the graph", () => {
  const nodes = [
    node('S1', { lane: 'owner', ownerHours: 0.5, title: 'Look at it' }),
    node('S2', { state: 'done', lane: 'owner', ownerHours: 0.25 }),
  ];
  const s = sessionGroup(
    { day: '2026-12-12', items: ['alpha:S1', 'alpha:S2', 'alpha:GONE'], minutes: 45, confirmed: false },
    nodes,
  );
  assert.equal(s.kind, 'session');
  assert.equal(s.id, 'session-2026-12-12');
  assert.equal(s.day, '2026-12-12');
  assert.equal(s.start, at('2026-12-12', 19));
  assert.deepEqual([s.minutes, s.kept], [45, false]);
  assert.deepEqual(
    s.steps.map((x) => [x.id, x.title, x.hours, x.done]),
    [
      ['alpha:S1', 'Look at it', 0.5, false],
      ['alpha:S2', 'Step S2', 0.25, true],
      ['alpha:GONE', 'alpha:GONE', null, false],
    ],
  );
  const kept = sessionGroup({ day: '2026-12-13', time: '09:30', items: [], minutes: 30, confirmed: true }, nodes);
  assert.equal(kept.kind, 'session');
  assert.equal(kept.id, 'session-2026-12-13T09:30');
  assert.equal(kept.start, at('2026-12-13', 9) + 30 * 60_000);
  assert.equal(kept.kept, true);
});

// F-170-T15: a night is its night queue's, from that queue's From hour.
const night = (over: Partial<ForecastNight>): ForecastNight => ({
  queue: 3,
  day: '2026-12-12',
  start: at('2026-12-12', 23),
  from: '23:00',
  to: '05:00',
  length: 6,
  model: 'default',
  items: [],
  drafts: [],
  hours: 0,
  ...over,
});

test('F-181-T10: a night starts at its night queue start and keeps its hours', () => {
  const n = nightGroup(night({ items: ['alpha:S3'], hours: 2.5 }), [node('S3', { remainingHours: 1.5 })]);
  assert.equal(n.kind, 'night');
  assert.equal(n.id, 'night-3-2026-12-12');
  assert.equal(n.day, '2026-12-12');
  assert.equal(n.start, at('2026-12-12', 23));
  assert.equal(n.hours, 2.5);
  assert.deepEqual(
    n.steps.map((x) => [x.id, x.hours]),
    [['alpha:S3', 1.5]],
  );
});

test('F-170-T16: a session or night lists its steps as cards: project icon, title, hours, one line', () => {
  const repos = [{ id: 'alpha', emoji: '🅰️', label: 'Alpha' }];
  const nodes = [
    node('F-001-T01', { ownerHours: 0.25, agentHours: 0, lane: 'owner', ownerKind: 'check', area: 'core' }),
    node('F-001-T02', { area: 'misc' }),
  ];
  assert.deepEqual(groupItems(['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:F-009-T01'], nodes, repos), [
    {
      id: 'alpha:F-001-T01',
      icon: '🅰️',
      title: 'Step F-001-T01',
      duration: '0.25 h',
      description: 'Alpha:F-001-T01 · core',
    },
    {
      id: 'alpha:F-001-T02',
      icon: '🅰️',
      title: 'Step F-001-T02',
      duration: '2 h',
      description: 'Alpha:F-001-T02 · misc',
    },
    // A step the graph no longer has keeps its ID as its title, with no hours.
    { id: 'beta:F-009-T01', title: 'beta:F-009-T01' },
  ]);
  // A project without an icon shows its name.
  assert.equal(
    groupItems(['alpha:F-001-T02'], nodes, [{ id: 'alpha', emoji: null, label: 'Alpha' }])[0]!.icon,
    'Alpha',
  );
});

// F-181-T38 (the approved mock's Planned panel, "Night Fri 12 Dec 23:00 · planned · 1 of 3 h", "3 h free"): a slot's
// hours filled out of its length: a night's work out of the night's hours, a session's steps out of its minutes.
test('F-181-T38: slotFill says the hours a slot holds out of its length', () => {
  const n = nightGroup(night({ items: ['alpha:S3'], hours: 1, length: 3 }), [node('S3', { remainingHours: 1 })]);
  assert.deepEqual(slotFill(n), { filled: 1, of: 3 });
  const nodes = [node('S1', { remainingHours: 0.5 }), node('S2', { remainingHours: null, agentHours: null })];
  const session = sessionGroup(
    { day: '2026-12-13', items: ['alpha:S1', 'alpha:S2'], minutes: 60, confirmed: false },
    nodes,
  );
  assert.deepEqual(slotFill(session), { filled: 0.5, of: 1 });
  const empty = sessionGroup({ day: '2026-12-13', items: [], minutes: 30, confirmed: true }, nodes);
  assert.deepEqual(slotFill(empty), { filled: 0, of: 0.5 });
});

// F-181-T38 (the approved mock's picked day, "Session 18:00–19:00 · kept · 1 check done"): the owner's steps kept in a
// session and done since; the forecast lists only its open ones.
test('F-181-T38: checksDone counts the done owner steps kept at the session’s day and hour', () => {
  const done = { state: 'done', ownerKind: 'check' } as const;
  const nodes = [node('S1', done), node('S2', done), node('S3', done), node('S4', { state: 'done' }), node('S5')];
  const confirmed = {
    'alpha:S1': '2026-12-13',
    'alpha:S2': '2026-12-13',
    'alpha:S3': '2026-12-14',
    'alpha:S4': '2026-12-13',
    'alpha:S5': '2026-12-13',
  };
  const session = (time?: string) =>
    sessionGroup(
      { day: '2026-12-13', ...(time ? { time } : {}), items: ['alpha:S5'], minutes: 30, confirmed: true },
      nodes,
    );
  assert.equal(checksDone(session(), nodes, { confirmed, times: { 'alpha:S2': '10:00' } }), 1);
  assert.equal(checksDone(session('10:00'), nodes, { confirmed, times: { 'alpha:S2': '10:00' } }), 1);
  assert.equal(checksDone(session(), nodes, {}), 0);
});
