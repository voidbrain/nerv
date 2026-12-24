// B-614: a coding job that stopped at its usage limit goes on after the reset as a new run of the same job, through the
// ordinary door, and never as a plain `claude --resume`. Real Git worktrees and a real program started for each run; the
// program is a stand-in for claude, and the repository, session and times are invented.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createAgentRunner } from '../src/coding-agents.ts';
import type { HeadlessExecFn } from '../src/headless-resume.ts';
import { runSessionLimitTick } from '../src/session-limit-resume.ts';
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
 * at the limit; a run with --resume commits what is left and finishes. `again`: the resumed run is limited too.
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
if (!resumed) {
  writeFileSync('done.txt', 'done\\n');
  git('add', 'done.txt');
  git('commit', '-qm', 'first half');
  writeFileSync('half.txt', 'half\\n');
}
if (!resumed || existsSync(root + '/again')) {
  say({ is_error: true, result: 'Claude AI usage limit reached|' + readFileSync(root + '/reset', 'utf8'), total_cost_usd: 1.25 });
  process.exit(1);
}
git('add', '.');
git('commit', '-qm', 'second half');
say({ is_error: false, result: 'finished', total_cost_usd: 0.5 });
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
      .trim()
      .split('\n')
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
  return { root, home, repo, resetAt, open, close, calls, bare, notes, tick, limited };
}

/** The runs of a job after its first, once they have ended. */
const laterRuns = async (store: Store, jobId: string) => {
  const runs = store.codingJobs!.list().filter((r) => r.worktreeJob === jobId && r.jobId !== jobId);
  for (const r of runs) await store.codingJobs!.settled(r.jobId);
  return runs.map((r) => r.jobId);
};

// Coding jobs run on macOS and Linux only (codingRepos takes POSIX paths).
describe('B-614 a coding job goes on after its usage limit', { skip: process.platform === 'win32' }, () => {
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
});
