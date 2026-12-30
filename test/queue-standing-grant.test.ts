// F-185-T34 (owner 2026-12-16 "make queue B run without a card each batch"; 2026-12-17 "queue request, not per job"),
// F-268 (owner 2026-12-23 "work has to be done, dont need auth card"): the owner's Save of a queue is its approval; each
// next batch of that queue starts and each of its jobs' PRs opens with no card, every start and push still its own Ledger
// action approved with source 'grant:<id>' and never delivered.
// Across the join: a real Store (ledger, gate, executors, queue tables, CodingJobs with a fake agent that commits in
// its real worktree), the QueueSupervisor wired to it as the service wires it over RPC, a bare origin and a fake PR
// opener. Invented steps and repositories only; nothing reaches GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs, type CodingPrProposal } from '../src/coding-job-runner.ts';
import { protectedPushFiles, type CodingJobAgentOutput } from '../src/coding-job.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { changeQueueAgent, DEFAULT_QUEUE_RUNNER, type QueueRun, type RunnerChoice } from '../src/queue-runs.ts';
import { queueTerms } from '../src/queue-setting.ts';
import { QueueStore } from '../src/queue-store.ts';
import { RpcFault } from '../src/rpc.ts';
import { waitingJobCards } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';
import type { AllowanceSnapshot } from '../src/usage-allowance.ts';

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';
const A3 = 'alpha:F-001-T03';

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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

const ok: CodingJobAgentOutput = { testPassed: true, testSummary: 'checks pass', tokens: 1, costUsd: 0 };

const dirs: string[] = [];
const stores: Store[] = [];
// Held fake agents are let go and their jobs settled before the stores close.
const releases: (() => void)[] = [];
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  for (const s of stores) for (const j of s.codingJobs?.list() ?? []) await s.codingJobs!.settled(j.jobId);
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Row {
  tool: string;
  args: Record<string, unknown>;
  decision: string | null;
  source: string | null;
  approvalId: string;
}

