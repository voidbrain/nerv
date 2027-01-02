import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Store } from '../src/store.ts';
import { Lanes, LANE_MAX_MS, laneNotice } from '../src/lanes.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { LaneStarter } from '../src/lane-starter.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { ApiCreditSpend, createClaudeSdkRunner, SDK_MODELS, type SdkQuery } from '../src/claude-sdk-runner.ts';
import { codingJobArgs } from '../src/coding-job-start.ts';
import { builtinToolDescriptors, toolDocs } from '../src/executors.ts';
import type { Proposal } from '../src/ledger.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { createPeerHandlers } from '../src/peer-handlers.ts';

/**
 * F-223-T03, T05, T06: lanes. Neutral fixtures: invented repositories, steps and texts; a fake Agent SDK and a fake
 * API-credit proxy, so nothing leaves the machine.
 */

// A lane starts coding jobs.
const posix = process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false;
const SONNET = SDK_MODELS[0];
/** An invented local model name (F-223-T07). */
const LOCAL = 'local-coder:7b';
const NO_CODING_ON_WINDOWS = 'setup: coding jobs run on macOS and Linux bases, not Windows';
const CASPER = { seat: 'casper', vote: 'approve' as const, reason: 'Matches the request.', confidence: 1 };
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

/** An origin and a clone with steps on main; `edit` changes a file on origin (as a merged PR would). */
function repoWith(root: string, name: string, steps: string[]) {
  const origin = join(root, `${name}.git`);
  const seed = join(root, `${name}-seed`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  mkdirSync(join(seed, 'docs/work/tasks'), { recursive: true });
  mkdirSync(join(seed, 'docs/work/records'), { recursive: true });
  for (const step of steps) {
    writeFileSync(join(seed, `docs/work/tasks/${step}.json`), JSON.stringify({ id: step, title: `Invented ${step}` }));
    writeFileSync(join(seed, `docs/work/records/${step.slice(0, 5)}.md`), `# ${step.slice(0, 5)}\n`);
  }
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'steps');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  const local = join(root, name);
  execFileSync('git', ['clone', '-q', origin, local]);
  return {
    id: name,
    local,
    edit(path: string, text: string) {
      writeFileSync(join(seed, path), text);
      git(seed, 'commit', '-qam', `edit ${path}`);
      git(seed, 'push', '-q', 'origin', 'main');
    },
  };
}

/** A fake SDK whose job commits in its worktree (or not), and a fake proxy that counts `cost`. */
function fakeRunnerDeps(store: Store, opts: { commit?: boolean; cost?: number; fail?: boolean } = {}) {
  const budgets: number[] = [];
  const query: SdkQuery = ({ options }) =>
    (async function* () {
      budgets.push(options.maxBudgetUsd!);
      if (opts.commit !== false) {
        writeFileSync(join(options.cwd!, 'work.txt'), 'done\n');
        git(options.cwd!, 'add', '.');
        git(options.cwd!, 'commit', '-qm', 'work');
      }
      yield {
        type: 'result',
        subtype: 'success',
        is_error: opts.fail === true,
        result: opts.fail ? 'It did not work.' : 'Committed.',
        total_cost_usd: 0,
        session_id: 's',
        modelUsage: {},
      } as never;
    })();
  const credit = {
    key: () => 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000',
    grant: async () => ({
      baseUrl: 'http://127.0.0.1:9',
      token: 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN',
      usage: () => ({ tokens: 10, costUsd: opts.cost ?? 0.2 }),
      idle: async () => {},
      revoke: () => {},
    }),
  };
  return { budgets, query, credit };
}

/** The lanes of these tests end an hour from now, so they work at any hour of the day (B-569). */
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

function setup(opts: { commit?: boolean; cost?: number; fail?: boolean; dayUsd?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-lanes-'));
  const alpha = repoWith(root, 'alpha', ['F-001-T01', 'F-001-T02', 'F-001-T03', 'F-003-T01']);
  const beta = repoWith(root, 'beta', ['F-002-T01']);
  const home = join(root, 'home');
  mkdirSync(home);
  const baseConfig = {
    timeZone: 'UTC',
    apiCredit: { jobUsd: 1, dayUsd: opts.dayUsd ?? 10 },
    codingRepos: [
      { id: 'alpha', localPath: alpha.local, defaultBranch: 'main' },
      { id: 'beta', localPath: beta.local, defaultBranch: 'main' },
    ],
  };
  /** F-223-T10: rewrites config.json with these fields added (language, watch quiet hours). */
  const config = (extra: Record<string, unknown> = {}) =>
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...baseConfig, ...extra }));
  config();
  const store = new Store(join(home, 'nerv.db'), undefined, { home });
  const fake = fakeRunnerDeps(store, opts);
  const inbox: string[] = [];
  const localRuns: string[] = [];
  const jobs = new CodingJobs({
    db: store.db,
    allowlist: () => [
      { id: 'alpha', localPath: alpha.local, defaultBranch: 'main' },
      { id: 'beta', localPath: beta.local, defaultBranch: 'main' },
    ],
    runnerFor: (agent, model, { laneId } = {}) => {
      // F-223-T07: a fake local runner (opencode on a local model): no dollar meter, it commits or not.
      if (agent === 'opencode')
        return async (cwd: string) => {
          localRuns.push(model ?? '');
          if (opts.commit !== false) {
            writeFileSync(join(cwd, 'work.txt'), 'done\n');
            git(cwd, 'add', '.');
            git(cwd, 'commit', '-qm', 'work');
          }
          return { testPassed: opts.fail !== true, testSummary: 'Local run.', tokens: 0, costUsd: 0 };
        };
      const lane = laneId ? store.lanes.get(laneId) : undefined;
      return createClaudeSdkRunner({
        credit: fake.credit,
        caps: { jobUsd: 1, dayUsd: opts.dayUsd ?? 10 },
        spend: new ApiCreditSpend(store.db),
        today: () => new Date().toISOString().slice(0, 10),
        timeoutMs: 10_000,
        query: fake.query,
        ...(model ? { model } : {}),
        ...(lane ? { lane: { id: lane.id, capUsd: lane.capUsd } } : {}),
      });
    },
    onEnded: (end) => store.laneJobEnded(end),
    jobsPerRepo: () => store.jobsPerRepo(),
    notify: (m) => inbox.push(m),
  });
  store.codingJobs = jobs;
  /** The gate as the runtime runs it, with Casper's approval: prepare, then ballot in the ledger. */
  const act = async (action: OwnerAction, trust: 'trusted' | 'tainted' = 'trusted', casper = true) => {
    const sortieId = store.ledger.openSortie('owner', action.request, trust);
    const proposal: Proposal = await store.prepareProposal({
      tool: action.tool,
      args: action.args,
      stage: 'production',
      ...(casper ? { casper: CASPER } : {}),
      ...(action.lane ? { lane: action.lane } : {}),
    });
    const r = store.runAction(sortieId, proposal);
    const jobId = (r as { result?: { jobId?: string } }).result?.jobId;
    if (jobId) await jobs.settled(jobId);
    return r;
  };
  const start = (laneId: string | undefined, repoId: string, stepId: string, over: Record<string, unknown> = {}) =>
    act({
      request: `start ${stepId}`,
      tool: 'coding.start_job',
      args: { ...codingJobArgs({ repoId, stepId, agent: 'claude-sdk', model: SONNET }), ...over },
      ...(laneId ? { lane: laneId } : {}),
    });
  /** Proposes a lane, makes its card and approves it as a Telegram tap does (F-223-T09: the only way to turn it on). */
  const lane = async (refs: string[], capUsd = 5, local?: { jobs: number }) => {
    const { card } = await store.createLane({
      refs,
      until: inAnHour(),
      ...(local ? { runner: 'opencode', model: LOCAL, jobs: local.jobs } : { model: 'sonnet', capUsd }),
    });
    const proposed = await act({ request: 'approve lane', tool: 'lane.approve', args: card });
    assert.ok(proposed.approvalId, 'the lane has its card');
    store.decide(proposed.approvalId!, 'approve', 'telegram');
    return String(card.laneId);
  };
  const close = () => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { store, alpha, beta, act, start, lane, inbox, localRuns, budgets: fake.budgets, close, config };
}

