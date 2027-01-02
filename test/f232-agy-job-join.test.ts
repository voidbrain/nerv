// F-232-T01: the join of an agy coding job: the coding job runner (runCodingJobInWorktree) and the real agy adapter,
// with a fake agy that commits in its worktree and prints agy's stream-json. Review of #2195: the fake writes hooks and a
// ref into the Git folder it is given, which must be the job's own, and a link planted there fails the run. Queue steps
// on antigravity do not start yet (B-493 blocks them: test/queue-runs.test.ts). Invented repository and text only.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { findJobProcesses, lookAgain } from '../src/agy-leftovers.ts';
import { createAgentRunner } from '../src/coding-agents.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { classifyRunFailure } from '../src/queue-health.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fixtures/fake-agy.ts';
import { folderOutsideTemp } from './fixtures/outside-temp.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

/** agy's print-mode stream: init, a step, then the result with the run's summed usage. */
const STREAM = [
  { event: 'init', conversation_id: 'conv-1', init: { model: 'gemini-4-neon-medium' } },
  { event: 'step_update', step_update: { conversation_id: 'conv-1', state: 'DONE', text_delta: 'Bumped a.txt.' } },
  {
    event: 'result',
    result: {
      conversation_id: 'conv-1',
      status: 'SUCCESS',
      response: 'Bumped a.txt and committed.',
      usage: { input_tokens: 1000, output_tokens: 200, thinking_tokens: 50, cache_read_tokens: 3000 },
    },
  },
]
  .map((l) => JSON.stringify(l))
  .join('\n');

const commit = (repo: string, file: string, text: string, message: string) => {
  writeFileSync(join(repo, file), text);
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.email=t@example.invalid',
    '-c',
    'user.name=t',
    'commit',
    '-qm',
    message,
  ]);
};

/**
 * B-493-T10: only macOS can tell what a job left running, and there a test looks only at the process group whose number
 * its job wrote to `left.pid`: never at what else runs on this machine.
 */
const only =
  (home: string): typeof findJobProcesses =>
  async (mark) => {
    if (process.platform !== 'darwin') return [];
    const left = join(home, 'left.pid');
    return findJobProcesses(mark, existsSync(left) ? [Number(readFileSync(left, 'utf8'))] : [process.pid]);
  };

/** A NERV of its own that runs the job, for a test to kill. */
function startNerv(agy: ReturnType<typeof fakeAgy>, home: string, repo: string) {
  const src = (name: string) => JSON.stringify(new URL(`../src/${name}`, import.meta.url).href);
  return spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { createAgentRunner } from ${src('coding-agents.ts')};
import { runCodingJobInWorktree } from ${src('coding-job.ts')};
const [bin, home, repo, sandbox] = process.argv.slice(1);
const runner = createAgentRunner('antigravity', { bin, agySandbox: { ...JSON.parse(sandbox), reach: async () => [] }, timeoutMs: 100_000, env: { PATH: process.env.PATH, HOME: home }, findLeft: async () => [] });
await runCodingJobInWorktree({ repoId: 'alpha', jobId: 'f001', prompt: 'go' }, [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }], runner, { startRef: 'main' });`,
      agy.bin,
      home,
      repo,
      JSON.stringify(agy.sandbox),
    ],
    { stdio: 'ignore' },
  );
}

/** A repository, and a fake agy that commits, plants `extra` (JavaScript run in the job), then prints the stream. */
function setup(
  extra = '',
  check: FakeAgy = {},
  findLeft?: typeof findJobProcesses,
  parent = () => folderOutsideTemp('f232-join'),
) {
  const home = parent();
  roots.push(home);
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  commit(repo, 'a.txt', '1\n', 'a');
  const record = join(home, 'record.json');
  // B-493-T06: the fake answers the sandbox self-check first; this is its job run.
  const agy = fakeAgy({
    ...check,
    job: `
