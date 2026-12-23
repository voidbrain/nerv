// F-185-T34 (owner 2026-12-16 "make queue B run without a card each batch"; 2026-12-17 "queue request, not per job"):
// one queue.allow card per queue; once approved, each next batch of that queue starts and each of its jobs' PRs opens
// with no card, every start and push still its own Ledger action approved with source 'grant:<id>' and never delivered.
// Across the join: a real Store (ledger, gate, executors, queue tables, CodingJobs with a fake agent that commits in
// its real worktree), the QueueSupervisor wired to it as the service wires it over RPC, a bare origin and a fake PR
// opener. Invented steps and repositories only; nothing reaches GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs, type CodingPrProposal } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import {
  allowRequest,
  approveQueueAllow,
  nightRequest,
  parseNightCard,
  type StartBatchCard,
} from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { changeQueueAgent, type RunnerChoice } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { RpcFault } from '../src/rpc.ts';
import { waitingJobCards } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';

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
  const opened: { branch: string; title: string }[] = [];
  store.codingPrOpener = (o) => {
    opened.push({ branch: o.branch, title: o.title });
    return `https://example.invalid/alpha/pull/${opened.length}`;
  };
  const requests: { tool: string; request: string }[] = [];
  let clock: Date | null = null;
  let quietEnd: Date | null = null;
  let quietStart: Date | null = null;
  let runner: RunnerChoice = options.runner ?? { runner: 'claude', model: 'default' };
  // B-463-T01: a restart is a new supervisor on the same database.
  const newSupervisor = () =>
    new QueueSupervisor({
      db: store.db,
      settings: () => store.forecastSettings().get(),
      nodes: async () => options.nodes ?? [node(A1), node(A2), node(A3)],
      repos: () => ['alpha'],
      queueRunner: () => runner,
      localModel: () => undefined,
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
      now: () => clock ?? new Date(),
      quietEnd: () => quietEnd,
      quietStart: () => quietStart,
    });
  let supervisor = newSupervisor();
  // B-499: the owner's queue.allow decision checks the card's end on the supervisor's clock, as in the service.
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
    /** F-185-T35: quiet hours run until this time (null: they do not run); B-463-T01: they began at `start`. */
    setQuietEnd: (d: Date | null, start: Date | null = d && new Date(d.getTime() - 14 * 3_600_000)) => {
      quietEnd = d;
      quietStart = start;
    },
    setRunner: (r: RunnerChoice) => (runner = r),
    queues: store.queues(),
  };
}

const approveAllow = (h: ReturnType<typeof setup>) => {
  const card = h.pending().find((r) => r.tool === 'queue.allow');
  assert.ok(card, 'a queue card waits');
  const out = h.store.decide(card.approvalId, 'approve', 'telegram') as { error?: string };
  assert.equal(out.error, undefined, 'the queue card approves its grant');
  return card;
};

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

// B-447-T05: a card made without an end carries the default one, about 12 hours on; the rest of its arguments are as given.
/** B-444-T07: a card's arguments without the id of the grant it was made for (which it must carry). */
const withoutGrant = (args: Record<string, unknown>) => {
  const { grant, ...rest } = args;
  assert.equal(typeof grant, 'string', 'the card names its grant');
  return rest;
};
/** B-444-T07: a night card's arguments without each queue's grant id. */
const withoutNightGrants = (args: Record<string, unknown>) => ({
  queues: (args.queues as Record<string, unknown>[]).map(withoutGrant),
});
const withoutDefaultEnd = (args: Record<string, unknown>) => {
  const { until, ...rest } = withoutGrant(args);
  const ahead = Date.parse(String(until)) - Date.now();
  assert.ok(Math.abs(ahead - 12 * 3_600_000) < 60_000, `the card's default end is 12 hours on (${String(until)})`);
  return rest;
};

// B-447-T05 (owner B-447-T04 "1 B"): a standing approval proposed without an end time gets one 12 hours on; the card
// shows it; the step limit stays optional with no default.
// prettier-ignore
describe('B-447-T05 a standing approval with no end time ends 12 hours on', { skip: process.platform === 'win32' }, () => {
  it('the card carries an end 12 hours after the proposal and says so; the grant holds it; no step limit is added', async () => {
    const h = setup();
    const now = new Date('2026-12-20T10:00:00.000Z');
    h.setClock(now);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const end = new Date(now.getTime() + 12 * 3_600_000).toISOString();
    const card = h.pending().find((r) => r.tool === 'queue.allow');
    assert.ok(card, 'a queue card waits');
    assert.deepEqual(withoutGrant(card.args), { queue: 1, runner: 'claude', model: 'default', until: end });
    assert.match(h.requests[0]!.request, /until .*22:00/, 'the card text shows the end time');
    assert.doesNotMatch(h.requests[0]!.request, /until you stop it/);
    const out = h.store.decide(card.approvalId, 'approve', 'telegram') as { error?: string };
    assert.equal(out.error, undefined, 'the card with its default end approves');
    const grant = h.store.db.prepare("SELECT until, steps FROM queue_standing WHERE state = 'approved'").get() as
      | { until: string | null; steps: number | null }
      | undefined;
    assert.deepEqual({ ...grant }, { until: end, steps: null });
  });
});

