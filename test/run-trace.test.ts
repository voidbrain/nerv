import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { traceSpans, type TraceEvent, type TraceJob, type TraceSpan } from '../src/run-trace.ts';

/** F-211-T01: a Misato turn and the coding job it started, as spans, from what they already log. Invented data. */
const sample = JSON.parse(readFileSync(new URL('./fixtures/trace-sample.json', import.meta.url), 'utf8')) as {
  sortieId: string;
  events: TraceEvent[];
  jobs: TraceJob[];
  spans: TraceSpan[];
};

test('F-211-T01: the sample turn becomes nested spans on a time axis, with models and times', () => {
  const spans = traceSpans(sample.sortieId, sample.events, sample.jobs);
  // F-211-T03: consult and model spans carry the tokens their step logged; a coding job's runner reports only a total,
  // so the job span's invented counts come out null
  const logged = sample.spans.map((s) => (s.kind === 'job' ? { ...s, tokensIn: null, tokensOut: null } : s));
  assert.deepEqual(spans, logged);
  const root = spans[0]!;
  assert.equal(root.parent, null);
  assert.equal(root.kind, 'turn');
  assert.equal(root.end, '2026-12-01T20:12:40.000Z', 'the turn lasts until its coding job ends');
  const job = spans.find((s) => s.kind === 'job')!;
  assert.equal(
    spans.find((s) => s.id === job.parent)?.kind,
    'action',
    'the job runs inside the action that started it',
  );
  assert.equal(job.model, 'qwen2.5-coder:14b');
  for (const s of spans.slice(1)) assert.ok(Date.parse(s.start) <= Date.parse(s.end!), s.id);
});

test('F-211-T01: a running job leaves the turn open; a turn with no events has no trace', () => {
  const running = sample.jobs.map((j) => ({ ...j, ended: null }));
  const spans = traceSpans(sample.sortieId, sample.events, running);
  assert.equal(spans[0]!.end, null);
  assert.equal(spans.find((s) => s.kind === 'job')!.end, null);
  assert.deepEqual(traceSpans('none', [], []), []);
});
