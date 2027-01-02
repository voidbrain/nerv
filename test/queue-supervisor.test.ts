// F-185-T04 (docs/design/F-185-T04.md, items 4 to 9): the QueueSupervisor proposes one start card per queue per
// batch, starts the steps of an approved batch one at a time through the nervous RPC, drains a queue above the count
// and says why a queue waits. Fake clock, fake approvals, fake step starts on a real queue store. Invented steps.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { EvaJobs } from '../src/eva-jobs.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { runnersWithRoom } from '../src/queue-health.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { agentAlive } from '../src/agent-process.ts';
import { approveStartBatch, QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import type { JobEnd, JobEndCause } from '../src/queue-grants.ts';
import { RpcFault } from '../src/rpc.ts';
import { QueueStore, VERIFY_BRIEF } from '../src/queue-store.ts';
import {
  OUTSIDE_AGENT_TIMEOUT_MS,
  QueueSupervisor,
  type QueueSupervisorDeps,
  type StartStepReply,
} from '../src/queue-supervisor.ts';
import type { AllowanceSnapshot } from '../src/usage-allowance.ts';

const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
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
    ...extra,
  }) as unknown as WorkGraphNode;

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';
const A3 = 'alpha:F-001-T03';
const B1 = 'beta:F-002-T01';
const B2 = 'beta:F-002-T02';

interface Card {
  id: string;
  request: string;
  args: StartBatchCard;
}

function harness(
  options: {
    queues?: number | undefined;
    nodes?: WorkGraphNode[];
    repos?: string[];
    runs?: QueueRun[];
    language?: 'en' | 'it';
    note?: (ref: string) => string | undefined;
    allowances?: AllowanceSnapshot[];
    /** F-221-T02: false when no local model is set (default: one is). */
    local?: boolean;
    /** B-441-T11: the PR numbers opened from each branch (absent: none). */
    branchPrs?: Record<string, number[]>;
    /** B-441-T17: the first this many branchPrs calls reject, as a gh outage does. */
    branchPrsFailures?: number;
  } = {},
) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  const settings: { queues?: number; runs?: QueueRun[] } = {
    ...('queues' in options ? (options.queues === undefined ? {} : { queues: options.queues }) : { queues: 2 }),
    ...(options.runs ? { runs: options.runs } : {}),
  };
  let clock = new Date('2030-01-08T09:00:00.000Z');
  const cards: Card[] = [];
  const decisions = new Map<string, { decision: string | null; expires: string }>();
  const fakes = {
    act: async (action: { request: string; tool: string; args: Record<string, unknown> }) => {
      assert.equal(action.tool, 'queue.start_batch');
      const id = `ap-${cards.length + 1}`;
      cards.push({ id, request: action.request, args: action.args as unknown as StartBatchCard });
      decisions.set(id, { decision: null, expires: new Date(clock.getTime() + 3_600_000).toISOString() });
      return { approvalId: id, outcome: 'approval', reason: 'Pattern Blue always needs the owner.' };
    },
  };
  const starts: { queue: number; batch: number; step: string; approval: string; retry?: boolean }[] = [];
  const notes: string[] = [];
  const stops: number[] = [];
  let startFails: string | null = null;
  const nodes = options.nodes ?? [node(A1), node(A2), node(B1), node(B2)];
  const deps: QueueSupervisorDeps = {
    db,
    settings: () => settings,
    nodes: async () => nodes,
    repos: () => options.repos ?? ['alpha', 'beta'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => (options.local === false ? undefined : 'gemma4:26b'),
    language: () => options.language ?? 'en',
    note: options.note ?? (() => undefined),
    approval: (id) => decisions.get(id) ?? null,
    act: (action) => fakes.act(action),
    startStep: async (p): Promise<StartStepReply> => {
      starts.push(p);
      const grant = queues.grants.get(p.queue, p.batch)!;
      const card = cards.find((c) => c.id === p.approval)!.args;
      const entry = card.steps.find((s) => s.step === p.step)!;
      const jobId = `job-${starts.length}`;
      const claim = queues.grants.claimJob({ ...p, runner: entry.runner, model: entry.model, round: grant.round });
      // As queue.startStep does: a start that throws leaves a failed row with the reason.
      if (startFails) {
        queues.grants.endJob(claim, 'failed', startFails);
        return { state: 'failed', reason: startFails };
      }
      queues.grants.setJobId(claim, jobId);
      return { state: 'running', jobId };
    },
    // F-164-T93: as queue.stopJob does: the running job is marked stopped (its end comes later, cancelled).
    stopJob: async (queue) => {
      stops.push(queue);
      const running = queues.grants.running(queue);
      if (running) queues.grants.markStopped(running.jobId, clock);
      return running ? { jobId: running.jobId } : null;
    },
    cancelCard: async (id) => void decisions.set(id, { ...decisions.get(id)!, decision: 'reject' }),
    notify: (message) => notes.push(message),
    timeZone: () => 'UTC',
    ...(options.allowances ? { allowances: () => options.allowances! } : {}),
    branchPrs: async (_repo, branch) => {
      if (options.branchPrsFailures) {
        options.branchPrsFailures -= 1;
        throw new Error('gh is offline');
      }
      return options.branchPrs?.[branch] ?? [];
    },
    now: () => clock,
  };
  const supervisor = new QueueSupervisor(deps);
  const approve = (i: number) =>
    approveStartBatch(
      { grants: queues.grants, queues, count: settings.queues ?? 0 },
      cards[i]!.args as unknown as Record<string, unknown>,
      cards[i]!.id,
    );
  const endJob = (
    jobId: string,
    state: 'ended' | 'failed' = 'ended',
    reason = 'invented outcome',
    end: { cause?: JobEndCause; resetAt?: string } = {},
  ) => queues.grants.endJob(jobId, state, reason, clock, end);
  return {
    db,
    queues,
    settings,
    cards,
    decisions,
    fakes,
    starts,
    notes,
    stops,
    deps,
    supervisor,
    approve,
    endJob,
    failStarts: (why: string | null) => (startFails = why),
    advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
    status: (q: number) => supervisor.status().find((s) => s.queue === q)!,
  };
}

describe('F-185-T04 QueueSupervisor: cards', () => {
  it('count 2 with two ready batches gives two cards, one per queue, each listing its steps, runner and prompt', async () => {
    const h = harness();
    h.queues.freeze(1, [A1, A2]);
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 2);
    const [one, two] = h.cards;
    assert.equal(one!.args.queue, 1);
    assert.equal(two!.args.queue, 2);
    assert.equal(one!.args.template, QUEUE_PROMPT);
    assert.deepEqual(
      one!.args.steps.map((s) => [s.step, s.repo, s.runner, s.model]),
      [
        [A1, 'alpha', 'claude', 'default'],
        [A2, 'alpha', 'claude', 'default'],
      ],
    );
    assert.match(one!.request, /^Q-01, batch 1: 2 steps — alpha:F-001-T01 claude, alpha:F-001-T02 claude\./);
    assert.match(one!.request, /30 min, \$2 limit; every push is your Orange card/);
    assert.equal(h.queues.grants.get(1, 1)!.state, 'proposed');
    assert.equal(h.queues.grants.get(1, 1)!.approval, 'ap-1');
  });

  it('the card speaks Italian when NERV does', async () => {
    const h = harness({ language: 'it' });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.match(h.cards[0]!.request, /^Q-01, lotto 1: 1 passo — alpha:F-001-T01 claude\./);
    assert.match(h.cards[0]!.request, /ogni push è la tua carta arancione/);
  });

  it('five ticks with a pending card give one card', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    for (let i = 0; i < 5; i++) await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
  });

  it('two overlapping ticks give one card', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    const act = h.fakes.act;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    h.fakes.act = async (a) => {
      await gate;
      return act(a);
    };
    const first = h.supervisor.tick();
    const second = h.supervisor.tick();
    release();
    await Promise.all([first, second]);
    assert.equal(h.cards.length, 1);
  });

  it('an act() that throws leaves the grant refused, not proposed', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.fakes.act = async () => {
      throw new Error('invented gate failure');
    };
    await h.supervisor.tick();
    const g = h.queues.grants.get(1, 1)!;
    assert.equal(g.state, 'refused');
    assert.match(String(g.reason), /invented gate failure/);
  });

  it('a denied or expired card becomes refused, and is proposed again only after a settings save', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    h.decisions.set('ap-1', { ...h.decisions.get('ap-1')!, decision: 'reject' });
    h.advance(2 * 3_600_000); // card 2 expires undecided
    await h.supervisor.tick();
    assert.equal(h.queues.grants.get(1, 1)!.state, 'refused');
    assert.equal(h.queues.grants.get(2, 1)!.state, 'refused');
    assert.match(h.status(1).wait!, /declined: to ask again, press Pause, then Resume/);
    assert.match(h.status(2).wait!, /expired: to ask again, press Pause, then Resume/);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 2);
    await h.supervisor.saved();
    assert.equal(h.cards.length, 4);
    assert.equal(h.queues.grants.get(1, 1)!.round, 2);
    assert.equal(h.queues.grants.get(1, 1)!.approval, 'ap-3');
  });

  it('a queue run by an agent outside NERV gets no card', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.queues.start(1, A1, 'codex');
    await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
    assert.match(h.status(1).wait!, /run by codex outside NERV/);
  });

  // B-449-T03: an outside-agent claim with no live process once kept the queue skipping its pass until `queue 1 end`.
  it('an outside claim with no live process, older than the timeout, ends and the queue runs again; a live one stays', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.queues.start(1, A1, 'codex', new Date('2030-01-08T09:00:00.000Z'));
    const alive: string[] = [];
    h.deps.agentAlive = (runner) => alive.includes(runner);
    alive.push('codex');
    h.advance(OUTSIDE_AGENT_TIMEOUT_MS + 60_000);
    await h.supervisor.tick();
    assert.equal(h.queues.agent(1, 1)!.ended, null, 'a live process keeps the claim');
    assert.equal(h.cards.length, 0);
    alive.length = 0;
    h.advance(-OUTSIDE_AGENT_TIMEOUT_MS + 120_000);
    await h.supervisor.tick();
    assert.equal(h.queues.agent(1, 1)!.ended, null, 'a claim younger than the timeout stays');
    h.advance(OUTSIDE_AGENT_TIMEOUT_MS);
    await h.supervisor.tick();
    assert.notEqual(h.queues.agent(1, 1)!.ended, null, 'a dead, old claim ends');
    assert.equal(h.cards.length, 1, 'queuePass runs again and proposes the batch');
  });

  it('an outside claim by a runner whose process name is not known never ends, however old', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.queues.start(1, A1, 'antigravity', new Date('2030-01-08T09:00:00.000Z'));
    h.deps.agentAlive = (runner) => agentAlive(runner, () => '\n');
    h.advance(10 * OUTSIDE_AGENT_TIMEOUT_MS);
    await h.supervisor.tick();
    assert.equal(h.queues.agent(1, 1)!.ended, null, 'an unknown runner is never taken for dead');
    assert.equal(h.cards.length, 0);
  });

  // F-185-T48 (changed on purpose): four long notes stood the whole batch still, with no card at all.
  it('notes over the 8 KB argument cap together go on two cards, one after the other', async () => {
    const h = harness({ queues: 1, note: (ref) => `Note ${ref} ${'x'.repeat(1990)}` });
    h.queues.freeze(1, [A1, A2, B1, B2]);
    await h.supervisor.tick();
    h.approve(0);
    for (const step of [A1, A2]) h.queues.progress(1, step, { state: 'done', pr: 9 });
    await h.supervisor.tick();
    assert.equal(h.cards.map((c) => c.args.steps.map((s) => s.step)).join(' '), `${A1},${A2} ${B1},${B2}`);
    assert.match(h.cards[1]!.request, /did not fit on the last card/);
  });

  it('with no saved queue count no queue runs', async () => {
    const h = harness({ queues: undefined });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
  });
});

