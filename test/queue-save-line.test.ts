// B-604: the River's Save line says before the press which queues it approves and how many jobs each may start. Invented
// data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { QueueRun } from '../src/queue-runs.ts';
import { saveLines } from '../src/queue-save-line.ts';

const NOW = Date.parse('2030-01-08T09:00:00.000Z');
const run = (queue: number, until?: QueueRun['until']): QueueRun => ({
  runner: 'claude',
  model: 'default',
  start: 'now',
  queue,
  ...(until ? { until } : {}),
});
const settings = { queues: 3, runs: [run(1, { steps: 28 }), run(2), run(3, { steps: 1 })] };
const lines = (causes: Record<number, string>, language: 'en' | 'it', of: Parameters<typeof saveLines>[0] = settings) =>
  saveLines(
    of,
    // As the page gives them: a Map's values, which can be read only once.
    new Map(Object.entries(causes).map(([q, cause]) => [q, { queue: Number(q), causes: [cause] }])).values(),
    NOW,
    language,
  );

describe('B-604 the Save line', () => {
  it('names each queue with its jobs, or that it has no limit', () => {
    const wait = { 1: 'needs-save', 2: 'needs-save', 3: 'needs-save' };
    assert.deepEqual(lines(wait, 'en'), [
      {
        queues: [1, 2, 3],
        used: false,
        words:
          'Save approves Q-01 (28 jobs), Q-02 (no job limit) and Q-03 (1 job). They start nothing until you press it, and then work with no cards.',
      },
    ]);
    assert.equal(
      lines(wait, 'it')[0]!.words,
      'Salva approva Q-01 (28 job), Q-02 (nessun limite di job) e Q-03 (1 job). Finché non lo premi non avviano niente; poi lavorano senza carte.',
    );
    assert.equal(
      lines({ 3: 'needs-save' }, 'en')[0]!.words,
      'Save approves Q-03 (1 job). It starts nothing until you press it, and then works with no cards.',
    );
    assert.equal(
      lines({ 3: 'needs-save' }, 'it')[0]!.words,
      'Salva approva Q-03 (1 job). Finché non lo premi non avvia niente; poi lavora senza carte.',
    );
  });

  it('a queue with its jobs used up has a line and a Save of its own, so no other Save renews it', () => {
    const got = lines({ 1: 'needs-save', 3: 'approval-limit' }, 'en');
    assert.deepEqual(
      got.map((l) => [l.queues, l.used]),
      [
        [[1], false],
        [[3], true],
      ],
    );
    assert.equal(got[1]!.words, 'Q-03 has used up its jobs. Save approves it again (1 job).');
    assert.equal(
      lines({ 3: 'approval-limit' }, 'it')[0]!.words,
      'Q-03 ha finito i suoi job. Salva la approva di nuovo (1 job).',
    );
  });

  it('a run that ends at a time has no job limit; nothing is offered for settings not read or a queue not on', () => {
    const timed = { queues: 1, runs: [run(1, { at: NOW + 3_600_000 })] };
    assert.match(lines({ 1: 'needs-save' }, 'en', timed)[0]!.words, /Q-01 \(no job limit\)/);
    assert.deepEqual(lines({ 1: 'needs-save' }, 'en', {}), []);
    assert.deepEqual(lines({ 4: 'needs-save' }, 'en'), []);
    assert.deepEqual(lines({ 1: 'card' }, 'en'), []);
  });
});