describe('B-569: a lane with no end given', { skip: posix }, () => {
  it('ends at 23:59, also when it is made in the last minute of the day', async () => {
    const t = setup();
    try {
      const end = async (now: string) => {
        const { card } = await t.store.createLane(
          { refs: ['alpha:F-001-T01'], model: 'sonnet', capUsd: 2 },
          new Date(now),
        );
        return card.until;
      };
      assert.equal(await end('2026-12-22T23:58:30.000Z'), '2026-12-22T23:59:00.000Z');
      assert.equal(await end('2026-12-22T23:59:00.000Z'), '2026-12-23T23:59:00.000Z');
      assert.equal(await end('2026-12-22T23:59:30.000Z'), '2026-12-23T23:59:00.000Z');
      assert.equal(await end('2026-12-23T00:00:00.000Z'), '2026-12-23T23:59:00.000Z');
    } finally {
      t.close();
    }
  });
});

describe('F-223-T05: nerv lane propose refuses what a lane cannot be', { skip: posix }, () => {
  it('a missing or zero cap, a cap over the day cap, an unknown repo or model, another runner, no steps', async () => {
    const t = setup();
    try {
      const base = { refs: ['alpha:F-001-T01'], model: 'sonnet', capUsd: 2 };
      await assert.rejects(() => t.store.createLane({ ...base, capUsd: 0 }), /dollar cap above zero/);
      await assert.rejects(() => t.store.createLane({ ...base, capUsd: Number.NaN }), /dollar cap above zero/);
      await assert.rejects(() => t.store.createLane({ ...base, capUsd: 11 }), /at most the day cap \(\$10\.00\)/);
      await assert.rejects(
        () => t.store.createLane({ ...base, refs: ['gamma:F-001-T01'] }),
        /"gamma" is not in codingRepos/,
      );
      await assert.rejects(() => t.store.createLane({ ...base, model: 'claude-opus-5-5' }), /A lane runs on/);
      await assert.rejects(() => t.store.createLane({ ...base, runner: 'codex' }), /claude-sdk jobs only/);
      await assert.rejects(() => t.store.createLane({ ...base, refs: [] }), /at least one step/);
      await assert.rejects(() => t.store.createLane({ ...base, refs: ['alpha:F-001-T09'] }), /no task file/);
      await assert.rejects(
        () => t.store.createLane({ ...base, refs: ['alpha:F-001-T01', 'alpha:F-001-T01'] }),
        /twice/,
      );
    } finally {
      t.close();
    }
  });

  it('a proposed lane stays pending; neither the CLI nor the admin API can approve it; revoke of an unknown id says so', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01'],
        model: 'sonnet',
        capUsd: 2,
        until: inAnHour(),
      });
      const laneId = String(card.laneId);
      assert.equal(t.store.lanes.get(laneId)?.state, 'pending');
      // A pending lane covers nothing.
      const before = await t.start(laneId, 'alpha', 'F-001-T01');
      assert.equal(before.outcome, 'approval');
      assert.match(before.reason, /Not covered by lane .*: the lane is pending/);
      const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
      assert.equal(proposed.pattern, 'blue');
      assert.ok(proposed.approvalId);
      await assert.rejects(
        t.act({ request: 'again', tool: 'lane.approve', args: card }),
        /already has its approval card/,
      );
      // F-223-T09 (owner, 2026-12-14, "a for now, Telegram"): only a Telegram tap turns a lane on.
      for (const source of ['cli', 'api', 'dashboard'] as const)
        assert.throws(() => t.store.decide(proposed.approvalId!, 'approve', source), /only by a tap in Telegram/);
      assert.equal(t.store.lanes.get(laneId)?.state, 'pending');
      t.store.decide(proposed.approvalId!, 'approve', 'telegram');
      const lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.state, 'active');
      assert.ok(Date.parse(lane.expires!) - Date.parse(lane.decided!) <= LANE_MAX_MS);
      assert.throws(() => t.store.lanes.revoke('lane-00000000'), /No lane lane-00000000/);
    } finally {
      t.close();
    }
  });

  it('a rejected lane card leaves the lane rejected', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01'],
        model: 'haiku',
        capUsd: 2,
        until: inAnHour(),
      });
      assert.equal(card.model, SDK_MODELS[1], 'haiku is stored as its full model id');
      const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
      t.store.decide(proposed.approvalId!, 'reject', 'cli');
      assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'rejected');
    } finally {
      t.close();
    }
  });

  it('a lane card must show exactly the lane: changed arguments are refused before a card', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01'],
        model: 'sonnet',
        capUsd: 2,
        until: inAnHour(),
      });
      await assert.rejects(
        t.act({ request: 'approve lane', tool: 'lane.approve', args: { ...card, capUsd: 9 } }),
        /exactly a pending lane/,
      );
    } finally {
      t.close();
    }
  });
});