describe('F-185-T04 QueueSupervisor: starting steps', () => {
  it('never starts a step without an approved grant, and never builds its own CodingJobs', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    const source = readFileSync(new URL('../src/queue-supervisor.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /coding-job-runner|new CodingJobs/);
  });

  it('approval starts the first step with the card’s runner; its end starts the next without a new card', async () => {
    const h = harness({ runs: [{ runner: 'codex', model: 'gpt-6-luna', start: 'now' }], queues: 1 });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    assert.equal(h.cards[0]!.args.steps[0]!.runner, 'codex');
    assert.equal(h.cards[0]!.args.steps[0]!.model, 'gpt-6-luna');
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(h.starts, [{ queue: 1, batch: 1, step: A1, approval: 'ap-1' }]);
    assert.match(h.status(1).wait ?? '', /^$/);
    assert.deepEqual(h.status(1).job, { step: A1, jobId: 'job-1', runner: 'codex' });
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'one job per queue');
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A1, A2],
    );
    assert.equal(h.cards.length, 1);
  });

  it('a job that ends with its step open is not started again in this batch', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    // F-221-T01 changed this deliberately: a failed job is retried once (below); a job that ended is not.
    h.endJob('job-1');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.match(h.status(1).wait!, /job ended, step still open: NERV waits 10 minutes for its pull request/);
  });

  it('B-437-T01: a job that ended without reporting its step is flagged to the owner once, across ticks and a restart', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1');
    await h.supervisor.tick();
    await h.supervisor.tick();
    const flagged = () => h.notes.filter((n) => n.includes(A1) && /ended without reporting/.test(n));
    assert.equal(flagged().length, 1);
    await new QueueSupervisor(h.deps).tick();
    assert.equal(flagged().length, 1, 'the mark is on the job row: a restart does not say it again');
  });

  it('B-441-T11: a job that ended without progress, its step having an open or merged PR, marks the step done from it', async () => {
    // B-516-T01: the PRs appear after the job ran (a step with an open PR before its first job never starts now).
    const a1 = node(A1);
    const h = harness({ queues: 1, nodes: [a1, node(A2)], branchPrs: { 'coding/job-1': [12, 13] } });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    a1.prs = [
      { number: 11, state: 'closed', ci: null },
      { number: 12, state: 'open', ci: null },
      { number: 13, state: 'merged', ci: null },
    ];
    h.endJob('job-1');
    await h.supervisor.tick();
    await h.supervisor.tick();
    const step = h.queues.current(1)!.steps.find((s) => s.step === A1)!;
    assert.equal(step.state, 'done');
    assert.equal(step.pr, 13, 'the merged PR wins over the open one');
    assert.match(step.note ?? '', /marked done from its PR #13/);
    const said = h.notes.filter((n) => n.includes(A1));
    assert.equal(said.length, 1);
    assert.match(said[0]!, /marked done from its PR #13/);
  });

  it("B-441-T11: a reopened step's older merged PR is not the ended job's: the step stays open and is said", async () => {
    // The B-437 false-done: PR #9 merged before the step was reopened; the re-run job's own branch opened none.
    const prs = [{ number: 9, state: 'merged', ci: null }];
    const h = harness({ queues: 1, nodes: [node(A1, { prs }), node(A2)], branchPrs: { 'coding/job-0': [9] } });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1');
    await h.supervisor.tick();
    await h.supervisor.tick();
    const step = h.queues.current(1)!.steps.find((s) => s.step === A1)!;
    assert.notEqual(step.state, 'done');
    assert.equal(step.pr ?? null, null);
    const said = h.notes.filter((n) => n.includes(A1));
    assert.equal(said.length, 1);
    assert.match(said[0]!, /ended without reporting its step: it is still open/);
  });

  it("B-441-T17: a gh outage on the ended job's PR check does not mark the job: the next pass checks again", async () => {
    // B-516-T01: the open PR appears after the job ran (a step with an open PR before its first job never starts now).
    const a1 = node(A1);
    const h = harness({
      queues: 1,
      nodes: [a1, node(A2)],
      branchPrs: { 'coding/job-1': [12] },
      branchPrsFailures: 1,
    });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    a1.prs = [{ number: 12, state: 'open', ci: null }];
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.equal(h.notes.filter((n) => n.includes(A1)).length, 0, 'gh did not answer: nothing is said or marked');
    await h.supervisor.tick();
    const step = h.queues.current(1)!.steps.find((s) => s.step === A1)!;
    assert.equal(step.state, 'done');
    assert.equal(step.pr, 12);
  });

  it('a failed start is not retried and is said', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    h.failStarts('invented: agent missing');
    await h.supervisor.tick();
    assert.match(h.status(1).wait!, /invented: agent missing/);
  });

  it('a lower count drains: the running job is not stopped and no next step starts; a higher count resumes it', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [B1, B2]);
    await h.supervisor.tick();
    h.approve(1);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [B1],
    );
    h.settings.queues = 1;
    await h.supervisor.saved();
    assert.equal(h.queues.grants.running(2)?.state, 'running', 'the running job is left alone');
    assert.match(h.status(2).wait!, /drains after this step/);
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'nothing new starts above the count');
    assert.equal(h.queues.grants.get(2, 1)!.state, 'approved', 'its grant stays');
    h.settings.queues = 2;
    await h.supervisor.saved();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [B1, B2],
    );
  });

  // B-441-T15: a queue above the count that never had an approved grant said nothing: its health read a bare 'waiting'.
  it('a queue above the count without a grant names why it starts nothing', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    assert.match(h.status(2).wait!, /above the queue count/);
  });

  it('a busy repository takes the next free step', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1, B1]);
    new EvaJobs(h.db).begin({ id: 'coding-owner-job', sortieId: 's-1', key: 'coding:alpha', hash: 'claude:' });
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [B1],
    );
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.match(h.status(1).wait!, /repository alpha busy/);
  });

  it('a step not in codingRepos waits with its reason', async () => {
    const h = harness({ queues: 1, repos: ['alpha'], nodes: [node(B1)] });
    h.queues.freeze(1, [B1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.match(h.status(1).wait!, /beta:F-002-T01: beta is not in codingRepos/);
  });

  // F-268-T04: the queue's runner is the owner's; a step's own names none any more.
  it('an antigravity queue waits with its reason', async () => {
    const h = harness({
      queues: 1,
      nodes: [node(A1)],
      runs: [{ runner: 'antigravity', model: 'default', start: 'now' }],
    });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.cards[0]!.args.steps[0]!.runner, 'antigravity');
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.match(h.status(1).wait!, /alpha:F-001-T01: antigravity has no headless job adapter/);
  });

  it('a step waiting on another queue’s step is listed with that queue', async () => {
    const h = harness({ nodes: [node(A1, { dependsOn: [B1] }), node(B1)] });
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.deepEqual(h.status(1).waiting, [{ step: A1, on: B1, queue: 2 }]);
    assert.match(h.status(1).wait!, /alpha:F-001-T01 waits on beta:F-002-T01 \(Q-02\)/);
  });

  it('the batch ends when no open step is left: its grant ends', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.equal(h.queues.grants.get(1, 1)!.state, 'ended');
    assert.match(h.status(1).wait!, /batch 1 done/);
    assert.equal(h.cards.length, 1);
  });

  it('a step closed after approval is not started on the old card', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    h.queues.progress(1, A1, { state: 'skipped', note: 'invented: done by hand' });
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A2],
    );
  });

  it('opencode-local takes the owner’s local model on the card', async () => {
    const h = harness({
      queues: 1,
      nodes: [node(A3)],
      runs: [{ runner: 'opencode-local', model: 'default', start: 'now' }],
    });
    h.queues.freeze(1, [A3]);
    await h.supervisor.tick();
    assert.deepEqual(h.cards[0]!.args.steps[0], {
      step: A3,
      repo: 'alpha',
      runner: 'opencode-local',
      model: 'gemma4:26b',
    });
  });
});

