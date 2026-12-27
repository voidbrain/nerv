// B-147-T01: a 21 ms EVA action between two long Misato rounds must light the EVA cage to Misato arrow. The sortie is
// invented, shaped like the owner's report 2026-11-25. The workspace flow (F-130-T07) is drawn from what each poll
// reads, so the test polls every 3 s and keeps what the flow shows at each poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowRoutes, sortieFlow, type FlowDetail, type Stage } from '../src/sortie-flow.ts';
import type { TraceEvent } from '../src/trace-event.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const POLL_MS = 3000;
/** The least time a step stays on screen (the replay's 450 ms, web/src/sortie-flow.ts REPLAY_MS). */
const MIN_VISIBLE_MS = 450;

const at = (ms: number, kind: string, payload: object = {}): Omit<TraceEvent, 'sequence'> => ({
  sortieId: 'abcd1234',
  kind,
  created: new Date(T0 + ms).toISOString(),
  payload,
});
// Events are recorded as each step ends: consult 31 s, the 21 ms action, Misato's next step 33 s, the reply 22 s.
const LOG = [
  at(0, 'misato.request'),
  at(31_000, 'misato.consult', { durationMs: 31_000, model: 'model-a' }),
  at(31_100, 'ballot', { outcome: 'grant', verdicts: [{ seat: 'casper', durationMs: 40 }] }),
  at(31_121, 'action.done', { durationMs: 21 }),
  at(64_121, 'misato.step', { durationMs: 33_000 }),
  at(86_121, 'misato.reply', { durationMs: 22_000 }),
].map((e, i): TraceEvent => ({ ...e, sequence: i + 1 }));
const END = 86_121;

const action: FlowDetail['detail'][number] = {
  id: 'a-1',
  tool: 'reminders.add',
  args: {},
  status: 'done',
  ballot: { effect: 'reversible', pattern: 'blue', executor: 'eva-02', outcome: 'grant', reason: 'A neutral reason.' },
};

/** What a poll at `ms` reads: the events recorded so far and the actions they made. */
function poll(ms: number) {
  const events = LOG.filter((e) => Date.parse(e.created) - T0 <= ms);
  const ran = events.some((e) => e.kind === 'action.done');
  const over = ms >= END;
  const detail: FlowDetail = {
    id: 'abcd1234',
    source: 'misato',
    title: 'A neutral request',
    trust: 'owner',
    status: over ? 'done' : 'open',
    created: new Date(T0).toISOString(),
    closed: over ? new Date(T0 + END).toISOString() : '',
    actions: ran ? 1 : 0,
    waiting: 0,
    patterns: [],
    why: '',
    detail: ran ? [action] : [],
  };
  return sortieFlow(detail, events, true);
}

test('B-147: polls every 3 s still show the 21 ms EVA action, in order, with the EVA to Misato arrow lit', () => {
  const shown: { phase: Stage; lit: string[] }[] = [];
  for (let ms = POLL_MS; ms <= END + POLL_MS; ms += POLL_MS) {
    const f = poll(ms);
    const lit = flowRoutes(f)
      .filter((r) => r.tone === 'ok' || r.tone === 'decision')
      .map((r) => `${r.from}>${r.to}`);
    shown.push({ phase: f.phase, lit });
  }
  // Every poll is further apart than the minimum visible time, so each step a poll shows is visible long enough.
  assert.ok(POLL_MS >= MIN_VISIBLE_MS);
  const order = shown.map((s) => s.phase).filter((p, i, all) => p !== all[i - 1]);
  assert.deepEqual(order, ['consult', 'plan', 'eva', 'plan', 'debrief']);
  assert.ok(
    shown.some((s) => s.lit.includes('eva>plan')),
    'the arrow from the EVA cage to Misato never lit',
  );
});
