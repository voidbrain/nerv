// F-170-T34: one forecast source for every view. The speed, the saved settings and each provider's weekly allowance
// (F-170-T25) come from one function, so Your turn, the Summary, the river, the backlog, the work graph and the
// baselines land steps on the Timeline's dates. Invented steps, jobs and snapshots only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../src/forecast.ts';
import { forecastPlan, withAllowance } from '../src/forecast-plan.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { UsageProvider } from '../src/usage-allowance.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2030, 0, 7, 9, 0).getTime();

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: 'alpha:' + id,
    repo: 'alpha',
    stepId: id,
    parent: null,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement: null,
    ownerKind: null,
    remainingHours: null,
    agentHours: 4,
    ownerHours: null,
    estimate: 4,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo: 'alpha', file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: null,
    agentReady: null,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
    ...over,
  }) as WorkGraphNode;

const claude = (usedPercent: number, resetsAt: number): UsageProvider => ({
  provider: 'claude',
  observedAt: new Date(now).toISOString(),
  ageMinutes: 0,
  stale: false,
  windows: [
    {
      bucket: 'week',
      letter: 'W',
      windowMinutes: 10080,
      usedPercent,
      expectedPercent: null,
      tone: 'ok',
      resetsAt: new Date(resetsAt).toISOString(),
      stale: false,
    },
  ],
});

// 8 h landed yesterday by no NERV job (owner 2026-12-14: it counts for Claude), Claude's week 80% used: 10 h a week.
const nodes = [
  node('DONE', { state: 'done', status: 'closed', closedOn: new Date(now - DAY).toISOString(), actualHours: 8 }),
  ...['A', 'B', 'C', 'D', 'E', 'F'].map((id) => node(id)),
];
const sources = {
  saved: { queues: 1, hoursPerDay: 8 },
  queuesRan: 1,
  landingHours: null,
  usage: [claude(80, now + 2 * DAY)],
  jobs: [],
};

test("F-170-T34: the plan carries each provider's allowance, so any view's forecast is capped as the Timeline's", () => {
  const { speed, settings, allowances } = forecastPlan(nodes, sources, now);
  assert.deepEqual(allowances, [{ provider: 'claude', hours: 10, used: 0.8, resetsAt: now + 2 * DAY }]);
  assert.deepEqual(settings.allowance?.queues, { 1: 'claude' });
  const capped = forecast(nodes, settings, speed, now);
  const free = forecast(nodes, { ...settings, allowance: undefined }, speed, now);
  // Six 4-hour steps at 10 h a week take weeks; uncapped at 8 h a day, within the week.
  assert.ok(free.last! < now + 7 * DAY, 'uncapped lands within days');
  assert.ok(capped.last! > now + 2 * DAY + 14 * DAY, 'capped lands weeks after the reset');
});

test('F-170-T34: with no usage snapshot nothing caps, and the speed is the one every view measured before', () => {
  const { speed, settings } = forecastPlan(nodes, { ...sources, usage: [] }, now);
  assert.equal(speed.hoursPerDay, 0.6);
  assert.equal(speed.queuesRan, 1);
  assert.deepEqual(settings.allowance, { queues: { 1: 'claude' }, providers: [] });
  assert.equal(settings.hoursPerDay, 8);
});

test("F-170-T34: the Timeline's what-if adds its agent choice and upgrade to the same plan", () => {
  const { settings, allowances } = forecastPlan(nodes, sources, now);
  const local = withAllowance(settings, allowances, now, { 1: 'opencode-local' }, null);
  assert.deepEqual(local.allowance?.queues, { 1: null });
  const up = withAllowance(settings, allowances, now, {}, { provider: 'claude', factor: 2, from: 0, weeks: 1 });
  assert.deepEqual(up.allowance?.upgrade, { provider: 'claude', factor: 2, from: 0, weeks: 1 });
});

// F-185-T24 (owner 2026-12-16, "1800 lowers"): a queue stopped through its control (F-164-T93) lowers the queue count
// every view's forecast uses; a paused queue stays counted.
test('F-185-T24: a stopped queue lowers the forecast queue count, a paused one does not', () => {
  const saved = { ...sources.saved, queues: 3 };
  const plan = (controls: { queue: number; control: 'paused' | 'stopped' }[]) =>
    forecastPlan(nodes, { ...sources, saved, controls }, now).settings.queues;
  assert.equal(plan([]), 3);
  assert.equal(plan([{ queue: 3, control: 'stopped' }]), 2);
  assert.equal(plan([{ queue: 3, control: 'paused' }]), 3);
});