describe('F-221-T01 QueueSupervisor: run failures (F-164-T92)', () => {
  const approved = async (h: ReturnType<typeof harness>, steps = [A1, A2]) => {
    h.queues.freeze(1, steps);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
  };

  it('a runner that cannot start makes the queue Stuck, keeps its step open and tells the inbox once', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)');
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'a Stuck queue starts nothing, not even its next step');
    assert.equal(h.status(1).state, 'stuck');
    assert.match(h.status(1).wait!, /claude is not installed/);
    assert.equal(h.queues.current(1)!.steps.find((s) => s.step === A1)!.state, 'open');
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /^Q-01 is stuck on alpha:F-001-T01: claude is not installed/);
    assert.match(h.notes[0]!, /claude --version/);
  });

  it('a start that fails is a run failure too: from the runner error to Stuck and one message, in Italian', async () => {
    const h = harness({ queues: 1, language: 'it' });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    h.failStarts('claude exit 1: Invalid API key · Please run /login');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'stuck');
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /^Q-01 è bloccata su alpha:F-001-T01: claude non ha un accesso attivo/);
    assert.match(h.notes[0]!, /claude \/login/);
  });

  it('a crash is retried once in a fresh session, then the queue is Stuck with the log’s last lines', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'claude exit 1: invented first crash');
    await h.supervisor.tick();
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
    assert.equal(h.notes.length, 0);
    h.endJob('job-2', 'failed', 'invented line 1\nclaude exit 1: invented second crash');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'nothing retries in a loop');
    assert.equal(h.status(1).state, 'stuck');
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /invented second crash/);
  });

  it('a usage limit waits for the provider’s reset with no message, then resumes the step on its own', async () => {
    const reset = '2030-01-08T12:00:00.000Z';
    const h = harness({
      queues: 1,
      local: false,
      allowances: [
        {
          provider: 'claude',
          observedAt: '2030-01-08T09:00:00.000Z',
          buckets: [{ bucket: 'five_hour', usedPercent: 100, windowMinutes: 300, resetsAt: reset }],
        },
      ],
    });
    // F-268-T07: past 90% the first job starts on the owner's Go on anyway.
    h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    await approved(h);
    h.endJob('job-1', 'failed', 'claude exit 1: Claude AI usage limit reached');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /reset at 12:00$/);
    assert.equal(h.notes.length, 0);
    h.advance(3 * 3_600_000);
    await h.supervisor.tick();
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
    assert.equal(h.status(1).state, 'running');
  });
});

describe('F-221-T01 review: what the job’s own end says comes first', () => {
  const approved = async (h: ReturnType<typeof harness>) => {
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
  };
  const reset = '2030-01-08T12:00:00.000Z';

  // B-614 changed the requirement: after the reset the queue itself starts the step again, and the nervous process goes
  // on in the limited session. Before, the queue left the step to a resume that never worked.
  it('a limited session is waited for until its reset, then its step starts again, and nobody is asked to act', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'Coding job job-1 stopped at its usage limit; session sess-1 resumes once', {
      cause: 'session-resume',
      resetAt: reset,
    });
    await h.supervisor.tick();
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /resumes on its own/);
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'once');
    assert.equal(h.notes.length, 0);
  });

  it('B-614: after a restart of NERV a limited session is waited for too, then starts under the next card', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'invented limit', { cause: 'session-resume', resetAt: reset });
    h.queues.grants.recover();
    await h.supervisor.tick();
    h.approve(1);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'no new session on a used-up limit');
    assert.match(h.status(1).wait!, /resumes on its own/);
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-2', retry: true });
  });

  it('a job the owner stopped is never retried and sends no message', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'cancelled: Cancelled before completion', { cause: 'cancelled' });
    await h.supervisor.tick();
    await h.supervisor.tick();
    // Stopping one job is not stopping the queue (that is F-164-T93): the next step may start, the stopped one never.
    assert.equal(h.starts.filter((x) => x.step === A1).length, 1);
    assert.equal(h.notes.length, 0);
    assert.notEqual(h.status(1).state, 'stuck');
  });

  it('the cause on the job row wins over words in the reason (an agent summary saying ENOENT is a crash)', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'failed: tests fail ENOENT fixture', { cause: 'crash' });
    await h.supervisor.tick();
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
    assert.equal(h.notes.length, 0);
  });

  it('a Stuck queue’s message is sent once, also across a restart of the supervisor', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)', { cause: 'runner-missing' });
    await h.supervisor.tick();
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /press Pause, then Resume, on the queue in the River/, 'what the owner does today');
    const notes: string[] = [];
    const again = new QueueSupervisor({ ...h.deps, notify: (m) => notes.push(m) });
    await again.tick();
    await again.tick();
    assert.equal(notes.length, 0);
    assert.equal(again.status().find((s) => s.queue === 1)!.state, 'stuck');
  });

  it('B-544-T01: a Stuck queue’s message the inbox could not take is sent once at the next pass, and it stays Stuck', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)', { cause: 'runner-missing' });
    let failing = true;
    const notes: string[] = [];
    const supervisor = new QueueSupervisor({
      ...h.deps,
      notify: async (m) => {
        if (failing) throw new Error('inbox is down');
        notes.push(m);
      },
    });
    const pass = async () => {
      await supervisor.tick();
      await new Promise((done) => setImmediate(done));
      assert.equal(supervisor.status().find((s) => s.queue === 1)!.state, 'stuck');
    };
    await pass();
    await pass();
    assert.equal(notes.length, 0);
    failing = false;
    for (let i = 0; i < 3; i++) await pass();
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /^Q-01 is stuck on alpha:F-001-T01: claude is not installed/);
    await supervisor.control(1, 'resume');
    assert.equal(h.cards.length, 2, 'Resume asks for a new start card');
  });

  it('B-544-T01: a job that ended without a report is flagged at the next pass when the inbox could not take it', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1');
    let failing = true;
    const notes: string[] = [];
    const supervisor = new QueueSupervisor({
      ...h.deps,
      notify: async (m) => {
        if (failing) throw new Error('inbox is down');
        notes.push(m);
      },
    });
    const pass = async () => {
      await supervisor.tick();
      await new Promise((done) => setImmediate(done));
    };
    await pass();
    failing = false;
    for (let i = 0; i < 3; i++) await pass();
    assert.equal(notes.filter((n) => n.includes(A1) && /ended without reporting/.test(n)).length, 1);
  });

  it('a limit’s reset kept on the job row holds across a restart and after the snapshot no longer shows it', async () => {
    const h = harness({ queues: 1, local: false });
    await approved(h);
    h.endJob('job-1', 'failed', 'claude exit 1: Claude AI usage limit reached', { cause: 'quota', resetAt: reset });
    const again = new QueueSupervisor({ ...h.deps, allowances: () => [] });
    await again.tick();
    assert.equal(again.status().find((s) => s.queue === 1)!.state, 'waiting');
    assert.equal(h.starts.length, 1);
    h.advance(3 * 3_600_000);
    await again.tick();
    assert.equal(h.starts.length, 2);
  });

  it('saving the queue count after Stuck asks for a new start card', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)', { cause: 'runner-missing' });
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
    await h.supervisor.saved();
    assert.equal(h.cards.length, 2);
  });

  it('a settings save with the same queue count asks again while a queue is Stuck, and only then', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(2, [B1]);
    h.settings.queues = 2;
    await approved(h);
    const before = h.cards.length;
    // Runtime.queuesSaved(false): the page saved the same count.
    await h.supervisor.settingsSaved(false);
    assert.equal(h.cards.length, before, 'nothing Stuck: an unchanged count is no queue-count save');
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)', { cause: 'runner-missing' });
    await h.supervisor.tick();
    assert.equal(h.status(1).state, 'stuck');
    await h.supervisor.settingsSaved(false);
    assert.equal(h.cards.length, before + 1);
    assert.equal(h.cards.at(-1)!.args.queue, 1);
  });
});