describe('F-223-T03: an active lane covers its own next starts and nothing else', { skip: posix }, () => {
  it('covers the next step: its own ledger entry, granted "covered by lane", the job runs at the checked commit', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02']);
      const r = await t.start(laneId, 'alpha', 'F-001-T01');
      assert.equal(r.outcome, 'grant');
      assert.equal(r.reason, `covered by lane ${laneId}`);
      const lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.refs[0]!.state, 'succeeded');
      assert.equal(lane.refs[0]!.startRef, git(t.alpha.local, 'rev-parse', 'origin/main'));
      assert.match(t.inbox.at(-1)!, new RegExp(`lane ${laneId}\\) completed`));
      // The grant binds the lane and the commit it checked.
      const row = t.store.db
        .prepare("SELECT args FROM actions WHERE tool='coding.start_job' ORDER BY rowid DESC LIMIT 1")
        .get() as { args: string };
      assert.equal(JSON.parse(row.args).laneId, laneId);
    } finally {
      t.close();
    }
  });

  it('each miss gives the per-job card with the reason; a miss on its own next step stops the lane', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02']);
      const card = async (p: Promise<{ outcome: string; reason: string }>, why: RegExp) => {
        const r = await p;
        assert.equal(r.outcome, 'approval');
        assert.match(r.reason, why);
      };
      await card(t.start(laneId, 'beta', 'F-002-T01'), /not one of its steps/);
      await card(t.start(laneId, 'alpha', 'F-001-T02'), /not the lane's next step/);
      await card(t.start(undefined, 'alpha', 'F-001-T01'), /^Pattern Blue always needs the owner\.$/);
      assert.equal(t.store.lanes.get(laneId)?.state, 'active', 'misses outside its next step leave the lane');
      await card(t.start(laneId, 'alpha', 'F-001-T01', { model: SDK_MODELS[1] }), /the model is/);
      const lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.state, 'stopped');
      assert.equal(lane.refs[0]!.state, 'carded');
      await card(t.start(laneId, 'alpha', 'F-001-T02'), /the lane is stopped/);
    } finally {
      t.close();
    }
  });

  for (const [name, over, why] of [
    ['another runner', { agent: 'codex' }, /the runner is codex/],
    ["a prompt not the step's own", { prompt: 'Do something else.' }, /prompt is not the step's own/],
  ] as const)
    it(`${name} brings back the card and stops the lane`, async () => {
      const t = setup();
      try {
        const laneId = await t.lane(['alpha:F-001-T01']);
        const r = await t.start(laneId, 'alpha', 'F-001-T01', over);
        assert.equal(r.outcome, 'approval');
        assert.match(r.reason, why);
        assert.equal(t.store.lanes.get(laneId)?.state, 'stopped');
      } finally {
        t.close();
      }
    });

  it('a tainted conversation or no Casper approval is never covered', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      const args = codingJobArgs({ repoId: 'alpha', stepId: 'F-001-T01', agent: 'claude-sdk', model: SONNET });
      const r = await t.act({ request: 'x', tool: 'coding.start_job', args, lane: laneId }, 'trusted', false);
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /a seat did not approve it/);
      const t2 = setup();
      try {
        const lane2 = await t2.lane(['alpha:F-001-T01']);
        const tainted = await t2.act({ request: 'x', tool: 'coding.start_job', args, lane: lane2 }, 'tainted');
        assert.notEqual(tainted.outcome, 'grant');
        assert.doesNotMatch(tainted.reason, /^covered by lane/);
        assert.equal(t2.store.lanes.get(lane2)?.state, 'stopped', 'its own next step from a tainted sortie stops it');
      } finally {
        t2.close();
      }
    } finally {
      t.close();
    }
  });

  it('push_pr, follow-ups, PR approval and other Blue actions are never covered by an active lane', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      for (const [tool, args] of [
        ['coding.push_pr', { jobId: 'job-1', title: 'Invented' }],
        ['coding.followup_job', { jobId: 'job-1', prompt: 'more' }],
        ['coding.approve_pr', { jobId: 'job-1' }],
        ['coding.stop_job', { jobId: 'job-1' }],
      ] as const) {
        // The ordinary gate decides these as before; the lane adds nothing and names why on a card.
        const r = await t.act({ request: tool, tool, args, lane: laneId }).catch((e: Error) => ({ reason: e.message }));
        assert.doesNotMatch(r.reason, /^covered by lane/, tool);
      }
      assert.equal(t.store.lanes.get(laneId)?.state, 'active');
      assert.equal(t.store.lanes.get(laneId)?.refs[0]!.state, 'pending');
    } finally {
      t.close();
    }
  });

  it('laneId and startRef are refused on a start that no lane made', async () => {
    const t = setup();
    try {
      await assert.rejects(t.start(undefined, 'alpha', 'F-001-T01', { laneId: 'lane-00000000' }), /set only by a lane/);
      await assert.rejects(t.start(undefined, 'alpha', 'F-001-T01', { startRef: 'abc' }), /set only by a lane/);
    } finally {
      t.close();
    }
  });

  it('a task file or record edited on origin after approval brings back the card and stops the lane', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      t.alpha.edit('docs/work/records/F-001.md', '# F-001\n\nDo something else instead.\n');
      const r = await t.start(laneId, 'alpha', 'F-001-T01');
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /docs\/work\/records\/F-001\.md changed since the owner approved the lane/);
      assert.equal(t.store.lanes.get(laneId)?.state, 'stopped');
    } finally {
      t.close();
    }
  });

  it('the cap: a lane whose spend leaves less than the floor stops; the job budget is the least of job, lane and day', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'], 1.5);
      const spend = new ApiCreditSpend(t.store.db);
      await t.start(laneId, 'alpha', 'F-001-T01');
      assert.equal(t.budgets[0], 1, 'job cap');
      // A held reservation of the lane counts against it (here, settled spend from earlier jobs).
      spend.reserve('2026-12-14', 0.25, laneId);
      spend.settle(spend.reserve('2026-12-14', 0.4, laneId), 0.4);
      // Used: 0.2 + 0.25 + 0.4 = 0.85 of 1.5, so the budget is 0.65.
      await t.start(laneId, 'alpha', 'F-001-T02');
      assert.ok(Math.abs(t.budgets[1]! - 0.65) < 1e-9, `budget ${t.budgets[1]}`);
      // Used now 1.05: 0.45 left, below the floor of 0.5.
      const r = await t.start(laneId, 'alpha', 'F-001-T03');
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /cap is reached/);
      assert.match(t.store.lanes.get(laneId)!.stopReason!, /cap is reached/);
    } finally {
      t.close();
    }
  });

  it('two failed jobs in a row stop the lane (no commit counts as failed); one failure does not; a success resets', async () => {
    const t = setup({ commit: false });
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03']);
      await t.start(laneId, 'alpha', 'F-001-T01');
      let lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.refs[0]!.state, 'failed');
      assert.equal(lane.refs[0]!.note, 'no commit on its branch');
      assert.equal(lane.state, 'active', 'one failure does not stop it');
      await t.start(laneId, 'alpha', 'F-001-T02');
      lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.state, 'stopped');
      assert.match(lane.stopReason!, /two failed jobs in a row \(alpha:F-001-T01, alpha:F-001-T02\)/);
      assert.match(
        t.inbox.join('\n') +
          t.store
            .inboxPage()
            .items.map((i) => i.message)
            .join('\n'),
        /stopped: two failed/,
      );
    } finally {
      t.close();
    }
    const lanes = new Lanes(new (await import('node:sqlite')).DatabaseSync(':memory:'));
    const l = lanes.propose(
      {
        refs: ['F-001-T01', 'F-001-T02', 'F-001-T03'].map((step) => ({
          repo: 'alpha',
          step,
          blobs: { [`docs/work/tasks/${step}.json`]: 'a' },
        })),
        model: SONNET,
        capUsd: 2,
        until: new Date(Date.now() + 3_600_000),
      },
      { allowlist: ['alpha'], dayUsd: 10 },
    );
    lanes.approve(l.id);
    const mark = (step: string) => {
      const lane = lanes.get(l.id)!;
      lane.refs.find((r) => r.step === step)!.state = 'started';
      // the gate marks a ref started; here directly, to test the count alone
      (lanes as unknown as { save(x: unknown): void }).save(lane);
    };
    mark('F-001-T01');
    lanes.ended(l.id, 'alpha', 'F-001-T01', false, 'failed');
    mark('F-001-T02');
    lanes.ended(l.id, 'alpha', 'F-001-T02', true, '');
    mark('F-001-T03');
    assert.equal(lanes.ended(l.id, 'alpha', 'F-001-T03', false, 'failed')?.state, 'done', 'a success reset the count');
  });

  it('expiry: an expired lane covers nothing and stops; revoke stops new starts at once', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'beta:F-002-T01']);
      t.store.db
        .prepare('UPDATE lanes SET expires=? WHERE id=?')
        .run(new Date(Date.now() - 1000).toISOString(), laneId);
      const r = await t.start(laneId, 'alpha', 'F-001-T01');
      assert.equal(r.outcome, 'approval');
      assert.equal(t.store.lanes.get(laneId)?.stopReason, 'it expired');
      const other = await t.lane(['alpha:F-001-T01']);
      t.store.lanes.revoke(other);
      assert.deepEqual(t.store.laneStarts(), []);
      assert.match((await t.start(other, 'alpha', 'F-001-T01')).reason, /revoked by the owner/);
    } finally {
      t.close();
    }
  });

  it('F-239-T02: a lane starts a second job beside its first only while its cap has room for a whole one', async () => {
    const t = setup();
    try {
      const running = async (capUsd: number) => {
        const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-003-T01'], capUsd);
        const lane = t.store.lanes.get(laneId)!;
        // Its record's next step would wait: this lane goes on with another record.
        lane.refs.splice(1, 1);
        Object.assign(lane.refs[0]!, { state: 'started', claimed: new Date().toISOString() });
        (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
        return laneId;
      };
      const poor = await running(1.5);
      assert.deepEqual(t.store.laneStarts(), [], 'the running job may take 1 of 1.50, before it has reserved it too');
      assert.equal(t.store.lanes.get(poor)?.state, 'active', 'the lane waits, it does not stop');
      t.store.lanes.revoke(poor);
      const laneId = await running(2);
      t.config({ codingJobsPerRepo: 1 });
      assert.deepEqual(t.store.laneStarts(), []);
      t.config();
      assert.deepEqual(
        t.store.laneStarts().map((s) => s.stepId),
        ['F-003-T01'],
      );
      assert.equal((await t.start(laneId, 'alpha', 'F-003-T01')).outcome, 'grant', 'the gate covers it');
    } finally {
      t.close();
    }
  });

  it('F-239-T02: three jobs of a lane that start together never hold more than its cap', async () => {
    const t = setup();
    try {
      const spend = new ApiCreditSpend(t.store.db);
      let end = () => {};
      const ended = new Promise<void>((done) => (end = done));
      const { credit, query } = fakeRunnerDeps(t.store, { commit: false });
      const runner = createClaudeSdkRunner({
        credit,
        caps: { jobUsd: 1, dayUsd: 10 },
        spend,
        today: () => new Date().toISOString().slice(0, 10),
        timeoutMs: 10_000,
        query: ((q: Parameters<SdkQuery>[0]) =>
          (async function* () {
            await ended;
            yield* query(q);
          })()) as unknown as SdkQuery,
        lane: { id: 'lane-0a1b2c3d', capUsd: 1.7 },
      });
      const runs = [1, 2, 3].map((n) =>
        runCodingJobInWorktree(
          { repoId: 'alpha', jobId: `cap-${n}`, prompt: 'x' },
          [{ id: 'alpha', localPath: t.alpha.local, defaultBranch: 'main' }],
          runner,
        ),
      );
      const refused = await Promise.race(runs);
      assert.equal(refused.status, 'not_started', 'nothing is left for the third');
      assert.equal(spend.laneUsed('lane-0a1b2c3d'), 1.7, 'one holds 1, another what is left');
      end();
      await Promise.all(runs);
    } finally {
      t.close();
    }
  });

  it('one job of a record at a time, in parallel across repositories', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:F-002-T01']);
      assert.deepEqual(
        t.store.laneStarts().map((s) => `${s.repoId}:${s.stepId}`),
        ['alpha:F-001-T01', 'beta:F-002-T01'],
      );
      // While alpha's job runs (its ref started), alpha waits and beta still starts.
      const lane = t.store.lanes.get(laneId)!;
      lane.refs[0]!.state = 'started';
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      assert.deepEqual(
        t.store.laneStarts().map((s) => `${s.repoId}:${s.stepId}`),
        ['beta:F-002-T01'],
      );
      const r = await t.start(laneId, 'alpha', 'F-001-T02');
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /not the lane's next step|still running/);
    } finally {
      t.close();
    }
  });

  it('no executor tool creates, changes or extends a lane, and Misato is not told of lane.approve', () => {
    assert.ok(!toolDocs.some((d) => d.name.startsWith('lane.')), 'lane.approve is not offered to the planner');
    assert.deepEqual(
      builtinToolDescriptors.filter((d) => d.name.startsWith('lane.')).map((d) => d.name),
      ['lane.approve'],
    );
  });
});