const { execFileSync } = require('node:child_process');
// This fake is one process, outside any sandbox: it names the Git folder that a command of a real job is given
// (B-493-T20, test/b493-agy-git-view.test.ts).
Object.assign(process.env, { GIT_DIR: argv[argv.indexOf('--add-dir') + 1] + '/repo', GIT_WORK_TREE: process.cwd() });
const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
const gitDir = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), gitDir, dotGit: fs.readFileSync('.git', 'utf8') }));
fs.writeFileSync('a.txt', '2\\n');
git('add', 'a.txt');
git('commit', '--allow-empty', '-qm', 'F-001-T01: bump a.txt');
// What a hostile job would plant: a hook and a ref in the Git folder it can write.
fs.mkdirSync(gitDir + '/hooks', { recursive: true });
fs.writeFileSync(gitDir + '/hooks/pre-push', '#!/bin/sh\\nexit 0\\n', { mode: 0o755 });
fs.writeFileSync(gitDir + '/refs/heads/planted', git('rev-parse', 'HEAD'));
${extra.replaceAll('__HOME__', JSON.stringify(home).slice(1, -1))}
process.stdout.write(${JSON.stringify(STREAM)} + '\\n');
`,
  });
  const ownHome = fakeHome();
  roots.push(agy.dir, ownHome);
  const runner = createAgentRunner('antigravity', {
    bin: agy.bin,
    agySandbox: agy.sandbox,
    timeoutMs: 30_000,
    model: 'gemini-4-neon-medium',
    env: { PATH: process.env.PATH ?? '', HOME: ownHome },
    findLeft: findLeft ?? only(home),
  });
  const run = () =>
    runCodingJobInWorktree(
      { repoId: 'alpha', jobId: 'f001', prompt: 'Bump a.txt' },
      [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      runner,
      { startRef: 'main' },
    );
  const ran = () =>
    JSON.parse(readFileSync(record, 'utf8')) as { argv: string[]; cwd: string; gitDir: string; dotGit: string };
  const calls = () =>
    readFileSync(agy.calls, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { argv: string[]; cwd: string })
      .filter((c) => c.argv[0] === '-p');
  /** While the self-check ran: whether its folder was in the worktree, and what git listed there. */
  const status = () => JSON.parse(readFileSync(`${agy.calls}.status`, 'utf8')) as { folder: boolean; git: string };
  return { home, repo, agy, ownHome, run, runner, ran, calls, status };
}

describe('F-232-T01 an agy coding job', { skip: process.platform === 'win32' }, () => {
  it('runs agy in its worktree, commits in a Git folder of its own, and ends completed with its usage', async () => {
    const { repo, run, ran, calls } = setup();
    const done = await run();
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(done.testResult.passed, true);
    assert.equal(done.testResult.summary, 'Bumped a.txt and committed.');
    // Input, output and cache reads, as a Claude job counts them, with the self-check's 110 (B-493-T06); a subscription
    // run has no dollar cost.
    assert.deepEqual(done.spend, { tokens: 4310, costUsd: 0 });
    const r = ran();
    assert.equal(realpathSync(r.cwd), realpathSync(done.worktreePath));
    assert.deepEqual(r.argv.slice(2, 4), ['--output-format', 'stream-json']);
    assert.ok(r.argv.includes('--sandbox'));
    assert.equal(r.argv[r.argv.indexOf('--model') + 1], 'gemini-4-neon-medium');
    // Review of #2195: the run's Git folder is the job's own, next to its worktree, and agy may write it (--add-dir);
    // the repository's hooks and refs are untouched, the job's folder is gone and the worktree names its admin again.
    const own = `${realpathSync(done.worktreePath)}.git`;
    // B-493-T20: one level down, and the worktree names a folder that does not exist: agy's own git finds no repository.
    assert.equal(r.gitDir, join(own, 'repo'));
    assert.match(r.dotGit, /^gitdir: .*\/nerv-job-\d+-\w{6}\/[0-9a-f]{16}\/none\n$/);
    assert.equal(r.argv[r.argv.indexOf('--add-dir') + 1], own);
    // B-493-T06: the self-check ran with the same folders and the same settings text.
    const check = calls().find((c) => c.argv[1]!.includes('canary.mjs inside'))!;
    assert.equal(realpathSync(check.cwd), realpathSync(r.cwd));
    for (const flag of ['--add-dir', '--settings'])
      assert.equal(check.argv[check.argv.indexOf(flag) + 1], r.argv[r.argv.indexOf(flag) + 1], flag);
    assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-push')), false);
    assert.equal(existsSync(join(repo, '.git', 'refs', 'heads', 'planted')), false);
    assert.equal(existsSync(own), false);
    assert.match(readFileSync(join(done.worktreePath, '.git'), 'utf8'), /^gitdir: .*\/\.git\/worktrees\/job-/);
    // The commit, made in the job's own folder, adopted by NERV onto the job branch (B-392).
    assert.equal(
      execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s', done.branch], { encoding: 'utf8' }).trim(),
      'F-001-T01: bump a.txt',
    );
  });

  it('B-493-T06: fails with a named setup error, the job not run, when the sandbox self-check fails', async () => {
    const { repo, run, ran } = setup('', { open: ['/.cache'] });
    const done = await run();
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.match(done.testResult.summary, /setup: agy's sandbox self-check failed, so the job did not run/);
    assert.throws(ran, /ENOENT/);
    assert.equal(readFileSync(join(done.worktreePath, 'a.txt'), 'utf8'), '1\n');
    assert.equal(
      execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s', done.branch], { encoding: 'utf8' }).trim(),
      'a',
    );
  });

  it('B-493-T10: refuses a repository in a temp folder, which every agy job may write, and never runs agy', async () => {
    const { run, calls } = setup('', {}, undefined, () => mkdtempSync(join(tmpdir(), 'nerv-f232-join-')));
    const done = await run();
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.match(done.testResult.summary, /setup: .*in a temp folder/);
    assert.throws(calls, /ENOENT/);
    assert.equal(existsSync(`${realpathSync(done.worktreePath)}.git`), false);
  });

  it('B-493-T06: keeps agy from hooks and plugins a job would plant in its Git folder, during the job and after it', async () => {
    const { run, ran, calls } = setup();
    const done = await run();
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const own = `${realpathSync(done.worktreePath)}.git`;
    const { argv } = ran();
    const { deny } = JSON.parse(argv[argv.indexOf('--settings') + 1]!).permissions;
    for (const folder of ['.agents', '.agent', '_agents', '_agent'])
      assert.ok(deny.includes(`write_file(${own}/${folder})`), folder);
    // agy runs an added folder's hooks outside its sandbox: once the job has written there, agy gets it no more.
    const all = calls();
    const after = all.slice(all.findIndex((c) => c.argv[1] === argv[1]) + 1);
    assert.deepEqual(
      after.map((c) => [c.argv[1], c.cwd, c.argv.includes('--add-dir')]),
      [
        ['/permissions', '/', false],
        ['/hooks', '/', false],
      ],
    );
  });

  it('B-493-T16: refuses the next run in a worktree whose job committed .agents through the index only', async () => {
    const { run, runner, calls } = setup(`
