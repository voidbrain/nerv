// F-170-T25: each provider's weekly allowance in agent hours and the cap it puts on the forecast (owner 2026-12-14,
// "T25 ok"). Invented steps, jobs and snapshots only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { usageView, type UsageProvider } from '../src/usage-allowance.ts';
import {
  allowancePlan,
  upgradeWith,
  allowanceText,
  landedByProvider,
  nearlyUsed,
  providerAllowances,
  queueRunners,
  type AllowancePlan,
} from '../src/provider-allowance.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2030, 0, 7, 9, 0).getTime();

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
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
});

const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1, samples: 0 };
const job = (step: string, agent: string, started: string, billing?: 'api-credit') => ({
  repoId: 'alpha',
  stepId: step,
  agent,
  started,
  ...(billing ? { billing } : {}),
});
const landed = (id: string, daysAgo: number, actualHours: number | null, agentHours = 4) =>
  node(id, {
    state: 'done',
    status: 'closed',
    closedOn: new Date(now - daysAgo * DAY).toISOString(),
    actualHours,
    agentHours,
  });
const week = (usedPercent: number, resetsAt: number | null) => ({
  bucket: 'week',
  letter: 'W',
  windowMinutes: 10080,
  usedPercent,
  expectedPercent: null,
  tone: 'ok' as const,
  resetsAt: resetsAt === null ? null : new Date(resetsAt).toISOString(),
  stale: false,
});
const usage = (provider: string, windows: UsageProvider['windows']): UsageProvider => ({
  provider,
  observedAt: new Date(now).toISOString(),
  ageMinutes: 0,
  stale: false,
  windows,
});

test("F-170-T25: the last 7 days' landed agent hours count for the provider of the newest job on each step", () => {
  const nodes = [
    landed('A', 1, 3),
    landed('B', 2, null, 5),
    landed('C', 3, 2),
    landed('D', 3, 7),
    landed('E', 8, 9),
    landed('F', 1, 4),
    landed('G', 1, 6),
    node('H', { closedOn: new Date(now - DAY).toISOString(), lane: 'owner', ownerHours: 1 }),
  ];
  const jobs = [
    job('A', 'codex', '2030-01-05T08:00:00Z'),
    job('A', 'claude', '2030-01-06T08:00:00Z'),
    job('B', 'claude', '2030-01-05T08:00:00Z'),
    job('C', 'codex', '2030-01-04T08:00:00Z'),
    job('D', 'claude-sdk', '2030-01-04T08:00:00Z', 'api-credit'),
    job('E', 'claude', '2029-12-30T08:00:00Z'),
    job('F', 'opencode', '2030-01-06T08:00:00Z'),
    job('H', 'claude', '2030-01-06T08:00:00Z'),
  ];
  // A: the newest job (claude) counts its 3 actual hours; B its 5-hour estimate; C codex; D API credit, F a local model,
  // G no NERV job: Claude, the agent an unnamed queue runs (most steps land from sessions outside NERV); E older than
  // 7 days and H the owner's: none.
  assert.deepEqual(landedByProvider(nodes, jobs, now), { claude: 14, codex: 2 });
});

test("F-170-T25: a provider's allowance is its landed hours over the week's share used, else 'allowance unknown'", () => {
  const resets = now + 2 * DAY;
  const a = providerAllowances(
    [
      usage('claude', [week(40, resets)]),
      usage('codex', [week(10, resets)]),
      usage('antigravity', [{ ...week(30, resets), bucket: 'session', letter: 'S', windowMinutes: 300 }]),
      usage('gemini', [week(0, resets)]),
    ],
    { claude: 8, antigravity: 3, gemini: 2 },
    now,
  );
  assert.deepEqual(a, [
    { provider: 'claude', hours: 20, used: 0.4, resetsAt: resets },
    // No landed work, no weekly window, nothing used this week: unknown.
    { provider: 'codex', hours: null, used: 0.1, resetsAt: resets },
    { provider: 'antigravity', hours: null, used: 0, resetsAt: null },
    { provider: 'gemini', hours: null, used: 0, resetsAt: resets },
  ]);
});