function setup(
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
    /** B-651-T05: what GitHub says of the repository (`visibility`) and of the open PRs of a branch; default: nothing. */
    github?: { visibility: string; drafts: boolean[] };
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
const pressed = (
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
const ownerSaves = (h: ReturnType<typeof setup>) => {
  const seen = h.store.forecastSettings().get();
  const { queues = 1, runs = [] } = seen;
  const save = pressed(
    h.store,
    Array.from({ length: queues }, (_, i) => i + 1),
  );
  const { approved } = h.store.saveQueueSetting({ queues, runs, seen, save }, 'page');
  assert.ok(approved.length, 'the Save approves a queue');
};

/** The owner allows the queue: his Save (F-268), where a queue card was approved before. */
const approveAllow = ownerSaves;

// B-447-T03: after a coverBatch refusal the batch asks with the owner's card: made through the gate as the
// supervisor's act makes it, it waits for the owner, neither approved nor covered by the grant.
const askWithCard = (h: ReturnType<typeof setup>, card: StartBatchCard) => {
  const sortie = h.store.ledger.openSortie('owner', `Q-0${card.queue} batch ${card.batch}`, 'trusted');
  const r = h.store.runAction(sortie, { tool: 'queue.start_batch', stage: 'production', args: { ...card } });
  assert.ok(r.approvalId, `the owner's card was made: ${r.reason ?? ''}`);
  const row = h.rows().find((x) => x.approvalId === r.approvalId)!;
  assert.equal(row.decision, null, 'the card waits for the owner');
  assert.equal(row.source, null, 'no grant approved it');
};

describe(
  'F-185-T34 one queue approval: batches start and PRs open with no card each',
  { skip: process.platform === 'win32' },
  () => {
    it('the join: grant → batch 1 and its push with no card → batch 2 with no card → Pause, Stop and Resume ask nothing', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      // Nothing starts before the owner's Save, and no card asks for it.
      assert.deepEqual(h.rows(), []);
      assert.match(h.supervisor.status()[0]!.wait ?? '', /waits for your Save/);
      assert.deepEqual(h.supervisor.status()[0]!.causes, ['needs-save']);
      assert.equal(h.agents.length, 0);
      ownerSaves(h);
      const grant = h.grantId();
      assert.ok(grant, 'the queue grant is approved');

      // Batch 1 starts with no card: its start card is its own Ledger action, approved by the grant, never pending.
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the step started');
      const starts = h.of('queue.start_batch');
      assert.equal(starts.length, 1);
      assert.equal(starts[0]!.decision, 'approve');
      assert.equal(starts[0]!.source, `grant:${grant}`);
      // Its job's push went through coding.push_pr, bound to the grant: pushed and opened, no card.
      const pushes = h.of('coding.push_pr');
      assert.equal(pushes.length, 1);
      assert.equal(pushes[0]!.decision, 'approve');
      assert.equal(pushes[0]!.source, `grant:${grant}`);
      assert.equal(h.opened.length, 1, 'the PR opened');
      assert.match(git(h.origin, 'branch', '--list', 'coding/*'), /coding\/f-001-t01-/, 'the branch was pushed');
      assert.deepEqual(h.pending(), [], 'no card at all');

      // Batch 1 done; batch 2 frozen: it starts with no new card.
      h.queues.progress(1, A1, { state: 'done', pr: 1 });
      await h.supervisor.tick();
      h.queues.sweep(1, 'done', '#1');
      h.queues.report(1, 'Landed: #1. Failed: none. Waiting on the owner: none. Next batch: A2, A3.');
      h.queues.freeze(1, [A2, A3]);
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(2);
      assert.equal(h.agents.length, 2, 'batch 2 started');
      assert.equal(h.of('queue.start_batch').length, 2);
      assert.equal(h.of('queue.start_batch')[1]!.source, `grant:${grant}`);
      assert.deepEqual(h.pending(), [], 'still no card');

      // Pause: the running job finishes and its PR opens; nothing more starts. Resume goes on with no card.
      await h.supervisor.control(1, 'pause');
      release();
      await h.settled();
      assert.equal(h.of('coding.push_pr')[1]!.source, `grant:${grant}`);
      assert.equal(h.opened.length, 2, 'its PR opened');
      h.queues.progress(1, A2, { state: 'done', pr: 2 });
      await h.supervisor.tick();
      assert.equal(h.agents.length, 2, 'a paused queue starts nothing');
      const stopped = h.hold();
      await h.supervisor.control(1, 'resume');
      await h.started(3);
      assert.equal(h.agents.length, 3, 'Resume goes on');
      assert.deepEqual(h.pending(), [], 'with no card');

      // Stop ends the running job; Resume starts its step again, with no card.
      await h.supervisor.control(1, 'stop');
      stopped();
      await h.settled();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 3, 'a stopped queue starts nothing');
      await h.supervisor.control(1, 'resume');
      await h.started(4);
      assert.equal(h.agents.length, 4, 'the stopped step starts again');
      assert.equal(h.grantId(), grant, 'on the same approval');
      assert.deepEqual(h.pending(), []);
    });

    // B-436-T13: a batch whose job works, on a remote that, once the job may end, asks a question (a file) and goes on
    // when this process answers, which one that waits for git never does; after 10 s it goes on anyway and says so.
    const askedAfterTheJob = async (onAsked: (h: ReturnType<typeof setup>) => void) => {
      const h = setup();
      const at = (name: string) => join(dirname(h.dbPath), name);
      const [armed, asked, answered, alone] = [at('armed'), at('asked'), at('answered'), at('unanswered')];
      const wait = `i=0; while [ ! -e '${answered}' ]; do i=$((i+1)); [ $i -gt 200 ] && touch '${alone}' && break; sleep 0.05; done`;
      const ask = `if [ -e '${armed}' ]; then touch '${asked}'; ${wait}; fi; git-upload-pack`;
      git(h.repo, 'config', 'remote.origin.uploadpack', ask);
      h.queues.freeze(1, [A1]);
      ownerSaves(h);
      const letGo = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      writeFileSync(armed, '');
      const timer = setInterval(() => {
        if (!existsSync(asked)) return;
        clearInterval(timer);
        onAsked(h);
        writeFileSync(answered, '');
      }, 20);
      releases.push(() => clearInterval(timer));
      letGo();
      await h.settled();
      assert.equal(existsSync(asked), true, 'the remote was asked');
      assert.equal(existsSync(alone), false, 'the process answered while git waited');
      return h;
    };

    it('B-436-T13: this process answers while the remote is asked about a push the grant covers, and the PR opens with no card', async () => {
      const h = await askedAfterTheJob(() => undefined);
      assert.equal(h.opened.length, 1);
      assert.deepEqual(h.pending(), []);
    });

    it('B-436-T13: a queue stopped while the remote is asked pushes nothing by itself: the owner has one card', async () => {
      const h = await askedAfterTheJob((x) => x.queues.setControl(1, 'stopped'));
      assert.equal(h.opened.length, 0);
      assert.deepEqual(
        h.pending().map((r) => r.tool),
        ['coding.push_pr'],
      );
    });

    it('B-436-T13: a second proposal of the same branch while the remote is asked makes no second card or push', async () => {
      const twice: unknown[] = [];
      const h = await askedAfterTheJob((x) => {
        const [job] = x.store.codingJobs!.list();
        const branch = `coding/${job!.jobId}`;
        const args = {
          ...{ worktreePath: `${x.repo}.worktrees/job-${job!.jobId}`, branch, baseBranch: 'main', title: 'again' },
          ...{ body: '', diffSummary: 'again', head: git(x.repo, 'rev-parse', branch).trim() },
        };
        twice.push(x.store.proposeCodingPr({ jobId: job!.jobId, args }));
      });
      await Promise.all(twice);
      assert.equal(twice.length, 1);
      assert.equal(h.of('coding.push_pr').length, 1);
      assert.equal(h.opened.length, 1);
    });

    // B-447-T03: Store.queueCoverBatch refuses what the grant may not cover; nothing is written, so the batch asks
    // with the owner's card.
    it('coverBatch refuses a batch of a paused queue and writes no card', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const grant = h.grantId()!;
      await h.supervisor.tick();
      await h.settled();
      const card = h.of('queue.start_batch')[0]!.args as unknown as StartBatchCard;
      const before = h.rows().length;
      // The Pause as the owner's button makes it.
      h.queues.setControl(1, 'paused');
      const next = { ...card, batch: card.batch + 1 };
      assert.throws(
        () => h.store.queueCoverBatch({ grant, request: 'cover', card: next }),
        /Q-01 is paused or stopped\./,
      );
      assert.equal(h.rows().length, before, 'no card was made or approved');
      assert.equal(h.queues.grants.get(1, card.batch + 1), null, 'no batch grant was claimed');
      askWithCard(h, next);
    });

    it('coverBatch refuses a batch that is not waiting for its start and writes no second card', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const grant = h.grantId()!;
      await h.supervisor.tick();
      await h.settled();
      const card = h.of('queue.start_batch')[0]!.args as unknown as StartBatchCard;
      assert.equal(h.queues.grants.get(1, card.batch)!.state, 'approved', 'the batch already started');
      const before = h.rows().length;
      assert.throws(
        () => h.store.queueCoverBatch({ grant, request: 'cover', card }),
        /batch 1 of Q-01 is not waiting for its start\./,
      );
      // A batch that was never proposed is refused the same way.
      assert.throws(
        () => h.store.queueCoverBatch({ grant, request: 'cover', card: { ...card, batch: card.batch + 1 } }),
        /is not waiting for its start\./,
      );
      assert.equal(h.rows().length, before, 'no second card was made');
      askWithCard(h, { ...card, batch: card.batch + 1 });
    });

    // B-490-T01 (live 2026-12-20): at a service start the nervous process answered queue.coverBatch for queues 4 and 5
    // after the client's 5 s timeout; the batch grants were refused and the queues waited for a save. A timeout's
    // outcome is unknown and a full process queue sent nothing: the next pass covers the batch again, with no save.
    const late = () =>
      new RpcFault(-32001, 'nervous queue.coverBatch timed out after 5000 ms; outcome may be unknown.');
    it('B-490-T01: a coverBatch timeout leaves the batch to be covered again on the next pass, with no save', async () => {
      let calls = 0;
      const h = setup({
        coverBatch: async (store, p) => {
          calls += 1;
          if (calls === 1) throw late();
          return store.queueCoverBatch(p);
        },
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const grant = h.grantId()!;
      await h.supervisor.tick();
      assert.equal(calls, 1, 'the first cover timed out');
      assert.equal(h.agents.length, 0);
      assert.notEqual(h.queues.grants.get(1, 1)?.state, 'refused', 'a timeout does not refuse the batch');
      await h.supervisor.tick();
      await h.settled();
      assert.equal(calls, 2, 'the next pass covered the batch again');
      assert.equal(h.agents.length, 1, 'the step started with no save');
      const starts = h.of('queue.start_batch');
      assert.equal(starts.length, 1);
      assert.equal(starts[0]!.source, `grant:${grant}`, 'still under the queue grant, no card');
      assert.equal(h.pending().length, 0);
    });

    it('B-490-T01: a coverBatch refused by a full process queue is covered again on the next pass', async () => {
      let calls = 0;
      const h = setup({
        coverBatch: async (store, p) => {
          calls += 1;
          if (calls === 1) throw new RpcFault(-32004, 'Process queue is full.');
          return store.queueCoverBatch(p);
        },
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the step started with no save');
    });

    it('F-268: a NERV that stays busy is asked again with growing pauses, at most five minutes, never refused', async () => {
      const calls: number[] = [];
      const t0 = Date.parse('2030-01-08T09:00:00.000Z');
      let minute = 0;
      const h = setup({
        coverBatch: async (store, p) => {
          calls.push(minute);
          if (minute < 20) throw new RpcFault(-32004, 'Process queue is full.');
          return store.queueCoverBatch(p);
        },
      });
      h.setClock(new Date(t0));
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      for (; minute <= 24; minute++) {
        h.setClock(new Date(t0 + minute * 60_000));
        await h.supervisor.tick();
        assert.notEqual(h.queues.grants.get(1, 1)?.state, 'refused');
        if (h.queues.grants.get(1, 1)?.state === 'approved') break;
      }
      await h.settled();
      assert.deepEqual(calls, [0, 1, 3, 7, 12, 17, 22]);
      assert.equal(h.agents.length, 1, 'the step started with no save and no card');
      assert.deepEqual(h.pending(), []);
    });

    // Live 2026-12-23: queues 2, 3 and 4 stood since the evening before with exactly this row, and after NERV's restart
    // the River said "stuck since" the restart. The owner approved nothing, so one Save starts them, with no card.
    it('F-268: a queue whose old card NERV itself refused says since when it stands, and one Save starts it', async () => {
      const h = setup();
      const refused = '2030-01-08T21:27:00.000Z';
      h.setClock(new Date('2030-01-08T21:26:00.000Z'));
      h.queues.freeze(1, [A1], new Date('2030-01-08T20:00:00.000Z'));
      h.store.db
        .prepare(
          "INSERT INTO queue_standing(id, queue, runner, model, state, reason, created, decided) VALUES('old', 1, 'claude', 'default', 'refused', 'no card: Process queue is full.', ?, ?)",
        )
        .run(refused, refused);
      h.setClock(new Date('2030-01-09T09:16:00.000Z'));
      h.restart();
      await h.supervisor.tick();
      const [health] = h.supervisor.health();
      assert.deepEqual([health!.state, health!.since, health!.causes], ['idle', refused, ['needs-save']]);
      assert.deepEqual(h.rows(), [], 'no card');
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1);
      assert.deepEqual(h.pending(), []);
    });

    for (const reason of [
      'no card: Process queue is full.',
      'no card: nervous actions.run timed out after 5000 ms; outcome may be unknown.',
    ])
      it(`F-268: a batch NERV itself refused before its restart goes on by itself (${reason})`, async () => {
        const h = setup();
        h.queues.freeze(1, [A1]);
        ownerSaves(h);
        const grants = h.queues.grants;
        const b = h.queues.current(1)!;
        grants.propose(1, 1, b.frozen, [{ step: A1, repo: 'alpha', runner: 'claude', model: 'default' }]);
        grants.refuse(1, 1, reason, new Date(Date.now() - 60_000));
        h.restart();
        await h.supervisor.tick();
        await h.settled();
        assert.equal(h.agents.length, 1);
        assert.deepEqual(h.pending(), []);
      });

    it('B-490-T01: a timed-out coverBatch that did run starts its batch once', async () => {
      let calls = 0;
      const h = setup({
        coverBatch: async (store, p) => {
          calls += 1;
          const out = store.queueCoverBatch(p);
          if (calls === 1) throw late();
          return out;
        },
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.of('queue.start_batch').length, 1, 'one start card, approved by the grant');
      assert.equal(h.agents.length, 1, 'the step started once');
    });

    it('B-490-T01: any other coverBatch error still refuses the batch until a save', async () => {
      const h = setup({
        coverBatch: async () => {
          throw new Error('Q-01 is paused or stopped.');
        },
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.queues.grants.get(1, 1)?.state, 'refused');
      assert.equal(h.agents.length, 0);
    });

    // B-490-T02 (live 2026-12-20): a batch grant refused by a coverBatch timeout before B-490-T01 was installed keeps
    // that refusal ('no card: … timed out …') and waited for a save; queue 5 stayed so after a count change that ended
    // its queue grant, since the save was spent on the new queue card. The service started after the refusal tries such
    // a grant again, once; a refusal written by this service is not tried again.
    const refusedByOldTimeout = async (failAgain: boolean) => {
      let calls = 0;
      const h = setup({
        coverBatch: async (store, p) => {
          calls += 1;
          // As the code before B-490-T01 stored it: any coverBatch error refused the batch with its text.
          if (calls === 1 || failAgain)
            throw new Error('nervous queue.coverBatch timed out after 5000 ms; outcome may be unknown.');
          return store.queueCoverBatch(p);
        },
      });
      const t0 = new Date();
      h.setClock(t0);
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      assert.equal(h.queues.grants.get(1, 1)?.state, 'refused');
      assert.match(h.queues.grants.get(1, 1)!.reason!, /^no card: nervous queue\.coverBatch timed out/);
      h.setClock(new Date(t0.getTime() + 60_000));
      h.restart();
      return { h, calls: () => calls };
    };

    it('B-490-T02: a batch refused by a coverBatch timeout before this service started is covered again', async () => {
      const { h, calls } = await refusedByOldTimeout(false);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(calls(), 2, 'covered again with no save');
      assert.equal(h.agents.length, 1, 'the step started');
    });

    it('B-490-T02: it is tried again once: the same refusal written by this service waits for a save', async () => {
      const { h, calls } = await refusedByOldTimeout(true);
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(calls(), 2, 'one more cover, then no more');
      assert.equal(h.queues.grants.get(1, 1)?.state, 'refused');
      assert.equal(h.agents.length, 0);
    });

    it('the grant is bound to the queue’s runner and model: a change without a Save ends it, and nothing starts', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      ownerSaves(h);
      const first = h.grantId();
      h.setRunner({ runner: 'codex', model: 'default' });
      await h.supervisor.tick();
      assert.equal(h.agents.length, 0, 'no batch starts on a grant for another runner');
      assert.equal(h.grantId(), undefined);
      const ended = h.store.db.prepare('SELECT state FROM queue_standing WHERE id = ?').get(first!) as {
        state: string;
      };
      assert.equal(ended.state, 'ended');
      assert.deepEqual(h.supervisor.status()[0]!.causes, ['needs-save']);
      assert.deepEqual(h.pending(), []);
    });

    it('F-185-T33, F-268: Change agent… is one Save: the running job goes on and its PR opens; the next start names the new runner', async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 1, runs: [{ runner: 'claude', model: 'default', start: 'now' }] });
      h.queues.freeze(1, [A1]);
      ownerSaves(h);
      const first = h.grantId();
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1, 'batch 1 runs under the claude grant');

      // The ⋯ menu's Save, as the page sends it.
      const seen = h.store.forecastSettings().get();
      const next = changeQueueAgent(seen, 1, 'codex', 'default', Date.now());
      const { approved } = h.store.saveQueueSetting({ queues: 1, runs: next.runs!, seen, save: [] }, 'page');
      assert.deepEqual(approved, [1]);
      await h.supervisor.settingsSaved(true);
      const second = h.grantId();
      assert.notEqual(second, first, 'a new approval');
      const running = h.store.codingJobs!.list();
      assert.deepEqual(
        running.map((j) => j.state),
        ['running'],
        'the running job was not stopped',
      );

      release();
      await h.settled();
      assert.equal(h.of('coding.push_pr').length, 1, 'the job reached its push');
      assert.equal(h.of('coding.push_pr')[0]!.source, `grant:${first}`, 'approved as its start was');
      assert.equal(h.opened.length, 1, 'its PR opened');

      h.queues.progress(1, A1, { state: 'done', pr: 1 });
      await h.supervisor.tick();
      h.queues.sweep(1, 'done', '#1');
      h.queues.report(1, 'Landed: #1. Failed: none. Waiting on the owner: none. Next batch: A2.');
      h.queues.freeze(1, [A2]);
      h.hold();
      await h.supervisor.tick();
      const start = h.of('queue.start_batch').at(-1)!;
      assert.equal(start.source, `grant:${second}`);
      assert.deepEqual(
        (start.args as unknown as StartBatchCard).steps.map((x) => x.runner),
        ['codex'],
      );
      assert.deepEqual(h.pending(), [], 'no card');
    });

    it('F-268: a step whose task file names another runner runs on the queue’s', async () => {
      const h = setup({
        nodes: [
          node(A1, { runner: 'claude-sdk' } as Partial<WorkGraphNode>),
          node(A2, { runner: 'opencode-local' } as Partial<WorkGraphNode>),
        ],
      });
      h.queues.freeze(1, [A1, A2]);
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const [start] = h.of('queue.start_batch');
      assert.deepEqual(
        (start!.args as unknown as StartBatchCard).steps.map((x) => [x.runner, x.model]),
        [
          ['claude', 'default'],
          ['claude', 'default'],
        ],
      );
      assert.equal(h.agents.length, 1);
      assert.deepEqual(h.pending(), []);
    });

    it('F-268: a restart asks nothing, and with no end set the queue still works a day later', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      ownerSaves(h);
      h.setClock(new Date(Date.now() + 25 * 3_600_000));
      h.restart();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1);
      assert.deepEqual(h.pending(), []);
    });

    it('its end time ends it: the covered batch takes no more steps and, the queue’s run over, nothing asks again', async () => {
      const h = setup();
      const at = Date.now() + 3_600_000;
      h.store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude', model: 'default', start: 'now', until: { at } }],
      });
      h.queues.freeze(1, [A1, A2]);
      ownerSaves(h);
      h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1);
      h.setClock(new Date(at + 1000));
      await h.supervisor.tick();
      const g = h.queues.grants.get(1, 1)!;
      assert.equal(g.state, 'interrupted', 'the covered batch takes no more steps');
      assert.equal(h.grantId(), undefined);
      assert.equal(h.pending().length, 0);
      assert.equal(h.supervisor.status()[0]!.wait, "the queue's end passed: nothing more starts");
      assert.equal(h.agents.length, 1, 'no second step started');
    });

    it('B-441-T07: a grant whose step limit is used up is named as the approval limit in the queue health, not other', async () => {
      const h = setup();
      h.store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude', model: 'default', start: 'now', until: { steps: 1 } }],
      });
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the one step the grant allows started');
      h.queues.progress(1, A1, { state: 'done', pr: 1 });
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 1, 'no second step starts');
      const [health] = h.supervisor.health();
      assert.deepEqual(health!.causes, ['approval-limit']);
      assert.match(health!.action!, /save the queue/);
    });

    it('a push outside the grant asks: a job outside a queue, and a branch or worktree not the job’s own', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const covered = h.of('coding.push_pr')[0]!;
      assert.equal(covered.source?.startsWith('grant:'), true);
      // A job the owner started himself, outside any queue, while the queue's grant is live: its card waits.
      const sortie = h.store.ledger.openSortie('owner', 'job', 'trusted');
      const { jobId } = h.store.codingJobs!.start({ repoId: 'alpha', agent: 'claude', prompt: 'work' }, sortie);
      await h.store.codingJobs!.settled(jobId);
      const outside = h.of('coding.push_pr').find((r) => String(r.args.branch).endsWith(jobId))!;
      assert.equal(outside.decision, null);
      // The queue job's id with another branch, or another worktree: not covered.
      const queueJob = h.queues.grants.jobs(1, 1)[0]!.jobId;
      const args = covered.args as unknown as CodingPrProposal['args'];
      const id1 = h.store.proposeCodingPr({ jobId: queueJob, args: { ...args, branch: 'main' } });
      const id2 = h.store.proposeCodingPr({
        jobId: queueJob,
        args: { ...args, worktreePath: join(h.repo, '..', 'elsewhere', `job-${queueJob}`) },
      });
      for (const id of [id1, id2]) {
        const r = h.rows().find((x) => x.approvalId === id)!;
        assert.equal(r.decision, null, 'the card waits for the owner');
      }
      assert.equal(h.opened.length, 1, 'only the covered push opened a PR');
    });

    it('queue.startStep refuses a covered batch whose grant is no longer approved', async () => {
      const h = setup();
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      h.hold();
      await h.supervisor.tick();
      const g = h.queues.grants.get(1, 1)!;
      h.store.db.prepare("UPDATE queue_standing SET state = 'ended'").run();
      h.store.db.prepare("UPDATE queue_jobs SET state = 'ended'").run();
      assert.throws(
        () => h.store.queueStartStep({ queue: 1, batch: 1, step: A2, approval: g.approval! }),
        /queue grant/,
      );
    });

    // Security review of #1888 (findings 2 to 8), each test committed failing before its fix.
    it('review 2: a Stop from another connection cannot land between the push check and its approval', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const other = new DatabaseSync(h.dbPath);
      const otherQueues = new QueueStore(other);
      let stopLanded = false;
      const grants = h.queues.grants;
      const check = grants.pushCover.bind(grants);
      grants.pushCover = (...args: Parameters<typeof check>) => {
        const out = check(...args);
        try {
          otherQueues.setControl(1, 'stopped');
          stopLanded = true;
        } catch {
          // locked: the check and its use are one transaction
        }
        return out;
      };
      await h.supervisor.tick();
      await h.settled();
      grants.pushCover = check;
      other.close();
      const push = h.of('coding.push_pr')[0]!;
      assert.ok(!(stopLanded && push.decision === 'approve'), 'a push approved by a grant the Stop had already ended');
    });

    // Re-review of #1888: the ledger grant of a covered push lives 60 s, so a restart after longer finds it expired.
    const crashBeforePush = async (h: ReturnType<typeof setup>, stop = false) => {
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const decide = h.store.decide.bind(h.store);
      h.store.decide = ((id: string, d: never, source?: string) => {
        if (source?.startsWith('grant:') && h.of('coding.push_pr').some((r) => r.approvalId === id))
          throw new Error('crash before the push');
        return decide(id, d, source);
      }) as typeof h.store.decide;
      await h.supervisor.tick();
      await h.settled();
      h.store.decide = decide;
      assert.equal(h.opened.length, 0, 'the crash left the approved push unexecuted');
      assert.equal(h.of('coding.push_pr')[0]!.decision, 'approve');
      if (stop) await h.supervisor.control(1, 'stop');
      // The restart comes more than a minute later: the push's ledger grant has expired.
      h.store.db
        .prepare(
          "UPDATE grants SET expires = '2000-01-01T00:00:00.000Z' WHERE action_id IN (SELECT id FROM actions WHERE tool = 'coding.push_pr')",
        )
        .run();
      const push = h.of('coding.push_pr')[0]!;
      stores.splice(stores.indexOf(h.store), 1);
      h.store.close();
      const restarted = new Store(h.dbPath);
      stores.push(restarted);
      const opened: string[] = [];
      restarted.codingPrOpener = (o) => {
        opened.push(o.branch);
        return 'https://example.invalid/alpha/pull/9';
      };
      const notices = () =>
        (
          restarted.db.prepare("SELECT message FROM deliveries WHERE kind = 'coding_job'").all() as {
            message: string;
          }[]
        ).filter((r) => r.message.includes('queue grant'));
      // The crash itself already told the owner once (its PR did not open); only what the start adds counts here.
      const before = notices().length;
      return { restarted, opened, push, told: () => notices().length - before };
    };

    it('review 3: a covered push whose executor never ran (a crash) runs on the next start, once, its grant expired', async () => {
      const h = setup();
      const { restarted, opened, told } = await crashBeforePush(h);
      restarted.resumeGrantPushes();
      restarted.resumeGrantPushes();
      assert.equal(opened.length, 1, 'the PR opened once');
      assert.equal(told(), 0, 'nothing more to tell the owner');
    });

    it('B-576: after that the old card never says that nothing ran', async () => {
      const h = setup();
      const { restarted, opened, push } = await crashBeforePush(h);
      restarted.resumeGrantPushes();
      assert.equal(opened.length, 1);
      assert.throws(() => restarted.decide(push.approvalId!, 'approve', 'dashboard'), {
        message:
          /^NERV did nothing with this answer: your approval of coding\.push_pr had been withdrawn\. .* newer ones for the same work\.$/,
      });
      assert.equal(opened.length, 1);
    });

    it('review 3: a Stop from another connection between the resume check and its approval pushes nothing', async () => {
      const h = setup();
      const { restarted, opened, told } = await crashBeforePush(h);
      const other = new DatabaseSync(h.dbPath);
      const otherQueues = new QueueStore(other);
      const grants = restarted.queues().grants;
      const live = grants.coversPr.bind(grants);
      let tried = false;
      let stopped = false;
      grants.coversPr = ((...args: Parameters<typeof live>) => {
        const out = live(...args);
        // The owner's Stop tries to commit right after the first check. Inside the resume's write transaction it is
        // locked out and lands after; outside one it lands between the check and the approval.
        if (!tried) {
          tried = true;
          try {
            otherQueues.setControl(1, 'stopped');
            stopped = true;
          } catch {
            // locked: the check and the approval are one transaction
          }
        }
        return out;
      }) as typeof grants.coversPr;
      restarted.resumeGrantPushes();
      grants.coversPr = live;
      other.close();
      assert.equal(tried, true);
      if (stopped) {
        assert.equal(opened.length, 0, 'no push under a grant the Stop ended');
        assert.equal(told(), 1, 'the owner is told once');
      } else assert.equal(opened.length, 1, 'the Stop waited: the push ran once under the grant that still held');
    });

    it('review 3: a crashed covered push whose queue grant ended is told once and can get a card again', async () => {
      const h = setup();
      const { restarted, opened, push, told } = await crashBeforePush(h, true);
      restarted.resumeGrantPushes();
      restarted.resumeGrantPushes();
      assert.equal(opened.length, 0, 'nothing pushed on an ended grant');
      assert.equal(told(), 1, 'told once');
      const args = push.args as unknown as CodingPrProposal['args'];
      const again = await restarted.proposeCodingPr({ jobId: String(args.branch).slice('coding/'.length), args });
      assert.ok(again, 'the branch gets a new card');
      const card = restarted.db.prepare('SELECT decision FROM approvals WHERE id = ?').get(again) as {
        decision: string | null;
      };
      assert.equal(card.decision, null, 'the new card waits for the owner');
    });

    it('B-450: a covered push tells the job as done, with its queue and the PR it opened', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the PR opened');
      assert.deepEqual(
        h.notices().map((n) => [n.outcome, n.queue, n.prUrl]),
        [['done', 1, 'https://example.invalid/alpha/pull/1']],
      );
    });

    it('B-436-T03: a covered push that could not begin holds its step until the restart that runs it, once', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      const decide = h.store.decide.bind(h.store);
      h.store.decide = ((id: string, d: never, source?: string) => {
        if (source?.startsWith('grant:') && h.of('coding.push_pr').some((r) => r.approvalId === id))
          throw new Error('disk I/O error');
        return decide(id, d, source);
      }) as typeof h.store.decide;
      await h.supervisor.tick();
      await h.settled();
      h.store.decide = decide;
      assert.match(h.notices()[0]!.summary!, /disk I\/O error/, 'the owner reads why');
      const held = () => [...waitingJobCards(h.store.db, new Date()).keys()];
      assert.equal(held().length, 1, 'its approval still stands, so no second job starts the step');
      h.store.resumeGrantPushes();
      h.store.resumeGrantPushes();
      assert.equal(h.opened.length, 1, 'the restart opens the PR once');
      assert.deepEqual(held(), []);
    });

    it('B-450 review: a push whose answer rejects still writes the job line, as failed', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const decide = h.store.decide.bind(h.store);
      h.store.decide = ((id: string, d: never, source?: string) =>
        source?.startsWith('grant:') && h.of('coding.push_pr').some((r) => r.approvalId === id)
          ? { decision: 'approve', pending: Promise.reject(new Error('gh went away')) }
          : decide(id, d, source)) as typeof h.store.decide;
      await h.supervisor.tick();
      await h.settled();
      await new Promise((r) => setTimeout(r, 50));
      h.store.decide = decide;
      const notices = h.notices();
      assert.deepEqual(
        notices.map((n) => n.outcome),
        ['failed'],
      );
      assert.match(notices[0]!.summary!, /gh went away/);
      const line = h.store.inboxPage(0, 20).items.find((i) => i.notice)!.message;
      assert.match(
        line,
        /^Coding job f-001-t01-.* completed: agent reports success.*Its PR under a queue grant did not open/,
      );
    });

    it(
      'B-516-T02: a covered push whose step another PR did opens nothing, and the job line names that PR',
      {
        skip: process.platform === 'win32',
      },
      async () => {
        const h = setup();
        h.queues.freeze(1, [A1]);
        await h.supervisor.tick();
        ownerSaves(h);
        const bin = join(dirname(h.dbPath), 'other-pr-bin');
        mkdirSync(bin);
        const other = [
          {
            number: 645,
            url: 'https://github.com/voidbrain/alpha/pull/645',
            title: 'F-001-T01: done',
            state: 'OPEN',
            headRefName: 'x',
            files: [],
            mergeCommit: null,
          },
        ];
        writeFileSync(
          join(bin, 'gh'),
          `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(other))});\n`,
        );
        chmodSync(join(bin, 'gh'), 0o755);
        const path = process.env.PATH;
        process.env.PATH = bin + delimiter + path;
        try {
          await h.supervisor.tick();
          await h.settled();
        } finally {
          process.env.PATH = path;
        }
        assert.equal(h.opened.length, 0, 'no PR opened');
        const [notice] = h.notices();
        assert.equal(notice!.outcome, 'failed');
        assert.match(notice!.summary!, /PR #645/);
        assert.doesNotMatch(notice!.summary!, /from the job view/, 'opening it again would be refused too');
      },
    );

    it('B-450 review: a restart during the push still writes the job line, with the PR it opens on resume', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      // The service stops while the push runs: its executor never answers here.
      const decide = h.store.decide.bind(h.store);
      h.store.decide = ((id: string, d: never, source?: string) =>
        source?.startsWith('grant:') && h.of('coding.push_pr').some((r) => r.approvalId === id)
          ? { decision: 'approve', pending: new Promise(() => {}) }
          : decide(id, d, source)) as typeof h.store.decide;
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 0);
      assert.deepEqual(h.notices(), [], 'no line before the push answers');
      stores.splice(stores.indexOf(h.store), 1);
      h.store.close();
      const restarted = new Store(h.dbPath);
      stores.push(restarted);
      restarted.codingPrOpener = () => 'https://example.invalid/alpha/pull/9';
      restarted.resumeGrantPushes();
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(
        h.notices(restarted).map((n) => [n.outcome, n.queue, n.prUrl]),
        [['done', 1, 'https://example.invalid/alpha/pull/9']],
      );
      restarted.resumeGrantPushes();
      assert.equal(h.notices(restarted).length, 1, 'told once');
    });

    it('review 4: covered starts and pushes put no card in the inbox', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.of('coding.push_pr')[0]!.decision, 'approve');
      const delivered = h.store.db
        .prepare(
          'SELECT x.tool FROM approval_deliveries d JOIN approvals a ON a.id = d.approval_id JOIN actions x ON x.id = a.action_id',
        )
        .all() as { tool: string }[];
      assert.deepEqual(
        delivered.map((r) => r.tool),
        [],
      );
    });

    it('review 6: a run of N steps gets a grant for N steps; it ends when they are done and asks no more', async () => {
      const h = setup();
      h.store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude', model: 'default', start: 'now', until: { steps: 1 } }],
      });
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the one step’s PR opened under the grant');
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 1, 'no second step starts');
      assert.equal(h.grantId(), undefined, 'the grant ended');
      assert.deepEqual(h.pending(), [], 'no new queue card');
    });

    it('review 7, F-268: a queue above the count loses its grant; the PR of the job it started opens', async () => {
      // The count's least is 1, so queue 2 is the one that drops above it.
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(2, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1, 'Q-02 started under its grant');
      h.store.forecastSettings().save({ queues: 1 });
      release();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the PR opened');
      await h.supervisor.tick();
      assert.equal(h.queues.grants.standing(2)?.state, 'ended', 'the grant ended');
    });
  },
);