describe('F-223-T06: the lane starter, across the join with a fake SDK', { skip: posix }, () => {
  it('runs a three-step lane over two repositories without cards; a record edited on origin brings back the card', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'beta:F-002-T01', 'alpha:F-001-T02', 'alpha:F-001-T03']);
      const outcomes: string[] = [];
      const starter = new LaneStarter({
        next: async () => t.store.laneStarts(),
        act: async (action) => {
          const r = await t.act(action);
          outcomes.push(`${String(action.args.repoId)}:${String(action.args.stepId)} ${r.outcome}`);
          return r;
        },
      });
      await starter.tick();
      assert.deepEqual(outcomes.sort(), ['alpha:F-001-T01 grant', 'beta:F-002-T01 grant']);
      await starter.tick();
      assert.deepEqual(outcomes.slice(2), ['alpha:F-001-T02 grant']);
      assert.equal(t.store.approvals().filter((a) => a.card.tool === 'coding.start_job').length, 0, 'no card');
      t.alpha.edit('docs/work/tasks/F-001-T03.json', JSON.stringify({ id: 'F-001-T03', title: 'Changed' }));
      await starter.tick();
      assert.deepEqual(outcomes.slice(3), ['alpha:F-001-T03 approval']);
      const cards = t.store.approvals().filter((a) => a.card.tool === 'coding.start_job');
      assert.equal(cards.length, 1);
      assert.match(cards[0]!.card.reason, /F-001-T03\.json changed since the owner approved the lane/);
      assert.equal(t.store.lanes.get(laneId)?.state, 'stopped');
      await starter.tick();
      assert.equal(outcomes.length, 4, 'a stopped lane proposes nothing more');
    } finally {
      t.close();
    }
  });
});