describe('F-221-T02: a queue held by a limit offers another runner, never switching on its own', () => {
  const reset = '2030-01-08T12:00:00.000Z';
  const snap = (provider: string, usedPercent: number): AllowanceSnapshot => ({
    provider,
    observedAt: '2030-01-08T09:00:00.000Z',
    buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: reset }],
  });
  const limited = async (h: ReturnType<typeof harness>) => {
    // F-268-T07: past 90% the first job starts on the owner's Go on anyway.
    h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1', 'failed', 'claude exit 1: Claude AI usage limit reached', { cause: 'quota', resetAt: reset });
    await h.supervisor.tick();
  };

  it('offers a card with the other runner for the held steps; nothing starts until the owner approves it', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    assert.equal(h.cards.length, 2);
    assert.deepEqual(
      h.cards[1]!.args.steps.map((s) => [s.step, s.runner]),
      [
        [A1, 'codex'],
        [A2, 'codex'],
      ],
    );
    assert.match(h.cards[1]!.request, /held by claude's limit/);
    assert.match(h.cards[1]!.request, /codex is signed in and has room/);
    assert.equal(h.queues.grants.get(1, 1)!.state, 'proposed');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 2, 'one offer, not one per tick');
    assert.equal(h.starts.length, 1, 'no silent switch');
  });

  it('the offer is in Italian when NERV speaks it', async () => {
    const h = harness({
      queues: 1,
      local: false,
      language: 'it',
      allowances: [snap('claude', 100), snap('codex', 20)],
    });
    await limited(h);
    assert.match(h.cards[1]!.request, /ha l'accesso e ha margine/);
  });

  it('once the owner approves, the step starts on the other runner', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    h.approve(1);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
    assert.equal(h.queues.grants.jobs(1, 1).at(-1)!.runner, 'codex');
  });

  it('a local model counts as a runner with room', async () => {
    const h = harness({ queues: 1, allowances: [snap('claude', 100)] });
    await limited(h);
    assert.equal(h.cards.at(-1)!.args.steps[0]!.runner, 'opencode-local');
    assert.equal(h.cards.at(-1)!.args.steps[0]!.model, 'gemma4:26b');
  });

  it('with no other runner that has room, the queue only waits for the reset', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 100)] });
    await limited(h);
    assert.equal(h.cards.length, 1);
    assert.match(h.status(1).wait!, /reset at 12:00$/);
  });

  it('a declined offer goes back to waiting; after the reset the queue asks again for its own runner', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    h.decisions.set('ap-2', { decision: 'reject', expires: '2030-01-08T10:00:00.000Z' });
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 2, 'no second offer for the same limit');
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /reset at 12:00$/);
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 3);
    assert.equal(h.cards[2]!.args.steps[0]!.runner, 'claude');
  });

  // F-268: an offer nobody answered kept the queue still after the limit had reset, until the card expired: all night.
  it('an unanswered offer does not hold the queue past the reset: it is declined and the queue goes on', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    h.decisions.set('ap-2', { decision: null, expires: '2030-01-09T09:00:00.000Z' });
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.decisions.get('ap-2')!.decision, 'reject');
    assert.equal(h.cards.length, 3);
    assert.equal(h.cards[2]!.args.steps[0]!.runner, 'claude');
  });

  // Review of #2511: a busy NERV let the offer go as if it were the queue's own card, so the next round asked for the
  // limited runner again before its reset.
  it('an offer that meets a busy NERV asks nothing for the limited runner before the reset', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    const act = h.fakes.act;
    h.fakes.act = async (action) => {
      if (h.cards.length) throw new RpcFault(-32004, 'Process queue is full.');
      return act(action);
    };
    await limited(h);
    h.fakes.act = act;
    for (let i = 0; i < 4; i++) await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.cards.length, 1, 'no card for the limited runner');
    assert.match(h.status(1).wait!, /reset at 12:00$/);
  });

  // F-221-T06: the switch card left unanswered until it expires switches nothing and the queue says it is held.
  it('a switch card that expires unanswered leaves the queue held, switches nothing and says so', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    assert.equal(h.cards.length, 2);
    h.advance(2 * 3_600_000); // the offer's hour passes, still before the reset
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'nothing started on the other runner');
    assert.equal(h.cards.length, 2, 'no second offer for the same limit');
    assert.equal(
      h.queues.grants.jobs(1, 1).some((j) => j.runner === 'codex'),
      false,
    );
    assert.notEqual(h.queues.grants.get(1, 1)!.state, 'approved');
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /reset at 12:00$/, 'it says it waits for the provider’s reset');
  });

  // Review of #1993: past the reset, a declined or expired card for the queue's own runner is asked again only by a save.
  it('declining or letting expire the own-runner card after the reset makes no new card; a save asks again', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    h.decisions.set('ap-2', { decision: 'reject', expires: '2030-01-08T10:00:00.000Z' });
    await h.supervisor.tick();
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 3);
    h.decisions.set('ap-3', { decision: 'reject', expires: '2030-01-08T14:00:00.000Z' });
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 3, 'a declined own-runner card is not asked again at once');
    h.advance(3_600_000);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 3);
    await h.supervisor.saved();
    assert.equal(h.cards.length, 4, 'a save asks again');
    h.advance(2 * 3_600_000);
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 4, 'an expired own-runner card is not asked again either');
  });

  // Review of #1993 (second): the switch offer is marked on its round, never read from a runner that differs from the
  // held job's: the queue's own runner, changed to codex and saved, is no switch offer when declined.
  it('a declined own-runner card on a runner changed by a save is asked again only by a save', async () => {
    const h = harness({ queues: 1, local: false, allowances: [snap('claude', 100), snap('codex', 20)] });
    await limited(h);
    h.decisions.set('ap-2', { decision: 'reject', expires: '2030-01-08T10:00:00.000Z' });
    await h.supervisor.tick();
    h.advance(4 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 3);
    h.decisions.set('ap-3', { decision: 'reject', expires: '2030-01-08T14:00:00.000Z' });
    await h.supervisor.tick();
    h.settings.runs = [{ runner: 'codex', model: 'default', start: 'now' }];
    await h.supervisor.saved();
    assert.equal(h.cards.length, 4);
    assert.equal(h.cards[3]!.args.steps[0]!.runner, 'codex');
    h.decisions.set('ap-4', { decision: 'reject', expires: '2030-01-08T14:00:00.000Z' });
    await h.supervisor.tick();
    await h.supervisor.tick();
    h.advance(3_600_000);
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 4, 'a declined own-runner card on the saved runner is not asked again');
  });

  it('runnersWithRoom leaves out the held provider’s own runners, full providers and ones with no reading', () => {
    const now = Date.parse('2030-01-08T10:00:00.000Z');
    assert.deepEqual(runnersWithRoom('claude', [snap('claude', 100), snap('codex', 99)], now, false), ['codex']);
    assert.deepEqual(runnersWithRoom('claude', [snap('claude', 100), snap('codex', 100)], now, false), []);
    assert.deepEqual(runnersWithRoom('claude', [snap('claude', 100)], now, false), []);
    assert.deepEqual(runnersWithRoom('codex', [snap('claude', 10)], now, true), [
      'claude',
      'claude-sdk',
      'opencode-local',
    ]);
    assert.deepEqual(runnersWithRoom('claude', [snap('codex', 100)], Date.parse('2030-01-08T13:00:00.000Z'), false), [
      'codex',
    ]);
  });
});

describe('F-221-T01 queue_jobs columns added in place', () => {
  it('an old queue_jobs table keeps its rows; the new columns are null; building twice changes nothing', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE queue_jobs(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, ' +
        "job_id TEXT PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('running','ended','failed','interrupted')), " +
        'round INTEGER NOT NULL, reason TEXT, started TEXT NOT NULL, ended TEXT)',
    );
    db.prepare(
      "INSERT INTO queue_jobs VALUES(1, 1, ?, 'job-old', 'claude', 'default', 'failed', 1, 'claude exit 1: invented', '2030-01-08T09:00:00.000Z', '2030-01-08T09:10:00.000Z')",
    ).run(A1);
    new QueueStore(db);
    const grants = new QueueStore(db).grants;
    const [row] = grants.jobs(1, 1);
    assert.deepEqual(
      [row!.jobId, row!.state, row!.reason, row!.cause, row!.resetAt, row!.notified],
      ['job-old', 'failed', 'claude exit 1: invented', null, null, null],
    );
  });

  it('a row from before the cause column whose reason says cancelled is a stop, never retried', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1', 'failed', 'cancelled: Cancelled before completion');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.notes.length, 0);
  });
});