describe(
  'B-447-T01 a push under a standing approval whose diff touches .github/ asks with the reason',
  { skip: process.platform === 'win32' },
  () => {
    it('a job that edits a workflow: its push falls back to a card naming the reason, and opens no PR', async () => {
      const h = setup({ agentFile: '.github/workflows/ci.yml' });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const push = h.of('coding.push_pr')[0]!;
      assert.equal(push.decision, null, 'the push waits for the owner');
      assert.equal(h.opened.length, 0, 'no PR opened');
      const card = h.store.db.prepare('SELECT card FROM approvals WHERE id = ?').get(push.approvalId) as {
        card: string;
      };
      assert.match(card.card, /standing approval/i, 'the card names why it asks');
      assert.match(card.card, /\.github\//, 'and the path');
    });

    it('F-268-T04: only that step waits: the next step starts and opens its PR meanwhile', async () => {
      const options = { agentFile: '.github/workflows/ci.yml' };
      const h = setup(options);
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.of('coding.push_pr')[0]!.decision, null, 'the first push waits for the owner');
      options.agentFile = 'b.txt';
      for (let i = 0; i < 3; i++) {
        await h.supervisor.tick();
        await h.settled();
      }
      assert.deepEqual(
        h.queues.grants.jobs(1, 1).map((j) => j.step),
        [A1, A2],
      );
      assert.deepEqual(
        h.of('coding.push_pr').map((r) => r.decision),
        [null, 'approve'],
        'the first push still waits, the second needed no card',
      );
      assert.equal(h.opened.length, 1, 'the second step opened its PR');
    });

    // The repository's guard and harness files: .harness.json itself, the files it lists as copied, forked or adapted
    // (the guard among them), and .claude/settings.json, where the guard's agent adapter is wired.
    const harness = JSON.stringify({
      copied: { 'tools/guard.mjs': 'core/tools/guard.mjs' },
      forked: { 'tools/forked-check.mjs': 'core/tools/forked-check.mjs' },
      adapted: { 'AGENTS.md': 'core/AGENTS.md' },
    });
    const asks = async (h: ReturnType<typeof setup>, path: string) => {
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const push = h.of('coding.push_pr')[0]!;
      assert.equal(push.decision, null, `the push touching ${path} waits for the owner`);
      assert.equal(h.opened.length, 0, 'no PR opened');
      const card = h.store.db.prepare('SELECT card FROM approvals WHERE id = ?').get(push.approvalId) as {
        card: string;
      };
      assert.match(card.card, /standing approval/i, 'the card names why it asks');
      assert.ok(card.card.includes(path), `and the path ${path}`);
    };
    for (const path of [
      '.github/dependabot.yml',
      '.harness.json',
      '.claude/settings.json',
      'tools/guard.mjs',
      'tools/forked-check.mjs',
      'AGENTS.md',
      // B-493-T16: agy runs the hooks in these on the host, outside its sandbox.
      '.agents/hooks.json',
    ])
      it(`a job that edits ${path}: its push asks the owner`, async () => {
        await asks(setup({ agentFile: path, baseFiles: { '.harness.json': harness } }), path);
      });
    // Owner 2026-12-26: "didnt we say no auth req for jobs since i launched queues": 13 of that day's 20 cards were for these.
    it('B-447-T08 the documents people read never ask, though the harness lists them; the agents’ rules still do', () => {
      const lists = JSON.stringify({
        adapted: [
          'README.md',
          'docs/STYLE-GUIDE.md',
          'docs/DESIGN.md',
          'AGENTS.md',
          'CLAUDE.md',
          'docs/agents/areas.md',
        ],
        copied: { 'tools/guard.mjs': '0' },
        forked: { 'docs/agents/angular.md': '0' },
      });
      assert.deepEqual(
        protectedPushFiles(['README.md', 'docs/STYLE-GUIDE.md', 'docs/DESIGN.md', 'src/a.ts'], lists),
        [],
      );
      const rules = ['AGENTS.md', 'CLAUDE.md', 'docs/agents/areas.md', 'docs/agents/angular.md', 'tools/guard.mjs'];
      assert.deepEqual(protectedPushFiles(['docs/STYLE-GUIDE.md', ...rules], lists), rules);
      // Only those exact paths.
      const near = JSON.stringify({ adapted: ['docs/audits/README.md', '.github/README.md', 'readme.md'] });
      assert.deepEqual(protectedPushFiles(['docs/audits/README.md', '.github/README.md', 'readme.md'], near), [
        'docs/audits/README.md',
        '.github/README.md',
        'readme.md',
      ]);
    });
    it('B-493-T16 lists every folder agy may read hooks from, at any depth and in any letter case, and the name itself', () => {
      const agy = [
        '.agent/hooks.json',
        '_agents/plugins/x/plugin.json',
        '_agent/a',
        '.AGENTS/hooks.json',
        // APFS reads the long s as an s.
        '.agent\u017f/hooks.json',
        'packages/one/.agents/hooks.json',
        // A link or a submodule.
        '.agents',
      ];
      const others = ['docs/agents/areas.md', 'agents/a.ts', '.agentsrc', 'my_agents/a', 'src/_agents.ts'];
      assert.deepEqual(protectedPushFiles([...others, ...agy], null), agy);
    });
    it('a job that edits a harness file with no .harness.json on main: .harness.json it adds asks', async () => {
      await asks(setup({ agentFile: '.harness.json' }), '.harness.json');
    });
    it('a job that moves a workflow out of .github/: its push asks, naming the old path', async () => {
      await asks(
        setup({
          baseFiles: { '.github/workflows/ci.yml': 'on: push\n' },
          agentMove: ['.github/workflows/ci.yml', 'ci.yml'],
        }),
        '.github/workflows/ci.yml',
      );
    });
    it('a job that moves its local copy of main past its workflow edit: the edit still asks', async () => {
      await asks(setup({ agentFile: '.github/workflows/ci.yml', agentForgeBase: true }), '.github/workflows/ci.yml');
    });
    it('B-447-T07 a base branch missing on the remote: the push waits for the owner and the card names why', async () => {
      const h = setup({ baseGoneFromRemote: true });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const push = h.of('coding.push_pr')[0]!;
      assert.equal(push.decision, null, 'the push waits for the owner');
      assert.equal(h.opened.length, 0, 'no PR opened');
      const card = h.store.db.prepare('SELECT card FROM approvals WHERE id = ?').get(push.approvalId) as {
        card: string;
      };
      assert.match(card.card, /standing approval/i, 'the card names why it asks');
      assert.match(card.card, /could not be checked/, 'and that the files could not be checked');
    });
    // B-651-T05 (owner 2026-12-30, "yes open draft without asking"): files the harness lists open a draft with no card.
    const github = { visibility: 'public', drafts: [] as boolean[] };
    const pushes = async (h: ReturnType<typeof setup>) => {
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      return h.of('coding.push_pr')[0]!;
    };
    for (const path of ['tools/guard.mjs', 'tools/forked-check.mjs', 'AGENTS.md'])
      it(`B-651-T05 a job that edits ${path}: its pull request opens as a draft with no card`, async () => {
        const h = setup({ agentFile: path, baseFiles: { '.harness.json': harness }, github });
        const push = await pushes(h);
        assert.equal(push.decision, 'approve');
        assert.match(String(push.source), /^grant:/);
        assert.equal(push.args.draft, true, 'the approved push itself says draft');
        assert.deepEqual(
          h.opened.map((o) => o.draft),
          [true],
        );
      });
    it('B-651-T05 the draft holds also where the job moved the local copy of main, which would hide its files', async () => {
      const h = setup({
        agentFile: 'tools/guard.mjs',
        baseFiles: { '.harness.json': harness },
        agentForgeBase: true,
        github,
      });
      assert.equal((await pushes(h)).decision, 'approve');
      assert.deepEqual(
        h.opened.map((o) => o.draft),
        [true],
      );
    });
    const lists = JSON.stringify({
      copied: ['tools/guard.mjs', 'docs/archive/README.md', '.github/x.yml', 'package-lock.json'],
    });
    for (const [what, files, says] of [
      ['a workflow beside it', ['tools/guard.mjs', '.github/workflows/ci.yml'], github],
      ['a listed file in .github/', ['.github/x.yml'], github],
      ['.harness.json beside it', ['tools/guard.mjs', '.harness.json'], github],
      ['.claude/settings.json beside it', ['tools/guard.mjs', '.claude/settings.json'], github],
      ['a folder of agy beside it', ['tools/guard.mjs', 'one/.agents/hooks.json'], github],
      ['a listed file that lands unread as a record', ['tools/guard.mjs', 'docs/archive/README.md'], github],
      ['a listed lockfile', ['package-lock.json'], github],
      ['a repository that may have no drafts', ['tools/guard.mjs'], { ...github, visibility: 'private' }],
      ['a branch whose pull request is no draft', ['tools/guard.mjs'], { ...github, drafts: [false] }],
      ['a GitHub that does not answer', ['tools/guard.mjs'], undefined],
    ] as const)
      it(`B-651-T05 still asks: ${what}`, async () => {
        const h = setup({
          agentCommits: [Object.fromEntries(files.map((f) => [f, 'b\n']))],
          baseFiles: { '.harness.json': lists },
          ...(says ? { github: says } : {}),
        });
        const push = await pushes(h);
        assert.equal(push.decision, null, 'the push waits for the owner');
        assert.deepEqual(h.opened, []);
      });

    it('a file the harness does not list still pushes under the standing approval', async () => {
      const h = setup({ baseFiles: { '.harness.json': harness } });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const push = h.of('coding.push_pr')[0]!;
      assert.equal(push.decision, 'approve', 'covered by the standing approval');
      assert.equal(h.opened.length, 1, 'its PR opened');
    });
  },
);

