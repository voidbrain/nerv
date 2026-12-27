// F-130-T07: the Sephirot's stages, routes, votes and times, as the old dashboard's (dashboard.js stepState, edgeShown,
// passedEdge, loopTaken; live.js toSortie, loadEvents). Neutral invented sorties.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD,
  flowRoutes,
  flowStages,
  flowVote,
  replayFrame,
  sortieFlow,
  STAGES,
  stageTime,
  type FlowDetail,
} from '../src/sortie-flow.ts';
import type { TraceEvent } from '../src/trace-event.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const action = (status: string, outcome: string, over: object = {}): FlowDetail['detail'][number] => ({
  id: 'a-' + status + outcome,
  tool: 'notes.save',
  args: {},
  status,
  ballot: { effect: 'reversible', pattern: 'blue', executor: 'eva-01', outcome, reason: 'A neutral reason.' },
  ...over,
});
const detail = (over: Partial<FlowDetail>): FlowDetail => ({
  id: 'abcd1234',
  source: 'misato',
  title: 'A neutral request',
  trust: 'owner',
  status: 'done',
  created: new Date(T0).toISOString(),
  closed: new Date(T0 + 60_000).toISOString(),
  actions: 1,
  waiting: 0,
  patterns: [],
  why: '',
  detail: [],
  ...over,
});
const events = (...list: [string, object?][]): TraceEvent[] =>
  list.map(([kind, payload], i) => ({
    sortieId: 'abcd1234',
    sequence: i + 1,
    kind,
    created: new Date(T0 + i * 1000).toISOString(),
    payload: payload ?? {},
  }));
const flow = (d: Partial<FlowDetail>, ...e: [string, object?][]) => sortieFlow(detail(d), events(...e), false);
const states = (f: ReturnType<typeof flow>) => STAGES.map((s) => `${s}:${f.states[s] || '-'}`).join(' ');
const lit = (f: ReturnType<typeof flow>) =>
  flowRoutes(f)
    .filter((r) => r.tone === 'ok' || r.tone === 'decision')
    .map((r) => `${r.from}>${r.to}${r.tone === 'decision' ? '!' : ''}`)
    .sort();

test('F-130-T07: with no sortie every route is drawn, and only the conditional ones are dimmed', () => {
  const routes = flowRoutes(null);
  assert.equal(routes.length, 18);
  assert.deepEqual(
    routes.filter((r) => r.tone).map((r) => `${r.from}>${r.to} ${r.tone}`),
    ['plan>debrief dim', 'apt>debrief dim', 'detect>debrief dim'],
  );
});

test('F-130-T07: an action that passed on its own lights the straight way, round the apartment and the consultant', () => {
  const f = flow(
    { detail: [action('done', 'grant')], timings: [{ role: 'misato', label: 'Misato', durationMs: 900 }] },
    ['misato.request'],
    [
      'ballot',
      {
        outcome: 'grant',
        verdicts: [
          { seat: 'casper', durationMs: 40 },
          { seat: 'x', shadow: true, durationMs: 9000 },
        ],
      },
    ],
    ['action.done', { durationMs: 2500 }],
    ['misato.reply'],
  );
  assert.equal(
    states(f),
    'detect:done intake:done route:done consult:skip plan:done magi:done sync:done apt:- plug:done eva:done debrief:done',
  );
  assert.deepEqual(lit(f), [
    'detect>intake',
    'eva>debrief',
    'intake>route',
    'magi>sync',
    'plan>magi',
    'plug>eva',
    'route>plan',
    'sync>plug',
  ]);
  assert.deepEqual(f.times, { magi: 40, eva: 2500, plan: 900 });
  assert.equal(flowRoutes(f).find((r) => r.from === 'consult')!.tone, 'faded');
  assert.equal(
    flowRoutes(f).some((r) => r.kind === 'declined' || r.kind === 'answer' || r.kind === 'relay'),
    false,
  );
});

