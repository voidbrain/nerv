// B-436-T05: a coding job's start and the adoption of its commits run git without blocking the nervous event loop.
// A slow git (faked: every call waits 400 ms, longer than any timer below may be late) must leave a ticking timer on time;
// the blocked loop held approvals.pending, kaji.bases and Telegram delivery past the 5 s RPC limit. Invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { adoptJobCommits, runCodingJobInWorktree, type AllowedCodingRepo } from '../src/coding-job.ts';

const dirs: string[] = [];
const savedPath = process.env.PATH;
// A test run from inside a job (or a git hook) inherits GIT_DIR and friends, which would point every git below at it.
const savedGit = Object.entries(process.env).filter(([k]) => k.startsWith('GIT_'));
for (const [k] of savedGit) delete process.env[k];
afterEach(() => {
  process.env.PATH = savedPath;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const makeRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-b436t05-'));
  dirs.push(root);
  const repoPath = join(root, 'sample-repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
  execFileSync('git', ['-C', repoPath, 'config', 'user.email', 'test@example.invalid']);
  execFileSync('git', ['-C', repoPath, 'config', 'user.name', 'Test']);
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n');
  execFileSync('git', ['-C', repoPath, 'add', '.']);
  execFileSync('git', ['-C', repoPath, 'commit', '-qm', 'init']);
  return repoPath;
};

/** A `git` in front of PATH that waits 400 ms, then runs the real one: git that is slow, as under two busy queues. */
const slowGit = () => {
  const real = (savedPath ?? '')
    .split(delimiter)
    .map((d) => join(d, 'git'))
    .find((p) => existsSync(p));
  assert.ok(real, 'git is installed');
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b436t05-shim-'));
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  const shim = join(dir, 'git');
  writeFileSync(shim, `#!/bin/sh\nsleep 0.4\nexec "${real}" "$@"\n`);
  chmodSync(shim, 0o755);
  process.env.PATH = `${dir}${delimiter}${savedPath}`;
};

/** The longest time a 20 ms timer was late while `during` ran. */
async function longestStall<T>(during: () => Promise<T>): Promise<{ stall: number; result: T }> {
  let last = Date.now();
  let stall = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    stall = Math.max(stall, now - last - 20);
    last = now;
  }, 20);
  try {
    const result = await during();
    stall = Math.max(stall, Date.now() - last - 20);
    return { stall, result };
  } finally {
    clearInterval(timer);
  }
}

const LIMIT_MS = 150;

describe(
  'B-436-T05 a coding job’s git never blocks the nervous event loop',
  { skip: process.platform === 'win32' },
  () => {
    it('a job start, with every git call taking 400 ms, leaves the event loop free until its agent runs', async () => {
      const repoPath = makeRepo();
      const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
      slowGit();
      let reached: () => void = () => {};
      const atAgent = new Promise<void>((done) => (reached = done));
      let job: Promise<unknown> = Promise.resolve();
      // The timer runs first: git that blocks before the job's first await is a stall too.
      const { stall } = await longestStall(() => {
        job = runCodingJobInWorktree({ repoId: 'sample', jobId: 'loop1', prompt: 'x' }, allowlist, async () => {
          reached();
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        });
        return atAgent;
      });
      await job;
      assert.ok(stall < LIMIT_MS, `a timer was ${stall} ms late while the job started`);
    });

    it('adopting a job’s commits, with every git call taking 400 ms, leaves the event loop free', async () => {
      const repoPath = makeRepo();
      const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
      const made = await runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'loop2', prompt: 'x' },
        allowlist,
        async () => ({
          testPassed: true,
          testSummary: 'ok',
          tokens: 0,
          costUsd: 0,
        }),
      );
      slowGit();
      const { stall } = await longestStall(() => adoptJobCommits(made.worktreePath));
      assert.ok(stall < LIMIT_MS, `a timer was ${stall} ms late while the commits were adopted`);
    });
  },
);
