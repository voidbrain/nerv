import assert from 'node:assert/strict';
import { test } from 'node:test';
import { historyChars, RollingSummaries, sizeHistory, splitEarlier } from '../src/chat-summary.ts';
import { misatoAsk, type StepInput, type Turn } from '../src/misato.ts';

const turns = (n: number): Turn[] =>
  Array.from({ length: n }, (_, i) => ({
    source: `s${i}`,
    request: `question number ${i} about the garden ${'x'.repeat(300)}`,
    reply: `answer number ${i} ${'y'.repeat(300)}`,
  }));
const input = (context: Turn[], extra: Partial<StepInput> = {}): StepInput => ({
  request: 'and now?',
  history: [],
  tools: [],
  now: '2026-12-28T10:00:00.000Z',
  timeZone: 'UTC',
  context,
  ...extra,
});
const earlierOf = (i: StepInput) => (JSON.parse(misatoAsk(i, 'local').prompt) as { earlier?: Turn[] }).earlier ?? [];

test('F-250-T02: a large window keeps more than 3 exchanges, a small one splits the older ones off', () => {
  const all = turns(12);
  const large = splitEarlier(all, historyChars(32768));
  assert.equal(large.older.length, 0);
  assert.equal(large.keep.length, 12);
  assert.equal(earlierOf(input(large.keep, { historyChars: historyChars(32768) })).length, 12);

  const small = splitEarlier(all, historyChars(4096));
  assert.ok(small.keep.length >= 1 && small.keep.length < 12);
  assert.equal(small.keep.length + small.older.length, 12);
  assert.deepEqual(small.older.at(-1)?.source, `s${small.older.length - 1}`);
  // what is kept all reaches the prompt: nothing is dropped silently after the split
  assert.equal(earlierOf(input(small.keep, { historyChars: historyChars(4096) })).length, small.keep.length);
});

test('F-250-T02: a small window gets a local summary of the older exchanges, a large one needs none', async () => {
  const asked: string[] = [];
  const ask = async (_s: string, prompt: string) => (asked.push(prompt), 'The garden was planned.');
  const small = await sizeHistory(turns(12), 4096, undefined, ask);
  assert.equal(small.summary, 'The garden was planned.');
  assert.ok(small.keep.length < 12 && small.keep.length >= 1);
  assert.equal(asked.length, 1);
  const large = await sizeHistory(turns(12), 200_000, undefined, ask);
  assert.equal(large.summary, undefined);
  assert.equal(large.keep.length, 12);
  assert.equal(asked.length, 1, 'nothing to summarise: no model call');
  const fresh = turns(12).map((t) => ({ ...t, source: `f${t.source}` }));
  const failing = await sizeHistory(fresh, 4096, undefined, () => Promise.reject(new Error('model down')));
  assert.equal(failing.summary, undefined);
});

test('F-250-T02: without a window the last 3 exchanges stay as before', () => {
  assert.equal(earlierOf(input(turns(8))).length, 3);
});

test('F-250-T02: the older exchanges come as a local summary, rolled forward, not asked again', async () => {
  const rolling = new RollingSummaries();
  const prompts: string[] = [];
  const ask = async (_system: string, prompt: string) => {
    prompts.push(prompt);
    return `summary ${prompts.length}`;
  };
  const all = turns(10);
  assert.equal((await rolling.summarize(all.slice(0, 4), ask))?.text, 'summary 1');
  assert.equal((await rolling.summarize(all.slice(0, 4), ask))?.text, 'summary 1', 'same exchanges: kept, no new call');
  assert.equal(prompts.length, 1);
  assert.equal((await rolling.summarize(all.slice(0, 6), ask))?.text, 'summary 2');
  assert.match(prompts[1]!, /Summary so far:\nsummary 1/);
  assert.match(prompts[1]!, /question number 4/);
  assert.doesNotMatch(prompts[1]!, /question number 3/, 'only the new exchanges are added');
});

test('F-250-T02: the summary goes in the prompt beside the kept exchanges, and the system text does not change', () => {
  const kept = turns(2);
  const plain = misatoAsk(input(kept, { historyChars: 8000 }), 'local');
  const withSummary = misatoAsk(input(kept, { historyChars: 8000, summary: 'The owner planned the garden.' }), 'local');
  assert.match(withSummary.prompt, /"earlierSummary":"The owner planned the garden\."/);
  assert.doesNotMatch(plain.prompt, /earlierSummary/);
  assert.equal(withSummary.system, plain.system);
});