test('F-130-T07 (B-096): a sortie that ended at the apartment goes to Debrief in the decision colour', () => {
  const f = flow(
    { status: 'failed', detail: [action('rejected', 'approval')] },
    ['misato.request'],
    ['approval.requested'],
  );
  assert.equal(
    states(f),
    'detect:done intake:done route:done consult:skip plan:done magi:done sync:done apt:done plug:skip eva:skip debrief:done',
  );
  assert.ok(lit(f).includes('apt>debrief!') && lit(f).includes('sync>apt!'));
  const faded = flowRoutes(f).filter((r) => r.tone === 'faded');
  assert.deepEqual(faded.map((r) => `${r.from}>${r.to}`).sort(), [
    'apt>plug',
    'consult>plan',
    'eva>debrief',
    'plug>eva',
    'sync>plug',
  ]);
});

test('F-130-T07 (B-112): approved by the owner, the way runs through the apartment, not round it', () => {
  const f = flow({ detail: [action('done', 'approval')] }, ['misato.request'], ['approval.approve'], ['action.done']);
  assert.ok(lit(f).includes('sync>apt!') && lit(f).includes('apt>plug!'));
  assert.ok(!lit(f).includes('sync>plug') && !lit(f).includes('detect>route'));
});

test('F-130-T07: an answer with no action, and a sortie forwarded to the main base, each take their own route', () => {
  const answer = flow({ detail: [] }, ['misato.request'], ['misato.reply']);
  assert.ok(lit(answer).includes('plan>debrief'));
  assert.ok(!lit(answer).includes('plan>magi'));

  const relay = flow(
    { detail: [] },
    ['misato.request'],
    ['kaji.forwarded', { base: { name: 'NERV-02' } }],
    ['kaji.answered', { transferMs: 120 }],
  );
  assert.deepEqual(lit(relay), ['detect>debrief']);
  assert.ok(STAGES.slice(1, -1).every((s) => relay.states[s] === 'skip'));
  assert.equal(relay.times.detect, 120);
  const words = flowStages(relay, T0, 'en', false);
  assert.equal(words[0]!.note, 'forwarded to NERV-02');
  assert.equal(words.at(-1)!.note, 'returned from NERV-02');
  // The main base dropped out and this one did the work.
  assert.equal(
    flow(
      { detail: [action('done', 'grant')] },
      ['kaji.forwarded', { base: { name: 'NERV-02' } }],
      ['ballot', { outcome: 'grant' }],
    ).forwarded,
    '',
  );
});

test('F-130-T07: the ways back to Misato light only when the sortie went back', () => {
  const two = flow({ detail: [action('done', 'grant'), action('done', 'approval')] });
  assert.ok(lit(two).includes('eva>plan') && !lit(two).includes('apt>plan!') && !lit(two).includes('magi>plan'));
  const edited = flow({ detail: [action('rejected', 'approval'), action('done', 'approval')] });
  assert.ok(lit(edited).includes('apt>plan!'));
  const refused = flow({ detail: [action('rejected', 'reject'), action('done', 'grant')] });
  assert.ok(lit(refused).includes('magi>plan'));
  assert.deepEqual(flowRoutes(refused).at(-1)!.tone, 'ok', 'a taken route is drawn over the one beside it');
});

test('F-130-T07: a running sortie shows the stage it is on and counts its time; a waiting one waits at the apartment', () => {
  const asked = sortieFlow(detail({ status: 'open', closed: null }), events(['misato.request']), true);
  assert.equal(asked.states.consult, 'on', 'a consultant is asked first');
  const running = flow({ status: 'open', closed: null, detail: [] }, ['misato.request']);
  assert.equal(running.states.plan, 'on');
  const plan = flowStages(running, T0 + 4200, 'en', false).find((s) => s.id === 'plan')!;
  assert.deepEqual([plan.stateText, plan.time, plan.tone], ['now', '4.2 s', 'info']);
  const waiting = flow({ status: 'open', closed: null, waiting: 1, detail: [action('waiting', 'approval')] });
  assert.equal(waiting.states.apt, 'wait');
  assert.equal(waiting.states.debrief, '');
});

