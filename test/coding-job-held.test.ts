// B-564-T03: a job reads as running until its repository is free, however slow git is after its agent; and a git that
// hangs there cannot keep the repository. A fake `git` in front of PATH is slow, or hangs, at the calls named.
// Invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, type TestContext } from 'node:test';
import { CodingJobs, type CodingJobDeps } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';

const STEP = 'F-001-T01';
const DONE: CodingJobAgentOutput = { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
/** The first call of jobBranchCommits: for the test-first look, the owner's check and the card. */
const READS_BRANCH = '*"%(objectname) %(subject)"*';

function setup(t: TestContext, deps: Partial<CodingJobDeps> = {}, output: CodingJobAgentOutput = DONE) {
  const base = mkdtempSync(join(tmpdir(), 'nerv-b564t03-'));
  const saved = { ...process.env };
  t.after(() => {
    process.env.PATH = saved.PATH;
    rmSync(base, { recursive: true, force: true });
  });
  const repo = join(base, 'sample');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  const title = 'Failing test first: an invented step';
  writeFileSync(join(repo, `docs/work/tasks/${STEP}.json`), JSON.stringify({ id: STEP, title }));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'an invented step');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const told: string[] = [];
  const cards: unknown[] = [];
  const jobs = new CodingJobs({
    db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree) => {
      for (const file of ['a.test.ts', 'a.ts']) {
        writeFileSync(join(worktree, file), `// ${file}\n`);
        git(worktree, 'add', '.');
        git(worktree, 'commit', '-qm', `add ${file}`);
      }
      return output;
    },
    notify: (line) => void told.push(line),
    proposePr: (card) => void cards.push(card),
    ...deps,
  });
  /** From here on `git` does `what` first at the calls that match. */
  const slow = (calls: string, what: string) => {
    const real = saved
      .PATH!.split(delimiter)
      .map((d) => join(d, 'git'))
      .find((p) => existsSync(p))!;
    const bin = join(base, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in ${calls}) ${what};; esac\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
  };
  const start = (stepId?: string) =>
    jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'x', ...(stepId ? { stepId } : {}) }, 's1').jobId;
  const held = () => db.prepare("SELECT 1 FROM eva_jobs WHERE state = 'running'").all().length > 0;
  return { base, repo, jobs, told, cards, slow, start, held };
}

/** Looks at the job at every turn of the event loop until it has settled: how often it had ended and held its repository. */
async function endedButHeld({ jobs, held }: ReturnType<typeof setup>, jobId: string): Promise<number> {
  let settled = false;
  void jobs.settled(jobId)!.then(() => (settled = true));
  let seen = 0;
  while (!settled) {
    if (jobs.list().find((j) => j.jobId === jobId)?.state !== 'running' && held()) seen++;
    await new Promise((r) => setImmediate(r));
  }
  return seen;
}

describe(
  'B-564-T03 a job holds its repository only while it reads as running',
  { skip: process.platform === 'win32' },
  () => {
    for (const [what, stepId] of [
      ['a job without a step', undefined],
      ['a step’s job, looked at for its test and its documents', STEP],
    ] as const)
      it(`${what}: a new start is taken as soon as it does not read as running`, async (t) => {
        const s = setup(t);
        s.slow(READS_BRANCH, 'sleep 0.3');
        const jobId = s.start(stepId);
        assert.equal(await endedButHeld(s, jobId), 0);
        assert.equal(s.jobs.list()[0]!.state, 'completed');
        assert.equal(s.cards.length, 1);
        const next = s.start(stepId);
        await s.jobs.settled(next);
      });

    it('a stop that comes too late says so, and does not promise one', async (t) => {
      let said = '';
      const proposePr = () => {
        try {
          s.jobs.stop(jobId);
        } catch (e) {
          said = String(e);
        }
      };
      const s = setup(t, { proposePr });
      const jobId = s.start();
      await s.jobs.settled(jobId);
      assert.match(said, /is not running/);
      assert.equal(s.jobs.list()[0]!.state, 'completed');
    });

    it('a job that could not run', async (t) => {
      const base = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-b564t03-usage-'));
      t.after(() => rmSync(base, { recursive: true, force: true }));
      const s = setup(t, { usageStore: () => join(base, 'usage') });
      s.slow('*"worktree add"*', 'exit 1');
      assert.equal(await endedButHeld(s, s.start()), 0);
      assert.equal(s.jobs.list()[0]!.state, 'failed');
    });

    it('a job whose end throws lets its repository go', async (t) => {
      const sessionLimits = {
        waiting: () => undefined,
        dropJob: () => false,
        list: () => {
          throw new Error('invented failure');
        },
      } as unknown as NonNullable<CodingJobDeps['sessionLimits']>;
      const limit = { sessionId: 'invented', resetAt: new Date(Date.now() + 3_600_000) };
      const s = setup(t, { sessionLimits }, { ...DONE, testPassed: false, limit } as unknown as CodingJobAgentOutput);
      t.mock.method(console, 'error', () => {});
      assert.equal(await endedButHeld(s, s.start()), 0);
      assert.equal(s.held(), false);
      assert.equal(s.jobs.list()[0]!.state, 'failed');
    });

    for (const stepId of [undefined, STEP])
      it(
        `a git that hangs after ${stepId ? 'a step’s' : 'a'} job ends it at the time limit, and says that no card came`,
        { timeout: 60_000 },
        async (t) => {
          const s = setup(t, { afterJobMs: 1500 } as Partial<CodingJobDeps>);
          s.slow(READS_BRANCH, 'exec sleep 45');
          const jobId = s.start(stepId);
          assert.equal(await endedButHeld(s, jobId), 0);
          assert.equal(s.held(), false);
          assert.equal(s.cards.length, 0);
          assert.match(s.told.join('\n'), /Open PR card could not be proposed \(git did not answer in time\)/);
        },
      );
  },
);
