// B-614: a coding job that stopped at its usage limit goes on after the reset as a new run of the same job, through the
// ordinary door, and never as a plain `claude --resume`. Real Git worktrees and a real program started for each run; the
// program is a stand-in for claude, and the repository, session and times are invented.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { ClaudeCodeResumeAdapter } from '../src/claude-resume-adapter.ts';
import { buildAgentCommand, createAgentRunner } from '../src/coding-agents.ts';
import type { CodingJobDeps } from '../src/coding-job-runner.ts';
import { clearDrain, EvaJobs, requestDrain } from '../src/eva-jobs.ts';
import {
  computeHeadlessResumeFingerprint,
  executeHeadlessResume,
  type HeadlessExecFn,
} from '../src/headless-resume.ts';
import { nearLimit } from '../src/queue-health.ts';
import { runResumeEngineTick } from '../src/resume-intent.ts';
import { openSessionLimits, runSessionLimitTick } from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SESSION = 'sess-0614';
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

/**
 * The stand-in: it writes down how it was started; its first run commits one file, leaves another uncommitted and stops
 * at the limit; a run with --resume commits what is left and finishes. Files beside it change that: `again`, the resumed
 * run is limited too; `package`, it asks for a package; `nocost`, the run of that number reports no cost; `third`, the
 * run after a package is limited; `slow`, the run of that number works on until it is stopped; `early`, the first run
 * finishes and the next one is limited. A third run otherwise finishes.
 */
const STAND_IN = `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync, existsSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
const root = __dirname;
appendFileSync(root + '/calls.jsonl', JSON.stringify({ args, cwd: process.cwd(), secret: process.env.B614_SECRET ?? null }) + '\\n');
const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { stdio: 'pipe' });
const say = (o) => console.log(JSON.stringify({ type: 'result', session_id: '${SESSION}', usage: { input_tokens: 1, output_tokens: 1 }, ...o }));
const resumed = args.includes('--resume');
const nth = readFileSync(root + '/calls.jsonl', 'utf8').trim().split('\\n').length;
const cost = (usd) => existsSync(root + '/nocost') && Number(readFileSync(root + '/nocost', 'utf8')) === nth ? {} : { total_cost_usd: usd };
if (existsSync(root + '/slow') && Number(readFileSync(root + '/slow', 'utf8')) === nth)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
const limit = (session) => {
  say({ session_id: session, is_error: true, result: 'Claude AI usage limit reached|' + readFileSync(root + '/reset', 'utf8'), ...cost(1.25) });
  process.exit(1);
};
if (nth > 2) {
  if (existsSync(root + '/third')) limit('sess-third');
  say({ is_error: false, result: 'finished', ...cost(0.25) });
  process.exit(0);
}
if (!resumed) {
  writeFileSync('done.txt', 'done\\n');
  git('add', 'done.txt');
  git('commit', '--allow-empty', '-qm', 'first half');
  writeFileSync('half.txt', 'half\\n');
}
if ((!resumed && !(existsSync(root + '/early') && nth === 1)) || existsSync(root + '/again')) limit('${SESSION}');
git('add', '.');
git('commit', '-qm', 'second half');
const wants = '\\nNERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.2.3","why":"dates"}';
say({ is_error: false, result: 'finished' + (existsSync(root + '/package') ? wants : ''), ...cost(0.5) });
`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-b614-'));
  dirs.push(root);
  const home = join(root, 'home');
  mkdirSync(home);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const config = { port: 4317, codingRepos: [{ id: 'sample', localPath: repo, defaultBranch: 'main' }] };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  const bin = join(root, 'claude');
  writeFileSync(bin, STAND_IN);
  chmodSync(bin, 0o755);
  // Whole seconds, as Claude Code says it.
  const resetAt = Math.floor(Date.now() / 1000 + 3600) * 1000;
  writeFileSync(join(root, 'reset'), String(resetAt / 1000));
  /** A NERV on this base, as after a start; the agent is the stand-in with the options the store would give it. */
  const open = () => {
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    stores.push(store);
    store.holdResume = () => undefined;
    store.codingAgentRunner = (agent, _model, options) => {
      assert.equal(agent, 'claude');
      return createAgentRunner('claude', { bin, timeoutMs: 60_000, maxBudgetUsd: 3, ...options });
    };
    return store;
  };
  const close = (store: Store) => {
    stores.splice(stores.indexOf(store), 1);
    store.close();
  };
  const calls = () =>
    readFileSync(join(root, 'calls.jsonl'), 'utf8')
      .split('\n')
      // What stands after the last line break is still being written.
      .slice(0, -1)
      .map((l) => JSON.parse(l) as { args: string[]; cwd: string; secret: string | null });
  /** Commands that went round the job: there must be none. */
  const bare: string[][] = [];
  const execFn: HeadlessExecFn = (command, args) => {
    bare.push([command, ...args]);
    return { stdout: 'ran outside the job' };
  };
  const notes: string[] = [];
  const tick = (store: Store, now: number) =>
    runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
      owner: 'test',
      now,
      execFn,
      ...(store.codingJobs ? { jobs: store.codingJobs } : {}),
      notify: (message) => {
        notes.push(message);
        return `n-${notes.length}`;
      },
    });
  /** Runs a job to its limit; returns its worktree and branch. */
  const limited = async (store: Store) => {
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'invented task' }, sortie);
    const res = (await store.codingJobs!.settled(jobId))!;
    assert.equal(res.limit?.sessionId, SESSION);
    return { jobId, worktree: res.worktreePath, branch: res.branch };
  };
  /** The resumed run asks for a package, which the owner allows; the install is a stand-in too. */
  const wantsPackage = (store: Store, allowed = true) => {
    writeFileSync(join(root, 'package'), '');
    if (allowed)
      writeFileSync(join(home, 'config.json'), JSON.stringify({ ...config, codingPackages: ['tiny-date@1.2.3'] }));
    let installs = 0;
    (store.codingJobs as unknown as { deps: CodingJobDeps }).deps.installPackage = async () => {
      installs += 1;
      return { ok: true, commit: git(repo, 'rev-parse', 'main') };
    };
    return () => installs;
  };
  return { root, home, repo, resetAt, open, close, calls, bare, execFn, notes, tick, limited, wantsPackage };
}