test('F-130-T07: the votes in words, an extra seat apart, and the result', () => {
  const ballot = {
    effect: 'reversible',
    pattern: 'blue',
    executor: 'eva-01',
    outcome: 'approval',
    reason: 'Low sync.',
    verdicts: [
      { seat: 'melchior', vote: 'approve', reason: '' },
      { seat: 'balthasar', vote: 'reject', reason: '' },
      { seat: 'extra:small', vote: 'approve', reason: '', shadow: true },
    ],
  };
  const f = flow({ detail: [action('waiting', 'approval', { ballot })] });
  const v = flowVote(f, 'en', false);
  assert.deepEqual(
    v.seats.map((s) => [s.name, s.vote, s.tone, s.note]),
    [
      ['Rules', 'approve', 'ok', ''],
      ['Protect', 'reject', 'danger', ''],
      ['Intent', 'not needed', 'neutral', ''],
      ['small', 'approve', 'ok', 'shadow, not counted'],
    ],
  );
  assert.deepEqual(v.result, { outcome: 'approval', tone: 'warn', pattern: 'blue', reason: 'Low sync.' });
  assert.equal(flowVote(f, 'it', true).seats[0]!.name, 'MELCHIOR');
  assert.equal(flowVote(null, 'en', false).result, null);
});

test('F-130-T07: on the map no route runs behind a third stage', () => {
  const cards = flowStages(null, 0, 'en', false);
  const at = (id: string) => cards.find((c) => c.id === id)!;
  const { width, height } = CARD;
  for (const r of flowRoutes(null)) {
    const a = at(r.from),
      b = at(r.to);
    for (const c of cards.filter((c) => c !== a && c !== b))
      for (let t = 0; t <= 1; t += 0.01) {
        const x = a.x + (b.x - a.x) * t + width / 2,
          y = a.y + (b.y - a.y) * t + height / 2;
        assert.ok(x < c.x || x > c.x + width || y < c.y || y > c.y + height, `${r.from}>${r.to} runs behind ${c.id}`);
      }
  }
});

test('F-130-T07: times in words', () => {
  assert.deepEqual([850, 4200, 184_000].map(stageTime), ['850 ms', '4.2 s', '3 min 4 s']);
});

test('F-130-T07: a replay lights the way stage by stage, then shows the sortie as it is', () => {
  const ballot = {
    effect: 'reversible',
    pattern: 'blue',
    executor: 'eva-01',
    outcome: 'approval',
    reason: 'Low sync.',
  };
  const f = flow({
    status: 'failed',
    detail: [action('done', 'grant'), action('rejected', 'approval', { ballot })],
  });
  const frame = (k: number) => replayFrame(f, k)!;
  assert.deepEqual([frame(0).states.detect, frame(0).states.intake, frame(0).states.debrief], ['on', '', '']);
  assert.deepEqual(lit(frame(0)), [], 'nothing is lit before it is passed, a way back included');
  assert.deepEqual([frame(3).states.route, frame(3).states.plan], ['done', 'on']);
  assert.deepEqual(lit(frame(3)), ['detect>intake', 'intake>route', 'route>plan']);
  // The vote stays hidden until its stage is passed.
  assert.equal(flowVote(frame(4), 'en', false).result, null);
  assert.equal(flowVote(frame(5), 'en', false).result!.outcome, 'approval');
  assert.ok(
    flowStages(frame(3), T0, 'en', false).every((c) => c.time === ''),
    'no times while it plays',
  );
  // Eight stages passed: after the last one there is no frame, so the sortie itself shows.
  assert.equal(frame(7).states.debrief, 'on');
  assert.equal(replayFrame(f, 8), null);
});

test('F-130-T07: until the trace is read, a sortie is not said to have gone without advice', () => {
  const unread = sortieFlow(detail({}), [], false);
  assert.equal(unread.states.consult, '');
  assert.equal(sortieFlow(detail({}), events(['misato.request']), false).states.consult, 'skip');
});