// B-434-T02 (review of #1862): queue 1 stopped of 3 leaves queues 2 and 3 running; the forecast labels its items and
// books their provider allowances by those numbers, not 1 and 2.
test('B-434-T02: with queue 1 stopped of 3 the forecast runs on queues 2 and 3', () => {
  const saved = { ...sources.saved, queues: 3 };
  const { speed, settings } = forecastPlan(
    nodes,
    { ...sources, saved, controls: [{ queue: 1, control: 'stopped' }] },
    now,
  );
  assert.equal(settings.queues, 2);
  assert.deepEqual(settings.queueNumbers, [2, 3]);
  assert.deepEqual(settings.allowance?.queues, { 1: 'claude', 2: 'claude', 3: 'claude' });
  const queues = new Set(forecast(nodes, { ...settings, allowance: undefined }, speed, now).items.map((i) => i.queue));
  assert.deepEqual([...queues].sort(), [2, 3]);
  // The allowance is booked under the running queue's own number: queue 2 on a local model is not capped.
  const local = withAllowance(settings, [{ provider: 'claude', hours: 10, used: 0.8, resetsAt: now + 2 * DAY }], now, {
    2: 'opencode-local',
    3: 'opencode-local',
  });
  assert.deepEqual(local.allowance?.queues, { 1: 'claude', 2: null, 3: null });
  const free = forecast(nodes, { ...local, allowance: undefined }, speed, now);
  assert.equal(forecast(nodes, local, speed, now).last, free.last);
});

test('B-612-T04: forecastPlan carries open batches of queues above the saved number without changing other plans', () => {
  const base = forecastPlan(nodes, { ...sources, usage: [] }, now);
  const same = forecastPlan(
    nodes,
    {
      ...sources,
      usage: [],
      batches: [
        { queue: 1, steps: [{ step: 'alpha:A', state: 'open' }] },
        { queue: 2, steps: [{ step: 'alpha:B', state: 'open' }], closing: { sweep: 'done' } },
        { queue: 3, steps: [{ step: 'alpha:C', state: 'done' }] },
      ],
    },
    now,
  );
  assert.equal(same.settings.held, undefined);
  assert.deepEqual(same, base, 'no open queue above the number leaves the plan identical');
  assert.deepEqual(
    forecast(nodes, same.settings, same.speed, now),
    forecast(nodes, base.settings, base.speed, now),
    'dates stay identical',
  );

  // Queue 2 above saved 1 holds A and B; neither is planned on queue 1.
  const above = forecastPlan(
    nodes,
    {
      ...sources,
      usage: [],
      batches: [
        {
          queue: 2,
          steps: [
            { step: 'alpha:A', state: 'open' },
            { step: 'alpha:B', state: 'open' },
          ],
        },
      ],
    },
    now,
  );
  assert.deepEqual(above.settings.held, { 2: ['alpha:A', 'alpha:B'] });
  const planned = forecast(nodes, above.settings, above.speed, now);
  const by = Object.fromEntries(planned.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:A']!.queue, 2);
  assert.equal(by['alpha:B']!.queue, 2);
  assert.equal(by['alpha:C']!.queue, 1);

  // Stopped queue 2 still holds its open step A, while its skipped step B is free for queue 1.
  const stopped = forecastPlan(
    nodes,
    {
      ...sources,
      usage: [],
      controls: [{ queue: 2, control: 'stopped' }],
      batches: [
        {
          queue: 2,
          steps: [
            { step: 'alpha:A', state: 'open' },
            { step: 'alpha:B', state: 'skipped' },
          ],
        },
      ],
    },
    now,
  );
  assert.deepEqual(stopped.settings.held, { 2: ['alpha:A'] });
  const stoppedPlan = Object.fromEntries(
    forecast(nodes, stopped.settings, stopped.speed, now).items.map((i) => [i.id, i.queue]),
  );
  assert.equal(stoppedPlan['alpha:A'], 2);
  assert.equal(stoppedPlan['alpha:B'], 1);

  // A night queue above the number stays on its night, and with queue 1 stopped of 2, queue 2 is not above 2.
  const night = {
    queue: 8,
    runner: 'claude' as const,
    model: 'default',
    from: '23:00',
    to: '03:00',
    batch: { frozen: '2030-01-07T08:00:00.000Z', steps: ['alpha:F'] },
    drafts: [],
  };
  const mixed = forecastPlan(
    nodes,
    {
      ...sources,
      usage: [],
      saved: { queues: 2, hoursPerDay: 8, nights: [night] },
      controls: [{ queue: 1, control: 'stopped' }],
      batches: [
        { queue: 2, steps: [{ step: 'alpha:A', state: 'open' }] },
        { queue: 3, steps: [{ step: 'alpha:B', state: 'open' }] },
        { queue: 8, steps: [{ step: 'alpha:F', state: 'open' }] },
      ],
    },
    now,
  );
  assert.deepEqual(mixed.settings.held, { 3: ['alpha:B'] });
  const mixedQueues = Object.fromEntries(
    forecast(nodes, mixed.settings, mixed.speed, now).items.map((i) => [i.id, i.queue]),
  );
  assert.equal(mixedQueues['alpha:A'], 2);
  assert.equal(mixedQueues['alpha:B'], 3);
  assert.equal(mixedQueues['alpha:F'], -1);
});
