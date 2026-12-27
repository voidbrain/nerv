// F-170-T11, F-170-T12: the Timeline's Gantt bars from the forecast. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overNumberText } from '../src/batch-river.ts';
import { forecast, macroAreaForecast, sortAreaGroups, type ForecastSettings } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import {
  localInstant,
  readTimelineOrder,
  readTimelineRows,
  timelineBars,
  type TimelineOrder,
  type TimelineRows,
} from '../src/timeline-rows.ts';
import { areaTokens } from '../src/workshop-cards.ts';
import { messages } from '../web/src/i18n.ts';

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
  areas: ['core'],
  area: 'core',
  areaRank: 1,
  pinned: false,
  block: null,
  placement: null,
  ownerKind: null,
  remainingHours: null,
  agentHours: 2,
  ownerHours: null,
  estimate: 2,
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
const speed = { hoursPerDay: null, medianRatio: 1, highRatio: 1, samples: 0 };
const words = {
  steps: 'Steps',
  now: 'Now',
  you: 'You',
  night: 'Night',
  queue: '{n}',
  youShort: 'you',
  nightShort: 'night',
  atLeast: 'at least',
  toVerify: '{n} to verify',
  closed: 'closed',
  closedAreas: 'Closed',
  critical: 'critical path',
};
const bars = (
  nodes: WorkGraphNode[],
  rows: TimelineRows,
  settings: ForecastSettings = { queues: 2, hoursPerDay: 24 },
  order: TimelineOrder = 'solution',
  running: string[] = [],
) =>
  timelineBars({
    order,
    running: new Set(running.map((id) => 'alpha:' + id)),
    forecast: forecast(nodes, settings, speed, now),
    nodes,
    rows,
    areaTokens: areaTokens(nodes),
    words,
    areaTitle: (repo, area) => ({ core: 'Core work', docs: 'Documents' })[area] ?? area,
    icon: (repo) => (repo === 'alpha' ? '🅰' : null),
    when: (t) => localInstant(t),
    day: (d) => d,
  });

test('a bar carries the project icon, the step ID, the title and its details (F-170-T11)', () => {
  const [b] = bars([node('F-001-T01')], 'step');
  assert.equal(b!.icon, '🅰');
  assert.equal(b!.short, 'F-001-T01');
  assert.equal(b!.label, 'Step F-001-T01');
  assert.match(b!.detail, /^F-001-T01 · Step F-001-T01 · Q-01 · 2030-01-07T09:00 → 2030-01-07T11:00 · 2 h$/);
  assert.equal(b!.colorKey, 'core');
  const [c] = bars([node('F-001-T01', { onCriticalPath: true })], 'step');
  assert.match(c!.detail, / · critical path$/, 'the critical path in words');
});

test('rows by step, by batch and by area (F-170-T11)', () => {
  const nodes = [
    node('F-001-T01', { placement: 1 }),
    node('F-001-T02', { placement: 2, area: 'docs', areas: ['docs'], areaRank: 2 }),
    node('F-001-T03', { placement: 3, ownerKind: 'check', ownerHours: 0.25, agentHours: 0, lane: 'owner' }),
    node('F-001-T04', { placement: 4, pinned: true, area: 'docs', areas: ['docs'], areaRank: 2 }),
  ];
  assert.deepEqual(new Set(bars(nodes, 'step').map((b) => b.groupLabel)), new Set(['Steps']));
  const queue = bars(nodes, 'queue');
  assert.deepEqual([...new Set(queue.map((b) => b.groupLabel))], ['You', 'Q-01', 'Q-02']);
  const area = bars(nodes, 'area');
  // The Now pins first, then the areas in the solution order, by their display name, never the slug.
  assert.deepEqual([...new Set(area.map((b) => b.groupLabel))], ['Now', 'Core work', 'Documents']);
  assert.deepEqual([...new Set(area.map((b) => b.group))], ['now', 'core', 'docs']);
});

test('an area waiting for verification shows it in words and starts at its first step with work left (F-170-T11)', () => {
  const nodes = [
    node('F-001-T01', { placement: 1, remainingHours: 0 }),
    node('F-001-T02', { placement: 2, status: 'implemented' }),
    node('F-001-T03', { placement: 3 }),
  ];
  const area = bars(nodes, 'area');
  assert.deepEqual(
    area.map((b) => b.id),
    ['alpha:F-001-T03'],
    'a step with no hours left is no bar',
  );
  assert.equal(area[0]!.groupLabel, 'Core work · 2 to verify');
});