describe('B-447-T06 an unsandboxed queue asks', { skip: process.platform === 'win32' }, () => {
  // B-447-T06 (owner B-447-T04 "2 B"): a queue whose runner is opencode-local (unsandboxed) is not covered by a standing
  // approval: its batch waits on its own start card, which names why; a queue on another runner needs none.
  it('an opencode-local queue asks with its own start card that names why', async () => {
    const h = setup({ runner: { runner: 'opencode-local', model: 'default' } });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const card = h.pending().find((r) => r.tool === 'queue.start_batch');
    assert.ok(card, 'the batch waits on its own start card');
    const request = h.requests.find((r) => r.tool === 'queue.start_batch')!.request;
    assert.match(request, /opencode-local runs unsandboxed: it asks with its own cards\./);
    h.store.decide(card.approvalId, 'approve', 'telegram');
    assert.deepEqual(
      h.store.db.prepare('SELECT queue FROM queue_standing').all(),
      [],
      'approving the own card makes no standing grant',
    );
  });
});

// B-476-T01: a queue job on a 'Failing test first' step must commit its failing test before the fix. Across the join:
// the job runner reads the job's commits at its end, and the supervisor acts on the end it records.
describe(
  'B-476-T01 a Failing test first step: the test is committed before the fix',
  { skip: process.platform === 'win32' },
  () => {
    const B1 = 'alpha:B-001-T01';
    const task = { 'docs/work/tasks/B-001-T01.json': JSON.stringify({ title: 'Failing test first: invented bug' }) };
    const together = [{ 'test/invented.test.ts': 'fails\n', 'src/invented.ts': 'fix\n' }];

    it('test and source in one commit: no PR, the job is sent back once in a fresh session, then the queue is Stuck', async () => {
      const h = setup({ nodes: [node(B1)], baseFiles: task, agentCommits: together });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the step started');
      assert.equal(h.of('coding.push_pr').length, 0, 'no Open PR card and no push');
      assert.equal(h.opened.length, 0, 'no PR opened');
      const first = h.queues.grants.jobs(1, 1)[0]!;
      assert.equal(first.state, 'failed');
      assert.equal(first.cause, 'test-first');
      assert.match(first.reason ?? '', /failing test/);
      const told = h.notices().find((n) => n.jobId === first.jobId);
      assert.equal(told?.outcome, 'failed', "the job's own line says it was sent back");

      // Sent back: the supervisor starts the step again in a fresh session.
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 2, 'the step ran again');
      assert.equal(h.opened.length, 0);
      // The second run commits them together again: the queue stops as Stuck, no loop.
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 2, 'nothing retries in a loop');
      const st = h.supervisor.status().find((s) => s.queue === 1)!;
      assert.equal(st.state, 'stuck');
      assert.match(st.wait ?? '', /failing test/);
      assert.equal(h.opened.length, 0, 'still no PR');
    });

    it('the fix committed before its test is sent back too', async () => {
      const h = setup({
        nodes: [node(B1)],
        baseFiles: task,
        agentCommits: [{ 'src/invented.ts': 'fix\n' }, { 'test/invented.test.ts': 'fails\n' }],
      });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 0, 'no PR opened');
      assert.equal(h.queues.grants.jobs(1, 1)[0]!.cause, 'test-first');
    });

    it('the failing test in its own commit, then the fix: the PR opens as before', async () => {
      const h = setup({
        nodes: [node(B1)],
        baseFiles: task,
        agentCommits: [
          { 'test/invented.test.ts': 'fails\n' },
          { 'src/invented.ts': 'fix\n', 'docs/work/records/B-001.md': 'n\n' },
        ],
      });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the PR opened');
      assert.equal(h.queues.grants.jobs(1, 1)[0]!.state, 'ended');
    });

    it('a test file with a non-ASCII name committed first counts as a test: the PR opens', async () => {
      const h = setup({
        nodes: [node(B1)],
        baseFiles: task,
        agentCommits: [{ 'test/caffè.test.ts': 'fails\n' }, { 'src/invented.ts': 'fix\n' }],
      });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.queues.grants.jobs(1, 1)[0]!.cause, null, 'not sent back');
      assert.equal(h.opened.length, 1, 'the PR opened');
    });

    it('a step with another title is not checked: test and source in one commit still open their PR', async () => {
      const h = setup({
        nodes: [node(B1)],
        baseFiles: { 'docs/work/tasks/B-001-T01.json': JSON.stringify({ title: 'Invented feature step' }) },
        agentCommits: together,
      });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the PR opened');
    });
  },
);