describe('F-223-T06: a lane job lost to a service stop does not hold its repository forever', { skip: posix }, () => {
  it('a started ref whose job no longer runs ends as a failure, and the repository goes on', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01', 'alpha:F-001-T02'],
        until: inAnHour(),
        model: 'sonnet',
        capUsd: 2,
      });
      const laneId = String(card.laneId);
      t.store.lanes.approve(laneId);
      const lane = t.store.lanes.get(laneId)!;
      Object.assign(lane.refs[0]!, {
        state: 'started',
        jobId: 'f-001-t01-lost0000',
        claimed: new Date().toISOString(),
      });
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      // No eva_jobs receipt is running for that job (the service that ran it stopped).
      assert.deepEqual(
        t.store.laneStarts().map((s) => s.stepId),
        ['F-001-T02'],
      );
      const after = t.store.lanes.get(laneId)!;
      assert.equal(after.refs[0]!.state, 'failed');
      assert.match(after.refs[0]!.note!, /interrupted/);
      assert.equal(after.failures, 1);
    } finally {
      t.close();
    }
  });
});

describe('F-223-T03: design review fixes', { skip: posix }, () => {
  it('the per-job card a lane miss gives is an ordinary start: no lane id, no fixed commit', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      const r = await t.start(laneId, 'alpha', 'F-001-T01', { model: SDK_MODELS[1] });
      assert.equal(r.outcome, 'approval');
      const card = t.store.approvals().find((a) => a.id === r.approvalId)!.card;
      assert.equal('laneId' in card.args, false);
      assert.equal('startRef' in card.args, false);
    } finally {
      t.close();
    }
  });

  it('a revoke from another process is never overwritten by the service writing the lane back', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02']);
      const lane = t.store.lanes.get(laneId)!;
      lane.refs[0]!.state = 'started';
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      new Lanes(t.store.db).revoke(laneId);
      t.store.lanes.ended(laneId, 'alpha', 'F-001-T01', true, '');
      const after = t.store.lanes.get(laneId)!;
      assert.equal(after.state, 'stopped');
      assert.equal(after.stopReason, 'revoked by the owner');
      assert.equal(after.refs[0]!.state, 'succeeded');
    } finally {
      t.close();
    }
  });

  it('a covered start refused because another job holds the repository waits for its turn, not a failure', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      t.store.db
        .prepare(
          "INSERT INTO eva_jobs VALUES('coding-f-001-t02-0a1b2c3d','s','coding:alpha','h','running',?,NULL,NULL,?,'')",
        )
        .run(new Date().toISOString(), process.pid);
      await t.start(laneId, 'alpha', 'F-001-T01');
      const lane = t.store.lanes.get(laneId)!;
      assert.equal(lane.refs[0]!.state, 'pending');
      assert.equal(lane.failures, 0);
      assert.equal(lane.state, 'active');
    } finally {
      t.close();
    }
  });

  it('B-387-T03: a job the runner refuses (not_started) stops the lane for its cap, not as a failed job', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02']);
      const lane = t.store.lanes.get(laneId)!;
      lane.refs[0]!.state = 'started';
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      t.store.laneJobEnded({
        runId: 'r1',
        repoId: 'alpha',
        stepId: 'F-001-T01',
        laneId,
        result: {
          status: 'not_started',
          repoId: 'alpha',
          worktreePath: '/nowhere',
          branch: 'coding/r1',
          diffSummary: '',
          testResult: { passed: false, summary: 'the day cap is reached' },
          spend: { tokens: 0, costUsd: 0 },
        },
      });
      const after = t.store.lanes.get(laneId)!;
      assert.equal(after.failures, 0);
      assert.equal(after.refs[0]!.state, 'pending');
      assert.equal(after.state, 'stopped');
      assert.match(after.stopReason!, /^its cap is reached/);
    } finally {
      t.close();
    }
  });

  it('B-556: a lane whose job is refused on Windows stops for that reason, not for its cap', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      const lane = t.store.lanes.get(laneId)!;
      lane.refs[0]!.state = 'started';
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      t.store.laneJobEnded({
        runId: 'r1',
        repoId: 'alpha',
        stepId: 'F-001-T01',
        laneId,
        result: {
          status: 'not_started',
          repoId: 'alpha',
          worktreePath: '/nowhere',
          branch: 'coding/r1',
          diffSummary: '',
          testResult: { passed: false, summary: NO_CODING_ON_WINDOWS },
          spend: { tokens: 0, costUsd: 0 },
        },
      });
      const after = t.store.lanes.get(laneId)!;
      assert.deepEqual([after.state, after.failures, after.refs[0]!.state], ['stopped', 0, 'pending']);
      assert.match(laneNotice(after, 'en'), /coding jobs run on macOS and Linux bases, not Windows/);
      assert.match(laneNotice(after, 'it'), /i job di codice girano su basi macOS e Linux, non Windows/);
      assert.doesNotMatch(JSON.stringify(after) + laneNotice(after, 'it'), /cap (is )?reached|tetto/);
    } finally {
      t.close();
    }
  });

  it('B-387-T03 review: the cap stop reads in Italian and English, said once, whatever the runner wrote', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      const lane = t.store.lanes.get(laneId)!;
      lane.refs[0]!.state = 'started';
      (t.store.lanes as unknown as { save(x: unknown): void }).save(lane);
      t.store.laneJobEnded({
        runId: 'r1',
        repoId: 'alpha',
        stepId: 'F-001-T01',
        laneId,
        result: {
          status: 'not_started',
          repoId: 'alpha',
          worktreePath: '/nowhere',
          branch: 'coding/r1',
          diffSummary: '',
          testResult: { passed: false, summary: `Not started: lane ${laneId} reached its cap of $5.00 ($4.90 used).` },
          spend: { tokens: 0, costUsd: 0 },
        },
      });
      const after = t.store.lanes.get(laneId)!;
      assert.equal(after.stopReason, 'its cap is reached (the runner refused the job)');
      const italian = laneNotice(after, 'it');
      assert.match(italian, /si è fermata: ha raggiunto il tetto \(il runner ha rifiutato il job\)\./);
      assert.doesNotMatch(italian, /cap|reached|refused|Not started/);
      const en = laneNotice(after, 'en');
      assert.equal(en.match(/cap/g)?.length, 1, en);
    } finally {
      t.close();
    }
  });

  it('a Telegram tap on a lane card after the lane was revoked turns nothing on', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01'],
        model: 'sonnet',
        capUsd: 2,
        until: inAnHour(),
      });
      const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
      t.store.lanes.revoke(String(card.laneId));
      const decided = t.store.decide(proposed.approvalId!, 'approve', 'telegram') as { error?: string };
      assert.match(String(decided.error), /stopped|not the lane/);
      assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'stopped');
    } finally {
      t.close();
    }
  });
});

