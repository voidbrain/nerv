// One repository and one queue around the held steps of finished jobs (B-516-T08), with a real store and supervisor.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'node:test';
import type { CodingJobAgentOutput } from '../../src/coding-job.ts';
import { readConfig } from '../../src/config.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../../src/queue-runs.ts';
import { queueTerms } from '../../src/queue-setting.ts';
import type { StartStepReply } from '../../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../../src/queue-supervisor.ts';
import { Store } from '../../src/store.ts';

export const STEP = 'alpha:F-001-T01';
export const NEXT = 'alpha:F-001-T02';
export const node = (id: string) =>
  ({
    id,
    repo: 'alpha',
    stepId: id.slice('alpha:'.length),
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'ready',
    agentReady: true,
    dependsOn: [],
    prs: [],
    claim: null,
  }) as unknown as WorkGraphNode;

export const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});

export const MINUTE = 60_000;
export const passed: CodingJobAgentOutput = { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
export const commit = (worktree: string, message = 'invented work') => {
  writeFileSync(join(worktree, 'b.txt'), '2\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', message);
};

/** One repository, alpha, and a queue whose batch is `steps`; the owner's own job may have done one of them before. */
export type WorldOptions = { steps?: string[]; language?: 'en' | 'it' } & Pick<QueueSupervisorDeps, 'branchPr' | 'taken'>;
export async function world({ steps = [STEP], language = 'en', branchPr, taken }: WorldOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const origin = join(home, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language,
      timeZone: 'Europe/Rome',
      codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    }),
  );
  const store = new Store(join(home, 'nerv.db'), undefined, { home });
  ends.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  let work: (worktree: string) => CodingJobAgentOutput | Promise<CodingJobAgentOutput> = (w) => (commit(w), passed);
  store.codingAgentRunner = () => async (worktree) => work(worktree);
  const ownerSortie = store.ledger.openSortie('owner', 'An invented job', 'trusted');
  /** The owner's own job on F-001-T01, up to its end. */
  const job = async (does?: typeof work) => {
    if (does) work = does;
    const { jobId } = store.codingJobs!.start(
      { repoId: 'alpha', agent: 'claude', prompt: 'Invented.', stepId: 'F-001-T01' },
      ownerSortie,
    );
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  let clock = 0;
  const now = () => new Date(Date.now() + clock);
  store.forecastSettings().save({ queues: 1 });
  store.queueNow = now;
  const queues = store.queues();
  const started: string[] = [];
  const queueSortie = store.ledger.openSortie('owner', 'Queues', 'trusted');
  let last: Parameters<Store['queueStartStep']>[0] | undefined;
  const supervisor = new QueueSupervisor({
    db: store.db,
    base: readConfig(home).base.id,
    now,
    settings: () => store.forecastSettings().get(),
    nodes: async () => steps.map(node),
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => language,
    note: () => undefined,
    approval: (id) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async (action) => {
      const res = store.runAction(queueSortie, { tool: action.tool, args: action.args, stage: 'production' });
      return { outcome: 'approval', reason: '', ...(res.approvalId ? { approvalId: res.approvalId } : {}) };
    },
    coverBatch: async (params) => store.queueCoverBatch(params),
    checkHolds: async () => store.checkStepHolds(now()),
    ...(branchPr ? { branchPr } : {}),
    ...(taken ? { taken } : {}),
    startStep: async (params) => {
      last = params;
      const reply = store.queueStartStep(params);
      if (reply.state === 'running') started.push(params.step);
      return reply;
    },
  });
  /** The owner saves the queue; from here each pass may start a step. */
  const open = async () => {
    queues.freeze(1, steps);
    const seen = store.forecastSettings().get();
    const { runner: agent } = queueTerms(seen, 1, now(), DEFAULT_QUEUE_RUNNER, undefined);
    const save = [{ queue: 1, grant: queues.grants.standing(1)?.id ?? null, agent }];
    const { approved } = store.saveQueueSetting({ queues: 1, runs: seen.runs ?? [], seen, save }, 'page');
    assert.ok(approved.length, 'the Save approves the queue');
  };
  /** One pass, `later` ms after the last one; the steps started since the queue opened, and what the River says. */
  const pass = async (later = 0) => {
    clock += later;
    await supervisor.tick();
    const { wait, causes } = supervisor.status()[0]!;
    return { started: [...started], wait: wait ?? '', causes };
  };
  const cards = () =>
    store.db
      .prepare(
        "SELECT a.id AS id, a.decision AS decision, x.args AS args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'coding.push_pr' ORDER BY a.rowid",
      )
      .all() as { id: string; decision: string | null; args: string }[];
  /** Open PR in the job view: a new card for the job's branch. */
  const openPrAgain = () => {
    const { body: _body, ...args } = JSON.parse(cards().at(-1)!.args) as Record<string, unknown>;
    return store.runAction(ownerSortie, { tool: 'coding.push_pr', args, stage: 'production' }).approvalId!;
  };
  /** What a start of F-001-T01 answers now, asked as the supervisor asks. */
  const start = (): StartStepReply =>
    store.queueStartStep(last ?? { queue: 1, batch: 1, step: STEP, approval: queues.grants.get(1, 1)!.approval! });
  /** The job's end, but nothing after it: as if NERV had died, or an error had come, before the card. */
  const noCard = () => {
    const propose = store.proposeCodingPr.bind(store);
    store.proposeCodingPr = () => {
      throw new Error('invented: no card');
    };
    return () => (store.proposeCodingPr = propose);
  };
  return { home, repo, store, job, open, pass, cards, openPrAgain, start, noCard, ownerSortie };
}