describe(
  'F-185-T34 one queue approval: batches start and PRs open with no card each',
  { skip: process.platform === 'win32' },
  () => {
    it('the join: grant → batch 1 and its push with no card → batch 2 with no card → Pause: push asks → Stop, Resume: the queue asks again', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      // One queue card, and no batch card: nothing starts before the owner approves the queue.
      assert.deepEqual(
        h.pending().map((r) => r.tool),
        ['queue.allow'],
      );
      assert.deepEqual(withoutDefaultEnd(h.pending()[0]!.args), { queue: 1, runner: 'claude', model: 'default' });
      assert.match(
        h.requests[0]!.request,
        /^Q-01 runs on claude until \S+ \d\d:\d\d \(repository: alpha\): each next batch starts and each job's PR opens without a card\. It holds across a service restart; Pause or Stop ends it; the lander still merges\. Exact end \(until, UTC\): \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\.$/,
      );
      assert.equal(h.agents.length, 0);
      approveAllow(h);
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

      // Pause ends the grant: the running job finishes, and its push asks with the owner's card.
      await h.supervisor.control(1, 'pause');
      release();
      await h.settled();
      const second = h.of('coding.push_pr')[1]!;
      assert.equal(second.decision, null, 'the push waits for the owner');
      assert.equal(h.opened.length, 1, 'nothing more was pushed');
      assert.equal(h.grantId(), undefined, 'no approved queue grant is left');

      // Stop, then Resume: the queue asks again, and no batch starts on the old grant.
      await h.supervisor.control(1, 'stop');
      await h.supervisor.control(1, 'resume');
      await h.supervisor.tick();
      assert.equal(h.agents.length, 2, 'nothing started after Resume');
      assert.equal(h.of('queue.start_batch').length, 2);
      assert.deepEqual(
        h
          .pending()
          .map((r) => r.tool)
          .sort(),
        ['coding.push_pr', 'queue.allow'],
      );
    });

    // B-447-T03: Store.queueCoverBatch refuses what the grant may not cover; nothing is written, so the batch asks
    // with the owner's card.
    it('coverBatch refuses a batch of a paused queue and writes no card', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      const grant = h.grantId()!;
      await h.supervisor.tick();
      await h.settled();
      const card = h.of('queue.start_batch')[0]!.args as unknown as StartBatchCard;
      const before = h.rows().length;
      // The Pause as the owner's button makes it: it also ends the grant, and the store names the Pause.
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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
      await h.supervisor.tick();
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the step started with no save');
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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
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

    // B-444-T08 (CI of #2176, 2026-12-20): the nervous process writes the owner's approval to the Ledger, then runs the
    // queue.allow executor; a supervisor pass in between read 'approve' on a still-proposed grant as a re-check refusal
    // and refused the grant, so the executor then refused the owner's tap ('This card is not the card Q-01 waits for').
    // The pass is forced in between here: the Ledger's approval, a pass, then the executor.
    it('B-444-T08: a pass between the Ledger approval and the queue.allow executor leaves the grant to the executor', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending().find((r) => r.tool === 'queue.allow')!;
      h.store.ledger.decide(card.approvalId, 'approve', 'telegram');
      await h.supervisor.tick();
      // B-447-T05: on main a queue card with no end gets a default end; the executor returns the card's.
      assert.deepEqual(h.store.queueAllow(card.args, card.approvalId), {
        queue: 1,
        approved: true,
        until: (card.args.until as string | undefined) ?? null,
      });
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the batch started under the approved queue card');
    });

    it('B-444-T08: an approved card past its expiry whose executor never ran refuses the grant', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending().find((r) => r.tool === 'queue.allow')!;
      h.store.ledger.decide(card.approvalId, 'approve', 'telegram');
      const { expires } = h.store.db.prepare('SELECT expires FROM approvals WHERE id = ?').get(card.approvalId) as {
        expires: string;
      };
      h.setClock(new Date(Date.parse(expires) + 1_000));
      await h.supervisor.tick();
      assert.deepEqual(
        { ...(h.store.db.prepare('SELECT state, reason FROM queue_standing').get() as object) },
        { state: 'refused', reason: 'refused when approved: save the queue count to ask again' },
      );
      assert.equal(h.agents.length, 0);
    });

    it("B-444-T08: a re-check refusal is the executor's: the grant is refused with its reason", async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(2, [A1]);
      await h.supervisor.tick();
      const card = h.pending().find((r) => r.tool === 'queue.allow')!;
      // The count drops before the owner taps and before the supervisor's next pass.
      h.store.forecastSettings().save({ queues: 1 });
      const out = h.store.decide(card.approvalId, 'approve', 'telegram') as { error?: string };
      assert.match(out.error ?? '', /Q-02 is above the 1 that run: nothing runs\./);
      assert.deepEqual(
        { ...(h.store.db.prepare('SELECT state, reason FROM queue_standing').get() as object) },
        { state: 'refused', reason: 'Q-02 is above the 1 that run: nothing runs.' },
      );
    });

    it('a declined queue card starts nothing and covers no push; a save asks again', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending()[0]!;
      h.store.decide(card.approvalId, 'reject', 'telegram');
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 0);
      assert.equal(h.of('queue.start_batch').length, 0, 'no batch card either: the declined queue waits');
      assert.equal(h.supervisor.status()[0]!.wait, 'declined: save the queue count to ask again');
      await h.supervisor.saved();
      assert.deepEqual(
        h.pending().map((r) => r.tool),
        ['queue.allow'],
      );
    });

    it('the grant is bound to the queue’s runner and model: a change ends it and asks again', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      const first = h.grantId();
      h.setRunner({ runner: 'codex', model: 'default' });
      h.hold();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 0, 'no batch starts on a grant for another runner');
      assert.equal(h.grantId(), undefined);
      const ended = h.store.db.prepare('SELECT state FROM queue_standing WHERE id = ?').get(first!) as {
        state: string;
      };
      assert.equal(ended.state, 'ended');
      assert.deepEqual(withoutDefaultEnd(h.pending()[0]!.args), { queue: 1, runner: 'codex', model: 'default' });
    });

    it('F-185-T33: Change agent… on the queue’s run ends its grant; the running job goes on; the next start card names the new runner', async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 1, runs: [{ runner: 'claude', model: 'default', start: 'now' }] });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.deepEqual(withoutDefaultEnd(h.pending()[0]!.args), { queue: 1, runner: 'claude', model: 'default' });
      approveAllow(h);
      const first = h.grantId();
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1, 'batch 1 runs under the claude grant');

      // The ⋯ menu's save, as the service takes it: the same function, then a settings save.
      const s = h.store.forecastSettings();
      s.save(changeQueueAgent(s.get(), 1, 'codex', 'default', Date.now()));
      await h.supervisor.settingsSaved(false);
      assert.equal(h.grantId(), undefined, 'no approved grant is left');
      const ended = h.store.db.prepare('SELECT state FROM queue_standing WHERE id = ?').get(first!) as {
        state: string;
      };
      assert.equal(ended.state, 'ended', 'the claude grant ended');
      const running = h.store.codingJobs!.list();
      assert.deepEqual(
        running.map((j) => j.state),
        ['running'],
        'the running job was not stopped',
      );
      assert.deepEqual(
        withoutDefaultEnd(h.pending()[0]!.args),
        { queue: 1, runner: 'codex', model: 'default' },
        'the queue asks for codex',
      );

      // The running job goes on to its end; its push, no longer covered, asks.
      release();
      await h.settled();
      assert.equal(h.store.codingJobs!.list()[0]!.jobId, running[0]!.jobId);
      assert.notEqual(h.store.codingJobs!.list()[0]!.state, 'stopped');
      assert.equal(h.of('coding.push_pr').length, 1, 'the job reached its push');
      assert.equal(h.of('coding.push_pr')[0]!.decision, null, 'its push asks the owner');

      // The codex grant approved, the next batch's start card names codex.
      approveAllow(h);
      const second = h.grantId();
      h.queues.progress(1, A1, { state: 'done', pr: 1 });
      await h.supervisor.tick();
      h.queues.sweep(1, 'done', '#1');
      h.queues.report(1, 'Landed: #1. Failed: none. Waiting on the owner: none. Next batch: A2.');
      h.queues.freeze(1, [A2]);
      h.hold();
      await h.supervisor.tick();
      const starts = h.of('queue.start_batch');
      assert.equal(starts.length, 2);
      assert.equal(starts[1]!.source, `grant:${second}`);
      assert.deepEqual(
        (starts[1]!.args as unknown as StartBatchCard).steps.map((x) => x.runner),
        ['codex'],
      );
    });

    it('a step on another runner than the grant’s asks with its batch card', async () => {
      const h = setup({ nodes: [node(A1, { runner: 'codex' } as Partial<WorkGraphNode>), node(A2)] });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      await h.supervisor.tick();
      assert.equal(h.agents.length, 0);
      const start = h.of('queue.start_batch');
      assert.equal(start.length, 1);
      assert.equal(start[0]!.decision, null, 'the batch card waits for the owner');
      assert.equal((start[0]!.args as unknown as StartBatchCard).steps[0]!.runner, 'codex');
    });

    it('its end time ends it: the covered batch takes no more steps and, the queue’s run over, nothing asks again', async () => {
      const h = setup();
      const at = Date.now() + 3_600_000;
      h.store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude', model: 'default', start: 'now', until: { at } }],
      });
      h.queues.freeze(1, [A1, A2]);
      await h.supervisor.tick();
      const until = new Date(at).toISOString();
      assert.deepEqual(withoutGrant(h.pending()[0]!.args), { queue: 1, runner: 'claude', model: 'default', until });
      assert.match(
        h.requests[0]!.request,
        /^Q-01 runs on claude until \S+ \d\d:\d\d or until you stop it \(repository: alpha\):/,
      );
      approveAllow(h);
      h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1);
      h.setClock(new Date(at + 1000));
      await h.supervisor.tick();
      const g = h.queues.grants.get(1, 1)!;
      assert.equal(g.state, 'interrupted', 'the covered batch takes no more steps');
      assert.equal(h.grantId(), undefined);
      assert.equal(h.pending().length, 0, 'no new queue card past the run’s end');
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
      approveAllow(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1, 'the one step the grant allows started');
      h.queues.progress(1, A1, { state: 'done', pr: 1 });
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 1, 'no second step starts');
      const [health] = h.supervisor.health();
      assert.deepEqual(health!.causes, ['approval-limit']);
      assert.match(health!.action!, /approve a new queue card|raise/);
    });

    it('the card speaks Italian when NERV does', async () => {
      const h = setup({ language: 'it' });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.match(
        h.requests[0]!.request,
        /^Q-01 gira su claude fino a \S+ \d\d:\d\d \(repository: alpha\): ogni lotto successivo parte e la PR di ogni job si apre senza carta\. Resta valido anche dopo un riavvio del servizio; Pausa o Stop lo chiudono; il merge resta al lander\. Fine esatta \(until, UTC\): \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\.$/,
      );
    });

    it('a push outside the grant asks: a job outside a queue, and a branch or worktree not the job’s own', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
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
      approveAllow(h);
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

    it('the queue card approves only the grant proposed with it, unchanged, for a running queue', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending()[0]!;
      const stores = { grants: h.queues.grants, queues: h.queues, count: 1 };
      assert.throws(() => approveQueueAllow(stores, { ...card.args, model: 'opus' }, card.approvalId), /differ/);
      assert.throws(() => approveQueueAllow(stores, card.args, 'another-card'), /not the card/);
      assert.throws(() => approveQueueAllow({ ...stores, count: 0 }, card.args, card.approvalId), /above/);
      h.queues.setControl(1, 'paused');
      assert.throws(() => approveQueueAllow(stores, card.args, card.approvalId), /not the card|paused/);
      assert.equal(h.grantId(), undefined, 'nothing approved');
    });

    // Security review of #1888 (findings 1 to 8), each test committed failing before its fix.
    it('review 1: the queue card is approved only by a tap in Telegram; the dashboard, CLI or API may only reject it', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending()[0]!;
      for (const source of ['api', 'cli', 'dashboard'])
        assert.throws(() => h.store.decide(card.approvalId, 'approve', source), /Telegram/);
      assert.equal(h.grantId(), undefined, 'nothing approved');
      approveAllow(h);
      assert.ok(h.grantId());
    });

    it('B-462-T01: a Telegram tap relayed by the main base (peer:<id>) approves the queue card', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      const card = h.pending().find((r) => r.tool === 'queue.allow')!;
      const out = h.store.decide(card.approvalId, 'approve', 'peer:NERV-01') as { error?: string };
      assert.equal(out.error, undefined);
      assert.ok(h.grantId(), 'the relayed tap approved the grant');
    });

    it('review 2: a Stop from another connection cannot land between the push check and its approval', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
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
      approveAllow(h);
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
      const live = grants.standingLive.bind(grants);
      let tried = false;
      let stopped = false;
      grants.standingLive = ((...args: Parameters<typeof live>) => {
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
      }) as typeof grants.standingLive;
      restarted.resumeGrantPushes();
      grants.standingLive = live;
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
      const again = restarted.proposeCodingPr({ jobId: String(args.branch).slice('coding/'.length), args });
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
      approveAllow(h);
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
      approveAllow(h);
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
        approveAllow(h);
        const bin = join(dirname(h.dbPath), 'other-pr-bin');
        mkdirSync(bin);
        const other = [
          { number: 645, title: 'F-001-T01: done', state: 'OPEN', headRefName: 'x', files: [], mergeCommit: null },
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
      approveAllow(h);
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

    it('review 4: covered starts and pushes put nothing in the inbox; only the queue card does', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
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
        ['queue.allow'],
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
      assert.deepEqual(withoutGrant(h.pending()[0]!.args), { queue: 1, runner: 'claude', model: 'default', steps: 1 });
      assert.match(
        h.requests[0]!.request,
        /^Q-01 runs on claude for 1 step or until you stop it \(repository: alpha\):/,
      );
      approveAllow(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.opened.length, 1, 'the one step’s PR opened under the grant');
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 1, 'no second step starts');
      assert.equal(h.grantId(), undefined, 'the grant ended');
      assert.deepEqual(h.pending(), [], 'no new queue card');
    });

    it('review 7: a queue above the count loses its grant, and its push asks', async () => {
      // The count's least is 1, so queue 2 is the one that drops above it.
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(2, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      assert.equal(h.agents.length, 1, 'Q-02 started under its grant');
      h.store.forecastSettings().save({ queues: 1 });
      release();
      await h.settled();
      assert.equal(h.of('coding.push_pr')[0]!.decision, null, 'the push asks');
      await h.supervisor.tick();
      assert.equal(h.grantId(), undefined, 'the grant ended');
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
      approveAllow(h);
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
      approveAllow(h);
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
    ])
      it(`a job that edits ${path}: its push asks the owner`, async () => {
        await asks(setup({ agentFile: path, baseFiles: { '.harness.json': harness } }), path);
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
      approveAllow(h);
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
    it('a file the harness does not list still pushes under the standing approval', async () => {
      const h = setup({ baseFiles: { '.harness.json': harness } });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      approveAllow(h);
      await h.supervisor.tick();
      await h.settled();
      const push = h.of('coding.push_pr')[0]!;
      assert.equal(push.decision, 'approve', 'covered by the standing approval');
      assert.equal(h.opened.length, 1, 'its PR opened');
    });
  },
);

describe(
  'F-185-T35 a night card: one approval lets every running queue work until quiet hours end',
  { skip: process.platform === 'win32' },
  () => {
    const end = new Date(Date.now() + 6 * 3_600_000);
    const until = new Date(Math.floor(end.getTime() / 60_000) * 60_000).toISOString();
    const nightCard = (h: ReturnType<typeof setup>) => h.pending().find((r) => r.tool === 'queue.allow_night');

    it('quiet hours: one card names every queue; approved, batches start and PRs open with no card', async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(1, [A1]);
      h.queues.freeze(2, [A2]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      assert.deepEqual(
        h.pending().map((r) => r.tool),
        ['queue.allow_night'],
        'one card, no per-queue card',
      );
      assert.deepEqual(withoutNightGrants(h.pending()[0]!.args), {
        queues: [
          { queue: 1, runner: 'claude', model: 'default', until },
          { queue: 2, runner: 'claude', model: 'default', until },
        ],
      });
      // Review of #1991 (requirement made explicit): the card names each queue's runner and model, as queue.allow's does.
      assert.match(h.requests[0]!.request, /^Night, until .*, with no more cards: Q-01 on claude, Q-02 on claude\. /);
      assert.match(h.requests[0]!.request, /holds across a service restart/);
      assert.equal(h.agents.length, 0, 'nothing starts before the owner approves');
      // Like a queue card, it turns on only by a tap in Telegram.
      assert.throws(
        () => h.store.decide(nightCard(h)!.approvalId, 'approve', 'dashboard'),
        /only by a tap in Telegram/,
      );
      const out = h.store.decide(nightCard(h)!.approvalId, 'approve', 'telegram') as { error?: string };
      assert.equal(out.error, undefined);
      const grants = h.store.db.prepare('SELECT queue, until, state FROM queue_standing ORDER BY queue').all();
      assert.deepEqual(
        grants.map((g) => ({ ...g })),
        [
          { queue: 1, until, state: 'approved' },
          { queue: 2, until, state: 'approved' },
        ],
      );
      await h.supervisor.tick();
      await h.settled();
      const starts = h.of('queue.start_batch');
      assert.ok(starts.length >= 1, 'a batch started');
      assert.match(starts[0]!.source ?? '', /^grant:/);
      assert.equal(h.of('coding.push_pr')[0]!.decision, 'approve', 'the PR opened with no push card');
      assert.deepEqual(h.pending(), [], 'no card at all');
    });

    // Review of #1991, owner B-447 "2 B" (docs/decisions/standing-approval-limits.md): opencode-local runs unsandboxed
    // and is refused under a standing approval, so the night card leaves it out and names it as asking with its own card.
    it('an opencode-local queue is left off the night card, which names it as needing its own card', async () => {
      const h = setup();
      h.store
        .forecastSettings()
        .save({ queues: 2, runs: [{ runner: 'opencode-local', model: 'default', start: 'now' }] });
      h.queues.freeze(1, [A1]);
      h.queues.freeze(2, [A2]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      const card = nightCard(h);
      assert.ok(card);
      assert.deepEqual(withoutNightGrants(card.args), {
        queues: [{ queue: 1, runner: 'claude', model: 'default', until }],
      });
      const request = h.requests.find((r) => r.tool === 'queue.allow_night')!.request;
      assert.match(request, /^Night, until .*, with no more cards: Q-01 on claude\. /);
      assert.match(request, /Q-02 runs on opencode-local, unsandboxed: it asks with its own cards\./);
      h.store.decide(card.approvalId, 'approve', 'telegram');
      const rows = h.store.db.prepare("SELECT queue FROM queue_standing WHERE state = 'approved'").all();
      assert.deepEqual(
        rows.map((r) => r.queue),
        [1],
        'no standing grant for the opencode-local queue',
      );
    });

    it('a night card for an opencode-local queue is refused; the Italian text names runner, model and own cards', () => {
      assert.throws(
        () =>
          parseNightCard({
            queues: [{ queue: 1, runner: 'opencode-local', model: 'gemma4:26b', until, grant: 'invented' }],
          }),
        /opencode-local/,
      );
      const it = nightRequest(
        { queues: [{ queue: 1, runner: 'codex', model: 'gpt-5', until, grant: 'invented' }] },
        'it',
        {
          now: new Date(),
          timeZone: 'Europe/Rome',
          own: [3],
        },
      );
      assert.match(it, /^Notte, fino a .*, senza altre carte: Q-01 su codex gpt-5\. /);
      assert.match(it, /Resta valido anche dopo un riavvio del servizio/);
      assert.match(it, /Q-03 gira su opencode-local, senza sandbox: chiede con le sue carte\./);
    });

    // B-447-T06 (owner B-447-T04 "2 B"): a queue whose runner is opencode-local (unsandboxed) is not covered by a standing
    // approval: its batch waits on its own start card, which names why; a queue on another runner keeps the queue card.
    it('an opencode-local queue asks with its own start card that names why; no queue card is made', async () => {
      const h = setup({ runner: { runner: 'opencode-local', model: 'default' } });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.deepEqual(h.of('queue.allow'), [], 'no standing queue card for an unsandboxed runner');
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

    it('a claude queue still asks one queue card, not a start card', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.equal(h.of('queue.allow').length, 1);
      assert.deepEqual(h.of('queue.start_batch'), []);
    });

    // B-447-T02: the standing card names every repository in codingRepos the approval covers, in en and it; a queue
    // limited to fewer repositories names only those.
    it('the standing queue card names the repositories it covers, in English and Italian', () => {
      const card = { queue: 1, runner: 'claude' as const, model: 'default', grant: 'invented' };
      const now = new Date();
      assert.match(
        allowRequest(card, 'en', { now, repos: ['alpha', 'beta'] }),
        /until you stop it \(repositories: alpha, beta\):/,
      );
      assert.match(
        allowRequest(card, 'it', { now, repos: ['alpha', 'beta'] }),
        /finché non la fermi \(repository: alpha, beta\):/,
      );
      const one = allowRequest(card, 'en', { now, repos: ['beta'] });
      assert.match(one, /\(repository: beta\)/);
      assert.doesNotMatch(one, /alpha/);
      assert.match(allowRequest(card, 'it', { now, repos: ['beta'] }), /\(repository: beta\)/);
    });

    it('declined: the queue starts nothing and no second card is made', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      h.store.decide(nightCard(h)!.approvalId, 'reject', 'telegram');
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.agents.length, 0);
      assert.deepEqual(h.pending(), []);
      assert.equal(h.of('queue.allow_night').length, 1, 'asked once');
    });

    // B-463-T01: one night card per night: a pass that finds tonight's card, answered or not, makes none.
    for (const answer of ['approve', 'reject', null] as const) {
      it(`a second pass in the same quiet hours makes no second night card (card ${answer ?? 'unanswered'})`, async () => {
        const h = setup();
        h.store.forecastSettings().save({ queues: 2 });
        h.queues.freeze(1, [A1]);
        h.setQuietEnd(new Date(until));
        await h.supervisor.tick();
        if (answer) h.store.decide(nightCard(h)!.approvalId, answer, 'telegram');
        // Another queue starts working later the same night.
        h.queues.freeze(2, [A2]);
        await h.supervisor.tick();
        await h.supervisor.tick();
        assert.equal(h.of('queue.allow_night').length, 1, 'one night card for the night');
      });
    }

    // B-463-T01, review of #2148: tonight starts when the quiet hours began, however long they are.
    it('long quiet hours (19:00-09:00): a card made at 19:30 still blocks a second card at 21:00', async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(1, [A1]);
      // The card is made now, 19:30: quiet hours began 30 min ago and end 13 h 30 min from now.
      const now = Date.now();
      h.setQuietEnd(new Date(now + 13.5 * 3_600_000), new Date(now - 0.5 * 3_600_000));
      await h.supervisor.tick();
      h.queues.freeze(2, [A2]);
      await h.supervisor.tick();
      assert.equal(h.of('queue.allow_night').length, 1, 'one night card for the night');
    });

    it('the next night a night card is proposed again', async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(1, [A1]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      h.store.decide(nightCard(h)!.approvalId, 'reject', 'telegram');
      // The next night's quiet hours begin after last night's card.
      await new Promise((r) => setTimeout(r, 5));
      const next = new Date();
      h.setQuietEnd(new Date(next.getTime() + 14 * 3_600_000), next);
      h.queues.freeze(2, [A2]);
      await h.supervisor.tick();
      assert.equal(h.of('queue.allow_night').length, 2, 'one card each night');
    });

    it("after a restart the ledger keeps tonight's card: no second card the same night", async () => {
      const h = setup();
      h.store.forecastSettings().save({ queues: 2 });
      h.queues.freeze(1, [A1]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      h.restart();
      h.queues.freeze(2, [A2]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.of('queue.allow_night').length, 1, 'one night card for the night');
    });

    it('a Pause ends the night grant of that queue at once', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      h.store.decide(nightCard(h)!.approvalId, 'approve', 'telegram');
      assert.ok(h.grantId(), 'approved');
      await h.supervisor.control(1, 'pause');
      assert.equal(h.grantId(), undefined);
    });

    it('with a queue grant already, or outside quiet hours, no night card is made', async () => {
      const h = setup();
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      assert.deepEqual(
        h.pending().map((r) => r.tool),
        ['queue.allow'],
      );
      h.setQuietEnd(new Date(until));
      await h.supervisor.tick();
      assert.equal(h.of('queue.allow_night').length, 0);
    });
  },
);