describe(
  'F-223-T09: only a Telegram tap turns a lane on (owner, 2026-12-14: "a for now, Telegram")',
  { skip: posix },
  () => {
    it('a dashboard approval of a lane card is refused and leaves it pending; the dashboard may still reject', async () => {
      const t = setup();
      try {
        const { card } = await t.store.createLane({
          refs: ['alpha:F-001-T01'],
          model: 'sonnet',
          capUsd: 2,
          until: inAnHour(),
        });
        const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
        assert.throws(() => t.store.decide(proposed.approvalId!, 'approve', 'dashboard'), /only by a tap in Telegram/);
        assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'pending');
        t.store.decide(proposed.approvalId!, 'reject', 'dashboard');
        assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'rejected');
      } finally {
        t.close();
      }
    });

    it('a Telegram approval turns the lane on', async () => {
      const t = setup();
      try {
        const { card } = await t.store.createLane({
          refs: ['alpha:F-001-T01'],
          model: 'sonnet',
          capUsd: 2,
          until: inAnHour(),
        });
        const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
        t.store.decide(proposed.approvalId!, 'approve', 'telegram');
        assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'active');
      } finally {
        t.close();
      }
    });
  },
);

describe(
  'F-223-T07: lanes for local runners, capped by a job count and time instead of dollars',
  { skip: posix },
  () => {
    const local = { agent: 'opencode', model: LOCAL };

    it('a local lane needs a job count and no dollar cap; a dollar lane takes no job count; other runners are refused', async () => {
      const t = setup();
      try {
        const refs = ['alpha:F-001-T01', 'alpha:F-001-T02'];
        const base = { refs, runner: 'opencode', model: LOCAL, until: inAnHour() };
        await assert.rejects(() => t.store.createLane(base), /needs a job count/);
        for (const jobs of [0, -1, 1.5, Number.NaN])
          await assert.rejects(() => t.store.createLane({ ...base, jobs }), /job count is a whole number from 1 to 2/);
        await assert.rejects(() => t.store.createLane({ ...base, jobs: 3 }), /job count is a whole number from 1 to 2/);
        await assert.rejects(() => t.store.createLane({ ...base, jobs: 1, capUsd: 2 }), /no dollar meter/);
        await assert.rejects(() => t.store.createLane({ ...base, jobs: 1, model: 'not a model!' }), /local model/);
        // A cloud-tagged Ollama model runs remotely, with no dollar meter: never a local lane.
        await assert.rejects(() => t.store.createLane({ ...base, jobs: 1, model: 'coder:480b-cloud' }), /local model/);
        await assert.rejects(
          () => t.store.createLane({ refs, model: 'sonnet', capUsd: 2, jobs: 1 }),
          /capped in dollars/,
        );
        await assert.rejects(
          () => t.store.createLane({ refs, runner: 'claude', model: 'sonnet', capUsd: 2 }),
          /not claude/,
        );
        const { card } = await t.store.createLane({ ...base, jobs: 1 });
        assert.deepEqual(Object.keys(card), ['laneId', 'steps', 'runner', 'model', 'jobs', 'until']);
        assert.equal(card.runner, 'opencode');
        assert.equal(card.jobs, 1);
      } finally {
        t.close();
      }
    });

    it('only a Telegram tap turns a local lane on', async () => {
      const t = setup();
      try {
        const { card } = await t.store.createLane({
          refs: ['alpha:F-001-T01'],
          until: inAnHour(),
          runner: 'opencode',
          model: LOCAL,
          jobs: 1,
        });
        const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
        assert.ok(proposed.approvalId);
        for (const source of ['cli', 'api', 'dashboard'] as const)
          assert.throws(() => t.store.decide(proposed.approvalId!, 'approve', source), /only by a tap in Telegram/);
        assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'pending');
        t.store.decide(proposed.approvalId!, 'approve', 'telegram');
        assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'active');
      } finally {
        t.close();
      }
    });

    it('the lane starter runs local jobs without cards, one per repository, and stops at the job count', async () => {
      const t = setup();
      try {
        const laneId = await t.lane(['alpha:F-001-T01', 'beta:F-002-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'], 0, {
          jobs: 3,
        });
        const outcomes: string[] = [];
        const starter = new LaneStarter({
          next: async () => t.store.laneStarts(),
          act: async (action) => {
            const r = await t.act(action);
            outcomes.push(
              `${String(action.args.repoId)}:${String(action.args.stepId)} ${String(action.args.agent)} ${r.outcome}`,
            );
            return r;
          },
        });
        await starter.tick();
        await starter.tick();
        await starter.tick();
        assert.deepEqual(outcomes.sort(), [
          'alpha:F-001-T01 opencode grant',
          'alpha:F-001-T02 opencode grant',
          'beta:F-002-T01 opencode grant',
        ]);
        assert.deepEqual(t.localRuns, [LOCAL, LOCAL, LOCAL]);
        assert.equal(t.store.approvals().filter((a) => a.card.tool === 'coding.start_job').length, 0, 'no card');
        const lane = t.store.lanes.get(laneId)!;
        assert.equal(lane.state, 'stopped');
        assert.match(lane.stopReason!, /its job count \(3\) is reached/);
        assert.equal(lane.refs[3]!.state, 'pending', 'the fourth step never starts');
        assert.deepEqual(t.store.laneStarts(), []);
        // No dollar meter: the API-credit ledger has no row for a local lane.
        assert.equal((t.store.db.prepare('SELECT COUNT(*) AS n FROM api_credit_spend').get() as { n: number }).n, 0);
      } finally {
        t.close();
      }
    });

    it('a local lane stops at expiry and after two failed jobs in a row', async () => {
      const t = setup({ commit: false });
      try {
        const failing = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'], 0, { jobs: 3 });
        await t.start(failing, 'alpha', 'F-001-T01', local);
        assert.equal(t.store.lanes.get(failing)?.state, 'active', 'one failure does not stop it');
        await t.start(failing, 'alpha', 'F-001-T02', local);
        assert.match(t.store.lanes.get(failing)!.stopReason!, /two failed jobs in a row/);
        const expiring = await t.lane(['beta:F-002-T01'], 0, { jobs: 1 });
        t.store.db
          .prepare('UPDATE lanes SET expires=? WHERE id=?')
          .run(new Date(Date.now() - 1000).toISOString(), expiring);
        const r = await t.start(expiring, 'beta', 'F-002-T01', local);
        assert.equal(r.outcome, 'approval');
        assert.equal(t.store.lanes.get(expiring)?.stopReason, 'it expired');
      } finally {
        t.close();
      }
    });

    it('a lane never mixes runners or models: either way the step comes back as a card and the lane stops', async () => {
      const t = setup();
      try {
        const localLane = await t.lane(['alpha:F-001-T01'], 0, { jobs: 1 });
        const a = await t.start(localLane, 'alpha', 'F-001-T01');
        assert.equal(a.outcome, 'approval');
        assert.match(a.reason, /the runner is claude-sdk, not opencode/);
        assert.equal(t.store.lanes.get(localLane)?.state, 'stopped');
        const otherModel = await t.lane(['beta:F-002-T01'], 0, { jobs: 1 });
        assert.match(
          (await t.start(otherModel, 'beta', 'F-002-T01', { ...local, model: 'other:3b' })).reason,
          /the model is/,
        );
        const dollarLane = await t.lane(['alpha:F-001-T02']);
        const b = await t.start(dollarLane, 'alpha', 'F-001-T02', local);
        assert.equal(b.outcome, 'approval');
        assert.match(b.reason, /the runner is opencode, not claude-sdk/);
        assert.deepEqual(t.localRuns, [], 'no local job ran');
      } finally {
        t.close();
      }
    });

    it('push_pr is never covered by an active local lane', async () => {
      const t = setup();
      try {
        const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02'], 0, { jobs: 2 });
        const r = await t
          .act({ request: 'push', tool: 'coding.push_pr', args: { jobId: 'job-1', title: 'Invented' }, lane: laneId })
          .catch((e: Error) => ({ reason: e.message }));
        assert.doesNotMatch(r.reason, /^covered by lane/);
        assert.equal(t.store.lanes.get(laneId)?.refs[0]!.state, 'pending');
      } finally {
        t.close();
      }
    });
  },
);