const two = [node('A', { placement: 1 }), node('B', { placement: 2 })];
const claudeWeek = (hours: number | null, used: number): AllowancePlan => ({
  queues: { 1: 'claude' },
  providers: [{ provider: 'claude', hours, used, resetsAt: now + 2 * DAY }],
});
const starts = (allowance?: AllowancePlan, extra: object = {}) =>
  forecast(two, { queues: 1, hoursPerDay: 8, ...(allowance ? { allowance } : {}), ...extra }, flat, now).items.map(
    (i) => [i.id.slice(6), (i.start - now) / HOUR],
  );

test('F-170-T25: a week whose allowance runs out moves the next step to the week after; hours a day stay', () => {
  // 10 h a week, half used: A's 4 h fit (5 + 4), B's would make 13: it starts when the week resets, two days on.
  assert.deepEqual(starts(claudeWeek(10, 0.5)), [
    ['A', 0],
    ['B', 48],
  ]);
  // Without an allowance, or with room for both, B follows A at 8 h a day (4 h of work is half a day).
  assert.deepEqual(starts(), [
    ['A', 0],
    ['B', 12],
  ]);
  assert.deepEqual(starts(claudeWeek(20, 0.5)), starts());
});

test("F-170-T25: 'allowance unknown' and a local model keep today's speed", () => {
  assert.deepEqual(starts(claudeWeek(null, 0.5)), starts());
  assert.deepEqual(starts({ ...claudeWeek(10, 0.5), queues: { 1: null } }), starts());
});

test('F-170-T25: what-if: switching the queue to another provider, or a plan upgrade for chosen weeks', () => {
  const both: AllowancePlan = {
    queues: { 1: 'codex' },
    providers: [...claudeWeek(10, 0.5).providers, { provider: 'codex', hours: 40, used: 0.1, resetsAt: now + DAY }],
  };
  assert.deepEqual(starts(both), starts());
  // Twice the allowance this week: B fits; an upgrade from next week on leaves this week as it was.
  const up = (from: number) => ({ ...claudeWeek(10, 0.5), upgrade: { provider: 'claude', factor: 2, from, weeks: 1 } });
  assert.deepEqual(starts(up(0)), starts());
  assert.deepEqual(starts(up(1)), starts(claudeWeek(10, 0.5)));
});

test('F-170-T25: a night queue on a cloud provider uses its allowance; moved to a local model it leaves it to the day', () => {
  const nights = [
    {
      queue: 2,
      runner: 'claude' as const,
      model: 'default',
      from: '23:00',
      to: '05:00',
      batch: null,
      drafts: ['alpha:N'],
    },
  ];
  const nodes = [...two, node('N', { placement: 3, agentHours: 2 })];
  const run = (queues: AllowancePlan['queues']) =>
    forecast(
      nodes,
      { queues: 1, hoursPerDay: 8, nights, allowance: { ...claudeWeek(12, 0.25), queues } },
      flat,
      now,
    ).items.find((i) => i.id === 'alpha:B')!.start;
  // 12 h, 3 used: the night's 2 h and A's 4 h leave 3 h, so B's 4 h wait for the reset; on a local model B fits.
  assert.equal(run({ 1: 'claude', 2: 'claude' }), now + 2 * DAY);
  assert.equal(run({ 1: 'claude', 2: null }), now + 12 * HOUR);
});