// B-551-T01: a queue job on a 'Failing test first' step that commits the failing test and no fix (gauntlet-protocol#253)
// ended completed, its PR opened and its step stayed done.
describe(
  'B-551-T01 a Failing test first step: a job without the fix does not count as completed',
  { skip: process.platform === 'win32' },
  () => {
    const B1 = 'alpha:B-001-T01';
    const task = (resources: string[]) => ({
      'docs/work/tasks/B-001-T01.json': JSON.stringify({ title: 'Failing test first: invented bug', resources }),
    });
    const later = { step: B1, state: 'done' as const, note: 'Only the test: the fix belongs to a later step' };
    const run = async (options: Parameters<typeof setup>[0]) => {
      const h = setup({ nodes: [node(B1)], baseFiles: task(['AGENTS.md']), ...options });
      h.queues.freeze(1, [B1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the step started');
      return h;
    };
    const job = (h: ReturnType<typeof setup>) => h.queues.grants.jobs(1, 1)[0]!;
    const step = (h: ReturnType<typeof setup>) => h.queues.current(1)!.steps[0]!;

    it('only the test, marked done by the job itself: no PR, the step is open again, one retry, then Stuck', async () => {
      const h = await run({
        agentCommits: [{ 'test/invented.test.ts': 'fails\n', 'docs/work/records/B-001.md': 'the fix comes later\n' }],
        agentMarks: later,
      });
      assert.equal(h.opened.length, 0, 'no PR opened');
      assert.equal(h.of('coding.push_pr').length, 0, 'no Open PR card and no push');
      assert.equal(job(h).state, 'failed');
      assert.equal(job(h).cause, 'fix-missing');
      assert.match(job(h).reason ?? '', /only the failing test, the fix is missing/);
      assert.equal(step(h).state, 'open', 'the step the job marked done is open again');
      assert.equal(step(h).note, null, "the job's own note is gone with its mark");
      assert.equal(h.notices().find((n) => n.jobId === job(h).jobId)?.outcome, 'failed');

      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 2, 'the step ran again');
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 2, 'nothing retries in a loop');
      const st = h.supervisor.status().find((s) => s.queue === 1)!;
      assert.equal(st.state, 'stuck');
      assert.match(st.wait ?? '', /only the failing test, the fix is missing/);
      assert.equal(step(h).state, 'open');
      assert.equal(h.opened.length, 0, 'still no PR');
    });

    it('test and source in one commit, marked done by the job: the step is open again too (B-476-T01)', async () => {
      const h = await run({
        agentCommits: [{ 'test/invented.test.ts': 'fails\n', 'src/invented.ts': 'fix\n' }],
        agentMarks: later,
      });
      assert.equal(job(h).cause, 'test-first');
      assert.equal(step(h).state, 'open');
    });

    it('a step the job skipped with its reason stays skipped', async () => {
      const h = await run({
        agentCommits: [{ 'test/invented.test.ts': 'passes\n' }],
        agentMarks: { step: B1, state: 'skipped', note: 'Already fixed on main' },
      });
      assert.equal(step(h).state, 'skipped');
      assert.equal(step(h).note, 'Already fixed on main');
    });

    it('B-551-T02: a skipped step reads as skipped in the report, never job failed, no PR, no retry', async () => {
      const h = await run({
        agentCommits: [{ 'test/invented.test.ts': 'passes\n' }],
        agentMarks: { step: B1, state: 'skipped', note: 'Already fixed on main' },
      });
      assert.equal(h.opened.length, 0, 'no PR opened');
      assert.equal(h.of('coding.push_pr').length, 0, 'no Open PR card and no push');
      assert.equal(job(h).state, 'ended');
      assert.equal(job(h).cause, null);
      assert.equal(step(h).state, 'skipped');
      assert.equal(step(h).note, 'Already fixed on main');
      const told = h.notices().find((n) => n.jobId === job(h).jobId);
      assert.equal(told?.outcome, 'skipped');
      assert.equal(told?.summary, 'Already fixed on main');

      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'no retry');
      assert.equal(h.opened.length, 0, 'still no PR');
      assert.notEqual(h.supervisor.status().find((s) => s.queue === 1)!.state, 'stuck');
      const report = h.queues.closing(1, 1)?.report ?? '';
      assert.match(report, /- alpha:B-001-T01 · skipped: Already fixed on main(\n|$)/);
      assert.doesNotMatch(report, /job failed/);
    });

    it('B-551-T02: a job that commits only a test and leaves its step open keeps cause fix-missing', async () => {
      const h = await run({ agentCommits: [{ 'test/invented.test.ts': 'fails\n' }] });
      assert.equal(h.opened.length, 0, 'no PR opened');
      assert.equal(job(h).state, 'failed');
      assert.equal(job(h).cause, 'fix-missing');
      assert.equal(step(h).state, 'open');
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 2, 'the step ran again');
    });

    it('a changelog entry beside the test is not the fix', async () => {
      for (const entry of ['changelog/unreleased/B-001.md', 'CHANGELOG.md']) {
        const h = await run({
          agentCommits: [{ 'test/invented.test.ts': 'fails\n', [entry]: 'fixed\n' }],
          agentMarks: later,
        });
        assert.equal(job(h).cause, 'fix-missing', entry);
        assert.equal(h.opened.length, 0, entry);
      }
    });

    const opens = async (options: Parameters<typeof setup>[0]) => {
      const h = await run({ agentMarks: { ...later, note: 'Done' }, ...options });
      assert.equal(job(h).cause, null, 'not sent back');
      assert.equal(h.opened.length, 1, 'the PR opened');
      assert.equal(step(h).state, 'done');
    };

    it('a step whose resources are only tests and records is complete with the test alone', async () => {
      await opens({
        baseFiles: task(['test/invented.test.ts', 'docs/work/records/B-001.md', 'generated:backlog-views']),
        agentCommits: [{ 'test/invented.test.ts': 'steady\n' }],
      });
    });

    it('a job that changes only records is not refused', async () => {
      await opens({ agentCommits: [{ 'docs/work/records/B-001.md': 'measured\n' }] });
    });

    it('a fix in a guide or a script counts as the fix', async () => {
      for (const fix of ['docs/guides/invented.md', 'tools/invented.mjs'])
        await opens({ agentCommits: [{ 'test/invented.test.ts': 'fails\n' }, { [fix]: 'fix\n' }] });
    });
  },
);