describe('F-223-T10: the owner hears when a lane stops by itself', { skip: posix }, () => {
  const notices = (store: Store) =>
    store
      .inboxPage()
      .items.map((i) => i.message)
      .filter((m) => /^(Lane|La lane) lane-/.test(m));
  /** Quiet hours around now (UTC), so the watch is quiet whatever the time of the run. */
  const quietNow = () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString().slice(11, 16);
    return { watch: { triggers: [], quietHours: { from: at(-3_600_000), until: at(3_600_000) } } };
  };

  it('a lane stopped at its job count sends one notice naming the steps it did not reach', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'beta:F-002-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'], 0, {
        jobs: 2,
      });
      const starter = new LaneStarter({ next: async () => t.store.laneStarts(), act: (a) => t.act(a) });
      await starter.tick();
      await starter.tick();
      assert.equal(t.store.lanes.get(laneId)?.state, 'stopped');
      t.store.laneStarts();
      const sent = notices(t.store);
      assert.equal(sent.length, 1, 'one notice, never repeated');
      assert.match(sent[0]!, new RegExp(`^Lane ${laneId} stopped: its job count \\(2\\) is reached\\.`));
      assert.match(sent[0]!, /Not reached: alpha:F-001-T02, alpha:F-001-T03\./);
    } finally {
      t.close();
    }
  });

  it('a lane that expires sends one notice, in Italian when the owner speaks Italian', async () => {
    const t = setup();
    try {
      t.config({ language: 'it' });
      const laneId = await t.lane(['alpha:F-001-T01', 'beta:F-002-T01']);
      t.store.db
        .prepare('UPDATE lanes SET expires=? WHERE id=?')
        .run(new Date(Date.now() - 1000).toISOString(), laneId);
      assert.deepEqual(t.store.laneStarts(), []);
      t.store.laneStarts();
      const sent = notices(t.store);
      assert.equal(sent.length, 1);
      assert.match(sent[0]!, new RegExp(`^La lane ${laneId} si è fermata: è scaduta\\.`));
      assert.match(sent[0]!, /Passi non raggiunti: alpha:F-001-T01, beta:F-002-T01\./);
    } finally {
      t.close();
    }
  });

  it('a lane stopped on two failures names the steps it did not reach', async () => {
    const t = setup({ commit: false });
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03']);
      await t.start(laneId, 'alpha', 'F-001-T01');
      await t.start(laneId, 'alpha', 'F-001-T02');
      const sent = notices(t.store);
      assert.equal(sent.length, 1);
      assert.match(sent[0]!, /stopped: two failed jobs in a row/);
      assert.match(sent[0]!, /Not reached: alpha:F-001-T03\./);
    } finally {
      t.close();
    }
  });

  it('during the watch quiet hours the notice waits, and goes out once they end', async () => {
    const t = setup();
    try {
      t.config(quietNow());
      const laneId = await t.lane(['alpha:F-001-T01']);
      t.store.db
        .prepare('UPDATE lanes SET expires=? WHERE id=?')
        .run(new Date(Date.now() - 1000).toISOString(), laneId);
      t.store.laneStarts();
      assert.equal(t.store.lanes.get(laneId)?.state, 'stopped');
      assert.deepEqual(notices(t.store), [], 'nothing during quiet hours');
      t.config();
      t.store.laneStarts();
      assert.equal(notices(t.store).length, 1);
    } finally {
      t.close();
    }
  });

  it('a lane stopped by a miss on its own next step ends its notice with one full stop', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01', 'alpha:F-001-T02']);
      await t.act(
        {
          request: 'start F-001-T01',
          tool: 'coding.start_job',
          args: codingJobArgs({ repoId: 'alpha', stepId: 'F-001-T01', agent: 'claude-sdk', model: SONNET }),
          lane: laneId,
        },
        'tainted',
      );
      t.store.laneStarts();
      const sent = notices(t.store);
      assert.equal(sent.length, 1);
      assert.match(sent[0]!, /tainted conversation\. Not reached: alpha:F-001-T01, alpha:F-001-T02\./);
    } finally {
      t.close();
    }
  });

  it('a lane the owner revoked sends no notice', async () => {
    const t = setup();
    try {
      const laneId = await t.lane(['alpha:F-001-T01']);
      t.store.lanes.revoke(laneId);
      t.store.laneStarts();
      assert.deepEqual(notices(t.store), []);
    } finally {
      t.close();
    }
  });
});

