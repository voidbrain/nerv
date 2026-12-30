import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { waitingJobCards } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';

// B-516-T03: a job ended with its commit, and its Open PR card waits for the owner: GitHub knows nothing of it, and the
// step still reads open in the graph. Across the store that makes the card and the supervisor that starts steps.
const T = (n: number) => `alpha:F-001-T0${n}`;
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: id.slice(0, id.indexOf(':')),
    stepId: id.slice(id.indexOf(':') + 1),
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'ready',
    agentReady: true,
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
    prs: [],
    claim: null,
  }) as unknown as WorkGraphNode;

/** A later batch of `steps` while T01's job card waits; `card` decides or ends that card before a last pass. */
async function later(
  steps: string[],
  {
    language = 'en',
    folder = 'Alpha',
    pushing = false,
    taken,
  }: { language?: 'en' | 'it'; folder?: string; pushing?: boolean; taken?: QueueSupervisorDeps['taken'] } = {},
  card?: (store: Store, id: string) => void,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-waiting-card-'));
  const store = new Store(join(home, 'nerv.db'));
  try {
    const waiting = (await store.proposeCodingPr({
      jobId: 'f-001-t01-742ada24',
      args: {
        worktreePath: join(home, `${folder}.worktrees`, 'job-f-001-t01-742ada24'),
        branch: 'coding/f-001-t01-742ada24',
        baseBranch: 'main',
        title: 'F-001-T01: coding job f-001-t01-742ada24',
        diffSummary: '1 commit',
        head: 'a'.repeat(40),
      },
    } as Parameters<Store['proposeCodingPr']>[0]))!;
    if (pushing) {
      // The owner approved it and its push runs: the grant is used, and it has no result yet.
      const { grantId } = store.ledger.decide(waiting, 'approve', 'owner');
      store.ledger.authorize(grantId!, 'coding.push_pr', store.ledger.grantAction(grantId!)!.args);
    }
    const queues = new QueueStore(store.db);
    const cards: StartBatchCard[] = [];
    const started: string[] = [];
    const supervisor = new QueueSupervisor({
      db: store.db,
      ...(taken ? { taken } : {}),
      settings: () => ({ queues: 1 }),
      nodes: async () => steps.map(node),
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => language,
      note: () => undefined,
      approval: () => null,
      act: async (action) => {
        cards.push(action.args as unknown as StartBatchCard);
        return { approvalId: 'ap-1', outcome: 'approval', reason: 'Invented.' };
      },
      startStep: async (p) => {
        started.push(p.step);
        return { state: 'running', jobId: 'job-1' };
      },
    });
    queues.freeze(1, steps);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0] as unknown as Record<string, unknown>,
      'ap-1',
    );
    await supervisor.tick();
    const status = supervisor.status()[0]!;
    const before = { started: [...started], wait: status.wait ?? '', causes: status.causes, approval: status.approval };
    if (card) {
      card(store, waiting);
      await supervisor.tick();
    }
    return { ...before, waiting, after: started };
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe('B-516-T03 a job whose Open PR card waits holds its step for later batches', () => {
  it('B-436-T03: an approved card whose push still runs holds the step too, and says so', async () => {
    const en = await later(['alpha:F-001-T01'], { pushing: true });
    assert.deepEqual([en.started, en.causes, en.approval ?? null], [[], ['in-pr'], null]);
    assert.match(en.wait, /F-001-T01 .*f-001-t01-742ada24.*its approved PR is not open yet/);
    const it = await later(['alpha:F-001-T01'], { pushing: true, language: 'it' });
    assert.match(it.wait, /F-001-T01 .*la sua PR è approvata ma non ancora aperta/);
  });

  it('the step does not start, and the River names the waiting card (en, it)', async () => {
    const en = await later([T(1)]);
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /F-001-T01 .*f-001-t01-742ada24.*Open PR card/);
    assert.deepEqual(en.causes, ['card']);
    assert.equal(en.approval, en.waiting, 'the card it waits for is the one the owner decides');
    const it = await later([T(1)], { language: 'it' });
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /F-001-T01 .*f-001-t01-742ada24.*carta/);
  });

  it('the queue takes the next step of the batch', async () => {
    assert.deepEqual((await later([T(1), T(2)])).started, [T(2)]);
  });

  it('once the card is rejected or expires, the step can start again', async () => {
    const rejected = await later([T(1)], {}, (store, id) => store.decide(id, 'reject', 'owner'));
    assert.deepEqual([rejected.started, rejected.after], [[], [T(1)]]);
    const expired = await later([T(1)], {}, (store, id) =>
      store.db
        .prepare('UPDATE approvals SET expires = ? WHERE id = ?')
        .run(new Date(Date.now() - 1000).toISOString(), id),
    );
    assert.deepEqual([expired.started, expired.after], [[], [T(1)]]);
  });

  it('a job that ends while GitHub is asked about another step holds its own step by its new card', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-waiting-card-'));
    const store = new Store(join(home, 'nerv.db'));
    try {
      const steps = ['beta:F-009-T01', T(1)];
      const queues = new QueueStore(store.db);
      const cards: StartBatchCard[] = [];
      const started: string[] = [];
      let approved = false;
      store.db
        .prepare(
          "INSERT INTO eva_jobs(id, sortie_id, lock_key, hash, state, started) VALUES('coding-f-001-t01-742ada24', 's-1', 'coding:alpha', 'h', 'running', ?)",
        )
        .run(new Date().toISOString());
      const supervisor = new QueueSupervisor({
        db: store.db,
        settings: () => ({ queues: 1 }),
        nodes: async () => steps.map(node),
        repos: () => ['alpha', 'beta'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => 'en',
        note: () => undefined,
        approval: () => null,
        // The alpha job ends during this answer: its lock goes and its card appears, in one turn of the event loop.
        taken: async (repo) => {
          if (approved && repo === 'beta') {
            store.db.prepare("UPDATE eva_jobs SET state = 'completed'").run();
            store.proposeCodingPr({
              jobId: 'f-001-t01-742ada24',
              args: {
                worktreePath: join(home, 'Alpha.worktrees', 'job-f-001-t01-742ada24'),
                branch: 'coding/f-001-t01-742ada24',
                baseBranch: 'main',
                title: 'F-001-T01: coding job f-001-t01-742ada24',
                diffSummary: '1 commit',
                head: 'a'.repeat(40),
              },
            } as Parameters<Store['proposeCodingPr']>[0]);
          }
          return { prs: [{ repo: 'beta', ref: 'PR #9', text: 'F-009-T01: invented' }], claims: new Map() };
        },
        act: async (action) => {
          cards.push(action.args as unknown as StartBatchCard);
          return { approvalId: 'ap-1', outcome: 'approval', reason: 'Invented.' };
        },
        startStep: async (p) => {
          started.push(p.step);
          return { state: 'running', jobId: 'job-1' };
        },
      });
      queues.freeze(1, steps);
      await supervisor.tick();
      approveStartBatch(
        { grants: queues.grants, queues, count: 1 },
        cards[0] as unknown as Record<string, unknown>,
        'ap-1',
      );
      approved = true;
      await supervisor.tick();
      assert.deepEqual(started, []);
      const status = supervisor.status()[0]!;
      assert.match(status.wait ?? '', /F-009-T01.*PR #9.*F-001-T01 .*Open PR card/);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a job's folder names its repository with either separator, and any other folder names none", () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-waiting-card-'));
    const store = new Store(join(home, 'nerv.db'));
    try {
      const held = (worktreePath: string, n: number) => {
        const jobId = `f-00${n}-t01-742ada24`;
        store.proposeCodingPr({
          jobId,
          args: {
            worktreePath,
            branch: `coding/${jobId}`,
            baseBranch: 'main',
            title: 'Invented',
            diffSummary: '1 commit',
            head: 'a'.repeat(40),
          },
        } as Parameters<Store['proposeCodingPr']>[0]);
        return [...waitingJobCards(store.db, new Date()).keys()].filter((step) => step.includes(`F-00${n}`));
      };
      assert.deepEqual(held('/invented/Alpha.worktrees/job-1', 1), ['alpha:F-001-T01']);
      assert.deepEqual(held('C:\\invented\\Alpha.worktrees\\job-2', 2), ['alpha:F-002-T01']);
      assert.deepEqual(held('C:\\invented\\Alpha\\job-3', 3), []);
      assert.deepEqual(held('/invented/Alpha.worktrees/other', 4), []);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('B-516-T06: a step a cut file list leaves uncertain does not hide the card that waits for the owner', async () => {
    const cut = { repo: 'alpha', ref: 'PR #704', text: 'F-001: invented', readTo: 'docs/work/tasks/F-001-T015.json' };
    const r = await later([T(1), T(2)], { taken: async () => ({ prs: [cut], claims: new Map() }) });
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /F-001-T02 may already be in PR #704/);
    assert.match(r.wait, /F-001-T01 .*Open PR card/);
    assert.deepEqual([...r.causes].sort(), ['card', 'in-pr']);
    assert.equal(r.approval, r.waiting);
  });

  it("another repository's card for the same step ID holds nothing here", async () => {
    assert.deepEqual((await later([T(1)], { folder: 'beta' })).started, [T(1)]);
  });
});
