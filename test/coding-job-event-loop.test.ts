// B-436-T05: a coding job's start and the adoption of its commits run git without blocking the nervous event loop.
// The blocked loop held approvals.pending, kaji.bases and Telegram delivery past the 5 s RPC limit. B-564: no time is
// measured, since a busy machine makes a timer late too: a faked git asks this process and goes on when it answers, which
// a process blocked on that git never does. Invented data only.
import assert from 'node:assert/strict';
import childProcess, { execFile, execFileSync } from 'node:child_process';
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
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { CodingJobs, type CodingPrProposal } from '../src/coding-job-runner.ts';
import { batchBrief } from '../src/batch-brief.ts';
import { databasePath } from '../src/config.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { Store } from '../src/store.ts';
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

    it('B-564-T03: from a job’s end to its Open PR card this process answers, and the card comes before the repository is free', async () => {
      const repoPath = makeRepo();
      mkdirSync(join(repoPath, 'docs/work/tasks'), { recursive: true });
      writeFileSync(
        join(repoPath, 'docs/work/tasks/F-001-T01.json'),
        JSON.stringify({ id: 'F-001-T01', title: 'Failing test first: an invented step' }),
      );
      execFileSync('git', ['-C', repoPath, 'add', '.']);
      execFileSync('git', ['-C', repoPath, 'commit', '-qm', 'an invented step']);
      const db = new DatabaseSync(':memory:');
      const held = () => db.prepare("SELECT 1 FROM eva_jobs WHERE state = 'running'").all().length;
      const cards: { proposal: CodingPrProposal; held: number }[] = [];
      let reached = () => {};
      const atAgent = new Promise<void>((done) => (reached = done));
      let finish = () => {};
      const told = new Promise<void>((done) => (finish = done));
      const jobs = new CodingJobs({
        db,
        allowlist: () => [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        runnerFor: () => async (worktree) => {
          reached();
          await told;
          const git = (...args: string[]) =>
            promisify(childProcess.execFile)('git', [
              ...['-C', worktree, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t'],
              ...args,
            ]);
          for (const [dir, file] of [
            ['test', 'a.test.ts'],
            ['docs/design', 'F-001.md'],
            ['src', 'a.ts'],
          ] as const) {
            mkdirSync(join(worktree, dir), { recursive: true });
            writeFileSync(join(worktree, dir, file), '// invented\n');
            await git('add', '.');
            await git('commit', '-qm', `add ${file}`);
          }
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        },
        notify: () => {},
        proposePr: (proposal) => cards.push({ proposal, held: held() }),
      });
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'x', stepId: 'F-001-T01' }, 's1');
      await Promise.race([atAgent, jobs.settled(jobId)]);
      const { unanswered, blocking } = await askingGit(async () => {
        finish();
        await jobs.settled(jobId);
      });
      assert.equal(cards.length, 1, 'one Open PR card');
      const { args } = cards[0]!.proposal;
      assert.match(args.diffSummary, /src\/a\.ts/);
      assert.match(args.diffSummary, /docs\/work\/tasks\/F-001-T02\.json/, 'the owner’s check is on the branch');
      const tip = execFileSync('git', ['-C', repoPath, 'rev-parse', args.branch], { encoding: 'utf8' }).trim();
      assert.equal(args.head, tip);
      assert.deepEqual(blocking, [], 'no child process blocks the event loop');
      assert.equal(unanswered, '');
      assert.deepEqual([cards[0]!.held, held()], [1, 0], 'the job keeps the repository until its card exists');
      db.close();
    });

    it('B-436-T13: a job that asks for a package: this process answers while the other repositories are fetched and read', async () => {
      const lock = (packages: object) =>
        JSON.stringify({ name: 'sample', version: '1.0.0', lockfileVersion: 3, packages: { '': {}, ...packages } });
      const entry = (name: string) => ({
        [`node_modules/${name}`]: {
          version: '1.0.0',
          resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`,
          integrity: 'sha512-aW52ZW50ZWQ=',
        },
      });
      const withOrigin = (packages: object) => {
        const repo = makeRepo();
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
        writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'sample', version: '1.0.0' }));
        writeFileSync(join(repo, 'package-lock.json'), lock(packages));
        git('add', '.');
        git('commit', '-qm', 'packages');
        const origin = join(repo, '..', 'origin.git');
        execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
        git('remote', 'add', 'origin', origin);
        git('push', '-q', 'origin', 'main');
        return repo;
      };
      const asking = withOrigin({});
      // Another repository has the package asked for; a third package is on the job's branch and nobody has it.
      const other = withOrigin(entry('tiny-date'));
      const db = new DatabaseSync(':memory:');
      const inbox: string[] = [];
      const jobs = new CodingJobs({
        db,
        allowlist: () => [
          { id: 'sample', localPath: asking, defaultBranch: 'main' },
          { id: 'other', localPath: other, defaultBranch: 'main' },
        ],
        runnerFor: () => async (worktree) => {
          const git = (...args: string[]) =>
            promisify(childProcess.execFile)('git', [
              '-C',
              worktree,
              '-c',
              'user.email=t@example.invalid',
              '-c',
              'user.name=t',
              ...args,
            ]);
          writeFileSync(join(worktree, 'package-lock.json'), lock(entry('stranger')));
          await git('commit', '-qam', 'a package nobody approved');
          return {
            testPassed: false,
            testSummary: 'NERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.0.0","why":"dates"}',
            tokens: 0,
            costUsd: 0,
          };
        },
        notify: (line) => inbox.push(line),
      });
      const { unanswered, blocking } = await askingGit(async () => {
        const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'x' }, 's1');
        await jobs.settled(jobId);
      });
      assert.match(inbox.join('\n'), /needs your approval: stranger@1\.0\.0/, 'the check went on to the branch itself');
      assert.deepEqual(
        blocking.filter((b) => !b.includes(' ps ')),
        [],
        'no child process blocks the event loop',
      );
      assert.equal(unanswered, '');
      db.close();
    });

    // B-436-T11: before B-564-T03 two jobs that ended together ran 32 git calls one after the other, with no answer in
    // between; after it each job's start still asked `ps` for the start time of this very process.
    it('B-436-T11: two queues whose jobs end with commits: this process answers while each git call runs', async () => {
      const repos = ['alpha', 'beta'].map((id) => ({ id, localPath: makeRepo(), defaultBranch: 'main' }));
      const home = mkdtempSync(join(tmpdir(), 'nerv-b436t11-'));
      dirs.push(home);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', codingRepos: repos }),
      );
      const store = new Store(databasePath(home), undefined, { home });
      try {
        const git = promisify(execFile);
        for (const { localPath } of repos) {
          mkdirSync(join(localPath, 'docs/work/tasks'), { recursive: true });
          const task = { id: 'F-001-T01', title: 'Failing test first: an invented step', resources: ['index.ts'] };
          writeFileSync(join(localPath, 'docs/work/tasks/F-001-T01.json'), JSON.stringify(task));
          execFileSync('git', ['-C', localPath, 'add', '.']);
          execFileSync('git', ['-C', localPath, 'commit', '-qm', 'a step']);
        }
        store.codingAgentRunner = () => async (worktree) => {
          for (const file of ['index.test.ts', 'index.ts']) {
            writeFileSync(join(worktree, file), 'export const value = 2;\n');
            await git('git', ['-C', worktree, 'add', '.']);
            await git('git', ['-C', worktree, 'commit', '-qm', `change ${file}`]);
          }
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        };
        store.forecastSettings().save({ queues: 2 });
        const { unanswered, blocking } = await askingGit(async () => {
          await Promise.all(repos.map(({ id }, i) => startStep(store, i + 1, id)));
          const running = () => (store.codingJobs?.list() ?? []).filter((j) => j.state === 'running').length;
          for (const until = Date.now() + 60_000; running(); await new Promise((r) => setTimeout(r, 50)))
            assert.ok(Date.now() < until, 'both jobs end');
          // Each end proposes its Open PR card last.
          for (const until = Date.now() + 30_000; cards(store) < 2; await new Promise((r) => setTimeout(r, 50)))
            assert.ok(Date.now() < until, 'both jobs propose their Open PR card');
        });
        // The process's own start time, which each job's receipt names, is read once.
        assert.ok(blocking.length <= 1, `what blocks the event loop: ${blocking.join('; ')}`);
        assert.equal(unanswered, '');
      } finally {
        store.close();
      }
    });
  },
);

/** The Open PR cards the finished jobs left. */
const cards = (store: Store) =>
  store.approvals(20).filter((a) => a.card.tool === 'coding.push_pr' || a.card.args.tool === 'coding.push_pr').length;

/** An approved batch of one step in queue `queue`, started as the service starts it. */
async function startStep(store: Store, queue: number, repo: string) {
  const step = `${repo}:F-001-T01`;
  const q = store.queues();
  const b = q.freeze(queue, [step]);
  const card: StartBatchCard = {
    queue,
    batch: b.batch,
    frozen: b.frozen,
    template: QUEUE_PROMPT,
    brief: batchBrief(b),
    steps: [{ step, repo, runner: 'claude', model: 'default' }],
  };
  const grant = q.grants.propose(queue, b.batch, b.frozen, card.steps)!;
  const sortieId = store.ledger.openSortie('owner', `Queue ${queue}`, 'trusted');
  const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
  q.grants.setApproval(queue, b.batch, grant.round, res.approvalId!);
  assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);
  const started = await store.queueStartStep({ queue, batch: b.batch, step, approval: res.approvalId! });
  assert.equal(started.state, 'running');
}
