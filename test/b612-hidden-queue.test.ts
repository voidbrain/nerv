// B-612: the owner lowers the number of queues while a queue still has something. Invented data, no agent runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { riverPlan } from '../src/batch-river.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

const STEPS = ['alpha:F-001-T01', 'alpha:F-001-T02'];
const nodes = STEPS.map(
  (id) =>
    ({
      id,
      repo: 'alpha',
      stepId: id.slice(6),
      kind: 'step',
      title: `Invented ${id}`,
      state: 'available',
      status: 'planned',
      remainingHours: 1,
      dependsOn: [],
      category: 'code',
      runner: null,
      placement: null,
    }) as unknown as WorkGraphNode,
);

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) await f();
});

/** Two saved queues on claude; the second has a batch of two steps and its first job runs until `end` is called. */
async function secondQueueWorks() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-hidden-queue-'));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'alpha');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  git('commit', '-qm', 'a');
  const origin = join(root, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
  git('remote', 'add', 'origin', origin);
  git('fetch', '-q', 'origin');

  const store = new Store(join(root, 'nerv.db'));
  undo.push(() => store.close());
  let end!: (out: CodingJobAgentOutput) => void;
  const ended = new Promise<CodingJobAgentOutput>((r) => (end = r));
  let agents = 0;
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => () => {
      agents++;
      return ended;
    },
    notify: (line, actor, notice) => store.addCodingJobNotice(line, actor, notice),
    onJobEnd: (runId, state, reason, how) => store.queues().grants.endJob(runId, state, reason, new Date(), how),
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  const settled = async () => {
    for (const j of store.codingJobs!.list()) await store.codingJobs!.settled(j.jobId);
  };
  undo.push(async () => {
    end({ testPassed: true, testSummary: 'invented', tokens: 1, costUsd: 0 });
    await settled();
  });
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    allowances: () => [],
    language: () => 'en',
    timeZone: () => 'UTC',
    note: () => undefined,
    approval: () => null,
    act: async () => assert.fail('no card is asked'),
    startStep: async (p) => store.queueStartStep(p),
    coverBatch: async (p) => store.queueCoverBatch(p),
  });
  const run = (queue: number): QueueRun => ({ runner: 'claude', model: 'default', start: 'now', queue }) as QueueRun;
  /** The owner's Save of so many queues, as the page sends it. */
  const save = (queues: number) =>
    store.saveQueueSetting(
      {
        queues,
        runs: Array.from({ length: queues }, (_, i) => run(i + 1)),
        seen: store.forecastSettings().get(),
        save: [],
      },
      'page',
    );
  save(2);
  store.queues().freeze(2, STEPS);
  await supervisor.tick();
  for (const until = Date.now() + 20_000; !agents && Date.now() < until;) await new Promise((r) => setTimeout(r, 20));
  assert.equal(agents, 1, "the second queue's first job runs");
  return { store, supervisor, save, end, settled, jobs: () => store.queues().grants.jobs(2, 1), agents: () => agents };
}

describe('B-612 a lower number of queues leaves nothing hidden that goes on', () => {
  it('its approval ends, its running job goes on, and nothing of it starts by the queue again', async () => {
    const h = await secondQueueWorks();
    h.save(1);
    await h.supervisor.tick();
    assert.equal(h.store.queues().grants.standing(2)?.state, 'ended');
    assert.deepEqual(
      h.jobs().map((j) => j.state),
      ['running'],
    );
    h.end({ testPassed: true, testSummary: 'invented', tokens: 1, costUsd: 0 });
    await h.settled();
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.agents(), 1);
  });

  it('the River still shows a queue above the number while its batch has open steps', async () => {
    const h = await secondQueueWorks();
    h.save(1);
    await h.supervisor.tick();
    const batch = h.store.queues().current(2)!;
    assert.ok(batch.steps.some((s) => s.state === 'open'));
    const plan = riverPlan(nodes, { queues: 1, current: new Map([[2, batch.steps]]) });
    assert.ok(
      plan.some((b) => b.queue === 2),
      'its job runs and it holds its steps, but no column shows it',
    );
  });
});
