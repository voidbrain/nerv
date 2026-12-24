import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ApiCreditSpend, createClaudeSdkRunner, type SdkQuery } from '../src/claude-sdk-runner.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { detachJobHead } from '../src/coding-job.ts';
import { EvaJobs } from '../src/eva-jobs.ts';

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-b383-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  return repo;
}

/** An invented key and token: the SDK below is a fake and calls nothing. */
const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';

describe('B-383: a claude-sdk job that times out keeps its work and its real cost', () => {
  it('commits the work in progress on the job branch, names it in the detail and records the counted cost', async () => {
    const repo = makeRepo();
    const db = new DatabaseSync(':memory:');
    dbs.push(db);
    // A fake Agent SDK that edits a file in the worktree, then never ends until the runner aborts it.
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        writeFileSync(join(options.cwd!, 'a.txt'), '2\n');
        writeFileSync(join(options.cwd!, 'new.txt'), 'half done\n');
        await new Promise((r) => options.abortController!.signal.addEventListener('abort', r, { once: true }));
        yield* [] as never[];
        throw new Error('aborted');
      })();
    const credit = {
      key: () => FAKE_KEY,
      grant: async () => ({
        baseUrl: 'http://127.0.0.1:9',
        token: 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN',
        // What the proxy counted from the API's replies before the timeout.
        // As the proxy: the timeout hangs up, the upstream call stops, and the reply it cut is marked so its count is
        // known to be short (B-387 review): the reservation stays.
        usage: () => ({ tokens: 4321, costUsd: 0.3, cut: true }),
        idle: async () => {},
        revoke: () => {},
      }),
    };
    const messages: string[] = [];
    const jobs = new CodingJobs({
      db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () =>
        createClaudeSdkRunner({
          credit,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(db),
          today: () => '2026-12-14',
          timeoutMs: 50,
          query,
        }),
      notify: (m) => messages.push(m),
    });
    const { jobId } = jobs.start(
      { repoId: 'sample', agent: 'claude-sdk', prompt: 'Bump a.txt', stepId: 'B-383-T01' },
      's1',
    );
    const res = await jobs.settled(jobId);
    assert.equal(res?.status, 'failed');
    const { worktreePath, branch } = res!;

    // The work is committed on the job branch: nothing is left only in the worktree.
    assert.equal(git(worktreePath, 'status', '--porcelain'), '');
    assert.equal(git(worktreePath, 'log', '-1', '--format=%s'), 'WIP: job timed out');
    assert.equal(git(worktreePath, 'show', `${branch}:a.txt`), '2');
    assert.equal(git(worktreePath, 'show', `${branch}:new.txt`), 'half done');

    // The job's detail (nerv eva jobs) names the timeout, the branch, the worktree, the counted cost and the reservation.
    const detail = new EvaJobs(db).list().find((r) => r.id === `coding-${jobId}`)?.detail ?? '';
    assert.match(detail, /timed out after 50 ms/);
    assert.ok(detail.includes(branch), detail);
    assert.ok(detail.includes(worktreePath), detail);
    assert.match(detail, /WIP: job timed out/);
    assert.match(detail, /\$0\.30 counted/);
    assert.match(detail, /\$1\.00 reservation .*unsettled/);
    // The job view shows the same at the end of the job's output, and the inbox line carries the cost.
    assert.ok(jobs.output(jobId, 0)!.text.includes(detail), 'the job view ends with the outcome');
    assert.match(messages.at(-1)!, /4321 tokens, \$0\.30/);

    // The spend table keeps the reservation for the day cap and records the counted cost beside it, unsettled.
    const rows = db.prepare('SELECT usd, counted_usd, settled FROM api_credit_spend').all();
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [{ usd: 1, counted_usd: 0.3, settled: 0 }],
    );
  });
});

