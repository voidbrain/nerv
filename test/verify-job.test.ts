// F-240-T05 (docs/decisions/verify-job.md): the verify job's body, and the join lander rows → supervisor → job.
// Invented data; no gh.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { readLandingRows } from '../src/landing-zone.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import type { StepEvidence } from '../src/queue-sweep.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { runVerify, type VerifyDeps, type VerifyOutcome } from '../src/verify-job.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';
const OTHER = 'beta:F-002-T01';

const green = (category = 'code', acceptance = ['It works.']): StepEvidence => ({
  task: { category, acceptance },
  pr: { state: 'MERGED', mergeCommit: 'abcdef0123456' },
  runs: [
    {
      databaseId: 5,
      workflowName: 'CI',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      event: 'push',
      headBranch: 'main',
    },
  ],
});

function deps(over: Partial<VerifyDeps> & { ev: Map<string, StepEvidence> }): VerifyDeps {
  return {
    today: '2030-01-08',
    evidence: async () => over.ev,
    flake: async () => null,
    wiring: async () => null,
    ...over,
  };
}

describe('F-240-T05 the verify job ends each step in one of three outcomes', () => {
  it('closes with evidence, hands a device check to the owner, keeps an unmerged PR open with a dated reason', async () => {
    const ev = new Map<string, StepEvidence>([
      [A, green()],
      [B, green('code', ['Works on the phone.'])],
      [C, { ...green(), pr: { state: 'OPEN', mergeCommit: null }, runs: null }],
    ]);
    const prs = new Map([
      [A, 7],
      [B, 8],
      [C, 9],
    ]);
    const out = await runVerify([A, B, C], prs, deps({ ev }));
    const by = new Map(out.map((o) => [o.step, o]));
    assert.equal(by.get(A)?.outcome, 'closed');
    assert.match(by.get(A)!.line, /^2030-01-08, closed with evidence: PR #7 merged/);
    assert.equal(by.get(B)?.outcome, 'owner');
    assert.match(by.get(B)!.instructions!, /alpha:F-001-T02 checked ok/);
    assert.equal(by.get(C)?.outcome, 'open');
    assert.match(by.get(C)!.line, /^2030-01-08, kept implemented: PR #9 is open/);
  });

  it('a flake or an unwired change keeps a green step open with the reason', async () => {
    const ev = new Map([[A, green()]]);
    const flaky = await runVerify([A], new Map([[A, 7]]), deps({ ev, flake: async () => 'a flake record is open' }));
    assert.equal(flaky[0]!.outcome, 'open');
    assert.match(flaky[0]!.line, /a flake record is open/);
    const unwired = await runVerify(
      [A],
      new Map([[A, 7]]),
      deps({ ev, wiring: async () => 'no caller outside tests' }),
    );
    assert.equal(unwired[0]!.outcome, 'open');
  });
});

describe('F-240-T05 a train just landed has CI on main still running', () => {
  const running = (): StepEvidence => {
    const e = green();
    const runs = e.runs as Exclude<StepEvidence['runs'], string | null>;
    return { ...e, runs: runs.map((r) => ({ ...r, status: 'in_progress', conclusion: null })) };
  };

  it('waits for the run and judges the step again, instead of keeping it for one look', async () => {
    let reads = 0;
    const waits: number[] = [];
    const out = await runVerify(
      [A],
      new Map([[A, 7]]),
      deps({
        ev: new Map(),
        evidence: async () => new Map([[A, ++reads < 3 ? running() : green()]]),
        wait: async (ms: number) => void waits.push(ms),
      }),
    );
    assert.equal(out[0]!.outcome, 'closed');
    assert.equal(reads, 3);
    assert.equal(waits.length, 2);
  });

  it('gives up after its attempts and keeps the step with the reason', async () => {
    let reads = 0;
    const out = await runVerify(
      [A],
      new Map([[A, 7]]),
      deps({
        ev: new Map(),
        evidence: async () => new Map([[A, (reads++, running())]]),
        wait: async () => {},
        ciAttempts: 3,
      }),
    );
    assert.equal(out[0]!.outcome, 'open');
    assert.match(out[0]!.line, /CI on main is still running/);
    assert.equal(reads, 4);
  });
});

interface Landing {
  id: number;
  repo: string;
  pr: number;
  state: string;
}

function world(opts: { fromNow: boolean; failStarts?: number }) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  const now = new Date('2030-01-08T10:00:00Z');
  const landings: Landing[] = [];
  const outcomes: VerifyOutcome[][] = [];
  let failStarts = opts.failStarts ?? 0;
  let unread = false;
  const ev = new Map<string, StepEvidence>([
    [A, green()],
    [B, green('code', ['Works on the phone.'])],
    [C, green()],
    [OTHER, green()],
  ]);
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [],
    repos: () => ['alpha', 'beta'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    landings: () => (unread ? null : landings),
    verifyFromNow: opts.fromNow,
    startVerify: async (job, prs) => {
      if (failStarts-- > 0) throw new Error('gh is down');
      outcomes.push(await runVerify(job.steps, prs, deps({ ev })));
    },
    now: () => now,
  } as ConstructorParameters<typeof QueueSupervisor>[0]);
  q.freeze(1, [A, B, C, OTHER], now);
  q.progress(1, A, { state: 'done', pr: 7 }, now);
  q.progress(1, B, { state: 'done', pr: 8 }, now);
  q.progress(1, C, { state: 'done', pr: 9 }, now);
  q.progress(1, OTHER, { state: 'done', pr: 7 }, now);
  return { supervisor, landings, outcomes, unread: (v: boolean) => (unread = v) };
}

