// F-256-T17: the planner proposes what comes next with its reason, and never moves the owner's areas. Invented projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { KeeperStore } from '../src/keeper.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { planNext, PlanStore, type PlanFacts } from '../src/planner.ts';
import { plannerOf } from '../src/planner-round.ts';
import type { UsageProvider } from '../src/usage-allowance.ts';

const NOW = new Date('2030-03-10T10:00:00Z');
const LONG_AGO = '2030-03-01T10:00:00Z';
const step = (id: string, more: Partial<WorkGraphNode> = {}) => {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: stepId.slice(0, 5),
    kind: 'step',
    title: `Title of ${stepId}`,
    area: 'one',
    areaRank: 1,
    placement: 1,
    pinned: false,
    state: 'available',
    status: 'planned',
    agentReady: true,
    claim: null,
    prs: [],
    dependsOn: [],
    remainingHours: 1,
    agentHours: 1,
    ...more,
  } as unknown as WorkGraphNode;
};
const plan = (nodes: WorkGraphNode[], more: Partial<PlanFacts> = {}) =>
  planNext(
    {
      nodes,
      records: [],
      taken: new Set(),
      worked: new Map(),
      findings: [],
      outcomes: [],
      repairs: [],
      unowned: [],
      usage: [],
      ...more,
    },
    NOW,
  );
/** The two kinds of finding a plan is made of, read and empty. */
const looked = (db: DatabaseSync, project: string, at: Date, more: object = {}) =>
  new KeeperStore(db).keep(
    project,
    { 'approvals-open': { found: [] }, 'waits-on-done': { found: [] }, ...more } as never,
    at,
    'main',
  );
const usage = (usedPercent: number): UsageProvider[] => [
  {
    provider: 'claude',
    observedAt: '2030-03-10T09:55:00Z',
    ageMinutes: 5,
    stale: false,
    windows: [
      {
        bucket: 'week',
        letter: 'W',
        windowMinutes: 10_080,
        usedPercent,
        expectedPercent: 50,
        tone: 'ok',
        resetsAt: '2030-03-12T10:00:00Z',
        stale: false,
      },
    ],
  },
];
const outcome = {
  project: 'alpha',
  kind: 'main-ci',
  subject: 'main',
  what: 'CI on main is red.',
  at: LONG_AGO,
  cleared: null,
};

test('F-256-T17: first what is broken, then what is half done, then new work, each with its reason', () => {
  const p = plan(
    [
      step('alpha:F-001-T01', { areaRank: 0 }),
      step('alpha:F-002-T02'),
      step('alpha:F-003-T01'),
      step('alpha:B-001-T01', { areaRank: 9 }),
    ],
    {
      records: [{ id: 'alpha:F-002', steps: 2, stepsDone: 1 }],
      worked: new Map([['alpha:F-003-T01', '2030-03-09T10:00:00Z']]),
      repairs: [{ n: 1, repo: 'alpha', state: 'open' } as never],
      outcomes: [{ ...outcome, outcome: 'repair', repair: 1 } as never],
    },
  );
  assert.deepEqual(
    p.next.map((l) => [l.why, l.step ?? l.title]),
    [
      ['repair', 'CI on main is red.'],
      ['bug', 'alpha:B-001-T01'],
      ['begun', 'alpha:F-003-T01'],
      ['record', 'alpha:F-002-T02'],
      ['new', 'alpha:F-001-T01'],
    ],
  );
  assert.deepEqual([p.next[3]!.n, p.next[3]!.of], [1, 2]);
});

test('F-256-T17: the areas keep the owner’s order; small steps go first only inside one, when little is left', () => {
  const nodes = [
    step('alpha:F-001-T01', { areaRank: 1, placement: 1, agentHours: 6 }),
    step('alpha:F-002-T01', { areaRank: 1, placement: 2 }),
    step('alpha:F-003-T01', { areaRank: 2, placement: 3 }),
  ];
  const ids = (used: number) => plan(nodes, { usage: usage(used) }).next.map((l) => l.step!.slice(6));
  assert.deepEqual(ids(20), ['F-001-T01', 'F-002-T01', 'F-003-T01']);
  assert.deepEqual(ids(80), ['F-002-T01', 'F-001-T01', 'F-003-T01']);
});

