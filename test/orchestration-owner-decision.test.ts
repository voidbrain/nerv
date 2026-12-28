// F-193-T06 (docs/decisions/specialist-orchestration.md §4): the owner's answer to a blocked piece goes through the
// runner that holds the run: Resume clears what the owner was told is uncertain and goes on, a cancelled piece does not
// leave the run waiting, and a piece stopped at a limit also reaches the owner. In-memory databases; invented plans.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ItemLockManager } from '../src/item-locks.ts';
import { ModelBudget } from '../src/model-budget.ts';
import { newOwnerCards } from '../src/orchestration-owner-cards.ts';
import { OrchestrationRunner, type PieceExecutor, type PieceTurn } from '../src/orchestration-runner.ts';
import { ORCHESTRATION_SCHEMA, OrchestrationStore, type StopReason } from '../src/orchestration-store.ts';

const piece = (id: string, items: string[] = [], dependsOn: string[] = []) => ({
  id,
  goal: `Do ${id}`,
  dependsOn,
  items,
  domain: 'fpv',
});
const approve = (turn: PieceTurn) => {
  turn.move('reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: 'Changed one file.' } });
  turn.move('approved', { handoff: { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'Looks right.' } });
};
const block = (turn: PieceTurn, reason: StopReason = 'owner_decision_required') =>
  turn.move('blocked', { reason, handoff: { from: 'coordinator', to: 'owner', summary: `stopped: ${reason}` } });

function setup(plan: unknown, execute: PieceExecutor) {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const locks = new ItemLockManager();
  const settled: string[] = [];
  const runner = new OrchestrationRunner({
    store,
    locks,
    budget: new ModelBudget({ default: 4 }),
    model: 'local-model',
    execute,
    chunkWallTimeoutMs: 2000, // a test that fails half-way ends soon
    settled: (id) => settled.push(id),
  });
  return { store, locks, runner, settled, run: store.createRun({ sortieId: 's1', plan }) };
}
/** Leaves `key` with an uncertain effect, as a lease that ran out during a change does. */
async function leaveUncertain(locks: ItemLockManager, key: string) {
  const lease = await locks.acquire(key, { owner: 'other/piece', leaseMs: 1, externalEffect: true });
  await new Promise((r) => setTimeout(r, 20));
  lease.release();
  assert.ok(locks.status(key).uncertain);
}
const states = (store: OrchestrationStore, run: string) =>
  Object.fromEntries(store.run(run)!.chunks.map((c) => [c.chunkId, c.status]));

test('F-193-T06: Resume of an uncertain piece clears the mark of its items and the run goes on, with no second card', async () => {
  const { store, locks, runner, run } = setup({ pieces: [piece('a', ['x', 'y']), piece('b', [], ['a'])] }, async (t) =>
    approve(t),
  );
  await leaveUncertain(locks, 'x');
  await leaveUncertain(locks, 'y');
  await leaveUncertain(locks, 'z');
  assert.equal(await runner.run(run), 'blocked');
  const seen = new Set<string>();
  assert.deepEqual(
    newOwnerCards(store, 'en', seen).map((c) => c.reason),
    ['uncertain_effect'],
  );
  assert.equal(await runner.decide({ runId: run, chunkId: 'a', decision: 'resume' }), 'completed');
  assert.deepEqual(states(store, run), { a: 'approved', b: 'approved' });
  assert.deepEqual(newOwnerCards(store, 'en', seen), []);
  assert.ok(locks.status('z').uncertain, "another item's mark stays");
});

test('F-193-T06: Resume for another reason keeps an uncertain mark the owner was not told about', async () => {
  let attempts = 0;
  const { store, locks, runner, run } = setup({ pieces: [piece('a', ['x'])] }, async (t) =>
    ++attempts === 1 ? block(t) : approve(t),
  );
  assert.equal(await runner.run(run), 'blocked');
  await leaveUncertain(locks, 'x');
  assert.equal(await runner.decide({ runId: run, chunkId: 'a', decision: 'resume' }), 'blocked');
  assert.equal(store.run(run)!.chunks[0]!.reason, 'uncertain_effect');
  assert.equal(attempts, 1);
});

test('F-193-T06: a decision that is refused clears no mark', async () => {
  const { locks, runner, run } = setup({ pieces: [piece('a', ['x'])] }, async (t) => approve(t));
  await runner.run(run);
  await leaveUncertain(locks, 'x');
  await assert.rejects(runner.decide({ runId: run, chunkId: 'a', decision: 'resume' }), /a is approved, not blocked/);
  await assert.rejects(runner.decide({ runId: run, chunkId: 'zz', decision: 'cancel_run' }), /No piece zz/);
  assert.ok(locks.status('x').uncertain);
});

test('F-193-T06: Resume while other pieces still run joins the same run, not a second one', async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const attempts: string[] = [];
  const { store, runner, run, settled } = setup({ allowPartial: true, pieces: [piece('a'), piece('b')] }, async (t) => {
    attempts.push(t.chunkId);
    if (t.chunkId === 'b') await held;
    else if (attempts.filter((x) => x === 'a').length === 1) return block(t);
    approve(t);
  });
  const running = runner.run(run);
  while (states(store, run).a !== 'blocked') await new Promise((r) => setTimeout(r, 1));
  assert.equal(await runner.decide({ runId: run, chunkId: 'a', decision: 'resume' }), 'running');
  release();
  assert.equal(await running, 'completed');
  assert.deepEqual(attempts.sort(), ['a', 'a', 'b']);
  assert.deepEqual(settled, [run]);
});