describe('F-164-T93 QueueSupervisor: Pause, Stop and Resume', () => {
  const approved = async (h: ReturnType<typeof harness>, steps = [A1, A2]) => {
    h.queues.freeze(1, steps);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
  };

  it('Pause lets the running step finish and takes no more; Resume takes the next ready step', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    await h.supervisor.control(1, 'pause');
    assert.equal(h.stops.length, 0, 'a Pause never stops the running job');
    assert.equal(h.status(1).state, 'paused');
    assert.equal(h.status(1).control, 'paused');
    assert.deepEqual(h.status(1).job, { step: A1, jobId: 'job-1', runner: 'claude' });
    assert.equal(h.status(1).wait, 'pauses after this step');
    h.endJob('job-1');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'nothing new starts while paused');
    assert.equal(h.status(1).wait, 'paused: Resume takes its next ready step');
    await h.supervisor.control(1, 'resume');
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A1, A2],
    );
    assert.equal(h.status(1).state, 'running');
    assert.equal(h.status(1).control, null);
    assert.equal(h.cards.length, 1, 'Resume of an approved batch needs no new card');
  });

  it('a paused queue proposes no card, and its card comes once it is resumed', async () => {
    const h = harness({ queues: 1 });
    await h.supervisor.control(1, 'pause');
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
    await h.supervisor.control(1, 'resume');
    assert.equal(h.cards.length, 1);
  });

  it('Stop stops the running job now; its step goes back to Ready and Resume starts it again in a fresh session', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    await h.supervisor.control(1, 'stop');
    assert.deepEqual(h.stops, [1]);
    assert.equal(h.status(1).control, 'stopped');
    assert.equal(h.status(1).state, 'paused');
    // The job's own end: cancelled, its worktree kept.
    h.endJob('job-1', 'failed', 'cancelled: Cancelled; worktree preserved for inspection', { cause: 'cancelled' });
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'a stopped queue starts nothing');
    assert.equal(h.status(1).wait, 'stopped: Resume starts its step again');
    assert.equal(h.queues.current(1)!.steps.find((s) => s.step === A1)!.state, 'open');
    assert.equal(h.notes.length, 0, 'a Stop is no failure: no message');
    await h.supervisor.control(1, 'resume');
    assert.deepEqual(h.starts[1], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
    // The stopped run does not count as the one retry a crash gets.
    h.endJob('job-2', 'failed', 'claude exit 1: invented crash');
    await h.supervisor.tick();
    assert.deepEqual(h.starts[2], { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true });
  });

  it('a Pause after a Stop keeps the queue stopped; Stop with no running job stops nothing', async () => {
    const h = harness({ queues: 1 });
    await h.supervisor.control(1, 'stop');
    assert.deepEqual(h.stops, [], 'no job runs: nothing to stop');
    await h.supervisor.control(1, 'pause');
    assert.deepEqual(h.queues.controls(), [{ queue: 1, control: 'stopped', since: '2030-01-08T09:00:00.000Z' }]);
  });

  it('Pause all holds every queue, a night queue included; Resume all lets each take its next step', async () => {
    const h = harness({ queues: 2 });
    h.queues.setNight(2, { runner: 'claude', model: 'default', from: '23:00', to: '05:00' });
    await h.supervisor.control('all', 'pause');
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
    assert.deepEqual(
      h.supervisor.status().map((s) => s.state),
      ['paused', 'paused'],
    );
    await assert.rejects(h.supervisor.control('all', 'stop'), /Stop and Remove act on one queue/);
    await h.supervisor.control('all', 'resume');
    assert.deepEqual(
      h.cards.map((c) => c.args.queue),
      [1, 2],
    );
    assert.deepEqual(h.queues.controls(), []);
  });

  it('Resume of a Stuck queue asks for a new start card', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    h.endJob('job-1', 'failed', 'setup: claude is not installed or not on PATH (claude)', { cause: 'runner-missing' });
    await h.supervisor.tick();
    assert.equal(h.status(1).state, 'stuck');
    assert.equal(h.cards.length, 1);
    await h.supervisor.control(1, 'resume');
    assert.equal(h.cards.length, 2);
    assert.equal(h.queues.grants.get(1, 1)!.state, 'proposed');
  });

  it('F-268: a declined card is asked again by Resume, as its words say, and by nothing else', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.decisions.set('ap-1', { decision: 'reject', expires: '2030-01-08T10:00:00.000Z' });
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
    await h.supervisor.control(1, 'pause');
    await h.supervisor.control(1, 'resume');
    assert.equal(h.cards.length, 2);
  });

  it('review #1792: a Stop that lands during a pass, before its start, starts nothing', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    const nodes = h.deps.nodes;
    let pressed = false;
    h.deps.nodes = async () => {
      // B-622 (changed on purpose): a stopped queue reads the graph too, so the Stop is pressed once.
      if (!pressed) void h.supervisor.control(1, 'stop');
      pressed = true;
      return nodes();
    };
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.equal(h.status(1).control, 'stopped');
    assert.equal(h.queues.grants.running(1), undefined);
  });

  it('review #1792: each pass stops a stopped queue’s job that no Stop has reached yet, once it has', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    // A Stop stored while the job started, or whose call to the nervous process failed.
    h.queues.setControl(1, 'stopped');
    await h.supervisor.tick();
    assert.deepEqual(h.stops, [1]);
    assert.ok(h.queues.grants.running(1)!.stopped);
    await h.supervisor.tick();
    assert.deepEqual(h.stops, [1], 'a job already being stopped is not stopped again');
  });

  it('review #1792: a Stop whose nervous call fails still answers, and the next pass sends it again', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    const stopJob = h.deps.stopJob!;
    h.deps.stopJob = async () => {
      throw new Error('invented: nervous process unreachable');
    };
    await h.supervisor.control(1, 'stop');
    assert.equal(h.status(1).control, 'stopped');
    h.deps.stopJob = stopJob;
    await h.supervisor.tick();
    assert.deepEqual(h.stops, [1]);
  });

  it('review #1792: a stopped job that failed for its own reason is no stop: Resume does not retry it blindly', async () => {
    const h = harness({ queues: 1 });
    await approved(h);
    await h.supervisor.control(1, 'stop');
    h.endJob('job-1', 'failed', 'setup: claude is not signed in', { cause: 'signed-out' });
    await h.supervisor.control(1, 'resume');
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'stuck');
  });

  it('review #1792: Resume all does not ask again for a card the owner declined', async () => {
    const h = harness({ queues: 1 });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.decisions.set('ap-1', { decision: 'reject', expires: '2030-01-08T10:00:00.000Z' });
    await h.supervisor.tick();
    assert.equal(h.queues.grants.get(1, 1)!.state, 'refused');
    await h.supervisor.control('all', 'pause');
    await h.supervisor.control('all', 'resume');
    assert.equal(h.cards.length, 1);
  });

  it('the waits speak Italian when NERV does', async () => {
    const h = harness({ queues: 1, language: 'it' });
    await h.supervisor.control(1, 'pause');
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.status(1).wait, 'in pausa: Riprendi avvia il prossimo passo pronto');
    await h.supervisor.control(1, 'stop');
    assert.equal(h.status(1).wait, 'fermata: Riprendi riavvia il suo passo');
  });
});

// B-449-T01: on 2026-12-18 the three queues sat idle from 10:24 to 11:43 CET, the cause 'other' and the batch never
// ending: each open step waited on a prerequisite implemented but not verified, in no batch.
describe('B-449-T01 a batch blocked on unverified prerequisites', () => {
  // B-441-T08 (requirement changed, review of #2000): a wait on verification is its own cause, 'verification', so the
  // health action says "verified", not "done or merged".
  it('names the cause verification and the step waited on, and ends the batch so the next can freeze', async () => {
    const h = harness({
      queues: 1,
      nodes: [
        node(A1, { dependsOn: [B1] }),
        node(A2, { dependsOn: [B1] }),
        node(B1, { status: 'implemented', remainingHours: 0 }),
      ],
    });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    const st = h.status(1);
    assert.deepEqual(st.causes, ['verification']);
    assert.deepEqual(st.waiting, [
      { step: A1, on: B1, queue: 'verification' },
      { step: A2, on: B1, queue: 'verification' },
    ]);
    assert.match(st.wait!, /alpha:F-001-T01 waits on beta:F-002-T01 \(awaiting verification\)/);
    // The batch ends: its steps are skipped with the reason, so it can close and the next batch freeze.
    assert.equal(h.queues.grants.get(1, 1)!.state, 'ended');
    assert.deepEqual(
      h.queues.current(1)!.steps.map((s) => [s.step, s.state, s.note]),
      [
        [A1, 'skipped', 'waits on beta:F-002-T01, awaiting verification'],
        [A2, 'skipped', 'waits on beta:F-002-T01, awaiting verification'],
      ],
    );
  });

  it('a batch with one step that can still run does not end', async () => {
    const h = harness({
      queues: 1,
      nodes: [node(A1, { dependsOn: [B1] }), node(A2), node(B1, { status: 'implemented', remainingHours: 0 })],
    });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A2],
    );
    assert.equal(h.queues.grants.get(1, 1)!.state, 'approved');
    assert.equal(h.queues.current(1)!.steps.find((s) => s.step === A1)!.state, 'open');
  });
});