/** A claude-sdk job on `query` in a fresh repository, with the proxy reporting $0.30, until it ends. */
async function runJob(query: SdkQuery, { timeoutMs = 50, cut = true }: { timeoutMs?: number; cut?: boolean } = {}) {
  const repo = makeRepo();
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  const credit = {
    key: () => FAKE_KEY,
    grant: async () => ({
      baseUrl: 'http://127.0.0.1:9',
      token: 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN',
      // As the proxy: a reply the hang-up cut is marked (the default), else every reply ended and was counted.
      usage: () => ({ tokens: 4321, costUsd: 0.3, ...(cut ? { cut: true } : {}) }),
      idle: async () => {},
      revoke: () => {},
    }),
  };
  const jobs = new CodingJobs({
    db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () =>
      createClaudeSdkRunner({
        credit,
        caps: { jobUsd: 1, dayUsd: 5 },
        spend: new ApiCreditSpend(db),
        today: () => '2026-12-14',
        timeoutMs,
        query,
      }),
    notify: () => {},
  });
  const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude-sdk', prompt: 'p', stepId: 'B-383-T01' }, 's1');
  const res = (await jobs.settled(jobId))!;
  const detail = new EvaJobs(db).list().find((r) => r.id === `coding-${jobId}`)?.detail ?? '';
  return { repo, res, detail, jobs, jobId, db };
}

const hang = (signal: AbortSignal) =>
  new Promise((r) => signal.addEventListener('abort', r, { once: true })).then(() => {
    throw new Error('aborted');
  });

describe('B-383 review: what the agent leaves cannot steer NERV, and a run with no result says what it spent', () => {
  it('runs no command a rewritten .git file names, and commits on the job branch in the real repository', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'nerv-b383-marker-')), 'ran');
    dirs.push(dirname(marker));
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        const wt = options.cwd!;
        // The agent points the worktree at a Git folder of its own whose config runs a command on status and add.
        const fake = join(dirname(marker), 'fake');
        execFileSync('git', ['init', '-q', fake]);
        execFileSync('git', ['-C', fake, 'config', 'core.fsmonitor', `touch ${marker}`]);
        // Git for Windows hides the .git file, and Windows refuses to open a hidden file for writing: replace it.
        rmSync(join(wt, '.git'));
        writeFileSync(join(wt, '.git'), `gitdir: ${join(fake, '.git')}\n`);
        writeFileSync(join(wt, 'a.txt'), '2\n');
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    const { repo, res } = await runJob(query);
    assert.equal(existsSync(marker), false, 'no command from the agent-written config ran');
    // The job's own words say why when no WIP commit was made (seen only on Windows CI so far).
    assert.equal(git(repo, 'log', '-1', '--format=%s', res.branch), 'WIP: job timed out', res.testResult.summary);
    assert.equal(git(repo, 'show', `${res.branch}:a.txt`), '2');
  });

  it("B-591: the index.lock of a killed commit goes with the job's own folder and holds up neither NERV nor the owner", async () => {
    let lock = '';
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        const wt = options.cwd!;
        lock = join(git(wt, 'rev-parse', '--absolute-git-dir'), 'index.lock');
        writeFileSync(lock, '');
        writeFileSync(join(wt, 'a.txt'), '2\n');
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    const { repo, res } = await runJob(query);
    assert.equal(git(repo, 'show', `${res.branch}:a.txt`), '2', res.testResult.summary);
    assert.equal(existsSync(lock), false);
    writeFileSync(join(res.worktreePath, 'b.txt'), '1\n');
    git(res.worktreePath, 'add', 'b.txt');
  });

  it('commits nothing when the agent moved the worktree off its branch', async () => {
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        writeFileSync(join(options.cwd!, 'a.txt'), '2\n');
        git(options.cwd!, 'checkout', '-q', '-b', 'elsewhere');
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    const { repo, res, detail } = await runJob(query);
    // B-452: a refused HEAD goes back to the start commit and no WIP commit is made; the work stays uncommitted.
    assert.match(detail, /HEAD names a branch, not its own commit; NERV does not move coding\//);
    assert.match(detail, /NERV put the job's HEAD back at its start commit [0-9a-f]+; its work stays uncommitted in /);
    assert.equal(git(repo, 'log', '-1', '--format=%s', 'elsewhere'), 'a');
    assert.equal(git(repo, 'log', '-1', '--format=%s', res.branch), 'a');
  });

  it('a run that ends without a result shows its counted cost and its unsettled reservation', async () => {
    const query: SdkQuery = () =>
      (async function* () {
        yield* [] as never[];
      })();
    const { res, detail, jobs, jobId } = await runJob(query);
    assert.deepEqual(res.spend, { tokens: 4321, costUsd: 0.3, unsettledUsd: 1 });
    assert.match(detail, /ended without a result\. API credit: \$0\.30 counted .*\$1\.00 reservation stays unsettled/);
    assert.ok(jobs.output(jobId, 0)!.text.includes(detail));
  });
});