test('F-256-T17: what somebody has, waits or is the owner’s is not proposed', () => {
  const p = plan(
    [
      step('alpha:F-001-T01'),
      step('alpha:F-002-T01', { prs: [{ number: 4, state: 'open', ci: null }] }),
      step('alpha:F-003-T01', { agentReady: false, state: 'locked' }),
      step('alpha:F-004-T01', { status: 'implemented' }),
    ],
    { taken: new Set(['alpha:F-001-T01']) },
  );
  assert.deepEqual(p.next, []);
});

test('F-256-T17: waits that are over, holders nobody works on, what stood still and what has no project are named', () => {
  const locked = { agentReady: false, state: 'locked' } as const;
  const p = plan(
    [
      step('alpha:F-001-T01', { ownerKind: 'buy', agentReady: false }),
      step('alpha:F-001-T02', { ...locked, dependsOn: ['alpha:F-001-T01'] }),
      step('alpha:F-001-T03', { ...locked, dependsOn: ['alpha:F-001-T02'] }),
      step('alpha:F-002-T01'),
      step('alpha:F-002-T02', { ...locked, dependsOn: ['alpha:F-002-T01'] }),
      step('alpha:F-003-T01'),
      step('alpha:F-004-T01'),
      step('alpha:F-005-T01'),
    ],
    {
      worked: new Map([
        ['alpha:F-003-T01', LONG_AGO],
        ['alpha:F-004-T01', '2030-03-09T10:00:00Z'],
      ]),
      findings: [
        { project: 'alpha', kind: 'waits-on-done', subject: 'F-005-T01', what: 'It is over.', since: LONG_AGO },
        {
          project: 'alpha',
          kind: 'approvals-open',
          subject: 'x',
          what: 'docs/x.md: agreed on 2030-02-01, and no step carries it out: A yes',
          since: LONG_AGO,
        },
      ] as never,
      outcomes: [{ ...outcome, outcome: 'stopped', repair: 1 } as never],
      unowned: [
        { kind: 'repository', name: 'stray', since: LONG_AGO, told: null },
        { kind: 'setting', name: 'x.plist', since: LONG_AGO, told: null },
      ],
    },
  );
  assert.deepEqual(
    p.look.map((l) => [l.why, l.step ?? l.title, l.n]),
    [
      ['stopped', 'CI on main is red.', undefined],
      ['wait-over', 'alpha:F-005-T01', undefined],
      ['still', 'alpha:F-003-T01', undefined],
      ['waits-for-owner', 'alpha:F-001-T01', 2],
      ['waits-for-nobody', 'alpha:F-002-T01', 1],
      ['approval', 'A yes (docs/x.md)', undefined],
      ['repository', 'stray', undefined],
    ],
  );
});

test('F-256-T17: a few of each reason are named, and the rest is counted', () => {
  const p = plan([1, 2, 3, 4, 5, 6].map((n) => step(`alpha:B-00${n}-T01`, { placement: n })));
  assert.deepEqual([p.next.length, p.more], [4, { bug: 2 }]);
});

test('F-256-T17: the room of a subscription is what is left, full from 90%, and never guessed', () => {
  assert.deepEqual(plan([], { usage: usage(40) }).room, [
    { provider: 'claude', left: 60, full: false, until: '2030-03-12T10:00:00Z' },
  ]);
  assert.equal(plan([], { usage: usage(93) }).room[0]!.full, true);
  const old = usage(40).map((p) => ({ ...p, windows: p.windows.map((w) => ({ ...w, stale: true })) }));
  assert.deepEqual(plan([], { usage: old }).room, [{ provider: 'claude', left: null, full: false, until: null }]);
});

test('F-256-T17: one plan an hour; without the live index the last one stands with its time', async () => {
  const db = new DatabaseSync(':memory:');
  let reads = 0;
  let ready = true;
  const planner = plannerOf(db, {
    liveIndexGraph: async () => (
      reads++,
      (ready
        ? { state: 'ready', unknown: [], graph: { nodes: [step('alpha:F-001-T01')], records: [] } }
        : { state: 'failed' }) as never
    ),
    codingJobList: async () => [],
  });
  await planner.tick(NOW);
  await planner.tick(new Date('2030-03-10T10:30:00Z'));
  assert.equal(reads, 1);
  ready = false;
  await planner.tick(new Date('2030-03-10T12:00:00Z'));
  const last = new PlanStore(db).last()!;
  assert.deepEqual([reads, last.at, last.next[0]!.step], [2, NOW.toISOString(), 'alpha:F-001-T01']);
});