// B-449-T04 (review of #1951, 2026-12-18): a batch mixing the two waits, the refreeze loop, and the seen marks.
describe('B-449-T04 mixed waits, the refreeze loop and the seen marks', () => {
  const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
  const C1 = 'gamma:F-003-T01';
  const merged = { number: 5, state: 'merged' } as unknown as WorkGraphNode['prs'][number];
  const mixed = () => [
    node(A1, { dependsOn: [B1], agentReady: true } as Partial<WorkGraphNode>),
    node(A2, { dependsOn: [C1], agentReady: true } as Partial<WorkGraphNode>),
    node(B1, { status: 'implemented', remainingHours: 0, prs: [merged] } as Partial<WorkGraphNode>),
    node(C1),
  ];

  // F-185-T50 (requirement changed, owner 2026-12-30; replaces B-441-T04's hold): the steps are put aside, the batch ends.
  it('a planned cross-repository wait and an awaiting-verification wait are put aside, and the batch ends', async () => {
    const h = harness({ queues: 1, nodes: mixed() });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    const st = h.status(1);
    assert.ok(st.state !== 'paused', 'a queue that waits is not shown as paused');
    assert.equal(h.queues.grants.get(1, 1)!.state, 'ended');
    assert.deepEqual(
      h.queues.current(1)!.steps.map((s) => [s.step, s.state, s.note]),
      [
        [A1, 'skipped', 'put aside: waits on beta:F-002-T01 to be verified (merged in #5)'],
        [A2, 'skipped', 'put aside: waits on gamma:F-003-T01'],
      ],
    );
  });

  it('a batch ended on an unverified prerequisite freezes nothing again while the graph is unchanged', async () => {
    const h = harness({ queues: 1, nodes: mixed().filter((n) => n.id !== A2 && n.id !== C1) });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.queues.current(1)!.steps[0]!.state, 'skipped');
    h.queues.sweep(1, 'skipped', 'invented');
    h.queues.report(1, REPORT);
    const graph = mixed().filter((n) => n.id !== A2 && n.id !== C1);
    for (let i = 0; i < 3; i++) {
      const r = h.queues.next(1, graph);
      assert.equal(r.frozen, false, r.note);
    }
    assert.equal(h.queues.current(1)!.batch, 1);
  });

  it('the seen marks of steps no longer open are pruned', async () => {
    const graph = [
      node(A1, { agentReady: true } as Partial<WorkGraphNode>),
      node(A2, { agentReady: true } as Partial<WorkGraphNode>),
    ];
    const h = harness({ queues: 1, nodes: graph });
    const marks = () =>
      (h.db.prepare('SELECT step FROM queue_seen_marks ORDER BY step').all() as { step: string }[]).map((r) => r.step);
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(marks(), [A1, A2]);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.queues.seeOpen(graph);
    assert.deepEqual(marks(), [A2]);
    h.queues.progress(1, A2, { state: 'done', pr: 8 });
    h.queues.sweep(1, 'skipped', 'invented');
    h.queues.report(1, REPORT);
    h.queues.seeOpen(graph);
    assert.deepEqual(marks(), []);
  });

  it('an open step whose node a graph read lacks keeps its seen mark', async () => {
    const graph = [
      node(A1, { agentReady: true } as Partial<WorkGraphNode>),
      node(A2, { agentReady: true } as Partial<WorkGraphNode>),
    ];
    const h = harness({ queues: 1, nodes: graph });
    const marks = () =>
      (h.db.prepare('SELECT step FROM queue_seen_marks ORDER BY step').all() as { step: string }[]).map((r) => r.step);
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(marks(), [A1, A2]);
    h.queues.seeOpen(graph.filter((n) => n.id !== A2));
    assert.deepEqual(marks(), [A1, A2]);
  });
});

// Review of #1951: a skip is marked when it is made, from the graph the supervisor last read, so a prerequisite
// verified before the next freeze frees the step; and a skip made outside the supervisor (the CLI, a queue job) holds.
describe('B-445-T01 the skip mark is taken at skip time', () => {
  const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
  it('a batch ended on an unverified prerequisite: once the prerequisite is verified, the next freeze takes the step', async () => {
    const pre = node(B1, { status: 'implemented', remainingHours: 0, agentReady: false } as Partial<WorkGraphNode>);
    const h = harness({
      queues: 1,
      nodes: [node(A1, { dependsOn: [B1], agentReady: true } as Partial<WorkGraphNode>), pre],
    });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.queues.current(1)!.steps[0]!.state, 'skipped');
    h.queues.sweep(1, 'skipped', 'invented');
    h.queues.report(1, REPORT);
    const verified = [
      node(A1, { dependsOn: [B1], agentReady: true } as Partial<WorkGraphNode>),
      node(B1, { status: 'done', state: 'done', agentReady: false } as Partial<WorkGraphNode>),
    ];
    const r = h.queues.next(1, verified);
    assert.ok(r.frozen && r.batch!.steps.some((s) => s.step === A1), r.note);
  });

  it('a skip made through the CLI holds, marked from the graph the supervisor read', async () => {
    const graph = [
      node(A1, { agentReady: true } as Partial<WorkGraphNode>),
      node(A2, { agentReady: true } as Partial<WorkGraphNode>),
    ];
    const h = harness({ queues: 1, nodes: graph });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.queues.progress(1, A2, { state: 'skipped', note: 'too big' });
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.queues.sweep(1, 'skipped', 'invented');
    h.queues.report(1, REPORT);
    const r = h.queues.next(1, graph);
    assert.equal(r.frozen, false, r.note);
    assert.match(r.note, /alpha:F-001-T02 not carried: skipped \(too big\), unchanged since/);
  });
});

describe('F-252-T01 QueueSupervisor starts verify-and-close steps', () => {
  const implemented = (id: string) => node(id, { status: 'implemented', remainingHours: 0, agentReady: false });

  it('a tick starts a verify queue step awaiting verification; the same step with no verify brief never starts', async () => {
    const h = harness({ nodes: [implemented(A1), implemented(B1)] });
    h.queues.freeze(1, [A1], undefined, { briefs: { [A1]: `${VERIFY_BRIEF} PR #11 merged; confirm it` } });
    h.queues.freeze(2, [B1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A1],
    );
    // B-602-T02: with nothing to start, that batch is finished: it asks for no card.
    assert.equal(h.queues.current(2)!.steps[0]!.state, 'done');
    assert.equal(h.queues.grants.get(2, 1), null);
  });

  it('a B-445-T02 "verify and close:" step of a normal queue that became implemented after its freeze now starts', async () => {
    const h = harness({ nodes: [implemented(A1)] });
    h.queues.freeze(1, [A1], undefined, {
      briefs: {
        [A1]: 'verify and close: PR #8 names it; confirm every acceptance item is on main; do whatever is not',
      },
    });
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A1],
    );
  });
});

// B-516-T01: the queue skips a step with an open PR from an earlier job, one another agent has claimed, or one no
// longer ready in its records (Q3 ran bricks:B-078-T01 twice, two jobs, same fix, PR #582 open; queue 2 ran
// project-harness:F-155-T02 while a Claude agent held its task claim). The guard is the join between queue state (the
// approved batch and its jobs in the store) and PR/claim state (the work graph nodes), so these drive the supervisor
// over a real queue store with injected graph nodes. Invented steps.
describe('B-516-T01 QueueSupervisor: no second job for a step with an open PR, a claim, or not ready', () => {
  const claim = (owner: string, extra: Record<string, unknown> = {}) => ({
    owner,
    branch: null,
    since: '2030-01-08T08:00:00.000Z',
    expires: null,
    ...extra,
  });

  it('a step with an open PR from an earlier job is not started again; the queue waits on the PR and says so', async () => {
    const prs = [{ number: 582, state: 'open', ci: null }];
    const h = harness({ queues: 1, nodes: [node(A1, { prs }), node(A2)] });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0, 'no second job while the step is in an open PR');
    assert.match(h.status(1).wait ?? '', /PR #582/);
    assert.ok(h.status(1).causes.includes('in-pr'), 'the River names the open-PR cause');
  });

  it('a claimed step is not started; the queue takes the next step in the batch', async () => {
    const h = harness({ queues: 1, nodes: [node(A1, { claim: claim('claude') }), node(A2)] });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [A2],
      'the claimed step is skipped and the next startable step runs',
    );
  });

  it('a claim on the only open step starts nothing and names the claim on the River', async () => {
    const h = harness({ queues: 1, nodes: [node(A1, { claim: claim('claude') }), node(A2)] });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0, 'a claimed step never starts');
    assert.match(h.status(1).wait ?? '', /claimed/i);
    assert.ok(h.status(1).causes.includes('claimed'), 'the River names the claim cause');
  });

  it('a step no longer ready in its records is not started', async () => {
    const h = harness({ queues: 1, nodes: [node(A1, { agentReady: false }), node(A2)] });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0, 'a step the records no longer make ready never starts');
    assert.match(h.status(1).wait ?? '', /ready/i);
    assert.ok(h.status(1).causes.includes('not-ready'), 'the River names the not-ready cause');
  });

  it('the skip reason is on the River in Italian too', async () => {
    const prs = [{ number: 582, state: 'open', ci: null }];
    const h = harness({ queues: 1, language: 'it', nodes: [node(A1, { prs }), node(A2)] });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.match(h.status(1).wait ?? '', /PR #582/);
    assert.ok(h.status(1).causes.includes('in-pr'));
  });
});

