// F-193-T03 (docs/decisions/specialist-orchestration.md §1, §3, §4): the pieces of a run go through the model budget and
// the item locks, at most maxConcurrentChunks at once; a wall-clock timeout, an upstream failure and an uncertain lock
// each stop a piece as the decision says; an oversize handoff is summarised with a reference; recovery decides the
// run's own state. In-memory databases only; invented plans.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ItemLockManager } from '../src/item-locks.ts';
import { ModelBudget } from '../src/model-budget.ts';
import { ORCHESTRATION_SCHEMA, OrchestrationStore, upgradeOrchestrationSchema } from '../src/orchestration-store.ts';
import { OrchestrationRunner, type PieceExecutor } from '../src/orchestration-runner.ts';

const piece = (id: string, dependsOn: string[] = [], items: string[] = []) => ({
  id,
  goal: `Do ${id}`,
  dependsOn,
  items,
  domain: 'fpv',
});
const coder = { from: 'coder', to: 'reviewer', summary: 'Changed one file.' } as const;
const approval = { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'Looks right.' } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const status = (store: OrchestrationStore, run: string) =>
  Object.fromEntries(store.run(run)!.chunks.map((c) => [c.chunkId, c.status]));

function setup(
  plan: unknown,
  execute: PieceExecutor,
  options: { models?: number; max?: number; timeout?: number } = {},
) {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const locks = new ItemLockManager();
  const budget = new ModelBudget({ default: options.models ?? 4 });
  const runner = new OrchestrationRunner({
    store,
    budget,
    locks,
    model: 'local-model',
    execute,
    ...(options.max ? { maxConcurrentChunks: options.max } : {}),
    ...(options.timeout ? { chunkWallTimeoutMs: options.timeout } : {}),
  });
  const run = store.createRun({ sortieId: 's1', plan });
  return { db, store, locks, budget, runner, run };
}
const approve: PieceExecutor = async (turn) => {
  turn.move('reviewing', { handoff: coder });
  turn.move('approved', { handoff: approval });
};

test('F-193-T03: a piece is queued only once its dependencies are approved, and the run completes', async () => {
  const order: string[] = [];
  const { store, runner, run } = setup({ pieces: [piece('a'), piece('b', ['a'])] }, async (turn) => {
    order.push(turn.chunkId);
    if (turn.chunkId === 'a') await sleep(20);
    assert.deepEqual(
      turn.upstream.map((u) => u.chunkId),
      turn.chunkId === 'b' ? ['a'] : [],
      'a piece receives the handoff of each approved dependency',
    );
    await approve(turn);
  });
  assert.equal(await runner.run(run), 'completed');
  assert.deepEqual(order, ['a', 'b']);
  assert.deepEqual(status(store, run), { a: 'approved', b: 'approved' });
});

test('F-193-T03: at most 2 pieces run at once, fewer when the model budget is smaller', async () => {
  for (const [models, expected] of [
    [4, 2],
    [1, 1],
  ] as const) {
    let active = 0;
    let peak = 0;
    const plan = { pieces: ['a', 'b', 'c', 'd'].map((id) => piece(id)) };
    const { runner, run } = setup(
      plan,
      async (turn) => {
        peak = Math.max(peak, ++active);
        await sleep(15);
        active--;
        await approve(turn);
      },
      { models },
    );
    assert.equal(await runner.run(run), 'completed');
    assert.equal(peak, expected, `model budget ${models}`);
  }
});

test('F-193-T03: pieces with overlapping item keys never run together', async () => {
  let active = 0;
  let overlap = false;
  const { runner, run } = setup(
    { pieces: [piece('a', [], ['reminder:1']), piece('b', [], ['reminder:1', 'fact:2']), piece('c', [], ['fact:9'])] },
    async (turn) => {
      if (turn.itemKeys.includes('reminder:1')) {
        if (++active > 1) overlap = true;
        await sleep(20);
        active--;
      }
      await approve(turn);
    },
  );
  assert.equal(await runner.run(run), 'completed');
  assert.equal(overlap, false);
});

test('F-193-T03: a lock with an uncertain effect blocks the piece (uncertain_effect) and cancels what waits on it', async () => {
  let called = 0;
  const { store, locks, runner, run } = setup(
    { pieces: [piece('a', [], ['reminder:1']), piece('b', ['a'])] },
    async (turn) => {
      called++;
      await approve(turn);
    },
  );
  await locks.acquire('reminder:1', { owner: 'earlier', leaseMs: 5, externalEffect: true });
  await sleep(25);
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(called, 0, 'the piece never started');
  const a = store.run(run)!.chunks.find((c) => c.chunkId === 'a')!;
  assert.deepEqual([a.status, a.reason], ['blocked', 'uncertain_effect']);
  const b = store.run(run)!.chunks.find((c) => c.chunkId === 'b')!;
  assert.deepEqual([b.status, b.reason], ['cancelled', 'upstream_failed']);
});