/** The coding-job lines in the inbox, newest first. */
const inbox = (store: Store) =>
  (store.inbox() as { message: string }[]).map((d) => d.message).filter((m) => /coding job/i.test(m));

/** The owner's Stop of one run, as its page asks for it: a card, and what his yes then does. */
const stopCard = (store: Store, jobId: string, runId: string) => {
  const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
  const card = store.runAction(sortie, { tool: 'coding.stop_job', args: { jobId, runId }, stage: 'production' });
  return () => store.decide(card.approvalId!, 'approve', 'owner').error;
};

const until = async (what: () => boolean) => {
  for (let i = 0; !what(); i++) {
    assert.ok(i < 400, 'it never came');
    await new Promise((done) => setTimeout(done, 25));
  }
};

/** The runs of a job after its first, once they have ended. */
const laterRuns = async (store: Store, jobId: string) => {
  const runs = store.codingJobs!.list().filter((r) => r.worktreeJob === jobId && r.jobId !== jobId);
  for (const r of runs) await store.codingJobs!.settled(r.jobId);
  return runs.map((r) => r.jobId);
};

// Coding jobs run on macOS and Linux only (codingRepos takes POSIX paths).
describe('B-614 a coding job goes on after its usage limit', { skip: process.platform === 'win32' }, () => {
  it('a call of the stand-in counts once its line is whole', () => {
    const s = setup();
    const line = JSON.stringify({ args: ['-p'], cwd: s.root, secret: null });
    writeFileSync(join(s.root, 'calls.jsonl'), `${line}\n${line.slice(0, 20)}`);
    assert.equal(s.calls().length, 1);
  });

  it('goes on after a restart of NERV, in its session and worktree, and its branch gets the rest of the work', async () => {
    const s = setup();
    const before = s.open();
    const job = await s.limited(before);
    assert.equal(git(job.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'detached since B-392');
    await s.tick(before, s.resetAt - 1000);
    assert.equal(s.calls().length, 1, 'nothing before the reset');
    s.close(before);

    const store = s.open();
    await s.tick(store, s.resetAt + 1000);
    const runs = await laterRuns(store, job.jobId);
    assert.deepEqual(s.notes, [], 'no "Needs attention"');
    assert.equal(runs.length, 1, 'one new run of the same job');
    const [, resumed, ...more] = s.calls();
    assert.deepEqual(more, []);
    assert.equal(resumed!.args[resumed!.args.indexOf('--resume') + 1], SESSION);
    assert.equal(git(s.repo, 'log', '--format=%s', `main..${job.branch}`), 'second half\nfirst half');
    assert.equal(git(s.repo, 'show', `${job.branch}:half.txt`), 'half', 'what was uncommitted at the limit');
    assert.deepEqual(s.bare, [], 'never a plain claude --resume');
  });

  it('runs as any run of the job does: sandbox, command check, cleaned environment, and the rest of its spending limit', async () => {
    const s = setup();
    const store = s.open();
    process.env.B614_SECRET = 'invented';
    try {
      const job = await s.limited(store);
      await s.tick(store, s.resetAt + 1000);
      await laterRuns(store, job.jobId);
    } finally {
      delete process.env.B614_SECRET;
    }
    const [first, resumed] = s.calls();
    const value = (args: string[], name: string) => args[args.indexOf(name) + 1];
    assert.equal(value(resumed!.args, '--settings'), value(first!.args, '--settings'));
    assert.match(value(resumed!.args, '--settings')!, /"sandbox"/);
    assert.ok(resumed!.args.includes('--setting-sources='), 'no settings file, neither the job’s nor the owner’s');
    assert.equal(resumed!.cwd, first!.cwd);
    assert.equal(resumed!.secret, null);
    assert.equal(value(first!.args, '--max-budget-usd'), '3');
    assert.equal(value(resumed!.args, '--max-budget-usd'), '1.75', 'the first run used 1.25 of 3');
  });

  it('is not promised, nor run, when nothing of its spending limit is left', async () => {
    const s = setup();
    const store = s.open();
    writeFileSync(
      join(s.home, 'config.json'),
      JSON.stringify({
        port: 4317,
        codingRepos: [{ id: 'sample', localPath: s.repo, defaultBranch: 'main' }],
        apiCredit: { jobUsd: 1.25, dayUsd: 5 },
      }),
    );
    await s.limited(store);
    assert.match(inbox(store)[0]!, /^Needs attention: .*spending limit is used up/);
    await s.tick(store, s.resetAt + 1000);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(s.notes, []);
  });

  it('does not go on when the owner lowers the limit below what was used, and he is told', async () => {
    const s = setup();
    const store = s.open();
    await s.limited(store);
    const config = JSON.parse(readFileSync(join(s.home, 'config.json'), 'utf8')) as object;
    writeFileSync(join(s.home, 'config.json'), JSON.stringify({ ...config, apiCredit: { jobUsd: 1, dayUsd: 5 } }));
    await s.tick(store, s.resetAt + 1000);
    assert.equal(s.calls().length, 1);
    assert.match(s.notes.join('\n'), /^Needs attention: .*spending limit is used up/);
  });

  const changes: [string, (job: { worktree: string; branch: string }, repo: string) => void, RegExp][] = [
    ['a file was edited', (j) => writeFileSync(join(j.worktree, 'half.txt'), 'by hand\n'), /files were changed/],
    ['a new file was put there', (j) => writeFileSync(join(j.worktree, 'more.txt'), 'x\n'), /files were changed/],
    [
      'its branch was moved',
      (j, repo) => {
        const next = git(repo, 'commit-tree', '-m', 'by hand', '-p', j.branch, `${j.branch}^{tree}`);
        git(repo, 'update-ref', `refs/heads/${j.branch}`, next);
      },
      /could not be compared|another commit/,
    ],
    ['the branch was checked out there', (j) => git(j.worktree, 'checkout', '-q', j.branch), /could not be compared/],
    ['its folder is gone', (j) => rmSync(j.worktree, { recursive: true, force: true }), /folder is gone/],
  ];
  for (const [what, change, why] of changes)
    it(`does not go on when ${what}, and the owner is told once`, async () => {
      const s = setup();
      const store = s.open();
      const job = await s.limited(store);
      change(job, s.repo);
      await s.tick(store, s.resetAt + 1000);
      await laterRuns(store, job.jobId);
      await s.tick(store, s.resetAt + 61_000);
      assert.equal(s.calls().length, 1, 'no second run');
      const told = [...s.notes, ...inbox(store)].filter((m) => m.startsWith('Needs attention'));
      assert.equal(told.length, 1, told.join('\n'));
      assert.match(told[0]!, why);
      assert.deepEqual(s.bare, []);
    });

  it('waits while the repository is held, NERV is about to update or the disk is low, then goes on', async () => {
    const s = setup();
    const store = s.open();
    const job = await s.limited(store);
    const eva = new EvaJobs(store.db);
    eva.begin({ id: 'coding-other', sortieId: 's-1', key: 'coding:sample', hash: 'claude:' });
    await s.tick(store, s.resetAt + 1000);
    eva.finish('coding-other', 'completed');
    requestDrain(store.db, 'invented update');
    await s.tick(store, s.resetAt + 2000);
    clearDrain(store.db);
    store.holdResume = () => 'low disk';
    await s.tick(store, s.resetAt + 3000);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(s.notes, []);
    store.holdResume = () => undefined;
    await s.tick(store, s.resetAt + 4000);
    assert.equal((await laterRuns(store, job.jobId)).length, 1);
    assert.equal(s.calls().length, 2);
  });

  it('waits while 90% of a window of the subscription is used, until that window renews', () => {
    const now = Date.parse('2030-01-08T12:00:00Z');
    const read = (usedPercent: number, resetsAt: string) => [
      {
        provider: 'claude',
        observedAt: '2030-01-08T11:55:00.000Z',
        buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt }],
      },
    ];
    assert.equal(nearLimit('claude', read(90, '2030-01-08T14:00:00.000Z'), now), true);
    assert.equal(nearLimit('claude', read(89, '2030-01-08T14:00:00.000Z'), now), false);
    assert.equal(nearLimit('claude', read(100, '2030-01-08T11:59:00.000Z'), now), false, 'renewed since');
    assert.equal(nearLimit('codex', read(100, '2030-01-08T14:00:00.000Z'), now), false);
  });

  it('goes on once, with two NERV processes asking at the same time and at later passes', async () => {
    const s = setup();
    const one = s.open();
    const job = await s.limited(one);
    const two = s.open();
    await Promise.all([s.tick(one, s.resetAt + 1000), s.tick(two, s.resetAt + 1000)]);
    for (const store of [one, two]) await laterRuns(store, job.jobId);
    await s.tick(one, s.resetAt + 61_000);
    await s.tick(two, s.resetAt + 61_000);
    for (const store of [one, two]) await laterRuns(store, job.jobId);
    assert.equal(s.calls().length, 2);
  });

  it('limited again, it is the owner’s: told at once, never a third run', async () => {
    const s = setup();
    const store = s.open();
    const job = await s.limited(store);
    writeFileSync(join(s.root, 'again'), '');
    await s.tick(store, s.resetAt + 1000);
    await laterRuns(store, job.jobId);
    await s.tick(store, s.resetAt + 61_000);
    assert.equal(s.calls().length, 2);
    assert.match(inbox(store)[0]!, /^Needs attention: .*limit again.*ask for changes/);
  });

  it('does not go on by itself when the owner asked for changes meanwhile', async () => {
    const s = setup();
    const store = s.open();
    const job = await s.limited(store);
    const { runId } = store.codingJobs!.followUp(
      { jobId: job.jobId, prompt: 'invented change' },
      store.ledger.openSortie('owner', 'x', 'trusted'),
    );
    await store.codingJobs!.settled(runId);
    await s.tick(store, s.resetAt + 1000);
    assert.equal(s.calls().filter((c) => c.args.includes('--resume')).length, 0);
  });

  it('is not promised, nor run, when what it has cost is not known', async () => {
    const s = setup();
    const store = s.open();
    writeFileSync(join(s.root, 'nocost'), '1');
    await s.limited(store);
    assert.match(
      inbox(store)[0]!,
      /^Needs attention: .*does not go on by itself: what it has cost so far is not known/,
    );
    await s.tick(store, s.resetAt + 1000);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(s.notes, []);
  });

  describe('when the resumed run asks for a package', () => {
    const value = (args: string[], name: string) => args[args.indexOf(name) + 1]!;

    it('starts again told the whole task, with what both runs left of the spending limit', async () => {
      const s = setup();
      const store = s.open();
      const installs = s.wantsPackage(store);
      const job = await s.limited(store);
      await s.tick(store, s.resetAt + 1000);
      await laterRuns(store, job.jobId);
      await laterRuns(store, job.jobId);
      assert.equal(installs(), 1);
      const [, , third, ...more] = s.calls();
      assert.deepEqual(more, []);
      assert.match(value(third!.args, '-p'), /^invented task\n[^]*NERV installed tiny-date@1\.2\.3/);
      assert.doesNotMatch(value(third!.args, '-p'), /Continue the interrupted task/);
      assert.equal(value(third!.args, '--max-budget-usd'), '1.25', '1.25 and 0.5 of 3 are used');
    });

    it('also after the owner approved the package', async () => {
      const s = setup();
      const store = s.open();
      s.wantsPackage(store, false);
      const job = await s.limited(store);
      await s.tick(store, s.resetAt + 1000);
      const [runId] = await laterRuns(store, job.jobId);
      assert.equal(s.calls().length, 2);
      await store.codingJobs!.approvePackage(
        { runId: runId!, name: 'tiny-date', version: '1.2.3' },
        store.ledger.openSortie('owner', 'x', 'trusted'),
      );
      await laterRuns(store, job.jobId);
      assert.match(value(s.calls()[2]!.args, '-p'), /^invented task\n/);
      assert.equal(value(s.calls()[2]!.args, '--max-budget-usd'), '1.25');
    });

    it('does not start again, and installs nothing, when its cost is not known or nothing is left', async () => {
      for (const [what, why] of [
        ['nocost', /what it has cost so far is not known/],
        ['spent', /its spending limit is used up/],
      ] as const) {
        const s = setup();
        const store = s.open();
        const installs = s.wantsPackage(store);
        const job = await s.limited(store);
        if (what === 'nocost') writeFileSync(join(s.root, 'nocost'), '2');
        else {
          const config = JSON.parse(readFileSync(join(s.home, 'config.json'), 'utf8')) as object;
          writeFileSync(
            join(s.home, 'config.json'),
            JSON.stringify({ ...config, apiCredit: { jobUsd: 1.5, dayUsd: 5 } }),
          );
        }
        await s.tick(store, s.resetAt + 1000);
        await laterRuns(store, job.jobId);
        await laterRuns(store, job.jobId);
        assert.deepEqual([what, s.calls().length, installs()], [what, 2, 0]);
        assert.match(inbox(store)[0]!, why);
      }
    });

    it('and that run is limited: it is the owner’s, not a new promise', async () => {
      const s = setup();
      const store = s.open();
      s.wantsPackage(store);
      writeFileSync(join(s.root, 'third'), '');
      const job = await s.limited(store);
      await s.tick(store, s.resetAt + 1000);
      await laterRuns(store, job.jobId);
      await laterRuns(store, job.jobId);
      assert.match(inbox(store)[0]!, /^Needs attention: .*limit again/);
      await s.tick(store, s.resetAt + 61_000);
      assert.equal(s.calls().length, 3);
    });
  });

  it('is stopped by the owner while it waits: it says so, and never goes on', async () => {
    const s = setup();
    const store = s.open();
    const jobs = store.codingJobs!;
    const job = await s.limited(store);
    assert.equal(jobs.list()[0]!.goesOn, new Date(s.resetAt).toISOString(), 'its page can offer Stop');
    assert.equal(store.codingRuns({ run: job.jobId }).runs[0]!.goesOn, new Date(s.resetAt).toISOString());
    assert.throws(
      () => jobs.stop(job.jobId, `${job.jobId}-c0000`),
      /is not running/,
      'a run that is not the one waiting',
    );
    assert.deepEqual(jobs.stop(job.jobId, job.jobId), { jobId: job.jobId, stopping: [], goesOn: false });
    assert.equal(jobs.list()[0]!.goesOn, undefined);
    assert.throws(() => jobs.stop(job.jobId), /is not running/);
    await s.tick(store, s.resetAt + 1000);
    await s.tick(store, s.resetAt + 48 * 3_600_000);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(s.notes, [], 'he stopped it himself');
  });

  it('says in the inbox that it was stopped, after the line that it resumes', async () => {
    const s = setup();
    const store = s.open();
    const job = await s.limited(store);
    assert.match(inbox(store)[0]!, /resumes once after its limit resets/);
    assert.equal(stopCard(store, job.jobId, job.jobId)(), undefined);
    const lines = store.inboxPage(0, 20).items.filter((i) => i.kind === 'coding_job');
    assert.match(lines.at(-1)!.message, /was stopped.*does not go on after its usage limit/);
    assert.equal(lines.at(-1)!.notice?.outcome, 'stopped');
  });

  it('says "up to" beside the cost too, which may include the run before', async () => {
    const s = setup();
    const store = s.open();
    const job = await s.limited(store);
    await s.tick(store, s.resetAt + 1000);
    await laterRuns(store, job.jobId);
    assert.ok(
      inbox(store).some((m) => /up to 2 tokens, up to \$0\.50\./.test(m)),
      inbox(store).join('\n'),
    );
  });

  describe('the owner’s Stop is for the job, also when it goes on around his yes', () => {
    it('just before it: the run that went on ends, or never starts its agent', async () => {
      for (const started of [false, true]) {
        const s = setup();
        const store = s.open();
        const jobs = store.codingJobs!;
        writeFileSync(join(s.root, 'slow'), '2');
        const job = await s.limited(store);
        const approve = stopCard(store, job.jobId, job.jobId);
        await s.tick(store, s.resetAt + 1000);
        if (started) await until(() => s.calls().length === 2);
        assert.equal(approve(), undefined);
        await laterRuns(store, job.jobId);
        assert.equal(jobs.list().find((r) => r.jobId !== job.jobId)!.state, 'cancelled');
        assert.equal(s.calls().length, started ? 2 : 1);
        assert.equal(git(s.repo, 'log', '--format=%s', `main..${job.branch}`), 'first half');
        await s.tick(store, s.resetAt + 61_000);
        assert.equal(s.calls().length, started ? 2 : 1, 'nor later');
      }
    });

    it('just after it: a job that still waits, or whose limited run is just ending, does not go on', async () => {
      for (const ending of [false, true]) {
        const s = setup();
        const store = s.open();
        const jobs = store.codingJobs!;
        let job: string;
        if (ending) {
          const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
          job = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'invented task' }, sortie).jobId;
          const approve = stopCard(store, job, job);
          // The yes comes while NERV reads the work the limited run left, before it writes down that the job goes on.
          const limits = store.sessionLimits;
          const list = limits.list.bind(limits);
          let error: unknown = 'no yes was given';
          limits.list = () => {
            limits.list = list;
            setImmediate(() => (error = approve()));
            return list();
          };
          await jobs.settled(job);
          assert.equal(error, undefined);
          assert.equal(jobs.list()[0]!.state, 'cancelled');
          assert.ok(!inbox(store).some((m) => /resumes once/.test(m)), 'nothing is promised');
        } else {
          job = (await s.limited(store)).jobId;
          assert.equal(stopCard(store, job, job)(), undefined);
        }
        await s.tick(store, s.resetAt + 1000);
        assert.deepEqual(await laterRuns(store, job), []);
        assert.equal(s.calls().length, 1);
      }
    });

    it('also the run that starts again after a package, and keeps that one from starting', async () => {
      for (const running of [true, false]) {
        const s = setup();
        const store = s.open();
        const jobs = store.codingJobs!;
        s.wantsPackage(store);
        writeFileSync(join(s.root, 'slow'), '3');
        const job = await s.limited(store);
        const approve = stopCard(store, job.jobId, job.jobId);
        let error: unknown = 'no yes was given';
        if (!running) {
          // The yes comes when the package is installed and the run is not over yet.
          const { history } = jobs as unknown as { history: { headOf(jobId: string): string | undefined } };
          const headOf = history.headOf.bind(history);
          history.headOf = (jobId) => {
            history.headOf = headOf;
            setImmediate(() => (error = approve()));
            return headOf(jobId);
          };
        }
        await s.tick(store, s.resetAt + 1000);
        if (running) {
          await until(() => s.calls().length === 3);
          error = approve();
        }
        await laterRuns(store, job.jobId);
        await laterRuns(store, job.jobId);
        assert.equal(error, undefined);
        assert.equal(s.calls().length, running ? 3 : 2);
        assert.ok(!jobs.list().some((r) => r.state === 'running'));
      }
    });

    it('also a first run that started again after a package: while it works, and while it waits for its limit', async () => {
      for (const waits of [false, true]) {
        const s = setup();
        const store = s.open();
        const jobs = store.codingJobs!;
        s.wantsPackage(store);
        writeFileSync(join(s.root, 'early'), '');
        if (!waits) writeFileSync(join(s.root, 'slow'), '2');
        const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
        const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'invented task' }, sortie);
        const approve = stopCard(store, jobId, jobId);
        await jobs.settled(jobId);
        if (waits) {
          await laterRuns(store, jobId);
          assert.match(inbox(store)[0]!, /resumes once after its limit resets/);
        } else await until(() => s.calls().length === 2);
        assert.equal(approve(), undefined);
        const [again] = await laterRuns(store, jobId);
        assert.match(again!, /-p[0-9a-f]{4}$/);
        if (!waits) assert.equal(jobs.list().find((r) => r.jobId === again)!.state, 'cancelled');
        await s.tick(store, s.resetAt + 1000);
        await laterRuns(store, jobId);
        assert.equal(s.calls().length, 2);
      }
    });

    it('also after a restart of NERV: a card made before the package ends the wait, or the run that went on', async () => {
      for (const wentOn of [false, true]) {
        const s = setup();
        const before = s.open();
        s.wantsPackage(before);
        writeFileSync(join(s.root, 'early'), '');
        const sortie = before.ledger.openSortie('owner', 'x', 'trusted');
        const { jobId } = before.codingJobs!.start(
          { repoId: 'sample', agent: 'claude', prompt: 'invented task' },
          sortie,
        );
        const args = { jobId, runId: jobId };
        const card = before.runAction(sortie, { tool: 'coding.stop_job', args, stage: 'production' });
        await before.codingJobs!.settled(jobId);
        await laterRuns(before, jobId);
        assert.match(inbox(before)[0]!, /resumes once after its limit resets/);
        s.close(before);

        const store = s.open();
        if (wentOn) {
          writeFileSync(join(s.root, 'slow'), '3');
          await s.tick(store, s.resetAt + 1000);
          await until(() => s.calls().length === 3);
        }
        assert.equal(store.decide(card.approvalId!, 'approve', 'owner').error, undefined);
        await laterRuns(store, jobId);
        await s.tick(store, s.resetAt + 61_000);
        await laterRuns(store, jobId);
        assert.equal(s.calls().length, wentOn ? 3 : 2);
        assert.ok(!store.codingJobs!.list().some((r) => r.state === 'running'));
      }
    });

    it('never another run: the changes the owner asked for since are not stopped', async () => {
      const s = setup();
      const store = s.open();
      const jobs = store.codingJobs!;
      const job = await s.limited(store);
      const approve = stopCard(store, job.jobId, job.jobId);
      await s.tick(store, s.resetAt + 1000);
      await laterRuns(store, job.jobId);
      writeFileSync(join(s.root, 'slow'), '3');
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const { runId } = jobs.followUp({ jobId: job.jobId, prompt: 'invented change' }, sortie);
      await until(() => s.calls().length === 3);
      assert.match(approve()!, /is not running/);
      assert.equal(jobs.list().find((r) => r.jobId === runId)!.state, 'running');
      jobs.stop(job.jobId, runId);
      await jobs.settled(runId);
    });
  });

  it('is promised only where it can be kept: a job with steps and a codex job say at once what follows', async () => {
    const s = setup();
    const store = s.open();
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const stepped = store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', prompt: 'p', steps: ['one', 'two'] },
      sortie,
    );
    await store.codingJobs!.settled(stepped.jobId);
    assert.match(inbox(store)[0]!, /^Needs attention: .*does not go on by itself: a job with several steps/);
    store.codingAgentRunner = () => async () => {
      throw new Error('codex exit 1: usage limit: invented');
    };
    const codex = store.codingJobs!.start({ repoId: 'sample', agent: 'codex', prompt: 'p' }, sortie);
    await store.codingJobs!.settled(codex.jobId);
    assert.match(inbox(store)[0]!, /this codex session does not go on by itself; after the reset ask for changes/);
    assert.equal(store.sessionLimits.list().length, 0);
    assert.throws(
      () => buildAgentCommand('codex', { prompt: 'p', worktree: '/w', resume: SESSION }),
      /resumes no codex session/,
    );
  });
});

