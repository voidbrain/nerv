// B-604: the River's Save line says before the press which queues it approves and how many jobs each may start. Invented
// data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { QueueRun } from '../src/queue-runs.ts';
import { limitNote, queueChangeText, saveKey, saveLines } from '../src/queue-save-line.ts';
import { queuesSetText } from '../src/queue-setting.ts';

const NOW = Date.parse('2030-01-08T09:00:00.000Z');
const run = (queue: number, until?: QueueRun['until']): QueueRun => ({
  runner: 'claude',
  model: 'default',
  start: 'now',
  queue,
  ...(until ? { until } : {}),
});
const settings = { queues: 3, runs: [run(1, { steps: 28 }), run(2), run(3, { steps: 1 })] };
const lines = (
  causes: Record<number, string>,
  language: 'en' | 'it',
  of: Parameters<typeof saveLines>[0] = settings,
  pressed: ReadonlySet<string> = new Set(),
  credit: { dayUsd: number } | null = null,
  agent?: QueueRun['runner'],
) =>
  saveLines(
    of,
    // As the page gives them: a Map's values, which can be read only once.
    new Map(
      Object.entries(causes).map(([q, cause]) => [q, { queue: Number(q), causes: [cause], standing: `g${q}`, agent }]),
    ).values(),
    NOW,
    language,
    credit,
    pressed,
  );