test('F-193-T03: the wall-clock timeout cancels the step and keeps its partial handoff', async () => {
  const { store, runner, run } = setup(
    { pieces: [piece('a')] },
    async (turn) => {
      turn.notePartial('half of the edit');
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve));
    },
    { timeout: 30 },
  );
  assert.equal(await runner.run(run), 'failed');
  const a = store.run(run)!.chunks[0]!;
  assert.deepEqual([a.status, a.reason], ['failed', 'step_timeout']);
  assert.match(store.handoffs(run, 'a').at(-1)!.summary, /timed out after 30 ms.*half of the edit/s);
});

test('F-193-T12: a step whose executor ignores its abort signal is given up on, and its lock and model slot are released within the lease', async () => {
  const { store, locks, budget, runner, run } = setup(
    { pieces: [piece('a', [], ['reminder:1'])] },
    async (turn) => {
      turn.notePartial('half of the edit');
      await sleep(400); // ignores turn.signal
    },
    { timeout: 30, models: 1 },
  );
  const started = Date.now();
  assert.equal(await runner.run(run), 'failed');
  assert.ok(Date.now() - started < 300, 'the runner did not wait for the executor');
  const a = store.run(run)!.chunks[0]!;
  assert.deepEqual([a.status, a.reason], ['failed', 'step_timeout']);
  assert.match(store.handoffs(run, 'a').at(-1)!.summary, /timed out after 30 ms.*half of the edit/s);
  const lock = await locks.acquire('reminder:1', { owner: 'next', signal: AbortSignal.timeout(50), leaseMs: 1_000 });
  lock.release();
  const slot = await budget.acquire('local-model', AbortSignal.timeout(50));
  slot.release();
});

test('F-193-T03: a timeout keeps the partial handoff even when the partial output is over 65536 bytes', async () => {
  const { store, runner, run } = setup(
    { pieces: [piece('a')] },
    async (turn) => {
      turn.notePartial('x'.repeat(70_000));
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve));
    },
    { timeout: 30 },
  );
  assert.equal(await runner.run(run), 'failed');
  const a = store.run(run)!.chunks[0]!;
  assert.deepEqual([a.status, a.reason], ['failed', 'step_timeout']);
  const kept = store.handoffs(run, 'a').at(-1)!;
  assert.match(kept.summary, /timed out after 30 ms.*xxxx/s);
  assert.ok(Buffer.byteLength(kept.summary) <= 65_536);
});

test('F-193-T03: a step error over 65536 bytes is cut, so the piece still fails and the run ends', async () => {
  const { store, runner, run } = setup({ pieces: [piece('a')] }, async () => {
    throw new Error('y'.repeat(70_000));
  });
  assert.equal(await runner.run(run), 'failed');
  const a = store.run(run)!.chunks[0]!;
  assert.deepEqual([a.status, a.reason], ['failed', 'step_failed']);
  const kept = store.handoffs(run, 'a').at(-1)!;
  assert.match(kept.summary, /the step failed: yyyy.*\[cut: the first \d+ of 70000 bytes kept\]/s);
  assert.ok(Buffer.byteLength(kept.summary) <= 65_536);
});

test('F-193-T03: a timeout after a mutating call started leaves the effect uncertain: blocked, not failed', async () => {
  const { store, runner, run } = setup(
    { pieces: [piece('a')] },
    async (turn) => {
      turn.mutationStarted();
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve));
    },
    { timeout: 30 },
  );
  assert.equal(await runner.run(run), 'blocked');
  const a = store.run(run)!.chunks[0]!;
  assert.deepEqual([a.status, a.reason], ['blocked', 'uncertain_effect']);
});

test('F-193-T03: the timeout is a whole number of ms up to 900000', () => {
  for (const bad of [0, 1.5, 900_001]) {
    assert.throws(
      () =>
        new OrchestrationRunner({
          store: new OrchestrationStore(new DatabaseSync(':memory:')),
          budget: new ModelBudget(),
          locks: new ItemLockManager(),
          model: 'm',
          execute: approve,
          chunkWallTimeoutMs: bad,
        }),
      /chunkWallTimeoutMs is a whole number from 1 to 900000/,
    );
  }
});

test('F-193-T03: an upstream failure cancels the pieces that wait on it; the rest stops unless the plan allows partial results', async () => {
  const run = async (allowPartial: boolean) => {
    const seen: string[] = [];
    const t = setup(
      { pieces: [piece('a'), piece('b', ['a']), piece('c')], ...(allowPartial ? { allowPartial: true } : {}) },
      async (turn) => {
        seen.push(turn.chunkId);
        if (turn.chunkId === 'a') throw new Error('boom');
        await approve(turn);
      },
      { max: 1 },
    );
    return { ...t, seen, final: await t.runner.run(t.run) };
  };
  const strict = await run(false);
  assert.equal(strict.final, 'failed');
  assert.deepEqual(strict.seen, ['a']);
  assert.deepEqual(status(strict.store, strict.run), { a: 'failed', b: 'cancelled', c: 'cancelled' });
  const b = strict.store.run(strict.run)!.chunks[1]!;
  assert.equal(b.reason, 'upstream_failed');
  assert.match(strict.store.handoffs(strict.run, 'a').at(-1)!.summary, /boom/);

  const partial = await run(true);
  assert.equal(partial.final, 'failed', 'a run with a stopped piece does not complete');
  assert.deepEqual(partial.seen, ['a', 'c']);
  assert.deepEqual(status(partial.store, partial.run), { a: 'failed', b: 'cancelled', c: 'approved' });
});