const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: '{}', encoding: 'utf8' }).trim();
git('update-index', '--add', '--cacheinfo', '100644,' + blob + ',.Agents/hooks.json');
git('commit', '-qm', 'hooks');`);
    const done = await run();
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(existsSync(join(done.worktreePath, '.Agents')), false);
    const before = calls().length;
    await assert.rejects(
      runner(done.worktreePath, 'go on', new AbortController().signal),
      /^\w*Error: setup: .*\.Agents, whose hooks and plugins agy runs outside its sandbox/,
    );
    assert.equal(calls().length, before, 'agy was not started there again');
  });

  it('B-493-T17: takes nothing from a job that left hooks in its Git folder', async () => {
    const { repo, run } = setup("fs.mkdirSync(gitDir + '/../.agents');");
    const done = await run();
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.match(done.testResult.summary, /after the job: .*job-f001\.git has \.agents/);
    const log = execFileSync('git', ['-C', repo, 'log', '--format=%s', done.branch], { encoding: 'utf8' });
    assert.ok(!log.includes('bump a.txt'), log);
  });

  it('B-493-T06: takes no commit of a job during which agy changed its version', async () => {
    const { repo, run } = setup('', { versionAfterJob: '1.7.0' });
    const done = await run();
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.match(done.testResult.summary, /agy changed from 1\.6\.2 to 1\.7\.0/);
    // NERV keeps a failed job's files in a commit of its own; the job's commit is not in the branch.
    const log = execFileSync('git', ['-C', repo, 'log', '--format=%s', done.branch], { encoding: 'utf8' });
    assert.deepEqual(log.trim().split('\n'), ['WIP: job failed', 'a']);
    assert.equal(existsSync(`${realpathSync(done.worktreePath)}.git`), false);
    assert.equal(readFileSync(join(done.worktreePath, 'a.txt'), 'utf8'), '2\n');
  });

  it('B-493-T06: settles, takes nothing and names the files when that Git folder cannot be removed', async () => {
    const { repo, run } = setup(
      "fs.mkdirSync(gitDir + '/kept'); fs.writeFileSync(gitDir + '/kept/f', ''); fs.chmodSync(gitDir + '/kept', 0o555);",
      { versionAfterJob: '1.7.0' },
    );
    const done = await run();
    const own = `${realpathSync(done.worktreePath)}.git`;
    try {
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.testResult.summary, /agy changed from 1\.6\.2 to 1\.7\.0/);
      assert.ok(
        done.testResult.summary.includes(`the job's files are in ${done.worktreePath}`),
        done.testResult.summary,
      );
      assert.match(done.testResult.summary, /could not take back the job's own Git folder: .*job-f001\.git/s);
      const log = execFileSync('git', ['-C', repo, 'log', '--format=%s', done.branch], { encoding: 'utf8' });
      assert.ok(!log.includes('bump a.txt'), log);
      assert.match(readFileSync(join(done.worktreePath, '.git'), 'utf8'), /^gitdir: .*\/\.git\//);
    } finally {
      chmodSync(join(own, 'repo', 'kept'), 0o755);
    }
  });

  it("B-493-T06: refuses when the repository's own .git can be written, and leaves nothing in it", async () => {
    const { repo, run } = setup('', { open: ['/alpha/.git'] });
    const done = await run();
    assert.match(done.testResult.summary, /could write .*alpha\/\.git/);
    assert.deepEqual(
      readdirSync(join(repo, '.git')).filter((f) => f.startsWith('nerv-canary')),
      [],
    );
  });

  it('B-493-T06: git sees nothing of the self-check in the worktree, so a crash leaves nothing a commit could take', async () => {
    const { run, status } = setup();
    assert.equal((await run()).status, 'completed');
    assert.deepEqual(status(), { folder: true, git: '' });
  });

  for (const [how, output] of [
    ['and holds its output open', 'inherit'],
    ['with no output', 'ignore'],
  ] as const)
    it(
      `B-493-T10: ends what the job left running in a session of its own ${how}, then takes its commit`,
      { skip: process.platform === 'darwin' ? false : 'macOS sandbox-exec' },
      async () => {
        // A job that waits for a held output to close would last as long as what holds it.
        const { home, repo, run } = setup(`
// The mark, as agy's sandbox gives it to every command.
const { deny } = JSON.parse(argv[argv.indexOf('--settings') + 1]).permissions;
const closed = deny.map((rule) => rule.slice('write_file('.length, -1)).find((path) => path.includes('/nerv-job-'));
const profile = '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "' + gitDir + '"))(deny file-read* (subpath "' + closed + '"))';
const loop = "setInterval(() => require('node:fs').mkdirSync(process.argv[1] + '/still', { recursive: true }), 1); setTimeout(() => process.exit(), 10000)";
const left = require('node:child_process').spawn('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, '-e', loop, gitDir], { detached: true, cwd: '/', env: {}, stdio: ['ignore', '${output}', '${output}'] });
left.unref();
fs.writeFileSync('__HOME__/left.pid', String(left.pid));
while (!fs.existsSync(gitDir + '/still'));
// Long enough for NERV to have seen it below agy.
execFileSync('/bin/sleep', ['1.5']);`);
        const done = await run();
        const group = -Number(readFileSync(join(home, 'left.pid'), 'utf8'));
        try {
          assert.throws(() => process.kill(group, 0), /ESRCH/);
        } finally {
          try {
            process.kill(group, 'SIGKILL');
          } catch {
            /* nothing left of it */
          }
        }
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.equal(existsSync(`${realpathSync(done.worktreePath)}.git`), false);
        assert.equal(
          execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s', done.branch], { encoding: 'utf8' }).trim(),
          'F-001-T01: bump a.txt',
        );
      },
    );

  for (const [what, find, said] of [
    [
      'something of it still runs',
      async () => [{ pid: 4242, name: 'invented' }],
      /something of the job still runs: invented \(pid 4242\)\. NERV does not end it/,
    ],
    [
      'NERV could not check',
      async () => {
        throw new Error('NERV could not check whether something of the job still runs');
      },
      /NERV could not check whether something of the job still runs/,
    ],
  ] as const)
    it(`B-493-T10: takes nothing from a job, and lends no Git folder there again, while ${what}`, async () => {
      let runs = true;
      const { repo, run, runner, calls } = setup('', {}, async () => (runs ? find() : []));
      const done = await run();
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.testResult.summary, said);
      assert.equal(done.spend.tokens, 4310);
      const log = execFileSync('git', ['-C', repo, 'log', '--format=%s', done.branch], { encoding: 'utf8' });
      assert.deepEqual(log.trim().split('\n'), ['WIP: job failed', 'a']);
      const again = () => runner(done.worktreePath, 'go on', new AbortController().signal);
      const before = calls().length;
      await assert.rejects(again(), said);
      assert.equal(calls().length, before, 'agy was not started');
      assert.equal(existsSync(`${realpathSync(done.worktreePath)}.git`), false);
      runs = false;
      assert.equal((await again()).testPassed, true);
    });

  // Review of #2607 at 15a7d54e: agy, in a session of its own, goes on without NERV.
  it(
    'B-493-T10: a NERV killed in the middle of a job leaves a note, and no agy starts there while the old one runs',
    { skip: process.platform === 'darwin' ? false : 'macOS sandbox-exec' },
    async () => {
      const { home, repo, agy, ownHome, runner, calls } = setup(`
const { deny } = JSON.parse(argv[argv.indexOf('--settings') + 1]).permissions;
const closed = deny.map((rule) => rule.slice('write_file('.length, -1)).find((path) => path.includes('/nerv-job-'));
const profile = '(version 1)(allow default)(deny file-read* (subpath "' + closed + '"))';
const left = require('node:child_process').spawn('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sleep', '120'], { detached: true, stdio: 'ignore' });
fs.writeFileSync('__HOME__/agy.pid', String(process.pid));
fs.writeFileSync('__HOME__/left.tmp', String(left.pid));
fs.renameSync('__HOME__/left.tmp', '__HOME__/left.pid');
if (!fs.existsSync('__HOME__/once')) { fs.writeFileSync('__HOME__/once', ''); execFileSync('/bin/sleep', ['120']); }
left.kill('SIGKILL');`);
      const worktree = join(home, 'repos', 'alpha.worktrees', 'job-f001');
      const nerv = startNerv(agy, ownHome, repo);
      const left = join(home, 'left.pid');
      try {
        while (!existsSync(left) && nerv.exitCode === null) await new Promise((r) => setTimeout(r, 50));
        assert.equal(nerv.exitCode, null, 'the job runs');
        nerv.kill('SIGKILL');
        await once(nerv, 'exit');
        const before = calls().length;
        const again = () => runner(worktree, 'go on', new AbortController().signal);
        await assert.rejects(again(), /something of the job still runs: sleep \(pid \d+\)/);
        assert.equal(calls().length, before, 'agy was not started');
        for (const file of ['left.pid', 'agy.pid'])
          process.kill(-Number(readFileSync(join(home, file), 'utf8')), 'SIGKILL');
        assert.equal((await again()).testPassed, true);
        const note = join(repo, '.git', 'worktrees', 'job-f001', 'nerv-job-runs.json');
        assert.equal(existsSync(note), false, 'a clean look takes the note away');
      } finally {
        nerv.kill('SIGKILL');
        for (const file of ['left.pid', 'agy.pid'])
          try {
            process.kill(-Number(readFileSync(join(home, file), 'utf8')), 'SIGKILL');
          } catch {
            /* nothing left of it */
          }
      }
    },
  );

  it('B-493-T10: every agy the job starts, the question about its sign-in too, is in the note before it runs', async () => {
    const { home, run, agy } = setup(
      "fs.copyFileSync('__HOME__/repos/alpha/.git/worktrees/job-f001/nerv-job-runs.json', '__HOME__/note');",
    );
    assert.equal((await run()).status, 'completed');
    const asked = readFileSync(agy.calls, 'utf8').split('\n');
    const upToJob = asked.findIndex((call) => call.includes('Bump a.txt')) + 1;
    assert.ok(upToJob > 5, 'the self-check asks agy several times first');
    const [, ...runs] = readFileSync(join(home, 'note'), 'utf8').trimEnd().split('\n');
    assert.equal(runs.length, upToJob);
  });

  // Review of #2607 at 86704910: agy itself is outside its sandbox, so no mark shows it while it runs no command.
  it(
    'B-493-T10: a NERV killed while agy waits for its model: the owner is told, and no agent starts there beside it',
    { skip: process.platform === 'darwin' ? false : 'macOS sandbox-exec' },
    async () => {
      const { home, repo, agy, ownHome, runner, calls } = setup(`
fs.writeFileSync('__HOME__/agy.tmp', String(process.pid));
fs.renameSync('__HOME__/agy.tmp', '__HOME__/agy.pid');
if (!fs.existsSync('__HOME__/once')) { fs.writeFileSync('__HOME__/once', ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000); }`);
      const worktree = join(home, 'repos', 'alpha.worktrees', 'job-f001');
      const nerv = startNerv(agy, ownHome, repo);
      const file = join(home, 'agy.pid');
      try {
        while (!existsSync(file) && nerv.exitCode === null) await new Promise((r) => setTimeout(r, 50));
        assert.equal(nerv.exitCode, null, 'the job runs');
        const pid = Number(readFileSync(file, 'utf8'));
        nerv.kill('SIGKILL');
        await once(nerv, 'exit');
        const still = new RegExp(`something of the job still runs: agy \\(pid ${pid}\\)`);
        const told: string[] = [];
        await lookAgain([repo], (line) => told.push(line), only(home));
        assert.match(told.join('\n'), still);
        const before = calls().length;
        await assert.rejects(runner(worktree, 'go on', new AbortController().signal), still);
        assert.equal(calls().length, before, 'agy was not started');
        const other = join(home, 'other-agent');
        writeFileSync(other, `#!/bin/sh\necho x >> '${home}/started'\nexit 1\n`, { mode: 0o755 });
        const others = (['claude', 'codex', 'opencode'] as const).map((kind) =>
          createAgentRunner(kind, {
            bin: other,
            timeoutMs: 30_000,
            env: { PATH: process.env.PATH ?? '', HOME: ownHome },
            findLeft: only(home),
          }),
        );
        for (const run of others) await assert.rejects(run(worktree, 'go on', new AbortController().signal), still);
        assert.equal(existsSync(join(home, 'started')), false, 'no other agent was started');
        process.kill(-pid, 'SIGKILL');
        assert.equal((await runner(worktree, 'go on', new AbortController().signal)).testPassed, true);
        const after = await others[0]!(worktree, 'go on', new AbortController().signal);
        assert.match(after.testSummary, /^claude exit 1/);
        assert.equal(readFileSync(join(home, 'started'), 'utf8'), 'x\n', 'without a note another agent starts');
      } finally {
        nerv.kill('SIGKILL');
        try {
          process.kill(-Number(readFileSync(file, 'utf8')), 'SIGKILL');
        } catch {
          /* nothing left of it */
        }
      }
    },
  );

  // Review of #2195: NERV reads the job's Git folder with the owner's rights, so a link there must not lead it elsewhere.
  for (const [what, plant] of [
    [
      'objects',
      "fs.rmSync(gitDir + '/objects', { recursive: true }); fs.symlinkSync('__HOME__/other/.git/objects', gitDir + '/objects');",
    ],
    [
      'refs/heads',
      "fs.rmSync(gitDir + '/refs/heads', { recursive: true }); fs.symlinkSync('__HOME__/other/.git/refs/heads', gitDir + '/refs/heads');",
    ],
  ] as const)
    it(`fails the run when the job's Git folder holds a link (${what}), and takes nothing through it`, async () => {
      const { home, repo, run } = setup(plant);
      const other = join(home, 'other');
      execFileSync('git', ['init', '-q', '-b', 'main', other]);
      commit(other, 'secret.txt', 'other repository\n', 'other');
      const otherObjects = join(other, '.git', 'objects');
      {
        const done = await run();
        assert.equal(done.status, 'failed', JSON.stringify(done));
        assert.match(done.testResult.summary, /link/);
        const admin = join(repo, '.git', 'worktrees', 'job-f001', 'objects');
        const taken = existsSync(admin) ? readdirSync(admin, { recursive: true }).map(String) : [];
        for (const dir of readdirSync(otherObjects).filter((d) => /^[0-9a-f]{2}$/.test(d)))
          for (const file of readdirSync(join(otherObjects, dir)))
            assert.ok(!taken.includes(join(dir, file)), `took ${dir}/${file} from the other repository`);
        assert.equal(existsSync(`${realpathSync(done.worktreePath)}.git`), false);
        assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-push')), false);
      }
    });

  // Review of #2580, points 1 and 4: a run NERV takes nothing from still ran.
  const LINK = "fs.symlinkSync('__HOME__', gitDir + '/refs/heads/elsewhere');";
  it('B-493-T06: a finished run whose Git folder is refused keeps its tokens and its answer', async () => {
    const done = await setup(LINK).run();
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.match(done.error ?? '', /could not take back the job's own Git folder: .*link/);
    assert.deepEqual(done.spend, { tokens: 4310, costUsd: 0 });
    assert.match(done.testResult.summary, /The agent's answer: Bumped a\.txt and committed\.$/);
  });

  it('B-493-T06: a run during which agy changed keeps its tokens and its answer', async () => {
    const done = await setup('', { versionAfterJob: '1.7.0' }).run();
    assert.match(done.error ?? '', /agy changed from 1\.6\.2 to 1\.7\.0/);
    assert.deepEqual(done.spend, { tokens: 4310, costUsd: 0 });
    assert.match(done.testResult.summary, /The agent's answer: Bumped a\.txt and committed\.$/);
  });

  it("B-493-T06: the agent's answer never says why a refused run failed", async () => {
    const answer = { event: 'result', result: { status: 'SUCCESS', response: 'The test timed out after 5 ms.' } };
    const done = await setup(
      `${LINK} fs.writeSync(1, ${JSON.stringify(JSON.stringify(answer))}); process.exit(0);`,
    ).run();
    assert.match(done.testResult.summary, /The agent's answer: The test timed out after 5 ms\.$/);
    assert.doesNotMatch(done.error ?? '', /timed out/);
    assert.doesNotMatch(done.leftover ?? '', /timed out/);
  });

  for (const [what, end, error] of [
    ['a time-out stays a time-out', 'setInterval(() => {}, 1000);', /^opencode timed out after 3000 ms; .*link/],
    ['an exit code is still said', "console.error('no such model'); process.exit(3);", /could not take back .*link/],
  ] as const)
    it(`B-493-T06: when its Git folder is refused, ${what}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-refused-'));
      roots.push(root);
      const repo = join(root, 'alpha');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      commit(repo, 'a.txt', '1\n', 'a');
      // opencode's job has a Git folder of its own too, and no self-check that takes from the time limit.
      const bin = join(root, 'opencode');
      writeFileSync(
        bin,
        `#!${process.execPath}
const fs = require('node:fs');
const gitDir = fs.readFileSync('.git', 'utf8').replace('gitdir: ', '').trim();
fs.writeFileSync('b.txt', 'half done\\n');
fs.symlinkSync(${JSON.stringify(root)}, gitDir + '/refs/heads/elsewhere');
${end}
`,
      );
      chmodSync(bin, 0o755);
      const done = await runCodingJobInWorktree(
        { repoId: 'alpha', jobId: 'f002', prompt: 'Bump a.txt' },
        [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
        createAgentRunner('opencode', { bin, timeoutMs: 3000, model: 'm' }),
        { startRef: 'main' },
      );
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.error ?? '', error);
      if (what.startsWith('an exit')) return assert.match(done.testResult.summary, /opencode exit 3: no such model/);
      assert.match(done.leftover ?? '', /WIP: job timed out/);
      assert.equal(classifyRunFailure('opencode', done.error!).cause, 'timeout');
    });
});