describe('B-462-T01: a relayed Telegram tap, across the peer handler and the approval store', { skip: posix }, () => {
  it('the main base relays the tap: the lane turns on and its history names the peer base; a dashboard approve is still refused', async () => {
    const t = setup();
    try {
      const { card } = await t.store.createLane({
        refs: ['alpha:F-001-T01'],
        model: 'sonnet',
        capUsd: 2,
        until: inAnHour(),
      });
      const proposed = await t.act({ request: 'approve lane', tool: 'lane.approve', args: card });
      const approvalId = proposed.approvalId!;
      assert.throws(() => t.store.decide(approvalId, 'approve', 'dashboard'), /only by a tap in Telegram/);
      // The handler as the service wires it: /kaji/decide answers only the main base, whose only caller is Aoba's
      // remote.decide, the owner's tap on a relayed card.
      const handlers = createPeerHandlers({
        base: { id: 'NERV-02', name: 'Second' },
        getAoba: () => undefined,
        bases: async () => [],
        decide: async (id, decision, source) => t.store.decide(id, decision, source),
        chat: async () => ({ reply: 'ok' }),
        ...{ sortie: async () => null, events: async () => [], kept: async () => [] },
      });
      assert.match(await handlers.onDecide(approvalId, 'approve', 'NERV-01'), /Approved/);
      assert.equal(t.store.lanes.get(String(card.laneId))?.state, 'active');
      const row = t.store.db.prepare('SELECT decision, source FROM approvals WHERE id=?').get(approvalId) as {
        decision: string;
        source: string;
      };
      assert.deepEqual({ ...row }, { decision: 'approve', source: 'peer:NERV-01' });
    } finally {
      t.close();
    }
  });
});