test('closed areas share one muted row, Closed, after the open ones, in the order they closed (F-170-T37)', () => {
  const done = (id: string, area: string, closedOn: string) =>
    node(id, { state: 'done', status: 'closed', area, areas: [area], closedOn, implementedOn: closedOn });
  const nodes = [
    node('F-001-T01', { placement: 1 }),
    done('F-002-T01', 'later', '2029-12-20'),
    done('F-003-T01', 'early', '2029-12-01'),
    done('F-003-T02', 'early', '2029-12-03'),
    done('F-004-T01', 'core', '2029-12-02'),
  ];
  for (const order of ['solution', 'starts', 'closes'] as const) {
    const area = bars(nodes, 'area', undefined, order);
    assert.deepEqual(
      area.map((b) => [b.group, b.groupLabel, b.short, b.start, b.end]),
      [
        ['core', 'Core work', 'F-001-T01', '2030-01-07T09:00', '2030-01-07T11:00'],
        ['closed', 'Closed', 'early', '2029-12-01', '2029-12-03'],
        ['closed', 'Closed', 'later', '2029-12-20', '2029-12-20'],
      ],
      order,
    );
    assert.deepEqual([area[1]!.tone, area[1]!.colorToken], ['neutral', '--muted'], 'never the look of running work');
    assert.equal(area[1]!.detail, 'early · closed 2029-12-03');
  }
});

test('the rows go by what starts next or closes next, Pinned first (F-170-T37)', () => {
  const in_ = (area: string, areaRank: number) => ({ area, areas: [area], areaRank });
  // One queue: the steps run in placement order; "long" starts first and closes last.
  const nodes = [
    node('F-001-T01', { placement: 1, ...in_('long', 4), agentHours: 1 }),
    node('F-001-T02', { placement: 2, ...in_('quick', 3), agentHours: 1 }),
    node('F-001-T03', { placement: 3, ...in_('mid', 2), agentHours: 1 }),
    node('F-001-T04', { placement: 4, ...in_('long', 4), agentHours: 1 }),
    node('F-001-T05', { placement: 5, ...in_('pins', 1), agentHours: 1, pinned: true }),
    node('F-001-T06', { placement: 6, ...in_('last', 1), agentHours: 1 }),
  ];
  const one = { queues: 1, hoursPerDay: 24 };
  const groups = (order: TimelineOrder, running: string[] = []) => [
    ...new Set(bars(nodes, 'area', one, order, running).map((b) => b.group)),
  ];
  assert.deepEqual(groups('solution'), ['now', 'last', 'mid', 'quick', 'long']);
  assert.deepEqual(groups('starts'), ['now', 'long', 'quick', 'mid', 'last']);
  assert.deepEqual(groups('closes'), ['now', 'quick', 'mid', 'long', 'last']);
  assert.deepEqual(
    groups('starts', ['F-001-T06']),
    ['now', 'last', 'long', 'quick', 'mid'],
    'running now starts first',
  );

  // Inside a row, and for the rows by step and by queue, the same choice.
  const steps = (rows: TimelineRows, order: TimelineOrder, settings: ForecastSettings, running: string[] = []) =>
    bars(nodes, rows, settings, order, running).map((b) => `${b.group} ${b.short.slice(-3)}`);
  assert.deepEqual(steps('step', 'starts', one, ['F-001-T03']).slice(0, 3), ['steps T03', 'steps T01', 'steps T02']);
  const two = [
    node('F-002-T01', { placement: 1, agentHours: 8 }),
    node('F-002-T02', { placement: 2, agentHours: 1 }),
    node('F-002-T03', { placement: 3, ownerKind: 'check', ownerHours: 0.25, agentHours: 0, lane: 'owner' }),
  ];
  const queues = (order: TimelineOrder) =>
    bars(two, 'queue', { queues: 2, hoursPerDay: 24 }, order).map((b) => b.groupLabel);
  assert.deepEqual(queues('solution'), ['You', 'Q-01', 'Q-02']);
  assert.deepEqual(queues('starts'), ['Q-01', 'Q-02', 'You']);
  assert.deepEqual(queues('closes'), ['Q-02', 'Q-01', 'You']);
  assert.deepEqual([undefined, 'closes', 'x'].map(readTimelineOrder), ['solution', 'closes', 'solution']);
});

test("what closes next is the Summary's order too: both go by the date the bar ends (F-170-T37)", () => {
  // The same median end, another high end: the bar is drawn to the high one.
  const day = 86_400_000;
  const area = (id: string, end: number, endHigh: number) => ({
    ref: 'alpha:' + id,
    repo: 'alpha',
    title: id,
    done: 0,
    implemented: 0,
    total: 1,
    percent: 0,
    hoursLeft: 1,
    start: now,
    end,
    endHigh,
    atLeast: false,
    owner: false,
  });
  const groups = macroAreaForecast(
    [area('wide', now + day, now + 9 * day), area('sure', now + 2 * day, now + 3 * day)],
    () => 'm',
  );
  assert.deepEqual(
    sortAreaGroups(groups, 'end', false)[0]!.areas.map((a) => a.title),
    ['sure', 'wide'],
  );
});