// B-581 (live 2026-12-23): a card proposed while the nervous process was busy was refused until a save, so three queues
// stood still for a night. A full process queue sent nothing and a late answer leaves the outcome unknown: neither is a
// refusal.
describe(
  'B-581 a queue whose card meets a busy NERV asks again by itself',
  { skip: process.platform === 'win32' },
  () => {
    const full = () => new RpcFault(-32004, 'Process queue is full.');
    const late = () => new RpcFault(-32001, 'nervous actions.run timed out after 5000 ms; outcome may be unknown.');

    it("a batch's own card made after all, its answer late: the same card waits, no second one", async () => {
      const h = setup({
        runner: { runner: 'opencode-local', model: 'default' },
        actFails: (call) => (call === 1 ? { error: late(), made: true } : undefined),
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.of('queue.start_batch').length, 1, 'one card');
      const card = h.pending()[0]!;
      const out = h.store.decide(card.approvalId, 'approve', 'telegram') as { error?: string };
      assert.equal(out.error, undefined, 'it approves the batch');
    });

    it("a full process queue: a batch's own card is asked again on the next pass", async () => {
      const h = setup({
        runner: { runner: 'opencode-local', model: 'default' },
        actFails: (call) => (call === 1 ? { error: full() } : undefined),
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.pending().filter((r) => r.tool === 'queue.start_batch').length, 1);
    });

    for (const [language, words] of [
      ['en', 'no card yet: Process queue is full. NERV tries again by itself.'],
      ['it', 'ancora nessuna carta: Process queue is full. NERV riprova da solo.'],
    ] as const)
      it(`the queue says that NERV is busy and tries again, until it did (${language})`, async () => {
        const h = setup({
          language,
          runner: { runner: 'opencode-local', model: 'default' },
          actFails: (call) => (call === 1 ? { error: full() } : undefined),
        });
        h.queues.freeze(1, [A1]);
        await h.supervisor.tick();
        assert.equal(h.supervisor.status()[0]!.wait, words);
        await h.supervisor.tick();
        assert.notEqual(h.supervisor.status()[0]!.wait, words);
      });

    it('any other answer still refuses until a save', async () => {
      const h = setup({
        runner: { runner: 'opencode-local', model: 'default' },
        actFails: () => ({ error: new Error('the gate answered reject') }),
      });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.requests.length, 1);
      assert.equal(h.queues.grants.get(1, 1)?.state, 'refused');
    });
  },
);

// B-582: a job stopped by its own use limit is no crash and no finished job: its work stays on its branch, its step is
// left out with the reason, and the queue goes on.
describe('B-582 a job that reaches its use limit', { skip: process.platform === 'win32' }, () => {
  const limited: CodingJobAgentOutput = {
    testPassed: false,
    testSummary: 'Stopped: it reached its limit of $3.00 (used $3.01).',
    tokens: 20429,
    costUsd: 3.01,
    reachedLimit: true,
  };
  for (const language of ['en', 'it'] as const)
    it(`keeps its work, is not started again, and the queue takes the next step (${language})`, async () => {
      const h = setup({ language, agentStops: (run) => (run === 1 ? limited : undefined) });
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      const first = h.queues.grants.jobs(1, 1)[0]!;
      assert.equal(first.state, 'failed');
      assert.equal(first.cause, 'use-limit');
      assert.match(git(h.repo, 'log', '-1', '--format=%s', `coding/${first.jobId}`), /^WIP: job reached its limit/);
      assert.equal(git(h.repo, 'show', `coding/${first.jobId}:half.txt`), 'half\n');
      assert.equal(h.opened.length, 0, 'half work opens no PR');
      const line = h.store.inboxPage(0, 20).items.find((i) => i.message.includes(first.jobId))!.message;
      assert.match(line, /20429 tokens, \$3\.01\. Stopped: it reached its limit/);

      for (let i = 0; i < 4; i++) {
        await h.supervisor.tick();
        await h.settled();
      }
      const steps = h.queues.grants.jobs(1, 1).map((j) => j.step);
      assert.deepEqual(steps, [A1, A2], 'each step started once');
      const a1 = h.queues.current(1, 1)!.steps.find((s) => s.step === A1)!;
      assert.equal(a1.state, 'skipped');
      assert.match(
        a1.note ?? '',
        language === 'en' ? /^Stopped: it reached its limit/ : /^Fermato: ha raggiunto il suo limite/,
      );
      assert.ok(a1.note!.includes(`coding/${first.jobId}`), 'the note names the branch');
      assert.equal(h.opened.length, 1, 'the next step opened its PR');
    });

  // Review of #2511: only the pass after the job's end wrote the skip, from that round's jobs, so a new round of the
  // batch before it spent the whole limit again.
  for (const cut of ['pause', 'restart'] as const)
    it(`is not started again after a ${cut} before the next pass`, async () => {
      const h = setup({ agentStops: (run) => (run === 1 ? limited : undefined) });
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      ownerSaves(h);
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      if (cut === 'pause') await h.supervisor.control(1, 'pause');
      release();
      await h.settled();
      if (cut === 'restart') h.queues.grants.recover();
      else {
        await h.supervisor.control(1, 'resume');
      }
      for (let i = 0; i < 4; i++) {
        await h.supervisor.tick();
        await h.settled();
      }
      const steps = h.queues.grants.jobs(1, 1).map((j) => j.step);
      assert.deepEqual(steps, [A1, A2], 'each step started once');
      assert.equal(h.queues.current(1, 1)!.steps.find((s) => s.step === A1)!.state, 'skipped');
    });

  it('starts again when its step is opened again', async () => {
    const h = setup({ agentStops: (run) => (run === 1 ? limited : undefined) });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    ownerSaves(h);
    await h.supervisor.tick();
    await h.settled();
    await h.supervisor.tick();
    assert.equal(h.queues.current(1, 1)!.steps[0]!.state, 'skipped');
    await new Promise((r) => setTimeout(r, 5));
    h.store.db.prepare("UPDATE queue_steps SET state = 'open', updated = ?").run(new Date().toISOString());
    h.store.db.prepare("UPDATE queue_grants SET state = 'interrupted'").run();
    await h.supervisor.tick();
    await h.settled();
    assert.equal(h.agents.length, 2);
  });
});

// F-268-T05 (review of #2511): the day's API credit says nothing about the step: it waits, then starts again by itself.
describe('F-268-T05 the day’s API credit is used up', { skip: process.platform === 'win32' }, () => {
  const refused: CodingJobAgentOutput = {
    testPassed: false,
    testSummary: 'Not started: the daily API-credit cap of $5.00 is reached ($5.00 spent today).',
    tokens: 0,
    costUsd: 0,
    notStarted: true,
    cut: 'day',
  };
  const { notStarted: _, ...ran } = refused;
  const stopped: CodingJobAgentOutput = {
    ...ran,
    testSummary: 'Stopped: the job reached its API-credit cap of $0.05 (spent $0.05).',
    tokens: 900,
    costUsd: 0.05,
  };
  for (const [name, end] of [
    ['refused', refused],
    ['cut short', stopped],
  ] as const)
    for (const language of ['en', 'it'] as const)
      it(`a job ${name} leaves its step to start again when the credit is there (${language})`, async () => {
        let back: string | null = '2030-01-08T23:00:00.000Z';
        const h = setup({ language, creditBackAt: () => back, agentStops: (run) => (run <= 2 ? end : undefined) });
        h.queues.freeze(1, [A1, A2]);
        await h.supervisor.tick();
        ownerSaves(h);
        await h.supervisor.tick();
        await h.settled();
        const first = h.queues.grants.jobs(1, 1)[0]!;
        assert.equal(first.cause, 'day-credit');
        if (end === stopped) {
          assert.match(git(h.repo, 'log', '-1', '--format=%s', `coding/${first.jobId}`), /^WIP: job ran out of credit/);
          assert.equal(git(h.repo, 'show', `coding/${first.jobId}:half.txt`), 'half\n');
          // B-564-T02: the job's text says where the work is, never "[object Promise]".
          const said = h.store.inboxPage(0, 20).items.find((i) => i.message.includes(first.jobId))!.message;
          assert.ok(
            said.includes(
              `(spent $0.05). The work in progress is committed as "WIP: job ran out of credit" (branch coding/${first.jobId}, `,
            ),
            said,
          );
        }
        for (let i = 0; i < 3; i++) {
          await h.supervisor.tick();
          await h.settled();
        }
        assert.equal(h.agents.length, 1, 'nothing starts while there is no credit');
        const wait = h.supervisor.status()[0]!.wait ?? '';
        assert.match(wait, language === 'en' ? /^the day's API credit is used up/ : /^il credito API di oggi è finito/);
        assert.equal(h.pending().length, 0, 'no card');
        back = null;
        for (let i = 0; i < 6; i++) {
          await h.supervisor.tick();
          await h.settled();
        }
        assert.deepEqual(
          h.queues.grants.jobs(1, 1).map((j) => j.step),
          [A1, A1, A1, A2],
          'twice without credit is no failed step: it goes on',
        );
        assert.equal(h.opened.length, 2);
      });

  it('a job cut by its queue’s own cap keeps its work on its branch', async () => {
    const h = setup({ agentStops: (run) => (run === 1 ? { ...stopped, cut: 'cap' } : undefined) });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    ownerSaves(h);
    await h.supervisor.tick();
    await h.settled();
    const job = h.queues.grants.jobs(1, 1)[0]!;
    assert.equal(git(h.repo, 'show', `coding/${job.jobId}:half.txt`), 'half\n');
    assert.equal(h.opened.length, 0, 'half work opens no PR');
  });

  it('the inbox line of a job whose use is unknown says so, never 0 tokens', async () => {
    const h = setup({
      agentStops: (run) =>
        run === 1
          ? {
              testPassed: false,
              testSummary: 'Stopped: it reached its limit of 30 minutes; its use was not measured.',
              tokens: 0,
              costUsd: 0,
              reachedLimit: true,
            }
          : undefined,
    });
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    ownerSaves(h);
    await h.supervisor.tick();
    await h.settled();
    const id = h.queues.grants.jobs(1, 1)[0]!.jobId;
    const line = h.store.inboxPage(0, 20).items.find((i) => i.message.includes(id))!.message;
    assert.match(line, /; tokens not measured\. Stopped: it reached its limit/);
    assert.doesNotMatch(line, /\b0 tokens/);
  });
});

// Review of #2530: a pass ended the fresh approval of a Save made while it ran, with the settings it had read before.
describe('F-268 a Save while a pass runs', { skip: process.platform === 'win32' }, () => {
  const run = (runner: 'claude' | 'codex') => ({ runner, model: 'default', start: 'now' as const });
  for (const [name, before, after] of [
    ['turns a queue on', [run('claude')], [run('claude'), run('claude')]],
    ['changes its agent', [run('claude'), run('claude')], [run('claude'), run('codex')]],
  ] as const)
    it(`${name}: its approval stays`, async () => {
      const at: { save: (() => void) | null } = { save: null };
      const h = setup({
        duringPass: () => {
          const save = at.save;
          at.save = null;
          save?.();
        },
      });
      const saves = (runs: readonly ReturnType<typeof run>[]) =>
        h.store.saveQueueSetting(
          {
            queues: runs.length,
            runs,
            seen: h.store.forecastSettings().get(),
            save: pressed(h.store, [1, 2], { queues: runs.length, runs }),
          },
          'page',
        );
      saves(before);
      h.queues.freeze(1, [A1]);
      h.queues.freeze(2, [A2]);
      at.save = () => void saves(after);
      await h.supervisor.tick();
      assert.equal(at.save, null, 'the Save came during the pass');
      const s = h.queues.grants.standing(2);
      assert.equal(h.queues.grants.standingLive(s), true);
      assert.equal(s?.runner, after[1].runner);
    });

  it('a queue whose saved end has passed starts nothing, also on an approval with no end', async () => {
    const h = setup();
    h.store.saveQueueSetting(
      {
        queues: 1,
        runs: [run('claude')],
        seen: h.store.forecastSettings().get(),
        save: pressed(h.store, [1], { queues: 1, runs: [run('claude')] }),
      },
      'page',
    );
    h.queues.freeze(1, [A1]);
    h.store.forecastSettings().save({ queues: 1, runs: [{ ...run('claude'), until: { at: Date.now() - 60_000 } }] });
    await h.supervisor.tick();
    await h.settled();
    assert.equal(h.agents.length, 0);
    assert.equal(h.queues.grants.standing(1)?.state, 'ended');
  });
});

// B-479: a queue count change asked again for every queue's approval, because each queue took another queue's run. The
// owner's Save approves (F-268), so it must approve the queue it adds and no other.
// B-604-T03: the added queue waits for its own Save, which is pressed here; until then the count approves none.
describe('B-479 a queue count change touches only the queue it adds', { skip: process.platform === 'win32' }, () => {
  const run = (runner: 'claude' | 'codex' | 'antigravity') => ({ runner, model: 'default', start: 'now' as const });
  /** The owner's Save with this count on the page, then the supervisor's pass; the queues it approved. */
  const saves = async (
    h: ReturnType<typeof setup>,
    queues: number,
    runs?: ReturnType<typeof run>[],
    save: number[] = [],
  ) => {
    const seen = h.store.forecastSettings().get();
    const { approved } = h.store.saveQueueSetting(
      {
        queues,
        runs: runs ?? seen.runs ?? [],
        seen,
        save: pressed(h.store, save, { queues, runs: runs ?? seen.runs ?? [] }),
      },
      'page',
    );
    await h.supervisor.settingsSaved(false);
    await h.supervisor.tick();
    return approved;
  };
  const grants = (h: ReturnType<typeof setup>) =>
    h.store.db
      .prepare("SELECT id, queue, runner FROM queue_standing WHERE state IN ('proposed', 'approved') ORDER BY queue")
      .all()
      .map((g) => ({ ...g })) as { id: string; queue: number; runner: string }[];
  const named = (h: ReturnType<typeof setup>) => grants(h).map((g) => `${g.queue} ${g.runner}`);

  it('two approved queues keep their approval when a third is added and removed again', async () => {
    const h = setup();
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [A2]);
    h.hold();
    assert.deepEqual(await saves(h, 2, [run('claude'), run('codex')]), [1, 2]);
    const both = grants(h);
    assert.deepEqual(named(h), ['1 claude', '2 codex']);

    assert.deepEqual(await saves(h, 3), [], 'the count approves none');
    assert.deepEqual(grants(h), both, 'and ends none');
    assert.deepEqual(await saves(h, 3, undefined, [3]), [3]);
    assert.deepEqual(grants(h).slice(0, 2), both, 'with 3 queues both approvals hold');
    assert.deepEqual(await saves(h, 2), []);
    assert.deepEqual(grants(h), both, 'with 2 queues both approvals hold');
    assert.equal(h.of('queue.set').length, 3, 'nothing is approved again');
    assert.deepEqual(h.pending(), [], 'nothing is asked');
  });

  it('an added queue with a batch is the only one approved; the count lowered again ends its approval alone', async () => {
    const h = setup();
    // As an older NERV saved them: no run names its queue.
    h.store.db
      .prepare('INSERT OR REPLACE INTO forecast_settings(id, settings) VALUES(1, ?)')
      .run(JSON.stringify({ queues: 2, runs: [run('claude'), run('codex')] }));
    for (const [i, step] of [A1, A2, A3].entries()) h.queues.freeze(i + 1, [step]);
    h.hold();
    ownerSaves(h);
    await h.supervisor.tick();
    assert.deepEqual(named(h), ['1 claude', '2 codex']);
    const both = grants(h);

    assert.deepEqual(await saves(h, 3), [], 'the added queue waits for its Save');
    assert.deepEqual(named(h), ['1 claude', '2 codex']);
    assert.deepEqual(await saves(h, 3, undefined, [3]), [3], 'one approval, for the added queue');
    assert.deepEqual(named(h), ['1 claude', '2 codex', '3 claude'], 'it runs on config queueRunner');
    assert.deepEqual(grants(h).slice(0, 2), both);

    assert.deepEqual(await saves(h, 2), [], 'nothing is approved again');
    assert.deepEqual(grants(h), both);
  });

  it('three queues, one fewer, then two more: the last one ends and no other changes its agent', async () => {
    const h = setup();
    h.hold();
    await saves(h, 3, [run('claude'), run('codex'), run('antigravity')]);
    const first = grants(h);
    assert.deepEqual(named(h), ['1 claude', '2 codex', '3 antigravity']);
    assert.deepEqual(await saves(h, 2), []);
    assert.deepEqual(grants(h), first.slice(0, 2));
    assert.deepEqual(await saves(h, 4), []);
    assert.deepEqual(grants(h), first.slice(0, 2));
    assert.deepEqual(await saves(h, 4, undefined, [3, 4]), [3, 4]);
    assert.deepEqual(grants(h).slice(0, 2), first.slice(0, 2));
    assert.deepEqual(named(h).slice(2), ['3 claude', '4 claude'], 'an added queue has no run of its own');
  });

  it('the first Save after runs were saved without their queue approves only the queue that changed', async () => {
    const h = setup();
    h.hold();
    h.store.db
      .prepare('INSERT OR REPLACE INTO forecast_settings(id, settings) VALUES(1, ?)')
      .run(JSON.stringify({ queues: 2, runs: [run('claude'), run('codex')] }));
    // The page may send its runs as it first read them, with no queue either.
    assert.deepEqual(await saves(h, 2, [run('claude'), run('codex')]), []);
    assert.deepEqual(await saves(h, 2, [run('claude'), run('antigravity')]), [2]);
    assert.deepEqual(named(h), ['2 antigravity']);
  });
});

// Second security review of #2530: a batch started on a card of its own (an unsandboxed queue's, or the switch to
// another agent) went on with that agent after a Save that had chosen another one.
describe('F-268-T04 a Save ends the batch that runs on its own card', { skip: process.platform === 'win32' }, () => {
  const run = (runner: 'claude' | 'codex' | 'opencode-local', extra: Partial<QueueRun> = {}): QueueRun => ({
    runner,
    model: 'default',
    start: 'now',
    ...extra,
  });
  const saves = (h: ReturnType<typeof setup>, queues: number, runs: QueueRun[], save: number[] = []) =>
    h.store.saveQueueSetting(
      { queues, runs, seen: h.store.forecastSettings().get(), save: pressed(h.store, save, { queues, runs }) },
      'page',
    ).approved;
  const passes = async (h: ReturnType<typeof setup>) => {
    for (let i = 0; i < 3; i++) {
      await h.supervisor.settingsSaved(true);
      await h.settled();
    }
  };
  const runners = (h: ReturnType<typeof setup>) => h.queues.grants.jobs(1, 1).map((j) => j.runner);
  const ownCard = (h: ReturnType<typeof setup>) => h.pending().filter((r) => r.tool === 'queue.start_batch');
  /** Queue 1 on opencode-local, its batch of three steps waiting on its own card. */
  const asked = async (options: Parameters<typeof setup>[0] = {}) => {
    const h = setup({ localModel: 'invented-model:4b', ...options });
    saves(h, 1, [run('opencode-local')]);
    h.queues.freeze(1, [A1, A2, A3]);
    await h.supervisor.tick();
    assert.equal(ownCard(h).length, 1);
    return { h, card: ownCard(h)[0]!.approvalId };
  };
  /** The same with the card approved and the first step tried. */
  const started = async () => {
    const { h, card } = await asked();
    h.store.decide(card, 'approve', 'telegram');
    await h.supervisor.tick();
    await h.settled();
    assert.deepEqual(runners(h), ['opencode-local']);
    return h;
  };

  it('a Save on another agent: the next step starts on that agent', async () => {
    const h = await started();
    assert.deepEqual(saves(h, 1, [run('claude')]), [1]);
    await passes(h);
    assert.ok(runners(h).length > 1, 'the queue goes on');
    assert.deepEqual([...new Set(runners(h).slice(1))], ['claude']);
  });

  it('a Save whose end has passed: nothing more starts', async () => {
    const h = await started();
    assert.deepEqual(saves(h, 1, [run('opencode-local', { until: { at: Date.now() - 60_000 } })]), []);
    await passes(h);
    assert.deepEqual(runners(h), ['opencode-local']);
  });

  it('the queue removed and added again on another agent: the next step starts on that agent', async () => {
    const h = setup({ localModel: 'invented-model:4b' });
    const second = () => h.queues.grants.jobs(2, 1).map((j) => j.runner);
    saves(h, 2, [run('claude', { queue: 1 }), run('opencode-local', { queue: 2 })]);
    h.queues.freeze(2, [A1, A2, A3]);
    await h.supervisor.tick();
    h.store.decide(ownCard(h)[0]!.approvalId, 'approve', 'telegram');
    await h.supervisor.tick();
    await h.settled();
    assert.deepEqual(second(), ['opencode-local']);
    assert.deepEqual(saves(h, 1, [run('claude', { queue: 1 })]), []);
    assert.deepEqual(saves(h, 2, [run('claude', { queue: 1 }), run('claude', { queue: 2 })]), [2]);
    await passes(h);
    assert.ok(second().length > 1, 'the queue goes on');
    assert.deepEqual([...new Set(second().slice(1))], ['claude']);
  });

  it('a start card not answered yet is declined with the Save; a late tap starts nothing', async () => {
    const { h, card } = await asked();
    saves(h, 1, [run('claude')]);
    assert.equal(h.rows().find((r) => r.approvalId === card)!.decision, 'reject', 'declined in the Save itself');
    h.store.decide(card, 'approve', 'telegram');
    await passes(h);
    assert.deepEqual([...new Set(runners(h))], ['claude']);
  });

  it('a Save that fails keeps the batch and its card', async () => {
    const { h, card } = await asked();
    const brief = h.store.addBrief.bind(h.store);
    h.store.addBrief = () => {
      throw new Error('disk I/O error');
    };
    assert.throws(() => saves(h, 1, [run('claude')]), /disk I\/O error/);
    h.store.addBrief = brief;
    assert.equal(h.rows().find((r) => r.approvalId === card)!.decision, null);
    assert.equal(h.queues.grants.get(1, 1)!.state, 'proposed');
  });

  it('a running job goes on and hands in its work', async () => {
    const { h, card } = await asked();
    const release = h.hold();
    h.store.decide(card, 'approve', 'telegram');
    await h.supervisor.tick();
    await h.started(1);
    saves(h, 1, [run('claude')]);
    await h.supervisor.settingsSaved(true);
    assert.equal(h.queues.grants.jobs(1, 1)[0]!.state, 'running');
    release();
    await h.settled();
    const [job] = h.queues.grants.jobs(1, 1);
    assert.equal(job!.state, 'ended');
    const push = h.of('coding.push_pr').find((r) => r.args.branch === `coding/${job!.jobId}`);
    assert.equal(push?.decision, null, 'its PR asks, as it did under its own card');
  });

  it('a Save of the same setting keeps the approved batch', async () => {
    const h = await started();
    saves(h, 1, [run('opencode-local')], [1]);
    await passes(h);
    assert.ok(runners(h).length > 1, 'the queue goes on');
    assert.deepEqual([...new Set(runners(h))], ['opencode-local']);
    assert.equal(h.of('queue.start_batch').length, 1, 'no second card');
  });

  for (const when of ['before the card is claimed', 'while the card is made'] as const)
    it(`a Save during the pass, ${when}, leaves no card of the old agent waiting`, async () => {
      const at: { save: (() => void) | null } = { save: null };
      const once = () => {
        const save = at.save;
        at.save = null;
        save?.();
      };
      const h = setup(
        when === 'before the card is claimed' ? { duringPass: once } : { actFails: () => void once() as undefined },
      );
      saves(h, 1, [run('opencode-local')]);
      h.queues.freeze(1, [A1, A2, A3]);
      at.save = () => void saves(h, 1, [run('claude')]);
      await h.supervisor.tick();
      assert.equal(at.save, null, 'the Save came during the pass');
      await passes(h);
      assert.deepEqual(ownCard(h), []);
      assert.deepEqual([...new Set(runners(h))], ['claude']);
    });

  /** Queue 1 on claude, stopped by its limit: the card that offers codex waits (F-221-T02). */
  const offered = async () => {
    const now = new Date().toISOString();
    const reset = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const snap = (provider: string, usedPercent: number): AllowanceSnapshot => ({
      provider,
      observedAt: now,
      buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: reset }],
    });
    const h = setup({ allowances: [snap('claude', 100), snap('codex', 20)] });
    // F-268-T07: past 90% the first job starts on the owner's Go on anyway.
    h.queues.grants.setGoOn(1, 'claude', reset, 'ap-invented');
    saves(h, 1, [run('claude')]);
    h.queues.freeze(1, [A1, A2, A3]);
    const release = h.hold();
    await h.supervisor.tick();
    await h.started(1);
    const { jobId } = h.queues.grants.jobs(1, 1)[0]!;
    h.queues.grants.endJob(jobId, 'failed', 'usage limit reached', new Date(), { cause: 'quota', resetAt: reset });
    release();
    await h.settled();
    await h.supervisor.tick();
    assert.equal(ownCard(h).length, 1, 'codex is offered');
    return { h, card: ownCard(h)[0]!.approvalId };
  };
  const later = () => run('claude', { until: { at: Date.now() + 3_600_000 } });

  it('the offer of another agent is declined with a Save that changes the queue; a late tap starts nothing', async () => {
    const { h, card } = await offered();
    saves(h, 1, [later()]);
    assert.equal(h.rows().find((r) => r.approvalId === card)!.decision, 'reject');
    h.store.decide(card, 'approve', 'telegram');
    await passes(h);
    assert.deepEqual([...new Set(runners(h))], ['claude']);
  });

  it('an approved switch ends with a Save that changes the queue: the next step starts on the saved agent', async () => {
    const { h, card } = await offered();
    h.store.decide(card, 'approve', 'telegram');
    await h.supervisor.tick();
    await h.settled();
    const before = runners(h);
    assert.equal(before.at(-1), 'codex');
    saves(h, 1, [later()]);
    await passes(h);
    assert.ok(runners(h).length > before.length, 'the queue goes on');
    assert.deepEqual([...new Set(runners(h).slice(before.length))], ['claude']);
  });

  it('a Save during the last job of a limited run approves the next ones, once', async () => {
    const h = setup();
    const runs = [run('claude', { until: { steps: 1 } })];
    saves(h, 1, runs);
    h.queues.freeze(1, [A1, A2, A3]);
    const release = h.hold();
    await h.supervisor.tick();
    await h.started(1);
    assert.deepEqual(saves(h, 1, runs, [1]), [1]);
    assert.deepEqual(saves(h, 1, runs, [1]), [], 'a second press adds nothing');
    await h.supervisor.settingsSaved(true);
    release();
    await h.settled();
    await passes(h);
    assert.equal(h.opened.length, 2, 'the PR of the running job opens, and one more step starts');
    assert.equal(runners(h).length, 2);
  });

  it('a Save that raises a used-up queue’s job limit approves it and starts the next steps', async () => {
    const h = setup();
    saves(h, 1, [run('claude', { until: { steps: 1 } })]);
    h.queues.freeze(1, [A1, A2, A3]);
    await h.supervisor.tick();
    await h.settled();
    h.queues.progress(1, A1, { state: 'done', pr: 1 });
    await h.supervisor.tick();
    assert.deepEqual(h.queues.grants.jobLimit(1, 1), { left: 0, started: [A1] });
    assert.deepEqual(h.supervisor.status()[0]?.causes, ['approval-limit']);
    assert.deepEqual(
      h.queues.grants.jobs(1, 1).map((j) => j.step),
      [A1],
    );

    // Same queue count, limit raised to 3: approved with 3 left, and the rest start without a card.
    assert.deepEqual(saves(h, 1, [run('claude', { until: { steps: 3 } })]), [1]);
    assert.deepEqual(h.queues.grants.jobLimit(1, 3), { left: 3, started: [] });
    await h.supervisor.settingsSaved(false);
    await h.settled();
    await h.supervisor.tick();
    await h.settled();
    assert.deepEqual(
      h.queues.grants.jobs(1, 1).map((j) => j.step),
      [A1, A2, A3],
    );
    assert.equal(h.queues.grants.jobLimit(1, 3)?.left, 1);
    assert.deepEqual(h.pending(), []);
  });

  it('B-602: a legacy proposed standing row does not override jobLimit and still waits for a Save', async () => {
    const h = setup();
    const runs = [run('claude', { until: { steps: 1 } })];
    h.store.forecastSettings().save({ queues: 1, runs });
    h.queues.freeze(1, [A1, A2]);
    h.store.db.exec(
      "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES('legacy', 1, 'claude', 'default', NULL, 'proposed', '2030-01-01')",
    );
    assert.deepEqual(h.queues.grants.jobLimit(1, 1), { left: 1, started: [] });
    await h.supervisor.tick();
    assert.deepEqual(h.supervisor.status()[0]?.causes, ['needs-save']);
    assert.match(h.supervisor.status()[0]?.wait ?? '', /waits for your Save/);
    assert.equal(h.agents.length, 0);
    assert.deepEqual(h.pending(), []);

    assert.deepEqual(saves(h, 1, runs, [1]), [1]);
    await h.supervisor.settingsSaved(false);
    await h.settled();
    assert.deepEqual(
      h.queues.grants.jobs(1, 1).map((j) => j.step),
      [A1],
    );
    assert.deepEqual(h.queues.grants.jobLimit(1, 1), { left: 0, started: [A1] });
  });
});