test('F-193-T06: cancelling the blocked piece lets the other pieces go on, and the run ends', async () => {
  const order: string[] = [];
  const { store, runner, run } = setup(
    { pieces: [piece('a'), piece('b', [], ['a']), piece('c', ['x']), piece('d', [], ['c'])] },
    async (t) => {
      order.push(t.chunkId);
      if (t.chunkId === 'a') block(t);
      else approve(t);
    },
  );
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(await runner.decide({ runId: run, chunkId: 'a', decision: 'cancel_piece' }), 'failed');
  assert.deepEqual(states(store, run), { a: 'cancelled', b: 'cancelled', c: 'approved', d: 'approved' });
  assert.deepEqual(order, ['a', 'c', 'd']);
});

test('F-193-T06: cancelling the run ends it, also while a piece still runs', async () => {
  const idle = setup({ pieces: [piece('a')] }, async (t) => block(t));
  await idle.runner.run(idle.run);
  assert.equal(await idle.runner.decide({ runId: idle.run, chunkId: 'a', decision: 'cancel_run' }), 'cancelled');
  assert.deepEqual(idle.settled, [idle.run, idle.run]);

  let aborted = false;
  const live = setup({ allowPartial: true, pieces: [piece('a'), piece('b')] }, async (t) => {
    if (t.chunkId === 'a') return block(t);
    await new Promise<void>((r) => t.signal.addEventListener('abort', () => r()));
    aborted = true;
  });
  const running = live.runner.run(live.run);
  while (states(live.store, live.run).a !== 'blocked') await new Promise((r) => setTimeout(r, 1));
  await live.runner.decide({ runId: live.run, chunkId: 'a', decision: 'cancel_run' });
  assert.equal(await running, 'cancelled');
  assert.ok(aborted);
});

for (const reason of [
  'call_limit_reached',
  'action_limit_reached',
  'plan_call_limit_reached',
  'cloud_limit_reached',
] satisfies StopReason[])
  test(`F-193-T06: a piece stopped at a limit (${reason}) reaches the owner too, in plain words`, async () => {
    const { store, runner, run } = setup({ pieces: [piece('a')] }, async (t) => block(t, reason));
    assert.equal(await runner.run(run), 'blocked');
    for (const language of ['en', 'it'] as const) {
      const [card] = newOwnerCards(store, language, new Set());
      assert.equal(card?.reason, reason);
      assert.doesNotMatch(card!.body, /_reached/);
    }
  });