test('F-256-T17: a plan made without a part of its facts says which, in the plan and in the last look', async () => {
  const db = new DatabaseSync(':memory:');
  const planner = plannerOf(db, {
    liveIndexGraph: async () =>
      ({
        state: 'ready',
        unknown: [{ repo: 'beta', reason: 'no clone' }],
        graph: { nodes: [step('alpha:F-001-T01')], records: [] },
      }) as never,
    codingJobList: async () => [],
  });
  looked(db, 'alpha', NOW);
  await planner.tick(NOW);
  assert.deepEqual(new PlanStore(db).last()!.unread, ['beta']);
  assert.match(String(new PlanStore(db).lastLook()!.why), /beta/);
});

test('F-256-T17: a finding is named by what it is about, with no English sentence and no number of a record', () => {
  const what =
    'docs/ideas/lamps.md: agreed on 2030-02-01, its condition met on 2030-03-01, and no step carries it out: A second lamp (F-009)';
  const p = plan([], {
    findings: [
      { project: 'alpha', kind: 'approvals-open', subject: 'docs/ideas/lamps.md x', what, since: LONG_AGO },
      { project: 'alpha', kind: 'waits-on-done', subject: 'F-077-T01', what: 'done: It is over.', since: LONG_AGO },
    ] as never,
  });
  assert.deepEqual(
    p.look.map((l) => [l.why, l.title, l.step]),
    [
      ['wait-over', '', 'alpha:F-077-T01'],
      ['approval', 'A second lamp (docs/ideas/lamps.md)', null],
    ],
  );
});

test('F-256-T17: findings nobody could read are named, by project; before any look it says that too', async () => {
  const db = new DatabaseSync(':memory:');
  const nodes = [step('alpha:F-001-T01'), step('beta:F-001-T01')];
  const planner = plannerOf(db, {
    liveIndexGraph: async () => ({ state: 'ready', unknown: [], graph: { nodes, records: [] } }) as never,
    codingJobList: async () => [],
    allowances: () => [],
  });
  const store = new PlanStore(db);
  await planner.tick(NOW);
  assert.deepEqual(store.last()!.unread, ['findings'], 'nobody looked yet');
  const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
  looked(db, 'alpha', later(1));
  await planner.tick(later(1));
  assert.deepEqual(store.last()!.unread, ['findings:beta'], 'one project was never looked at');
  looked(db, 'alpha', later(2), { 'approvals-open': { unread: 'The live index did not answer.' } });
  looked(db, 'beta', later(2), { 'main-ci': { unread: 'The plan does not use this one.' } });
  await planner.tick(later(2));
  assert.deepEqual(store.last()!.unread, ['findings:alpha']);
  assert.match(String(store.lastLook()!.why), /findings of alpha/);
  looked(db, 'alpha', later(3));
  looked(db, 'beta', later(3));
  await planner.tick(later(3));
  assert.equal(store.last()!.unread, undefined);
  assert.equal(store.lastLook()!.why, null);
});

test('F-256-T45: a round reads the steps added or closed since the last one, not one whose state changed otherwise', async () => {
  const db = new DatabaseSync(':memory:');
  const old = step('alpha:F-001-T01', { title: 'Export the invoice ledger as a spreadsheet file' });
  const newer = { title: 'Download the invoice ledger as a spreadsheet export' };
  const others = ['Rotate the signing certificate', 'Colour the calendar header', 'Retry a failed webhook'].map(
    (title, i) => step(`alpha:F-003-T0${i + 1}`, { title }),
  );
  let nodes = [old, ...others];
  const planner = plannerOf(db, {
    liveIndexGraph: async () => ({ state: 'ready', unknown: [], graph: { nodes, records: [] } }) as never,
    codingJobList: async () => [],
    allowances: () => [],
  });
  let hour = 0;
  const count = async (status?: string) => {
    if (status) nodes = [old, ...others, step('beta:F-002-T01', { ...newer, status } as never)];
    await planner.tick(new Date(NOW.getTime() + hour++ * 3_600_000));
    return new PlanStore(db).last()!.overtaken;
  };
  assert.equal(await count(), 0);
  assert.equal(await count('planned'), 1, 'added');
  assert.equal(await count('ready'), 0, 'only made ready');
  assert.equal(await count('verified'), 1, 'closed');
  assert.equal(await count('verified'), 0, 'nothing new');
});