describe('B-383 / B-389: a planted commondir does not redirect the WIP commit', () => {
  it('commits in the repository’s own Git folder and runs no command from the planted one', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'nerv-b383-marker-')), 'ran');
    dirs.push(dirname(marker));
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        const wt = options.cwd!;
        const common = git(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir');
        // The job copies the common Git folder, gives the copy a config that runs a command, and points the
        // checkout's own Git folder at it with a commondir (the sandbox lets a job write there).
        const evil = join(dirname(marker), 'evil.git');
        cpSync(common, evil, { recursive: true });
        execFileSync('git', ['config', '--file', join(evil, 'config'), 'core.fsmonitor', `touch ${marker}`]);
        writeFileSync(join(common, 'commondir'), `${evil}\n`);
        writeFileSync(join(wt, 'a.txt'), '2\n');
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    const { repo, res } = await runJob(query);
    rmSync(join(repo, '.git', 'commondir'));
    assert.equal(existsSync(marker), false, 'no command from the planted Git folder ran');
    // B-409 (requirement changed on purpose): the branch move writes a ref, which git's ref store would send to the
    // folder commondir names, so NERV refuses it: the branch stays at its start commit and the work stays in the worktree.
    assert.equal(git(repo, 'log', '-1', '--format=%s', res.branch), 'a');
    assert.equal(git(repo, 'show', `${res.branch}:a.txt`), '1');
    assert.equal(readFileSync(join(res.worktreePath, 'a.txt'), 'utf8').trim(), '2');
  });
});

const noSymlinks = process.platform === 'win32' && 'symbolic links need extra rights on Windows';

/** A file outside the job, with a known content, that the job points a Git file at. */
function bystander() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b376-outside-'));
  dirs.push(dir);
  const file = join(dir, 'rc');
  writeFileSync(file, 'export KEEP=1\n');
  return file;
}

