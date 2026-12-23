// B-436-T05: a coding job's start and the adoption of its commits run git without blocking the nervous event loop.
// The blocked loop held approvals.pending, kaji.bases and Telegram delivery past the 5 s RPC limit. B-564: no time is
// measured, since a busy machine makes a timer late too: a faked git asks this process and goes on when it answers, which
// a process blocked on that git never does. Invented data only.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  adoptJobCommits,
  runCodingJobInWorktree,
  type AllowedCodingRepo,
  type CodingJobResult,
} from '../src/coding-job.ts';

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

/**
 * A `git` in front of PATH that asks a question (a file) and runs the real one once it is answered. `during` runs while
 * a timer of this process answers; the result is the git calls that had no answer in 10 s, every synchronous child
 * process (git or not, however short), and how many git calls there were.
 */
async function askingGit(
  during: () => Promise<unknown>,
): Promise<{ unanswered: string; blocking: string[]; calls: number }> {
  const real = (savedPath ?? '')
    .split(delimiter)
    .map((d) => join(d, 'git'))
    .find((p) => existsSync(p));
  assert.ok(real, 'git is installed');
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b436t05-shim-'));
  dirs.push(dir);
  const asked = join(dir, 'asked');
  const answered = join(dir, 'answered');
  const unanswered = join(dir, 'unanswered');
  for (const d of [asked, answered]) mkdirSync(d);
  writeFileSync(unanswered, '');
  // After the first call without an answer the others do not wait: the test has failed.
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh
: > '${asked}'/$$
n=0
while [ ! -e '${answered}'/$$ ] && [ ! -s '${unanswered}' ]; do
  n=$((n+1))
  if [ $n -gt 200 ]; then echo "$*" >> '${unanswered}'; fi
  sleep 0.05
done
exec '${real}' "$@"
`,
  );
  chmodSync(join(dir, 'git'), 0o755);
  process.env.PATH = `${dir}${delimiter}${savedPath}`;
  const timer = setInterval(() => {
    for (const id of readdirSync(asked)) writeFileSync(join(answered, id), '');
  }, 20);
  const blocking: string[] = [];
  const saved = { ...childProcess };
  for (const name of ['execFileSync', 'spawnSync', 'execSync'] as const) {
    const run = saved[name] as (...args: unknown[]) => unknown;
    const recorded = (...args: unknown[]) => {
      blocking.push([name, args[0], ...(Array.isArray(args[1]) ? args[1] : [])].join(' '));
      return run(...args);
    };
    Object.assign(childProcess, { [name]: recorded });
  }
  syncBuiltinESMExports();
  try {
    await during();
  } finally {
    const { execFileSync, spawnSync, execSync } = saved;
    Object.assign(childProcess, { execFileSync, spawnSync, execSync });
    syncBuiltinESMExports();
    // Nobody answers from here on, and a job that goes on after `during` runs git again.
    process.env.PATH = savedPath;
    clearInterval(timer);
    for (const id of readdirSync(asked)) writeFileSync(join(answered, id), '');
  }
  return { unanswered: readFileSync(unanswered, 'utf8'), blocking, calls: readdirSync(asked).length };
}

describe(
  'B-436-T05 a coding job’s git never blocks the nervous event loop',
  { skip: process.platform === 'win32' },
  () => {
    it('a job start: this process answers while each of its git calls runs, until its agent runs', async () => {
      const repoPath = makeRepo();
      const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
      let reached: (at: string) => void = () => {};
      const atAgent = new Promise<string>((done) => (reached = done));
      let job: Promise<unknown> = Promise.resolve();
      const { unanswered, blocking, calls } = await askingGit(() => {
        job = runCodingJobInWorktree({ repoId: 'sample', jobId: 'loop1', prompt: 'x' }, allowlist, async () => {
          reached('agent');
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        });
        return Promise.race([atAgent, job]).then((at) => assert.equal(at, 'agent', 'the job reached its agent'));
      });
      await job;
      assert.deepEqual(blocking, [], 'no child process blocks the event loop');
      assert.equal(unanswered, '');
      assert.ok(calls > 0);
    });

    it('adopting a job’s commits: this process answers while each of its git calls runs', async () => {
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
      const { unanswered, blocking, calls } = await askingGit(() => adoptJobCommits(made.worktreePath));
      assert.deepEqual(blocking, [], 'no child process blocks the event loop');
      assert.equal(unanswered, '');
      assert.ok(calls > 0);
    });

    for (const [ending, status, says] of [
      ['finishes', 'completed', /ok/],
      ['fails', 'failed', /The work in progress is committed as "WIP: job failed"/],
      ['reaches its limit', 'failed', /The work in progress is committed as "WIP: job reached its limit"/],
    ] as const)
      it(`B-564-T02: a whole job whose agent ${ending}: this process answers while each of its git calls runs`, async () => {
        const repoPath = makeRepo();
        const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
        let job: Promise<CodingJobResult> | undefined;
        const { unanswered, blocking } = await askingGit(() => {
          job = runCodingJobInWorktree(
            { repoId: 'sample', jobId: 'loop3', prompt: 'x' },
            allowlist,
            async (worktree) => {
              writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
              if (ending === 'fails') throw new Error('Invented failure');
              return {
                testPassed: true,
                testSummary: 'ok',
                tokens: 0,
                costUsd: 0,
                ...(ending === 'reaches its limit' ? { reachedLimit: true as const } : {}),
              };
            },
          );
          return job;
        });
        const result = await job!;
        assert.equal(result.status, status);
        assert.match(result.testResult.summary, says);
        assert.match(result.diffSummary, /index\.ts/);
        assert.deepEqual(blocking, [], 'no child process blocks the event loop');
        assert.equal(unanswered, '');
      });
  },
);
