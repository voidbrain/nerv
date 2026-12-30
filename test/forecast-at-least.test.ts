// B-636: a date without "at least" holds when the missing estimates become real. Invented graphs only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecast, type ForecastPlan, type ForecastSettings, type Speed } from '../src/forecast.ts';
import { lateRoom } from '../src/holds-up.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const now = new Date(2030, 0, 7, 0, 0).getTime();
const speed: Speed = { hoursPerDay: 8, medianRatio: 1, highRatio: 1.5, samples: 9 };

/** A step of `hours`; null: without an estimate. */
function step(
  id: string,
  hours: number | null,
  needs: string[] = [],
  over: Partial<WorkGraphNode> = {},
): WorkGraphNode {
  return {
    id: 'alpha:' + id,
    repo: 'alpha',
    stepId: id,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    area: 'garden',
    areaRank: null,
    pinned: false,
    placement: null,
    ownerKind: null,
    remainingHours: null,
    agentHours: hours,
    ownerHours: null,
    estimateMissing: hours === null,
    status: 'planned',
    state: 'available',
    notBefore: null,
    onCriticalPath: false,
    dependsOn: needs.map((n) => 'alpha:' + n),
    ...over,
  } as unknown as WorkGraphNode;
}
/** The same graph once each missing estimate is known to be `hours`. */
const known = (nodes: readonly WorkGraphNode[], hours: number) =>
  nodes.map((n) =>
    n.estimateMissing
      ? { ...n, estimateMissing: false, ...(n.ownerKind ? { ownerHours: hours / 12 } : { agentHours: hours }) }
      : n,
  );
const itemsOf = (nodes: readonly WorkGraphNode[], settings: ForecastSettings, plan?: ForecastPlan) =>
  new Map(forecast(nodes, settings, speed, now, plan).items.map((i) => [i.id.slice('alpha:'.length), i]));

/** The same numbers on every run. */
function numbers(seed: number) {
  return (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor(seed / 65536) % n;
  };
}
type Draw = ReturnType<typeof numbers>;
/** 4 to 8 steps in two areas, some of them without an estimate. */
function invented(draw: Draw, over: (i: number, missing: boolean) => Partial<WorkGraphNode> = () => ({})) {
  return Array.from({ length: 4 + draw(5) }, (_, i) => {
    const missing = i > 0 && draw(5) === 0;
    const needs = Array.from({ length: i }, (_, j) => 'S' + j).filter(() => draw(3) === 0);
    const area = ['garden', 'door'][draw(2)]!;
    return step('S' + i, missing ? null : 1 + draw(9), needs, { area, placement: draw(20), ...over(i, missing) });
  });
}
/** Over invented graphs: the dates without "at least", how many of them move later, and the marked ones that never move. */
function moved(make: (draw: Draw) => { nodes: WorkGraphNode[]; settings: ForecastSettings; plan?: ForecastPlan }) {
  const draw = numbers(7);
  const out = { dates: 0, sure: 0, late: 0, still: 0 };
  for (let g = 0; g < 4000; g++) {
    const { nodes, settings, plan } = make(draw);
    if (!nodes.some((n) => n.estimateMissing)) continue;
    const said = itemsOf(nodes, settings, plan);
    const real = [1, 2, 5, 12, 30].map((h) => itemsOf(known(nodes, h), settings, plan));
    for (const [id, i] of said) {
      out.dates++;
      const later = real.some((r) => r.get(id)!.workEnd > i.workEnd || r.get(id)!.workEndHigh > i.workEndHigh);
      if (!i.atLeast) out.sure++;
      if (!i.atLeast && later) out.late++;
      if (i.atLeast && real.every((r) => r.get(id)!.workEnd === i.workEnd)) out.still++;
    }
  }
  return out;
}

const HOURS_PER_DAY = 8;
const some = (draw: Draw): ForecastSettings => ({ queues: 1 + draw(3), hoursPerDay: HOURS_PER_DAY });
/** An owner's check among the steps, some of them without an estimate. */
const checks = (draw: Draw) => (_: number, missing: boolean) =>
  draw(4) ? {} : { ownerKind: 'check' as const, agentHours: 0, ownerHours: missing ? null : 0.25 + draw(2) / 4 };