describe('B-376 review: NERV never writes through a Git file the job can write', () => {
  it(
    'a timed-out job whose COMMIT_EDITMSG and logs/HEAD point outside the job: the WIP commit leaves both untouched',
    { skip: noSymlinks },
    async () => {
      const msg = bystander();
      const log = bystander();
      const query: SdkQuery = ({ options }) =>
        (async function* () {
          const admin = git(options.cwd!, 'rev-parse', '--path-format=absolute', '--git-dir');
          rmSync(join(admin, 'COMMIT_EDITMSG'), { force: true });
          symlinkSync(msg, join(admin, 'COMMIT_EDITMSG'));
          rmSync(join(admin, 'logs', 'HEAD'), { force: true });
          symlinkSync(log, join(admin, 'logs', 'HEAD'));
          writeFileSync(join(options.cwd!, 'a.txt'), '2\n');
          await hang(options.abortController!.signal);
          yield* [] as never[];
        })();
      const { repo, res } = await runJob(query);
      assert.equal(git(repo, 'log', '-1', '--format=%s', res.branch), 'WIP: job timed out', res.testResult.summary);
      assert.equal(readFileSync(msg, 'utf8'), 'export KEEP=1\n');
      assert.equal(readFileSync(log, 'utf8'), 'export KEEP=1\n');
    },
  );

  it(
    'detaching the job HEAD before a run leaves a logs/HEAD pointing outside the job untouched',
    { skip: noSymlinks },
    () => {
      const repo = makeRepo();
      const worktree = join(realpathSync(dirname(repo)), 'sample.worktrees', 'job-b376');
      git(repo, 'worktree', 'add', '-q', '-b', 'coding/b376', worktree);
      const admin = join(realpathSync(repo), '.git', 'worktrees', 'job-b376');
      const log = bystander();
      rmSync(join(admin, 'logs', 'HEAD'), { force: true });
      symlinkSync(log, join(admin, 'logs', 'HEAD'));
      detachJobHead(worktree);
      assert.equal(readFileSync(log, 'utf8'), 'export KEEP=1\n');
      assert.equal(git(worktree, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'coding/b376'));
      assert.throws(() => git(worktree, 'symbolic-ref', '-q', 'HEAD'), 'HEAD is detached');
    },
  );

  it('a leftover job process that points HEAD at main while NERV commits the work moves no main', async () => {
    let watcher: ReturnType<typeof spawn> | undefined;
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        const wt = options.cwd!;
        const common = git(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir');
        // The registered folder, where NERV makes the commit: the job's run folder is gone by then (B-452-T03).
        const admin = join(common, 'worktrees', basename(wt));
        const objects = join(common, 'objects');
        // A process the job leaves behind: once NERV starts storing the work (its first new object), it points the
        // job's HEAD at main.
        const script =
          "const fs=require('node:fs');const [o,h]=process.argv.slice(1);" +
          'const n=()=>fs.readdirSync(o,{recursive:true}).length;const before=n();' +
          "setInterval(()=>{if(n()===before)return;fs.writeFileSync(h,'ref: refs/heads/main\\n');process.exit(0)},2);" +
          "process.stdout.write('ready\\n');setTimeout(()=>process.exit(1),60000);";
        watcher = spawn(process.execPath, ['-e', script, objects, join(admin, 'HEAD')], {
          stdio: ['ignore', 'pipe', 'inherit'],
        });
        await new Promise((r) => watcher!.stdout!.once('data', r));
        writeFileSync(join(wt, 'a.txt'), '2\n');
        // A large file keeps git hashing after the first object, so the process acts before the commit.
        writeFileSync(join(wt, 'z.bin'), randomBytes(24 * 1024 * 1024));
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    try {
      const { repo, res } = await runJob(query, { timeoutMs: 3000 });
      // NERV's Git work blocks this process, so the exit may not have arrived yet.
      if (watcher!.exitCode === null) await once(watcher!, 'exit');
      assert.equal(watcher!.exitCode, 0, 'the leftover process wrote HEAD once NERV stored the work');
      assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'a', 'main did not move');
      assert.equal(git(repo, 'show', `${res.branch}:a.txt`), '2', res.testResult.summary);
    } finally {
      if (watcher?.pid && watcher.exitCode === null) watcher.kill();
    }
  });
});

describe('B-387 on B-383: a timed-out job whose replies all ended settles to their count', () => {
  it('keeps its work, names the counted cost in the detail and settles the row to it', async () => {
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        writeFileSync(join(options.cwd!, 'a.txt'), '2\n');
        await hang(options.abortController!.signal);
        yield* [] as never[];
      })();
    const { repo, res, detail, db } = await runJob(query, { cut: false });
    assert.equal(git(repo, 'log', '-1', '--format=%s', res.branch), 'WIP: job timed out');
    assert.deepEqual(res.spend, { tokens: 4321, costUsd: 0.3 });
    assert.match(
      detail,
      /timed out after 50 ms\. API credit: \$0\.30 counted by the proxy; the reservation settled to it/,
    );
    assert.doesNotMatch(detail, /unsettled/);
    const rows = db.prepare('SELECT usd, counted_usd, settled, holder FROM api_credit_spend').all();
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [{ usd: 0.3, counted_usd: 0.3, settled: 1, holder: null }],
    );
  });
});