/** One pass, and the job it started, which runs beside it. */
async function pass(w: ReturnType<typeof world>) {
  await w.supervisor.tick();
  await new Promise((r) => setImmediate(r));
}

describe('F-240-T05 across lander rows, supervisor and job', () => {
  it('one landed train leaves its steps closed or handed to the owner, and only its own repository', async () => {
    const w = world({ fromNow: false });
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'merged' }, { id: 2, repo: 'alpha', pr: 8, state: 'merged' });
    await pass(w);
    assert.equal(w.outcomes.length, 1);
    assert.deepEqual(
      w.outcomes[0]!.map((o) => [o.step, o.outcome]),
      [
        [A, 'closed'],
        [B, 'owner'],
      ],
      'beta:F-002-T01 shares PR number 7 but is another repository',
    );
  });

  it('the first pass after the wiring takes past merged rows as handled; later rows start a job', async () => {
    const w = world({ fromNow: true });
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'merged' }, { id: 2, repo: 'alpha', pr: 8, state: 'merged' });
    await pass(w);
    assert.equal(w.outcomes.length, 0, 'history starts no job');
    w.landings.push({ id: 3, repo: 'alpha', pr: 9, state: 'merged' });
    await pass(w);
    assert.deepEqual(
      w.outcomes.flat().map((o) => o.step),
      [C],
    );
    await pass(w);
    assert.equal(w.outcomes.length, 1, 'once');
  });

  it('a train still on its way at the first pass gets its job once it lands', async () => {
    const w = world({ fromNow: true });
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'running' });
    await pass(w);
    w.landings[0]!.state = 'merged';
    await pass(w);
    assert.deepEqual(
      w.outcomes.flat().map((o) => o.step),
      [A],
    );
  });

  it('rows that could not be read at the first pass are not taken for none: history still starts no job', async () => {
    const w = world({ fromNow: true });
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'merged' });
    w.unread(true);
    await pass(w);
    w.unread(false);
    await pass(w);
    await pass(w);
    assert.equal(w.outcomes.length, 0);
  });

  it('the lander’s table: none before it exists, unread when the database does not answer', () => {
    const db = new DatabaseSync(':memory:');
    assert.deepEqual(readLandingRows(db), []);
    assert.equal(readLandingRows(null), null);
    db.close();
    assert.equal(readLandingRows(db), null);
  });

  it('a job that failed to start is tried again on the next pass', async () => {
    const w = world({ fromNow: false, failStarts: 1 });
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'merged' });
    await pass(w);
    assert.equal(w.outcomes.length, 0);
    await pass(w);
    assert.equal(w.outcomes.length, 1);
    assert.equal(w.outcomes[0]![0]!.outcome, 'closed');
  });
});