test('F-193-T03: allowPartial is a boolean of the plan', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  assert.throws(
    () => store.createRun({ sortieId: 's', plan: { pieces: [piece('a')], allowPartial: 'yes' } }),
    /invalid_plan/,
  );
});

test('F-193-T03: a handoff over 65536 bytes is summarised with a reference to the full text', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const kept = new Map<string, string>();
  const store = new OrchestrationStore(db, {
    spill: (text) => {
      const ref = `artifact:${kept.size + 1}`;
      kept.set(ref, text);
      return ref;
    },
  });
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] } });
  store.setRunStatus(run, 'running');
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  const long = 'é'.repeat(40_000);
  store.move(run, 'a', 'reviewing', { handoff: { ...coder, summary: long, artifactRefs: ['diff:1'] } });
  const h = store.handoffs(run, 'a')[0]!;
  assert.ok(Buffer.byteLength(h.summary) <= 65_536);
  assert.match(h.summary, /summarised/);
  assert.deepEqual(h.artifactRefs, ['diff:1', 'artifact:1']);
  assert.equal(kept.get('artifact:1'), long);
});

test('F-193-T03: recovery that blocks a piece also blocks the run, unless the plan allows partial results', () => {
  for (const allowPartial of [false, true]) {
    const db = new DatabaseSync(':memory:');
    db.exec(ORCHESTRATION_SCHEMA);
    const store = new OrchestrationStore(db);
    const run = store.createRun({
      sortieId: 's1',
      plan: { pieces: [piece('a'), piece('b')], ...(allowPartial ? { allowPartial } : {}) },
    });
    store.setRunStatus(run, 'running');
    store.move(run, 'a', 'queued');
    store.move(run, 'a', 'coding');
    store.mutationStarted(run, 'a');
    store.recover();
    assert.equal(store.run(run)!.status, allowPartial ? 'running' : 'blocked');
  }
});

test('F-193-T03: runs are read by sortie through an index', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const indexes = db.prepare("PRAGMA index_list('orchestration_runs')").all() as { name: string }[];
  assert.ok(indexes.some((i) => i.name === 'orchestration_runs_sortie'));
});

test('F-193-T03: an empty database made before the new stop reasons is upgraded; a current one is left alone', () => {
  const old = ORCHESTRATION_SCHEMA.replace(",'step_failed','step_timeout'", '');
  assert.notEqual(old, ORCHESTRATION_SCHEMA);
  const db = new DatabaseSync(':memory:');
  db.exec(old);
  upgradeOrchestrationSchema(db);
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] } });
  store.setRunStatus(run, 'running');
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  store.move(run, 'a', 'failed', { reason: 'step_failed' });
  assert.equal(store.run(run)!.chunks[0]!.reason, 'step_failed');
  const sql = () =>
    (db.prepare("SELECT sql FROM sqlite_master WHERE name='orchestration_chunks'").get() as { sql: string }).sql;
  const before = sql();
  upgradeOrchestrationSchema(db);
  assert.equal(sql(), before, 'a current schema is not touched');
});

test('F-193-T13: an attempt that timed out can no longer act on its piece, also once the piece runs again', async () => {
  const late: string[] = [];
  let attempts = 0;
  let resumed = () => {};
  const second = new Promise<void>((done) => (resumed = done));
  let finished = () => {};
  const lateDone = new Promise<void>((done) => (finished = done));
  const { db, store, runner, run } = setup(
    { pieces: [piece('a')] },
    async (turn) => {
      if (++attempts === 1) {
        await second; // ignores turn.signal
        for (const act of [
          () => turn.mutationStarted(),
          () => turn.notePartial('late'),
          () => turn.move('reviewing', { handoff: { ...coder, summary: 'late' } }),
        ])
          try {
            act();
            late.push('done');
          } catch (e) {
            late.push((e as Error).message);
          }
        finished();
        return;
      }
      resumed();
      await lateDone;
      const now = store.run(run)!.chunks[0]!;
      assert.deepEqual([now.status, now.mutationStartedAt], ['coding', null], 'the late attempt changed nothing');
      await approve(turn);
    },
    { timeout: 50 },
  );
  assert.equal(await runner.run(run), 'failed');
  // The owner's Resume (F-193-T06) puts the piece and its run back.
  db.exec(
    "UPDATE orchestration_chunks SET status='queued',reason=NULL; UPDATE orchestration_runs SET status='blocked'",
  );
  assert.equal(await runner.run(run), 'completed');
  assert.ok(late.length === 3 && late.every((m) => /timed out/.test(m)), late.join(' | '));
});