describe('F-268-T07: at 90% of a subscription’s window its queues start nothing new', () => {
  const reset = '2030-01-08T13:00:00.000Z';
  const at = (usedPercent: number, observedAt = '2030-01-08T09:00:00.000Z'): AllowanceSnapshot => ({
    provider: 'claude',
    observedAt,
    buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: reset }],
  });
  const on = (runner: QueueRun['runner']): QueueRun => ({ runner, model: 'default', start: 'now' });
  const started = async (allowances: AllowanceSnapshot[], runner: QueueRun['runner'] = 'claude', language?: 'it') => {
    const h = harness({ queues: 1, runs: [on(runner)], allowances, ...(language ? { language } : {}) });
    h.deps.timeZone = () => 'UTC';
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    return h;
  };

  it('a running job finishes, nothing new starts, and the queue goes on by itself when the window renews', async () => {
    const allowances = [at(80)];
    const h = await started(allowances);
    assert.equal(h.starts.length, 1);
    allowances[0] = at(90);
    await h.supervisor.tick();
    assert.equal(h.status(1).state, 'running');
    assert.deepEqual(h.stops, []);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'waiting');
    assert.equal(h.status(1).wait, '90% of Claude’s 5-hour limit is used (read at 09:00): it goes on at 13:00');
    assert.deepEqual(h.status(1).causes, ['window']);
    h.advance(3 * 3_600_000);
    await h.supervisor.tick();
    const health = h.supervisor.health()[0]!;
    assert.equal(health.state, 'waiting', 'a wait with a known end is not idle');
    assert.deepEqual(health.window, {
      provider: 'claude',
      percent: 90,
      until: reset,
      read: '2030-01-08T09:00:00.000Z',
    });
    assert.deepEqual([h.starts.length, h.cards.length, h.notes], [1, 1, []], 'no card and no question');
    h.advance(3_600_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
    assert.deepEqual(h.notes, []);
  });

  it('says it in Italian', async () => {
    const h = await started([at(96)], 'claude', 'it');
    assert.equal(
      h.status(1).wait,
      'è usato il 96% del limite di 5 ore di Claude (letto alle 09:00): riparte alle 13:00',
    );
  });

  it('B-439-T10: a Codex account with one 30-day window: starts at 11%, held at 90%, in both languages', async () => {
    const month = (usedPercent: number): AllowanceSnapshot => ({
      provider: 'codex',
      observedAt: '2030-01-08T09:00:00.000Z',
      buckets: [
        { bucket: 'default:primary', usedPercent, windowMinutes: 43_200, resetsAt: '2030-01-20T13:00:00.000Z' },
      ],
    });
    const free = await started([month(11)], 'codex');
    assert.deepEqual([free.starts.length, free.notes], [1, []], 'the use was read: nothing to say');
    const held = await started([month(90)], 'codex');
    assert.equal(held.starts.length, 0);
    assert.equal(
      held.status(1).wait,
      '90% of Codex’s 30-day limit is used (read at 09:00): it goes on at 13:00 on 20 Jan',
    );
    assert.equal(held.supervisor.health()[0]!.window?.month, true);
    assert.equal(
      (await started([month(90)], 'codex', 'it')).status(1).wait,
      'è usato il 90% del limite di 30 giorni di Codex (letto alle 09:00): riparte alle 13:00 del 20 gen',
    );
  });

  it('a queue on another subscription, or on the API key, starts', async () => {
    const codex = { ...at(10), provider: 'codex' };
    for (const runner of ['codex', 'claude-sdk'] as const)
      assert.equal((await started([at(99), codex], runner)).starts.length, 1, runner);
  });

  // The join of this rule with B-614: the session goes on when its queue starts the step again, which 90% holds too.
  it('a job stopped at its usage limit goes on after its reset only once the window has room, or on Go on anyway', async () => {
    const limited = async () => {
      const allowances = [at(80)];
      const h = await started(allowances);
      allowances[0] = at(95);
      h.endJob('job-1', 'failed', 'invented limit', {
        cause: 'session-resume',
        resetAt: '2030-01-08T10:00:00.000Z',
      });
      await h.supervisor.tick();
      assert.match(h.status(1).wait!, /resumes on its own at 10:00/);
      h.advance(2 * 3_600_000);
      await h.supervisor.tick();
      assert.equal(h.starts.length, 1);
      assert.deepEqual(h.status(1).causes, ['window']);
      return h;
    };
    const goesOn = { queue: 1, batch: 1, step: A1, approval: 'ap-1', retry: true };
    const waited = await limited();
    waited.advance(2 * 3_600_000);
    await waited.supervisor.tick();
    assert.deepEqual(waited.starts[1], goesOn);
    const pressed = await limited();
    pressed.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    await pressed.supervisor.tick();
    assert.deepEqual(pressed.starts[1], goesOn);
    assert.deepEqual([...waited.notes, ...pressed.notes], []);
  });

  it('Go on anyway starts it until the window renews; taken back, 90% holds again', async () => {
    const h = await started([at(95)]);
    assert.equal(h.starts.length, 0);
    h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-1');
    h.queues.grants.setGoOn(1, 'claude', null, 'ap-invented');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
  });

  it('Go on anyway is for one queue: another on the same subscription still waits, and the health names both', async () => {
    const h = harness({ queues: 2, runs: [on('claude'), on('claude')], allowances: [at(95)] });
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [A2]);
    await h.supervisor.tick();
    h.approve(0);
    h.approve(1);
    h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.queue),
      [1],
    );
    assert.deepEqual(h.status(2).causes, ['window']);
    const goesOn = () => h.supervisor.health().map((q) => q.goesOn);
    assert.deepEqual(goesOn(), [[{ provider: 'claude', until: reset }], undefined]);
    h.advance(4 * 3_600_000);
    assert.deepEqual(goesOn(), [undefined, undefined], 'it ends with the window');
  });

  // Review of #2546: the limit renewed early, and the press for the window before opened the next one.
  for (const [name, next] of [
    ['a later reset', '2030-01-08T14:30:00.000Z'],
    ['no reset', null],
  ] as const)
    it(`a press does not open the window after an early renewal (${name}), and the health says it no more`, async () => {
      const allowances = [at(95)];
      const h = await started(allowances);
      h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
      assert.deepEqual(h.supervisor.health()[0]!.goesOn, [{ provider: 'claude', until: reset }]);
      h.advance(30 * 60_000);
      const read = '2030-01-08T09:30:00.000Z';
      allowances[0] = {
        provider: 'claude',
        observedAt: read,
        buckets: [{ bucket: 'five_hour', usedPercent: 92, windowMinutes: 300, resetsAt: next }],
      };
      await h.supervisor.tick();
      assert.equal(h.starts.length, 0);
      assert.deepEqual(h.status(1).causes, ['window']);
      assert.equal(h.supervisor.health()[0]!.goesOn, undefined);
    });

  it('F-272-T11: a week at 90% holds the queue, named in its wait, and Go on anyway lifts it', async () => {
    const end = '2030-01-12T09:00:00.000Z';
    const week = { bucket: 'seven_day', usedPercent: 93, windowMinutes: 10080, resetsAt: end };
    const h = await started([{ ...at(10), buckets: [...at(10).buckets, week] }]);
    assert.deepEqual([h.starts.length, h.status(1).causes], [0, ['window']]);
    assert.match(h.status(1).wait ?? '', /93% of Claude’s weekly limit is used/);
    h.queues.grants.setGoOn(1, 'claude', end, 'ap-invented');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
  });

  it('a usage that cannot be read stops nothing, and NERV says so once, also after a restart', async () => {
    const h = await started([]);
    assert.equal(h.starts.length, 1);
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /cannot read how much of Claude’s 5-hour limit is used.*queues keep running/s);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-1');
    const again = new QueueSupervisor(h.deps);
    await again.tick();
    assert.equal(h.starts.length, 2);
    assert.equal(h.notes.length, 1);
  });
});

describe('F-268-T08: a wait names the time where the owner is, and the day when it is not today', () => {
  const words = {
    en: {
      quota: (at: string) => `waits for the provider's reset at ${at}`,
      'session-resume': (at: string) => `the job's own session resumes on its own at ${at}`,
      'day-credit': (at: string) =>
        `the day's API credit is used up: it goes on when there is credit for a whole job, at ${at} at the latest`,
    },
    it: {
      quota: (at: string) => `aspetta il ripristino del fornitore alle ${at}`,
      'session-resume': (at: string) => `la sessione del job riparte da sola alle ${at}`,
      'day-credit': (at: string) =>
        `il credito API di oggi è finito: riparte quando c’è credito per un job intero, al più tardi alle ${at}`,
    },
  };
  const times = {
    en: [
      ['2030-01-08T12:00:00.000Z', '13:00'],
      ['2030-01-08T23:30:00.000Z', '00:30 on 9 Jan'],
    ],
    it: [
      ['2030-01-08T12:00:00.000Z', '13:00'],
      ['2030-01-08T23:30:00.000Z', '00:30 del 9 gen'],
    ],
  } as const;
  const started = async (language: 'en' | 'it', allowances: AllowanceSnapshot[]) => {
    const h = harness({ queues: 1, local: false, language, allowances });
    h.deps.timeZone = () => 'Europe/Rome';
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    return h;
  };
  const use = (provider: string, usedPercent: number, resetsAt: string | null): AllowanceSnapshot => ({
    provider,
    observedAt: '2030-01-08T09:00:00.000Z',
    buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt }],
  });
  for (const language of ['en', 'it'] as const)
    for (const [at, said] of times[language]) {
      for (const cause of ['quota', 'session-resume', 'day-credit'] as const)
        it(`${cause}, ${said} (${language})`, async () => {
          const h = await started(language, [use('claude', 10, at), use('codex', 100, at)]);
          h.deps.creditBackAt = () => at;
          h.endJob('job-1', 'failed', 'an invented end', { cause, ...(cause === 'day-credit' ? {} : { resetAt: at }) });
          await h.supervisor.tick();
          assert.equal(h.status(1).wait, words[language][cause](said));
        });
      it(`the card that offers another agent, ${said} (${language})`, async () => {
        const h = await started(language, [use('claude', 10, at), use('codex', 20, at)]);
        h.endJob('job-1', 'failed', 'an invented end', { cause: 'quota', resetAt: at });
        await h.supervisor.tick();
        assert.ok(h.cards.at(-1)!.request.includes(language === 'en' ? `until ${said}. ` : `fino alle ${said}. `));
      });
    }

  it('the 5-hour limit, over midnight', async () => {
    const read = '2030-01-08T22:30:00.000Z';
    for (const [language, wait] of [
      ['en', '95% of Claude’s 5-hour limit is used (read at 23:30): it goes on at 02:00 on 9 Jan'],
      ['it', 'è usato il 95% del limite di 5 ore di Claude (letto alle 23:30): riparte alle 02:00 del 9 gen'],
    ] as const) {
      const allowances = [use('claude', 10, null)];
      const h = await started(language, allowances);
      h.queues.progress(1, A1, { state: 'done', pr: 7 });
      h.endJob('job-1');
      h.advance(Date.parse(read) - Date.parse('2030-01-08T09:00:00.000Z'));
      allowances[0] = { ...use('claude', 95, '2030-01-09T01:00:00.000Z'), observedAt: read };
      await h.supervisor.tick();
      assert.equal(h.status(1).wait, wait);
    }
  });
});