test("F-170-T25: each queue's agent: a + Queue run's runner, else Claude; a night queue's own runner; the what-if's choice", () => {
  const runs = [{ runner: 'codex' as const, model: 'default', start: 'now' as const }];
  const nights = [{ queue: 5, runner: 'opencode-local' as const }];
  assert.deepEqual(queueRunners({ queues: 2, runs }, nights, now, {}), {
    1: 'claude',
    2: 'codex',
    5: 'opencode-local',
  });
  assert.deepEqual(queueRunners({ queues: 2, runs }, nights, now, { 1: 'antigravity', 5: 'claude' }), {
    1: 'antigravity',
    2: 'codex',
    5: 'claude',
  });
});

test('F-170-T25: the plan names each queue by its provider, a local model by none, and keeps the upgrade', () => {
  const providers = claudeWeek(10, 0.5).providers;
  const upgrade = { provider: 'claude', factor: 2, from: 0, weeks: 1 };
  assert.deepEqual(allowancePlan({ 1: 'claude', 2: 'opencode-local' }, providers, upgrade), {
    queues: { 1: 'claude', 2: null },
    providers,
    upgrade,
  });
  assert.equal('upgrade' in allowancePlan({}, providers, null), false);
});

test('F-170-T25: an allowance in words, English and Italian, or unknown', () => {
  const en = { tlAllowance: '{p}: {h} h a week, {u}% used', tlAllowanceUnknown: '{p}: allowance unknown' };
  const it = { tlAllowance: '{p}: {h} h a settimana, {u}% usato', tlAllowanceUnknown: '{p}: quota sconosciuta' };
  const a = { provider: 'claude', hours: 20, used: 0.4, resetsAt: now };
  assert.equal(allowanceText(a, en), 'Claude: 20 h a week, 40% used');
  assert.equal(allowanceText(a, it), 'Claude: 20 h a settimana, 40% usato');
  assert.equal(allowanceText({ ...a, provider: 'codex', hours: null }, en), 'Codex: allowance unknown');
});

test('B-439-T07: a week the usage view marks stale (past its reset, or older than the week) is unknown, never gated on', () => {
  // The requirement changed deliberately: F-170-T25 rolled a past-reset week forward and kept the old share's hours.
  const past = now - 13 * DAY;
  const [a] = providerAllowances([usage('claude', [{ ...week(60, past), stale: true }])], { claude: 6 }, now);
  assert.deepEqual(a, { provider: 'claude', hours: null, used: 0, resetsAt: null });
});

test('B-439-T07: across usageView and the allowance: a reading older than its week puts no cap on the forecast', () => {
  const snap = {
    provider: 'claude',
    observedAt: new Date(now - 9 * DAY).toISOString(),
    buckets: [{ bucket: 'week', usedPercent: 90, windowMinutes: 10080, resetsAt: new Date(now + DAY).toISOString() }],
  };
  const view = usageView([snap], now);
  assert.equal(view.state === 'ready' && view.providers[0]!.windows[0]!.stale, true);
  const providers = view.state === 'ready' ? view.providers : [];
  const [a] = providerAllowances(providers, { claude: 9 }, now);
  assert.deepEqual(a, { provider: 'claude', hours: null, used: 0, resetsAt: null });
  assert.equal(
    allowanceText(a!, { tlAllowance: '', tlAllowanceUnknown: '{p}: allowance unknown' }),
    'Claude: allowance unknown',
  );
});

test("F-170-T25: a queue the plan does not name runs Claude: an owner's queue past the set is capped too", () => {
  const plan = { ...claudeWeek(10, 0.5), queues: {} };
  assert.deepEqual(starts(plan), starts(claudeWeek(10, 0.5)));
});

test('F-170-T25: the what-if keeps only the queues that exist', () => {
  assert.deepEqual(queueRunners({ queues: 1 }, [], now, { 3: 'codex' }), { 1: 'claude' });
});