const waits = (draw: Draw) => () => (draw(5) ? {} : { notBefore: '2030-01-0' + (7 + draw(3)) });
const allowance: ForecastSettings['allowance'] = {
  queues: { 1: 'claude', 2: 'codex', 3: 'claude' },
  providers: [
    { provider: 'claude', hours: 12, used: 0.2, resetsAt: now + 2 * 24 * 3_600_000 },
    { provider: 'codex', hours: 9, used: 0.1, resetsAt: now + 3 * 24 * 3_600_000 },
  ],
};
const held = { 2: ['alpha:S1', 'alpha:S3'], 4: ['alpha:S2', 'alpha:S5'] };
const nights: NonNullable<ForecastSettings['nights']> = [
  {
    queue: 3,
    runner: 'claude',
    model: 'default',
    from: '23:00',
    to: '07:00',
    batch: { frozen: new Date(now).toISOString(), steps: ['alpha:S1', 'alpha:S2'] },
    drafts: ['alpha:S3', 'alpha:S4'],
  },
];
const twoNights = [
  { ...nights[0]!, drafts: ['alpha:S3'] },
  {
    ...nights[0]!,
    queue: 4,
    from: '22:00',
    to: '02:00',
    batch: { ...nights[0]!.batch!, steps: ['alpha:S4', 'alpha:S5'] },
    drafts: ['alpha:S6'],
  },
];
const cases: Record<string, Parameters<typeof moved>[0]> = {
  'steps on 1 to 3 queues': (d) => ({ nodes: invented(d), settings: some(d) }),
  "an owner's own queues": (d) => ({
    nodes: invented(d),
    settings: some(d),
    plan: { queues: [['alpha:S0', 'alpha:S2'], ['alpha:S3']] },
  }),
  'steps held by a queue': (d) => ({ nodes: invented(d), settings: { ...some(d), held } }),
  'steps that wait for a day': (d) => ({ nodes: invented(d, waits(d)), settings: some(d) }),
  "the owner's evenings": (d) => ({ nodes: invented(d, checks(d)), settings: some(d) }),
  "a provider's week": (d) => ({ nodes: invented(d), settings: { ...some(d), allowance } }),
  'a night queue': (d) => ({ nodes: invented(d), settings: { ...some(d), nights } }),
  'all of them': (d) => ({
    nodes: invented(d, (i, m) => ({ ...waits(d)(), ...checks(d)(i, m) })),
    settings: { ...some(d), nights, allowance, held: { 5: ['alpha:S5', 'alpha:S6'] } },
  }),
  // A known estimate sends a night step to another week; the day steps then start sooner and a check takes an earlier
  // evening than said.
  'all of them, two night queues and the steps kept on their queue': (d) => ({
    nodes: invented(d, (i, m) => ({ ...waits(d)(), ...checks(d)(i, m) })),
    settings: { ...some(d), nights: twoNights, allowance, held: { 5: ['alpha:S5', 'alpha:S6'] } },
    plan: d(2) ? { queues: [['alpha:S0', 'alpha:S2', 'alpha:S4'], ...(d(2) ? [['alpha:S3', 'alpha:S1']] : [])] } : {},
  }),
};

test('B-636: a step on another queue than the one without an estimate says "at least" when that one could take its place', () => {
  const nodes = [step('First', 9), step('Unknown', null), step('Next', 4), step('Other', 4)].map((n, placement) => ({
    ...n,
    placement,
  }));
  const settings = { queues: 3, hoursPerDay: HOURS_PER_DAY };
  const said = itemsOf(nodes, settings);
  assert.deepEqual([said.get('Next')!.queue, said.get('Other')!.queue], [2, 3]);
  const really = itemsOf(known(nodes, 12), settings).get('Other')!;
  assert.ok(really.workEnd > said.get('Other')!.workEnd, 'with 12 hours it lands later');
  assert.deepEqual(
    [...said].map(([id, i]) => [id, i.atLeast]),
    [
      ['First', false],
      ['Unknown', true],
      ['Next', true],
      ['Other', true],
    ],
  );
});

for (const [name, make] of Object.entries(cases))
  test(`B-636: no date without "at least" moves later once the estimates are known: ${name}`, (t) => {
    const r = moved(make);
    t.diagnostic(JSON.stringify(r));
    assert.equal(r.late, 0, `${r.late} of ${r.sure} dates without "at least" move later`);
    assert.ok(r.sure > r.dates / 5, 'a date that hangs on no missing estimate stays without it');
  });

test('B-636: no hours that F-275-T01 promises are too many once the estimates are known', () => {
  const draw = numbers(7);
  const seen = { promised: 0, tooMany: 0 };
  for (let g = 0; g < 4000; g++) {
    const nodes = invented(draw);
    const settings = some(draw);
    if (!nodes.some((n) => n.estimateMissing)) continue;
    const room = (list: readonly WorkGraphNode[]) => {
      const steps = lateRoom(list, (l) => forecast(l, settings, speed, now), 'alpha:S0', [
        'alpha:garden',
        'alpha:door',
      ]);
      for (;;) {
        const r = steps.next();
        if (r.done) return r.value;
      }
    };
    const said = [...room(nodes)].flatMap(([ref, r]) => ('hours' in r ? [{ ref, hours: r.hours }] : []));
    const real = said.length ? [2, 12].map((h) => room(known(nodes, h))) : [];
    for (const s of said) {
      seen.promised++;
      if (real.some((r) => (r.get(s.ref) as { hours: number }).hours < s.hours)) seen.tooMany++;
    }
  }
  assert.ok(seen.promised > 100, JSON.stringify(seen));
  assert.equal(seen.tooMany, 0, JSON.stringify(seen));
});