describe('B-492-T01: an Antigravity step stopped by its quota waits for the reset agy usage names', () => {
  const reset = '2030-01-08T12:00:00.000Z';
  const reading = (usedPercent: number, observedAt: string, provider = 'antigravity'): AllowanceSnapshot => ({
    provider,
    observedAt,
    buckets: [{ bucket: 'gemini-5h', usedPercent, windowMinutes: 300, resetsAt: reset }],
  });
  const failed = async (allowances: AllowanceSnapshot[], cause: 'crash' | 'timeout' = 'crash') => {
    const h = harness({
      queues: 1,
      local: false,
      nodes: [node(A1)],
      allowances,
    });
    // F-268-T07: the first job starts on claude, whose window has room; after it, no other agent is known to have any.
    allowances.push(reading(10, '2030-01-08T09:00:00.000Z', 'claude'));
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    allowances.pop();
    // No agy job starts yet (B-493), so the job that ran is made one.
    h.db.exec("UPDATE queue_jobs SET runner = 'antigravity'");
    h.advance(60_000);
    // What agy prints at its quota is not known, so the job's end says only that it crashed.
    h.endJob('job-1', 'failed', 'agy ended ERROR', { cause });
    await h.supervisor.tick();
    return h;
  };

  it('waits when the window of its model is used up, then goes on by itself, with no message', async () => {
    const h = await failed([reading(100, '2030-01-08T09:01:30.000Z')]);
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /reset at 12:00$/);
    assert.equal(h.notes.length, 0);
    h.advance(3 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
  });

  it('a reading from before the job ended says nothing yet: the queue waits for the next one', async () => {
    const readings = [reading(97, '2030-01-08T09:00:30.000Z')];
    const h = await failed(readings);
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'waiting');
    readings[0] = reading(100, '2030-01-08T09:05:30.000Z');
    h.advance(5 * 60_000);
    await h.supervisor.tick();
    assert.match(h.status(1).wait!, /reset at 12:00$/);
    assert.equal(h.starts.length, 1);
  });

  it('a job that ran out of time waits for no reading', async () => {
    const h = await failed([reading(97, '2030-01-08T09:00:30.000Z')], 'timeout');
    assert.equal(h.starts.length, 2);
  });

  it('a window with no share may be used up: the queue waits for a reading that has one, and says so', async () => {
    const unknown = [{ bucket: 'gemini-weekly', windowMinutes: 10080, resetsAt: reset }];
    const readings = [{ ...reading(40, '2030-01-08T09:01:30.000Z'), unknown }];
    const h = await failed(readings);
    h.advance(11 * 60_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'waiting');
    assert.match(h.status(1).wait!, /next reading.*no share/);
    readings[0] = { ...reading(40, '2030-01-08T09:13:00.000Z'), unknown: [] };
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
  });

  it('a share that never comes holds the queue for an hour, not until the reset: then it is a crash like any other', async () => {
    const unknown = [{ bucket: 'gemini-weekly', windowMinutes: 10080, resetsAt: '2030-01-14T12:00:00.000Z' }];
    const h = await failed([{ ...reading(40, '2030-01-08T09:01:30.000Z'), unknown }]);
    h.advance(59 * 60_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    h.advance(2 * 60_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
  });

  it('when no newer reading comes, the step is tried again as after any crash', async () => {
    const h = await failed([reading(97, '2030-01-08T09:00:30.000Z')]);
    h.advance(11 * 60_000);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
  });

  it('a crash with room left, or with only the other group used up, is a crash', async () => {
    const h = await failed([
      reading(40, '2030-01-08T09:01:30.000Z'),
      reading(100, '2030-01-08T09:01:30.000Z', 'antigravity-others'),
    ]);
    assert.equal(h.starts.length, 2);
  });
});

describe('B-493-T07: a queue stops for a refused agy self-check, which only NERV can say', () => {
  const copied =
    "completed: setup: agy's sandbox self-check failed, so the job did not run: agy has saved rules that also apply " +
    'to a job: command(gh). Move them with: node invented-command.mjs';
  const ended = async (runner: string, end: JobEnd) => {
    const h = harness({ queues: 1, local: false, nodes: [node(A1)] });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    // No agy job starts yet (B-493), so the job that ran is made one.
    h.db.prepare('UPDATE queue_jobs SET runner = ?').run(runner);
    h.advance(60_000);
    h.endJob('job-1', 'failed', copied, end);
    await h.supervisor.tick();
    return h;
  };

  for (const runner of ['claude', 'codex', 'antigravity'])
    it(`the last words of a ${runner} job do not: the step is tried again, and the owner is told nothing`, async () => {
      const h = await ended(runner, {});
      assert.equal(h.starts.length, 2);
      assert.notEqual(h.status(1).state, 'stuck');
      assert.deepEqual(h.notes, []);
    });

  it('the refusal itself does, with one message that takes nothing from the words of the failure', async () => {
    const h = await ended('antigravity', { cause: 'sandbox-check' });
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.status(1).state, 'stuck');
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /check of its sandbox.*\/permissions/);
    assert.doesNotMatch(h.notes[0]!, /invented-command|command\(gh\)/);
  });
});

// F-268-T11: a batch the owner approved by its own card (opencode-local, or a switch to another agent) holds to the
// queue's end time and step limit; a running job finishes.
describe('F-268-T11: a batch with its own card stops at the queue’s end', () => {
  const end = Date.parse('2030-01-08T10:00:00.000Z');
  const quota = { cause: 'quota', resetAt: '2030-01-08T12:00:00.000Z' } as const;
  const ends = (runner: QueueRun['runner'], until: QueueRun['until'] = { at: end }): QueueRun => ({
    runner,
    model: 'default',
    start: 'now',
    until,
  });

  it('opencode-local: no step starts and no card is asked after the end; the running job finished', async () => {
    const h = harness({ queues: 1, runs: [ends('opencode-local')] });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    h.advance(2 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.status(1).state, 'running', 'the running job is not stopped');
    assert.deepEqual(h.stops, []);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-1');
    await h.supervisor.tick();
    assert.deepEqual([h.starts.length, h.cards.length], [1, 1]);
  });

  it('an approved switch to another agent starts no step after the end', async () => {
    const h = harness({ queues: 1, runs: [ends('claude')] });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1', 'failed', 'invented limit', quota);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 2, 'the switch is offered before the end');
    h.approve(1);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    h.endJob('job-2');
    h.advance(2 * 3_600_000);
    await h.supervisor.tick();
    assert.deepEqual([h.starts.length, h.cards.length], [2, 2]);
  });

  it('no switch card is asked after the end', async () => {
    const h = harness({ queues: 1, runs: [ends('claude')] });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1', 'failed', 'invented limit', quota);
    h.advance(2 * 3_600_000);
    await h.supervisor.tick();
    assert.deepEqual([h.starts.length, h.cards.length], [1, 1]);
  });

  it('the card of a switch says that the step limit counts its steps', async () => {
    const h = harness({ queues: 1, runs: [ends('claude', { steps: 1 })] });
    h.queues.freeze(1, [A1, A2]);
    await h.supervisor.tick();
    h.approve(0);
    await h.supervisor.tick();
    h.endJob('job-1', 'failed', 'invented limit', quota);
    await h.supervisor.tick();
    assert.match(h.cards[1]!.request, /The queue’s end time and its step limit hold for this batch\./);
    h.approve(1);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'the owner approved this switch');
  });

  it('the card of a queue on opencode-local says that both hold, in English and Italian; any other card says neither', async () => {
    for (const [language, text] of [
      ['en', /The queue’s end time and its step limit hold for this batch\./],
      ['it', /La fine della coda e il suo limite di passi valgono anche per questo lotto\./],
    ] as const) {
      const h = harness({ queues: 1, language, runs: [ends('opencode-local')] });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.match(h.cards[0]!.request, text);
      const other = harness({ queues: 1, language, runs: [ends('claude')] });
      other.queues.freeze(1, [A1]);
      await other.supervisor.tick();
      assert.doesNotMatch(other.cards[0]!.request, /step limit|limite di passi/);
    }
  });
});