test("F-170-T25: a plan upgrade stays in its fields' ranges: × 1.5 to 20, from week 0 to 7, 1 to 12 whole weeks", () => {
  const base = { provider: 'claude', factor: 2, from: 0, weeks: 1 };
  assert.deepEqual(upgradeWith(null, { provider: 'claude' }), base);
  assert.equal(upgradeWith(base, { provider: '' }), null);
  assert.deepEqual(upgradeWith(base, { factor: 0 }), { ...base, factor: 1.5 });
  assert.deepEqual(upgradeWith(base, { factor: 99 }), { ...base, factor: 20 });
  assert.deepEqual(upgradeWith(base, { factor: Number.NaN }), base);
  assert.deepEqual(upgradeWith(base, { weeks: 2.6 }), { ...base, weeks: 3 });
  assert.deepEqual(upgradeWith(base, { weeks: 40 }), { ...base, weeks: 12 });
  assert.deepEqual(upgradeWith(base, { from: -1 }), base);
  assert.deepEqual(upgradeWith(base, { from: 9 }), { ...base, from: 7 });
  assert.equal(upgradeWith(null, { factor: 3 }), null);
});

test('F-170-T25: an exhausted week delays a night step to the first night after the reset (owner: "delay nights too")', () => {
  const plan = (drafts: string[]) => [
    { queue: 2, runner: 'claude' as const, model: 'default', from: '23:00', to: '05:00', batch: null, drafts },
  ];
  const nodes = [node('N', { agentHours: 2, placement: 1 }), node('M', { agentHours: 2, placement: 2 })];
  const nights = (allowance: AllowancePlan) =>
    forecast(
      nodes,
      { queues: 1, hoursPerDay: 8, nights: plan(['alpha:N', 'alpha:M']), allowance },
      flat,
      now,
    ).items.map((i) => [i.id.slice(6), new Date(i.start).toString()]);
  const reset = now + 2 * DAY; // Wednesday 09:00
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h).toString();
  // 10 h a week, 7 used: N's 2 h fit tonight; M's would make 11 and waits for the night after Wednesday's reset.
  const week = {
    queues: { 1: 'claude', 2: 'claude' },
    providers: [{ provider: 'claude', hours: 10, used: 0.7, resetsAt: reset }],
  };
  assert.deepEqual(nights(week), [
    ['N', at(2030, 0, 7, 23)],
    ['M', at(2030, 0, 9, 23)],
  ]);
  // With room, both share tonight.
  assert.deepEqual(nights({ ...week, providers: [{ ...week.providers[0]!, used: 0 }] }), [
    ['N', at(2030, 0, 7, 23)],
    ['M', new Date(new Date(2030, 0, 7, 23).getTime() + 2 * HOUR).toString()],
  ]);
});

test('F-216-T11: a five-hour window at 90% or more is told for its own agent; no current reading, no line', () => {
  const read = (usedPercent: number, minutesAgo = 5, windowMinutes = 300, provider = 'claude'): UsageProvider[] => {
    const at = new Date(now - minutesAgo * 60_000).toISOString();
    const resetsAt = new Date(now - minutesAgo * 60_000 + HOUR).toISOString();
    const view = usageView(
      [{ provider, observedAt: at, buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes, resetsAt }] }],
      now,
    );
    return view.state === 'ready' ? view.providers : [];
  };
  assert.equal(nearlyUsed('claude', read(93.4), now), 93);
  assert.equal(nearlyUsed('claude', read(90), now), 90);
  assert.equal(nearlyUsed('claude', read(89.9), now), null);
  assert.equal(nearlyUsed('claude', read(95, 5, 10_080), now), null, 'the week is not the five-hour window');
  assert.equal(nearlyUsed('claude', read(95, 90), now), null, 'it has reset since it was read');
  assert.equal(nearlyUsed('claude', read(95), now + 2 * HOUR), null, 'or since the page got it');
  assert.equal(nearlyUsed('codex', read(95), now), null);
  assert.equal(nearlyUsed('claude-sdk', read(95), now), null, 'API credit has no such window');
  assert.equal(nearlyUsed('opencode', read(95), now), null);
  assert.equal(nearlyUsed('claude', [], now), null);
});