// B-478 (2026-12-20, live): Casper refused queue 4's night card because its text said "until today 08:00" (the
// configured zone) while its action carried until 2026-12-20T07:00:00.000Z; the seat has no clock and no zone. Every
// queue card with an end names the exact until its action carries, in English and Italian.
describe(
  'B-478 a queue card with an end names the until its action carries',
  { skip: process.platform === 'win32' },
  () => {
    for (const language of ['en', 'it'] as const) {
      it(`the night card (${language})`, async () => {
        const h = setup({ language });
        h.queues.freeze(1, [A1]);
        const end = new Date(Math.floor((Date.now() + 2 * 3_600_000) / 60_000) * 60_000);
        h.setQuietEnd(end);
        await h.supervisor.tick();
        const card = h.of('queue.allow_night')[0];
        assert.ok(card, 'a night card was made');
        const until = (card.args.queues as { until: string }[])[0]!.until;
        const request = h.requests.find((r) => r.tool === 'queue.allow_night')!.request;
        assert.ok(request.includes(until), `the text names ${until}: ${request}`);
      });

      it(`the queue card of a run with an end time (${language})`, async () => {
        const h = setup({ language });
        const at = Date.now() + 3_600_000;
        h.store.forecastSettings().save({
          queues: 1,
          runs: [{ runner: 'claude', model: 'default', start: 'now', until: { at } }],
        });
        h.queues.freeze(1, [A1]);
        await h.supervisor.tick();
        const card = h.of('queue.allow')[0];
        assert.ok(card, 'a queue card was made');
        const until = card.args.until as string;
        assert.equal(until, new Date(at).toISOString());
        const request = h.requests.find((r) => r.tool === 'queue.allow')!.request;
        assert.ok(request.includes(until), `the text names ${until}: ${request}`);
      });
    }
  },
);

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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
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
      approveAllow(h);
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

    for (const [name, error] of [
      ['a full process queue', full],
      ['a late answer', late],
    ] as const)
      it(`${name}: the queue card is asked again on the next pass, with no save`, async () => {
        const h = setup({ actFails: (call) => (call === 1 ? { error: error() } : undefined) });
        h.queues.freeze(1, [A1]);
        await h.supervisor.tick();
        assert.equal(h.pending().length, 0);
        assert.notEqual(h.queues.grants.standing(1)?.state, 'refused', 'a busy NERV refuses nothing');
        assert.match(h.supervisor.status()[0]!.wait ?? '', /Tried again on the next pass/);
        await h.supervisor.tick();
        approveAllow(h);
        await h.supervisor.tick();
        await h.settled();
        assert.equal(h.agents.length, 1, 'the step started');
      });

    it('a queue card made after all, its answer late: one card waits, and it approves the queue', async () => {
      const h = setup({ actFails: (call) => (call === 1 ? { error: late(), made: true } : undefined) });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.pending().length, 1, 'one card waits');
      approveAllow(h);
      await h.supervisor.tick();
      await h.settled();
      assert.equal(h.agents.length, 1);
    });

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

    it('the night card is asked again on the next pass', async () => {
      const h = setup({ actFails: (call) => (call === 1 ? { error: full() } : undefined) });
      h.queues.freeze(1, [A1]);
      const now = new Date('2026-12-20T23:00:00.000Z');
      h.setClock(now);
      h.setQuietEnd(new Date('2026-12-21T07:00:00.000Z'), new Date('2026-12-20T22:00:00.000Z'));
      await h.supervisor.tick();
      // The same pass then asks with the queue's own card, as for any queue with no grant; either card lets it work.
      await h.supervisor.tick();
      assert.equal(h.pending().length, 1, 'one card waits');
    });

    it('any other answer still refuses until a save', async () => {
      const h = setup({ actFails: () => ({ error: new Error('the gate answered reject') }) });
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      await h.supervisor.tick();
      assert.equal(h.requests.length, 1);
      assert.equal(h.queues.grants.standing(1)?.state, 'refused');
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
      approveAllow(h);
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
      approveAllow(h);
      const release = h.hold();
      await h.supervisor.tick();
      await h.started(1);
      if (cut === 'pause') await h.supervisor.control(1, 'pause');
      release();
      await h.settled();
      if (cut === 'restart') h.queues.grants.recover();
      else {
        await h.supervisor.control(1, 'resume');
        await h.supervisor.tick();
        approveAllow(h);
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
    approveAllow(h);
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

// B-479: a queue count change asked again for every queue's approval, because each queue took another queue's run.
describe('B-479 a queue count change asks only for the queue it adds', { skip: process.platform === 'win32' }, () => {
  it('two approved queues keep their approval when a third is added and removed again', async () => {
    const h = setup();
    const s = h.store.forecastSettings();
    s.save({
      queues: 2,
      runs: [
        { runner: 'claude', model: 'default', start: 'now' },
        { runner: 'codex', model: 'default', start: 'now' },
      ],
    });
    h.queues.freeze(1, [A1]);
    h.queues.freeze(2, [A2]);
    h.hold();
    await h.supervisor.tick();
    for (const card of h.pending().filter((r) => r.tool === 'queue.allow'))
      h.store.decide(card.approvalId, 'approve', 'telegram');
    const grants = () =>
      h.store.db
        .prepare("SELECT queue, runner FROM queue_standing WHERE state IN ('proposed', 'approved') ORDER BY queue")
        .all()
        .map((g) => ({ ...g }));
    const both = [
      { queue: 1, runner: 'claude' },
      { queue: 2, runner: 'codex' },
    ];
    assert.deepEqual(grants(), both);
    const cards = h.of('queue.allow').length;

    for (const queues of [3, 2]) {
      s.save({ ...s.get(), queues });
      await h.supervisor.settingsSaved(false);
      await h.supervisor.tick();
      assert.deepEqual(grants(), both, `with ${queues} queues both approvals hold`);
      assert.equal(h.of('queue.allow').length, cards, `with ${queues} queues nothing is asked again`);
    }
  });

  it('an added queue with a batch is the only one asked for; the count lowered again ends its approval alone', async () => {
    const h = setup();
    const s = h.store.forecastSettings();
    // As an older NERV saved them: no run names its queue.
    const run = (runner: string) => ({ runner, model: 'default', start: 'now' });
    h.store.db
      .prepare('INSERT OR REPLACE INTO forecast_settings(id, settings) VALUES(1, ?)')
      .run(JSON.stringify({ queues: 2, runs: [run('claude'), run('codex')] }));
    for (const [i, step] of [A1, A2, A3].entries()) h.queues.freeze(i + 1, [step]);
    h.hold();
    const pass = async () => {
      await h.supervisor.settingsSaved(false);
      await h.supervisor.tick();
      for (const card of h.pending().filter((r) => r.tool === 'queue.allow'))
        h.store.decide(card.approvalId, 'approve', 'telegram');
    };
    const approved = () =>
      h.store.db
        .prepare("SELECT queue, runner FROM queue_standing WHERE state = 'approved' ORDER BY queue")
        .all()
        .map((g) => `${g.queue} ${g.runner}`);
    await pass();
    assert.deepEqual(approved(), ['1 claude', '2 codex']);
    const cards = h.of('queue.allow').length;

    s.save({ ...s.get(), queues: 3 });
    await pass();
    assert.equal(h.of('queue.allow').length, cards + 1, 'one card, for the added queue');
    assert.deepEqual(approved(), ['1 claude', '2 codex', '3 claude'], 'it runs on config queueRunner');

    s.save({ ...s.get(), queues: 2 });
    await pass();
    assert.deepEqual(approved(), ['1 claude', '2 codex']);
    assert.equal(h.of('queue.allow').length, cards + 1, 'nothing is asked again');
  });
});