describe('B-614 the plain claude --resume never runs for a coding job', { skip: process.platform === 'win32' }, () => {
  it('is refused by the record, the program’s start, the other adapter and the engine', async () => {
    const s = setup();
    const store = s.open();
    const { worktree, branch } = await s.limited(store);
    const link = join(s.root, 'elsewhere');
    symlinkSync(worktree, link);
    for (const repoPath of [worktree, link, join(worktree, '.')])
      for (const name of [branch, 'HEAD']) {
        const target = { sessionId: 'sess-other', repoPath, branch: name };
        assert.throws(() => store.sessionLimits.record({ ...target, resetAt: s.resetAt }), /coding job’s worktree/);
        const out = await executeHeadlessResume({ ...target, agent: 'claude' }, { execFn: s.execFn });
        assert.equal(out.kind, 'failed');
      }
    // The engine, asked by a command of the owner's that takes every intent.
    let asked = 0;
    const engine = await runResumeEngineTick(store.resumeIntents, {
      owner: 'test',
      now: s.resetAt + 1000,
      checkAvailability: () => ({ available: true }),
      verifyIdentity: (i) => ({ targetId: i.targetId, targetFingerprint: i.targetFingerprint, stillActive: true }),
      executeResume: () => (asked++, { kind: 'resumed' }),
    });
    assert.deepEqual([engine.processed.length, asked, s.bare.length], [0, 0, 0]);
    const adapter = new ClaudeCodeResumeAdapter({
      runner: async () => (asked++, { exitCode: 0, stdout: '', stderr: '' }),
      resolveTarget: () => ({ sessionId: SESSION, cwd: worktree }),
    });
    const intent = store.sessionLimits.list()[0]!.intent;
    assert.equal((await adapter.executeResume(intent)).kind, 'failed');
    // `nerv resume-intent tick --claude-code` names no folder: the program would start in the current one.
    const here = process.cwd();
    const bare = new ClaudeCodeResumeAdapter({
      runner: async () => (asked++, { exitCode: 0, stdout: '{"is_error":false,"result":"ok"}', stderr: '' }),
    });
    process.chdir(worktree);
    try {
      assert.equal((await bare.executeResume(intent)).kind, 'failed');
    } finally {
      process.chdir(here);
    }
    assert.equal(asked, 0);
  });

  it('is refused for a job recorded before B-614, whose row has no job, also when its branch reads right', async () => {
    const s = setup();
    const store = s.open();
    const { worktree } = await s.limited(store);
    store.db.exec("UPDATE resume_intents SET target_kind = 'cli-job'");
    store.db.exec("UPDATE session_limit_targets SET job_id = NULL, branch = 'HEAD'");
    store.db
      .prepare('UPDATE resume_intents SET target_fingerprint = ?')
      .run(
        computeHeadlessResumeFingerprint({ agent: 'claude', sessionId: SESSION, repoPath: worktree, branch: 'HEAD' }),
      );
    await s.tick(store, s.resetAt + 1000);
    assert.deepEqual(s.bare, []);
    assert.equal(s.calls().length, 1);
    assert.match(s.notes[0]!, /^Needs attention: .*only the job itself goes on/);
  });

  it('B-614-T02: a job that waits in a database from before goes_on_from gets the column, and goes on from no run', async () => {
    const s = setup();
    const before = s.open();
    const { jobId } = await s.limited(before);
    before.db.exec('ALTER TABLE session_limit_targets DROP COLUMN goes_on_from');
    s.close(before);
    const store = s.open();
    const row = store.db.prepare('SELECT goes_on_from FROM session_limit_targets').get();
    assert.deepEqual({ ...row }, { goes_on_from: null });
    assert.deepEqual(store.sessionLimits.waiting(jobId)?.goesOnFrom, []);
  });

  it('opens a database from before, with its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE session_limit_targets (intent_id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, repo_path TEXT NOT NULL, branch TEXT NOT NULL, prompt TEXT, notice_id TEXT);' +
        "INSERT INTO session_limit_targets VALUES('i1', 'claude', 'sess-old', '/invented', 'main', NULL, NULL)",
    );
    openSessionLimits(db);
    openSessionLimits(db);
    const row = db.prepare('SELECT session_id, job_id, by_queue FROM session_limit_targets').get();
    assert.deepEqual({ ...row }, { session_id: 'sess-old', job_id: null, by_queue: 0 });
    db.close();
  });
});
