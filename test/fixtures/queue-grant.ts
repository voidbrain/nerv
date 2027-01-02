/**
 * The queues' standing approval across the join, for test/queue-standing-grant.test.ts and test/draft-push.test.ts: a real
 * Store with fake agents that commit, a bare origin and a fake PR opener. Invented steps and repositories only.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, it } from 'node:test';
import { CodingJobs } from '../../src/coding-job-runner.ts';
import { type CodingJobAgentOutput } from '../../src/coding-job.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { QueueSupervisor } from '../../src/queue-supervisor.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun, type RunnerChoice } from '../../src/queue-runs.ts';
import { queueTerms } from '../../src/queue-setting.ts';
import { Store } from '../../src/store.ts';
import type { CodingJobNotice } from '../../src/coding-job-notice.ts';
import type { AllowanceSnapshot } from '../../src/usage-allowance.ts';

export const A1 = 'alpha:F-001-T01';
export const A2 = 'alpha:F-001-T02';
export const A3 = 'alpha:F-001-T03';

export const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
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

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

export const ok: CodingJobAgentOutput = { testPassed: true, testSummary: 'checks pass', tokens: 1, costUsd: 0 };

export const dirs: string[] = [];
export const stores: Store[] = [];
// Held fake agents are let go and their jobs settled before the stores close.
export const releases: (() => void)[] = [];
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  for (const s of stores) for (const j of s.codingJobs?.list() ?? []) await s.codingJobs!.settled(j.jobId);
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export interface Row {
  tool: string;
  args: Record<string, unknown>;
  decision: string | null;
  source: string | null;
  approvalId: string;
}

export function setup(
  options: {
    nodes?: WorkGraphNode[];
    language?: 'en' | 'it';
    runner?: RunnerChoice;
    agentFile?: string;
    /** B-447-T01: files on main before the job starts (path -> content). */
    baseFiles?: Record<string, string>;
    /** B-447-T01: the fake agent moves this file (from -> to) instead of writing one. */
    agentMove?: [string, string];
    /** B-447-T01: the fake agent adds a second commit and points the shared refs/remotes/origin/main at its first. */
    agentForgeBase?: boolean;
    /** B-447-T07: the base branch is gone from the remote when the job's push is checked. */
    baseGoneFromRemote?: boolean;
    /** B-490-T01: the queue.coverBatch RPC as the service would answer it (default: the store, in-process). */
    coverBatch?: (store: Store, p: Parameters<Store['queueCoverBatch']>[0]) => Promise<{ approvalId: string }>;
    /** B-476-T01: the fake agent makes these commits, in order, each writing its files (path -> content). */
    agentCommits?: Record<string, string>[];
    /** B-551-T01: the fake agent then marks its own step so in the queue, as nerv queue N done or skip does. */
    agentMarks?: { step: string; state: 'done' | 'skipped'; note: string };
    /** B-582: the fake agent writes a file, commits nothing and ends so, by the number of its run (from 1). */
    agentStops?: (run: number) => CodingJobAgentOutput | undefined;
    /** F-268-T05: when the day's API credit is back for a whole job (null: it is there). */
    creditBackAt?: () => string | null;
    /** Review of #2530: runs while a pass reads the graph. */
    duringPass?: () => void;
    /** The local model of an opencode-local queue. */
    localModel?: string;
    /** The readings of the subscriptions' limits. */
    allowances?: AllowanceSnapshot[];
    /** B-651-T05: what the fake agent does in its worktree instead of all this; NERV commits nothing of its own. */
    agentDoes?: (worktree: string) => CodingJobAgentOutput | void;
    /** B-651-T05: what GitHub says of the repository (`visibility`) and of the open PRs of a branch; default: nothing. */
    github?: { visibility: string; drafts: readonly boolean[] };
    /** B-581: what the service answers a proposed card instead of making it (`made`: it made it, and answered late). */
    actFails?: (call: number, tool: string) => { error: Error; made?: true } | undefined;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-queue-grant-'));
  dirs.push(root);
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const repo = join(root, 'alpha');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  for (const [file, content] of Object.entries(options.baseFiles ?? {})) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  store.forecastSettings().save({ queues: 1 });
  // The fake agent commits one file; a test may hold it until it lets it go.
  let hold: Promise<void> | null = null;
  const agents: string[] = [];
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree, prompt) => {
      agents.push(prompt);
      if (hold) await hold;
      const stop = options.agentStops?.(agents.length);
      if (stop) {
        writeFileSync(join(worktree, 'half.txt'), 'half\n');
        return stop;
      }
      if (options.agentDoes) {
        return options.agentDoes(worktree) ?? ok;
      }
      if (options.agentCommits) {
        for (const files of options.agentCommits) {
          for (const [file, content] of Object.entries(files)) {
            mkdirSync(dirname(join(worktree, file)), { recursive: true });
            writeFileSync(join(worktree, file), content);
          }
          git(worktree, 'add', '.');
          git(worktree, 'commit', '-qm', `step ${agents.length}: ${Object.keys(files).join(', ')}`);
        }
        if (options.agentMarks) {
          const { step, ...mark } = options.agentMarks;
          store.queues().progress(1, step, mark);
        }
        return ok;
      }
      if (options.agentMove) git(worktree, 'mv', ...options.agentMove);
      else {
        const file = options.agentFile ?? `b-${agents.length}.txt`;
        mkdirSync(dirname(join(worktree, file)), { recursive: true });
        writeFileSync(join(worktree, file), 'b\n');
      }
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', `step ${agents.length}`);
      if (options.agentForgeBase) {
        // A harmless second commit, and the shared copy of main moved onto the first: locally only it looks changed.
        writeFileSync(join(worktree, 'c.txt'), 'c\n');
        git(worktree, 'add', '.');
        git(worktree, 'commit', '-qm', 'harmless');
        git(worktree, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1');
      }
      if (options.baseGoneFromRemote) git(origin, 'update-ref', '-d', 'refs/heads/main');
      return ok;
    },
    notify: (line, actor, notice) => store.addCodingJobNotice(line, actor, notice),
    onJobEnd: (runId, state, reason, end) => store.queues().grants.endJob(runId, state, reason, new Date(), end),
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  const opened: { branch: string; title: string; draft?: boolean }[] = [];
  store.draftGh = async (args) => {
    if (!options.github) throw new Error('GitHub does not answer');
    return args.some((a) => a.includes('/pulls?'))
      ? JSON.stringify(options.github.drafts.map((draft) => ({ draft })))
      : options.github.visibility;
  };
  store.codingPrOpener = (o) => {
    opened.push({ branch: o.branch, title: o.title, ...(o.draft ? { draft: true } : {}) });
    return `https://example.invalid/alpha/pull/${opened.length}`;
  };
  const requests: { tool: string; request: string }[] = [];
  let clock: Date | null = null;
  let runner: RunnerChoice = options.runner ?? { runner: 'claude', model: 'default' };
  // B-463-T01: a restart is a new supervisor on the same database.
  const newSupervisor = () =>
    new QueueSupervisor({
      db: store.db,
      settings: () => store.forecastSettings().get(),
      nodes: async () => {
        options.duringPass?.();
        return options.nodes ?? [node(A1), node(A2), node(A3)];
      },
      repos: () => ['alpha'],
      queueRunner: () => runner,
      localModel: () => options.localModel,
      allowances: () => options.allowances ?? [],
      language: () => options.language ?? 'en',
      timeZone: () => 'UTC',
      note: () => undefined,
      approval: (id) =>
        (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
          { decision: string | null; expires: string } | undefined) ?? null,
      // As Runtime.act: one owner sortie and the gate; the card waits for the owner.
      act: async (action) => {
        requests.push({ tool: action.tool, request: action.request });
        const fail = options.actFails?.(requests.length, action.tool);
        if (fail && !fail.made) throw fail.error;
        const sortie = store.ledger.openSortie('owner', action.request.slice(0, 200), 'trusted');
        const r = store.runAction(sortie, { tool: action.tool, stage: 'production', args: action.args });
        if (fail) throw fail.error;
        return { ...(r.approvalId ? { approvalId: r.approvalId } : {}), outcome: r.outcome, reason: r.reason };
      },
      // The nervous RPCs, called in-process here.
      startStep: async (p) => store.queueStartStep(p),
      stopJob: async (q) => store.queueStopJob(q),
      cancelCard: async (id) => store.decide(id, 'reject', 'queue-supervisor'),
      coverBatch: options.coverBatch ? (p) => options.coverBatch!(store, p) : async (p) => store.queueCoverBatch(p),
      ...(options.creditBackAt ? { creditBackAt: options.creditBackAt } : {}),
      now: () => clock ?? new Date(),
    });
  let supervisor = newSupervisor();
  // B-499: the owner's Save checks the run's end on the supervisor's clock.
  store.queueNow = () => clock ?? new Date();
  const rows = (): Row[] =>
    (
      store.db
        .prepare(
          'SELECT x.tool, x.args, a.decision, a.source, a.id AS approvalId FROM actions x JOIN approvals a ON a.action_id = x.id ORDER BY x.created, x.rowid',
        )
        .all() as { tool: string; args: string; decision: string | null; source: string | null; approvalId: string }[]
    ).map((r) => ({ ...r, args: JSON.parse(r.args) as Record<string, unknown> }));
  const pending = () => rows().filter((r) => r.decision === null);
  const of = (tool: string) => rows().filter((r) => r.tool === tool);
  const settled = async () => {
    for (const j of store.codingJobs!.list()) await store.codingJobs!.settled(j.jobId);
  };
  const grantId = () =>
    (store.db.prepare("SELECT id FROM queue_standing WHERE state = 'approved'").get() as { id: string } | undefined)
      ?.id;
  return {
    store,
    dbPath: join(root, 'nerv.db'),
    repo,
    origin,
    get supervisor() {
      return supervisor;
    },
    restart: () => (supervisor = newSupervisor()),
    requests,
    opened,
    agents,
    // B-450: the job notices the inbox keeps.
    notices: (on: Store = store): CodingJobNotice[] =>
      on.inboxPage(0, 20).items.flatMap((i) => (i.notice ? [i.notice] : [])),
    rows,
    pending,
    of,
    settled,
    grantId,
    /** B-436-T02: a job reaches its agent after its git fetch and worktree, both asynchronous child processes. */
    started: async (n: number) => {
      for (const end = Date.now() + 10_000; agents.length < n && Date.now() < end;)
        await new Promise((r) => setTimeout(r, 20));
    },
    /** Holds every fake agent until the returned function lets them go. */
    hold: () => {
      let release!: () => void;
      hold = new Promise<void>((r) => (release = r));
      releases.push(release);
      return () => {
        hold = null;
        release();
      };
    },
    setClock: (d: Date) => (clock = d),
    setRunner: (r: RunnerChoice) => (runner = r),
    queues: store.queues(),
  };
}

/** B-604: queues whose Save is pressed on a page that shows them, with `of`, as they are now. */
export const pressed = (
  store: Store,
  queues: readonly number[],
  of: { queues?: number; runs?: readonly QueueRun[] } = store.forecastSettings().get(),
) =>
  queues.map((queue) => ({
    queue,
    grant: store.queues().grants.standing(queue)?.id ?? null,
    agent: queueTerms(of, queue, new Date(), DEFAULT_QUEUE_RUNNER, undefined).runner,
  }));

/** F-268: the owner presses Save on the page: every queue as the settings have it now. */
export const ownerSaves = (h: ReturnType<typeof setup>) => {
  const seen = h.store.forecastSettings().get();
  const { queues = 1, runs = [] } = seen;
  const save = pressed(
    h.store,
    Array.from({ length: queues }, (_, i) => i + 1),
  );
  const { approved } = h.store.saveQueueSetting({ queues, runs, seen, save }, 'page');
  assert.ok(approved.length, 'the Save approves a queue');
};

