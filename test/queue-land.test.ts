// B-441-T12: a queue held by its repository's open-PR limit starts one lander for the green, reviewed, non-draft PRs
// (never a second: the lock is checked) and names the failing ones in one message and one log line. Invented PRs.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { landGreenPrs, landGreenText, partitionPrs, type LandGreenResult } from '../src/queue-land.ts';
import { QueueStore } from '../src/queue-store.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps, type StartStepReply } from '../src/queue-supervisor.ts';

const sha = (n: number) => String(n).padStart(40, '0');
const pr = (
  number: number,
  extra: Record<string, unknown> = {},
  checks: Record<string, unknown>[] = [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
) => ({
  number,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: sha(number),
  baseRefName: 'main',
  headRefName: `branch-${number}`,
  reviewDecision: '',
  statusCheckRollup: checks,
  ...extra,
});

const LIST = [
  pr(1),
  pr(2, { reviewDecision: 'APPROVED' }),
  pr(3, { isDraft: true }),
  pr(4, {}, [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }]),
  pr(5, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
  pr(6, { reviewDecision: 'CHANGES_REQUESTED' }),
  pr(7, {}, [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }]),
];

describe('B-441-T12 which open PRs a lander takes', () => {
  it('green, reviewed, non-draft PRs land; failing, conflicting and sent-back ones are named; drafts and pending stay quiet', () => {
    const p = partitionPrs('alpha', LIST);
    assert.deepEqual(
      p.green.map((g) => [g.pr, g.head]),
      [
        [1, sha(1)],
        [2, sha(2)],
      ],
    );
    assert.deepEqual(
      p.failing.map((f) => f.pr),
      [4, 5, 6],
    );
    assert.match(p.failing[0]!.why, /check failed: test/);
    assert.match(p.failing[1]!.why, /conflicts/);
    assert.match(p.failing[2]!.why, /changes requested/);
  });

  it('one line names what started and what fails', () => {
    const r: LandGreenResult = { started: [1, 2], running: false, failing: partitionPrs('alpha', LIST).failing };
    const line = landGreenText(1, 'alpha', 12, 10, r);
    assert.ok(!line.includes('\n'));
    assert.match(
      line,
      /^Q-01 waits on alpha's 12 open PRs \(limit 10\): NERV started a lander for #1, #2 \(green, reviewed\)\./,
    );
    assert.match(
      line,
      /Failing: #4 \(check failed: test\), #5 \(conflicts with its base\), #6 \(changes requested\)\./,
    );
  });
});

describe('B-441-T12 the lander starts once', () => {
  const lander = () => {
    const rows: { repo: string; pr: number; state: string }[] = [];
    const requests: number[] = [];
    return {
      requests,
      rows,
      lander: {
        rows: () => rows,
        request: (t: { repo: string; pr: number; head: string }) => {
          requests.push(t.pr);
          rows.push({ repo: t.repo, pr: t.pr, state: 'waiting' });
          return rows.at(-1)!;
        },
      },
    };
  };

  it('requests the green PRs as one train; a second call while that lander holds the repository starts nothing', async () => {
    const l = lander();
    const first = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(first.started, [1, 2]);
    assert.equal(first.running, false);
    const second = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(second.started, []);
    assert.equal(second.running, true);
    assert.deepEqual(l.requests, [1, 2], 'no second lander, no second request');
  });

  it('another repository is not held by it', async () => {
    const l = lander();
    await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    const other = await landGreenPrs('beta', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(other.started, [1, 2]);
  });
});

const node = (id: string) =>
  ({
    id,
    repo: id.split(':')[0]!,
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;

describe('B-441-T12 the queue supervisor over the open-PR limit', () => {
  it('starts a lander once for its repository, says it in the inbox and the queue log, and names the failing PRs', async () => {
    const A1 = 'alpha:F-001-T01';
    const db = new DatabaseSync(':memory:');
    const queues = new QueueStore(db);
    const notes: string[] = [];
    const logs: string[] = [];
    const asked: string[] = [];
    const cards: { id: string; args: StartBatchCard }[] = [];
    let clock = new Date('2030-01-08T09:00:00.000Z');
    const deps: QueueSupervisorDeps = {
      db,
      settings: () => ({ queues: 1 }),
      nodes: async () => [node(A1)],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => 'gemma4:26b',
      language: () => 'en',
      note: () => undefined,
      approval: () => ({ decision: null, expires: new Date(clock.getTime() + 3_600_000).toISOString() }),
      act: async (action) => {
        cards.push({ id: 'ap-1', args: action.args as unknown as StartBatchCard });
        return { approvalId: 'ap-1', outcome: 'approval', reason: 'Blue.' };
      },
      startStep: async (): Promise<StartStepReply> => assert.fail('over the limit nothing starts'),
      openPrs: () => ({ open: 12 }),
      prLimit: 10,
      notify: (m) => notes.push(m),
      log: (line) => logs.push(line),
      landGreen: async (repo) => {
        asked.push(repo);
        return { started: [1, 2], running: false, failing: partitionPrs('alpha', LIST).failing };
      },
      now: () => clock,
    };
    const supervisor = new QueueSupervisor(deps);
    queues.freeze(1, [A1]);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0]!.args as unknown as Record<string, unknown>,
      'ap-1',
    );
    for (let i = 0; i < 3; i++) {
      await supervisor.tick();
      await new Promise((r) => setImmediate(r));
      clock = new Date(clock.getTime() + 60_000);
    }
    assert.deepEqual(asked, ['alpha'], 'asked once in the spell, not every minute');
    const said = notes.filter((n) => /open PRs/.test(n));
    assert.equal(said.length, 1);
    assert.match(said[0]!, /NERV started a lander for #1, #2/);
    assert.match(said[0]!, /Failing: #4 \(check failed: test\)/);
    assert.deepEqual(logs, said, 'one line in the queue log, the same words');
  });
});