test('bars start at their instant: a queue when it frees, your session at 19:00, a night run at 23:00 (F-170-T12)', () => {
  const nodes = [
    node('F-001-T01', { placement: 1, agentHours: 4 }),
    node('F-001-T02', { placement: 2, agentHours: 2 }),
    node('F-001-T03', { placement: 3, ownerKind: 'check', ownerHours: 0.5, agentHours: 0, lane: 'owner' }),
  ];
  const at = new Map(bars(nodes, 'step', { queues: 1, hoursPerDay: 24 }).map((b) => [b.short, [b.start, b.end]]));
  assert.deepEqual(at.get('F-001-T01'), ['2030-01-07T09:00', '2030-01-07T13:00']);
  assert.deepEqual(at.get('F-001-T02'), ['2030-01-07T13:00', '2030-01-07T15:00'], 'when Q-01 frees');
  assert.deepEqual(at.get('F-001-T03'), ['2030-01-07T19:00', '2030-01-07T19:30'], 'the owner session');
  // F-170-T15: a night runs only its night queue's steps (here a draft), from that queue's From hour.
  const night = bars([node('F-001-T01', { agentHours: 4 })], 'step', {
    queues: 1,
    hoursPerDay: 1,
    nights: [
      {
        queue: 3,
        runner: 'claude',
        model: 'default',
        from: '23:00',
        to: '05:00',
        batch: null,
        drafts: [node('F-001-T01').id],
      },
    ],
  });
  assert.equal(night[0]!.start, '2030-01-07T23:00', 'the night run');
});

test('an open bar takes the colour its area has on the cards (F-170-T36), a closed area is muted (F-170-T37)', () => {
  const nodes = [
    node('F-001-T01', { placement: 1 }),
    node('F-001-T02', { placement: 2, area: 'docs', areas: ['docs'], areaRank: 2 }),
    node('F-002-T01', {
      state: 'done',
      status: 'closed',
      area: 'later',
      areas: ['later'],
      areaRank: 3,
      closedOn: '2029-12-20',
    }),
  ];
  // The cards' colours (B-213): the 2nd area is --eva01, which bx-gantt's own slot order drew green.
  const cards = areaTokens(nodes);
  assert.equal(cards.get('docs'), '--eva01');
  for (const rows of ['step', 'queue', 'area'] as const)
    for (const b of bars(nodes, rows).filter((b) => b.group !== 'closed'))
      assert.equal(b.colorToken, cards.get(b.colorKey!), `${rows}: ${b.id}`);
  assert.equal(bars(nodes, 'area').find((b) => b.id === 'closed:later')!.colorToken, '--muted');
});

test('the rows choice reads back, areas by default', () => {
  assert.equal(readTimelineRows('queue'), 'queue');
  assert.equal(readTimelineRows('step'), 'step');
  assert.equal(readTimelineRows('bogus'), 'area');
  assert.equal(readTimelineRows(null), 'area');
});

test('B-612-T04: held steps show on their queue row and detail with the River words', () => {
  assert.equal(overNumberText({ runs: true, steps: 2 }, messages.en), 'finishes its job, over the number you set');
  assert.equal(overNumberText({ runs: false, steps: 2 }, messages.it), 'tiene 2 passi, oltre il numero che hai scelto');
  assert.equal(
    overNumberText({ control: 'stopped', runs: true, steps: 1 }, messages.en),
    'stopped, holds 1 step, over the number you set',
  );
  assert.equal(
    overNumberText({ control: 'paused', runs: false, steps: 1 }, messages.it),
    'in pausa, tiene 1 passo, oltre il numero che hai scelto',
  );
  const nodes = [node('F-001-T01', { placement: 1 }), node('F-001-T02', { placement: 2 })];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 24, held: { 2: ['alpha:F-001-T01'] } }, speed, now);
  const label = (q: number) =>
    q === 2 ? `Q-02 · ${overNumberText({ runs: false, steps: 1 }, messages.en)}` : `Q-0${q}`;
  const run = (rows: TimelineRows) =>
    timelineBars({
      forecast: f,
      nodes,
      rows,
      order: 'solution',
      running: new Set(),
      areaTokens: areaTokens(nodes),
      words,
      areaTitle: (_repo, area) => area,
      icon: () => null,
      when: (t) => localInstant(t),
      day: (d) => d,
      queueLabel: label,
    });
  const byQueue = run('queue');
  assert.deepEqual(
    byQueue.map((b) => [b.short, b.group, b.groupLabel]),
    [
      ['F-001-T02', 'q1', 'Q-01'],
      ['F-001-T01', 'q2', 'Q-02 · holds 1 step, over the number you set'],
    ],
  );
  const heldDetail = run('area').find((b) => b.short === 'F-001-T01')!.detail;
  assert.ok(heldDetail.includes('Q-02 · holds 1 step, over the number you set'), heldDetail);
  assert.ok(!heldDetail.includes('Q-01'), heldDetail);
});
