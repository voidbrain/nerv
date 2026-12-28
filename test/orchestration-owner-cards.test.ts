// F-193-T06 (docs/decisions/specialist-orchestration.md §4): a piece blocked for the owner reaches them once as a card
// (the piece, its last output, the reviewer's notes); the owner resumes the piece, cancels it or cancels the run.
// Temp in-memory databases; invented plans.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ItemLockManager } from '../src/item-locks.ts';
import { ModelBudget } from '../src/model-budget.ts';
import { decideBlockedPiece, newOwnerCards } from '../src/orchestration-owner-cards.ts';
import { OrchestrationRunner } from '../src/orchestration-runner.ts';
import { ORCHESTRATION_SCHEMA, OrchestrationStore, type StopReason } from '../src/orchestration-store.ts';

const piece = (id: string, dependsOn: string[] = []) => ({ id, goal: `Do ${id}`, dependsOn, items: [], domain: 'fpv' });

function blocked(reason: StopReason, rounds = 0) {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a'), piece('b', ['a'])] } });
  store.setRunStatus(run, 'running');
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  store.move(run, 'a', 'reviewing', {
    handoff: { from: 'coder', to: 'reviewer', summary: 'diff: renamed foo to bar' },
  });
  for (let i = 0; i < rounds; i++) {
    store.move(run, 'a', 'refining', {
      handoff: { from: 'reviewer', to: 'coder', verdict: 'request_changes', summary: 'Fix the name.' },
    });
    store.move(run, 'a', 'reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: 'diff: second try' } });
  }
  store.move(run, 'a', 'blocked', {
    reason,
    handoff: { from: 'coordinator', to: 'owner', summary: `stopped: ${reason}` },
  });
  store.setRunStatus(run, 'blocked');
  return { store, run };
}

const REASONS: StopReason[] = [
  'owner_decision_required',
  'review_budget_exhausted',
  'uncertain_effect',
  'interrupted_during_mutation',
];

for (const reason of REASONS)
  test(`F-193-T06: a piece blocked as ${reason} reaches the owner once, with its output and the reviewer's notes`, () => {
    const { store, run } = blocked(reason, 1);
    const seen = new Set<string>();
    const cards = newOwnerCards(store, 'en', seen);
    assert.equal(cards.length, 1);
    const [card] = cards;
    assert.equal(card!.runId, run);
    assert.equal(card!.chunkId, 'a');
    assert.equal(card!.reason, reason);
    assert.match(card!.piece, /Do a/);
    assert.match(card!.lastOutput, /second try/);
    assert.match(card!.reviewerNotes, /Fix the name/);
    assert.deepEqual(card!.actions, ['resume', 'cancel_piece', 'cancel_run']);
    assert.deepEqual(newOwnerCards(store, 'en', seen), [], 'the second look finds nothing new');
  });

test('F-193-T06: the card is in Italian or English', () => {
  const { store } = blocked('review_budget_exhausted', 1);
  const en = newOwnerCards(store, 'en', new Set())[0]!;
  const it = newOwnerCards(store, 'it', new Set())[0]!;
  assert.match(en.title, /needs you/i);
  assert.match(it.title, /aspetta una tua decisione/i); // "ti serve" said that the piece is useful to the owner
  assert.notEqual(en.body, it.body);
  assert.match(it.body, /Fix the name/);
});

test('F-193-T06: a piece that failed, or a run that is not waiting, makes no card', () => {
  const { store, run } = blocked('uncertain_effect');
  store.setRunStatus(run, 'cancelled');
  assert.deepEqual(newOwnerCards(store, 'en', new Set()), []);
});

test('F-193-T06: resume puts the piece back in the queue, restores the pieces waiting on it and reopens the run', () => {
  const { store, run } = blocked('review_budget_exhausted', 1);
  assert.equal(store.run(run)!.chunks.find((c) => c.chunkId === 'b')!.status, 'cancelled');
  decideBlockedPiece(store, { runId: run, chunkId: 'a', decision: 'resume' });
  const got = store.run(run)!;
  assert.equal(got.status, 'running');
  assert.deepEqual(
    got.chunks.map((c) => [c.chunkId, c.status, c.reason, c.round]),
    [
      ['a', 'queued', null, 0],
      ['b', 'pending', null, 0],
    ],
  );
  assert.equal(store.handoffs(run, 'a').at(-1)!.from, 'owner');
  assert.deepEqual(newOwnerCards(store, 'en', new Set()), []);
});

test('F-193-T06: cancel the piece keeps it out of the run; cancel the run ends it; a decision needs a blocked piece', () => {
  const one = blocked('owner_decision_required');
  decideBlockedPiece(one.store, { runId: one.run, chunkId: 'a', decision: 'cancel_piece' });
  assert.equal(one.store.run(one.run)!.chunks[0]!.status, 'cancelled');
  assert.deepEqual(newOwnerCards(one.store, 'en', new Set()), []);
  assert.throws(
    () => decideBlockedPiece(one.store, { runId: one.run, chunkId: 'a', decision: 'resume' }),
    /a is cancelled, not blocked/,
  );
  const two = blocked('interrupted_during_mutation');
  decideBlockedPiece(two.store, { runId: two.run, chunkId: 'a', decision: 'cancel_run' });
  assert.equal(two.store.run(two.run)!.status, 'cancelled');
  assert.throws(
    () => decideBlockedPiece(two.store, { runId: two.run, chunkId: 'zz', decision: 'resume' }),
    /No piece zz/,
  );
});

test('F-193-T06: an attempt that timed out can no longer act on the piece the owner has resumed since', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const signal = () => {
    let resolve = () => {};
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve: () => resolve() };
  };
  const resumed = signal();
  const lateDone = signal();
  const late: string[] = [];
  let attempts = 0;
  const runner = new OrchestrationRunner({
    store,
    budget: new ModelBudget({ default: 1 }),
    locks: new ItemLockManager(),
    model: 'local-model',
    chunkWallTimeoutMs: 50,
    execute: async (turn) => {
      attempts += 1;
      if (attempts === 1) {
        turn.mutationStarted();
        await resumed.promise; // ignores turn.signal
        for (const act of [
          () => turn.mutationStarted(),
          () => turn.move('reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: 'late' } }),
          () =>
            turn.move('approved', {
              handoff: { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'late' },
            }),
        ])
          try {
            act();
            late.push('done');
          } catch (e) {
            late.push((e as Error).message);
          }
        lateDone.resolve();
        return;
      }
      resumed.resolve();
      await lateDone.promise;
      const piece = store.run(turn.runId)!.chunks[0]!;
      assert.deepEqual([piece.status, piece.mutationStartedAt], ['coding', null], 'the late attempt changed nothing');
      turn.move('reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: 'second attempt' } });
      turn.move('approved', {
        handoff: { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'Looks right.' },
      });
    },
  });
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] } });
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(store.run(run)!.chunks[0]!.reason, 'uncertain_effect');
  decideBlockedPiece(store, { runId: run, chunkId: 'a', decision: 'resume' });
  assert.equal(await runner.run(run), 'completed');
  assert.deepEqual(
    late.map((m) => /timed out/.test(m)),
    [true, true, true],
    late.join(' | '),
  );
  assert.equal(store.handoffs(run, 'a').filter((h) => h.summary === 'late').length, 0);
});