describe('B-604 the Save line', () => {
  it('names each queue with its jobs, or that it has no limit', () => {
    const wait = { 1: 'needs-save', 2: 'needs-save', 3: 'needs-save' };
    assert.deepEqual(lines(wait, 'en'), [
      {
        save: [
          { queue: 1, grant: 'g1', agent: 'claude' },
          { queue: 2, grant: 'g2', agent: 'claude' },
          { queue: 3, grant: 'g3', agent: 'claude' },
        ],
        used: false,
        words:
          'Save approves Q-01 (28 jobs, then it stops), Q-02 (no job limit) and Q-03 (1 job, then it stops). They start nothing until you press it, and then work with no cards.',
        tiers:
          "On the agent's default model, a step's tier picks the model: Q-01, Q-02 and Q-03 up to claude-opus-5-6.",
        told: [1, 2, 3].map((queue) => ({ queue, model: 'claude-opus-5-6' })),
      },
    ]);
    assert.equal(
      lines(wait, 'it')[0]!.words,
      'Salva approva Q-01 (28 job, poi si ferma), Q-02 (nessun limite di job) e Q-03 (1 job, poi si ferma). Finché non lo premi non avviano niente; poi lavorano senza carte.',
    );
    assert.equal(
      lines({ 3: 'needs-save' }, 'en')[0]!.words,
      'Save approves Q-03 (1 job, then it stops). It starts nothing until you press it, and then works with no cards.',
    );
    assert.equal(
      lines({ 3: 'needs-save' }, 'it')[0]!.words,
      'Salva approva Q-03 (1 job, poi si ferma). Finché non lo premi non avvia niente; poi lavora senza carte.',
    );
  });

  it('says that a step’s tier picks the model of a queue on its agent’s default, and up to which one', () => {
    const of = (q: number, runner: QueueRun['runner'], model = 'default') => ({ ...run(q), runner, model });
    const wait = { 1: 'needs-save', 2: 'needs-save', 3: 'needs-save' };
    const runs = [of(1, 'claude'), of(2, 'codex'), of(3, 'claude')];
    const [line] = lines(wait, 'en', { queues: 3, runs });
    assert.equal(
      line!.tiers,
      "On the agent's default model, a step's tier picks the model: Q-01 and Q-03 up to claude-opus-5-6, Q-02 up to gpt-6-luna.",
    );
    assert.deepEqual(line!.told, [
      { queue: 1, model: 'claude-opus-5-6' },
      { queue: 2, model: 'gpt-6-luna' },
      { queue: 3, model: 'claude-opus-5-6' },
    ]);
    assert.equal(
      lines({ 1: 'approval-limit' }, 'it', { queues: 1, runs: [of(1, 'claude')] })[0]!.tiers,
      "Con il modello predefinito dell'agente, il livello di un passo sceglie il modello: Q-01 fino a claude-opus-5-6.",
    );
    const own = lines({ 1: 'needs-save' }, 'en', { queues: 1, runs: [of(1, 'claude', 'claude-haiku-5-5')] })[0]!;
    assert.deepEqual([own.tiers, own.told], ['', []], 'the model the owner chose is not changed by a tier');
  });

  it('the message after a Save, and the card of a queue asked in chat, say the same', () => {
    const set = { queue: 1, runner: 'claude', model: 'default', base: null, jobUsd: null, dayUsd: null } as const;
    const told = 'claude-opus-5-6';
    assert.match(
      queuesSetText([{ ...set, told }], 'en'),
      /Q-01: claude \(a step's tier picks the model, up to claude-opus-5-6\)/,
    );
    assert.match(
      queuesSetText([{ ...set, told }], 'it'),
      /Q-01: claude \(il livello di un passo sceglie il modello, fino a claude-opus-5-6\)/,
    );
    assert.doesNotMatch(queuesSetText([set], 'en'), /tier/);
    const card = { queue: 1, runner: 'claude', model: 'default', told, was: null, grant: null };
    assert.match(queueChangeText(card, 'en', NOW), /A step's tier picks the model, up to claude-opus-5-6\./);
    assert.match(
      queueChangeText(card, 'it', NOW),
      /Il livello di un passo sceglie il modello, fino a claude-opus-5-6\./,
    );
  });

  it('the queues with their jobs used up share one line and one Save, apart from the queues that wait for theirs', () => {
    const got = lines({ 1: 'needs-save', 3: 'approval-limit' }, 'en');
    assert.deepEqual(
      got.map((l) => [l.save.map((x) => x.queue), l.used]),
      [
        [[1], false],
        [[3], true],
      ],
    );
    assert.equal(got[1]!.words, 'Q-03 (1 job, then it stops) has used up its jobs. Save approves it again.');
    const both = { 1: 'approval-limit', 3: 'approval-limit' };
    assert.deepEqual(
      lines(both, 'en').map((l) => [l.save.map((x) => x.queue), l.words]),
      [
        [
          [1, 3],
          'Q-01 (28 jobs, then it stops) and Q-03 (1 job, then it stops) have used up their jobs. Save approves them all again.',
        ],
      ],
    );
    assert.equal(
      lines(both, 'it')[0]!.words,
      'Q-01 (28 job, poi si ferma) e Q-03 (1 job, poi si ferma) hanno finito i loro job. Salva le approva tutte di nuovo.',
    );
    assert.equal(
      lines({ 3: 'approval-limit' }, 'it')[0]!.words,
      'Q-03 (1 job, poi si ferma) ha finito i suoi job. Salva la approva di nuovo.',
    );
  });

  it('beside Save, a number of jobs says that the queue stops after them and what the limit now leaves', () => {
    assert.equal(limitNote(1, 0, 'en'), '1 job, then it stops. Left now: 0.');
    assert.equal(limitNote(28, null, 'en'), '28 jobs, then it stops.');
    assert.equal(limitNote(1, 0, 'it'), '1 job, poi si ferma. Ne restano adesso: 0.');
    assert.equal(limitNote(NaN, 0, 'en'), '');
  });

  it('a run that ends at a time says until when, with the day when it is not today', () => {
    const until = (at: number, language: 'en' | 'it') =>
      lines({ 1: 'needs-save' }, language, { queues: 1, runs: [run(1, { at })] })[0]!.words;
    const at = new Date(2030, 0, 8, 18).getTime();
    assert.match(until(at, 'en'), /^Save approves Q-01 \(until 18:00\)\./);
    assert.match(until(at, 'it'), /^Salva approva Q-01 \(fino alle 18:00\)\./);
    const tomorrow = new Date(2030, 0, 9, 18).getTime();
    assert.match(until(tomorrow, 'en'), /\(until 18:00 on 9 Jan( 2030)?\)/);
    assert.match(until(tomorrow, 'it'), /\(fino alle 18:00 del 9 gen( 2030)?\)/);
  });

  // Only claude-sdk spends API credit. The press approves a queue's own total cap; the daily limit is NERV's setting, one
  // for all queues and lanes, so it is said once and beside no queue.
  const paid = (queue: number, capUsd?: number): QueueRun => ({
    ...run(queue),
    runner: 'claude-sdk',
    ...(capUsd ? { capUsd, capSince: NOW } : {}),
  });
  const money = (runs: QueueRun[], causes: Record<number, string>, language: 'en' | 'it', dayUsd: number | null = 5) =>
    lines(causes, language, { queues: 3, runs }, new Set(), dayUsd === null ? null : { dayUsd }).map((l) => l.words);

  it('a paid queue shows its own total cap, and the line the daily limit all of them share', () => {
    const runs = [run(1, { steps: 28 }), paid(2, 20), paid(3)];
    const wait = { 1: 'needs-save', 2: 'needs-save', 3: 'needs-save' };
    assert.deepEqual(money(runs, wait, 'en'), [
      "Save approves Q-01 (28 jobs, then it stops), Q-02 (no job limit, up to $20.00 in all) and Q-03 (no job limit). They start nothing until you press it, and then work with no cards. Paid API work: at most $5.00 a day for all queues and lanes together, set in NERV's settings.",
    ]);
    assert.deepEqual(money(runs, wait, 'it'), [
      'Salva approva Q-01 (28 job, poi si ferma), Q-02 (nessun limite di job, fino a $20.00 in tutto) e Q-03 (nessun limite di job). Finché non lo premi non avviano niente; poi lavorano senza carte. Lavoro con API a pagamento: al massimo $5.00 al giorno per tutte le code e le corsie insieme, dalle impostazioni di NERV.',
    ]);
    assert.deepEqual(money(runs, { 2: 'approval-limit' }, 'en', 2.5), [
      "Q-02 (no job limit, up to $20.00 in all) has used up its jobs. Save approves it again. Paid API work: at most $2.50 a day for all queues and lanes together, set in NERV's settings.",
    ]);
  });

  it('a daily limit not read is said to be not known', () => {
    assert.match(money([paid(1)], { 1: 'needs-save' }, 'en', null)[0]!, / Paid API work: daily limit not known\.$/);
    assert.match(
      money([paid(1)], { 1: 'needs-save' }, 'it', null)[0]!,
      / Lavoro con API a pagamento: limite giornaliero non noto\.$/,
    );
  });

  it('a line with no paid queue shows no money', () => {
    const runs: QueueRun[] = [run(1), { ...run(2), runner: 'codex' }, paid(3, 20)];
    for (const language of ['en', 'it'] as const)
      for (const day of [5, null])
        assert.doesNotMatch(money(runs, { 1: 'needs-save', 2: 'needs-save' }, language, day)[0]!, /\$|API/);
  });

  it("a queue with no run of its own is paid when NERV's own agent for queues is", () => {
    const words = (agent: QueueRun['runner']) =>
      lines({ 1: 'needs-save' }, 'en', { queues: 1 }, new Set(), { dayUsd: 5 }, agent)[0]!.words;
    const agent = (health?: QueueRun['runner']) =>
      lines({ 1: 'needs-save' }, 'en', { queues: 1 }, new Set(), { dayUsd: 5 }, health)[0]!.save[0]!.agent;
    assert.deepEqual([agent('codex'), agent()], ['codex', null], 'the press names the agent the line was drawn with');
    assert.match(words('claude-sdk'), /at most \$5\.00 a day/);
    assert.doesNotMatch(words('claude'), /\$/);
  });

  it('a queue whose Save was pressed leaves its line until NERV reads it with another approval', () => {
    const wait = { 1: 'needs-save', 3: 'needs-save' };
    const left = lines(wait, 'en', settings, new Set([saveKey({ queue: 3, grant: 'g3' })]));
    assert.deepEqual(left[0]!.save, [{ queue: 1, grant: 'g1', agent: 'claude' }]);
    assert.equal(lines(wait, 'en', settings, new Set([saveKey({ queue: 3, grant: 'g2' })]))[0]!.save.length, 2);
  });

  it('nothing is offered for settings not read or a queue not on', () => {
    assert.deepEqual(lines({ 1: 'needs-save' }, 'en', {}), []);
    assert.deepEqual(lines({ 4: 'needs-save' }, 'en'), []);
    assert.deepEqual(lines({ 1: 'card' }, 'en'), []);
  });
});
