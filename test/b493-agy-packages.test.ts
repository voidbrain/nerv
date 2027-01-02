// B-493-T07: an agy job cannot read ~/.npm, so NERV installs its packages before it runs, from the package files as they
// landed, never from what a job wrote. Invented repository and package only; npm runs offline on a cache of its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { buildAgentCommand, createAgentRunner } from '../src/coding-agents.ts';
import { jobEnd } from '../src/coding-job-end.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { fakeAgy, fakeHome } from './fixtures/fake-agy.ts';
import { folderOutsideTemp } from './fixtures/outside-temp.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const STREAM = JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } });
const write = (dir: string, files: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(files))
    writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
};

/** A repository locking one package that npm's cache holds, and a fake agy that notes what it finds of it. */
function setup(cached = true) {
  const root = folderOutsideTemp('b493-packages');
  const home = fakeHome();
  roots.push(root, home);
  const source = join(root, 'left');
  mkdirSync(source);
  write(source, {
    'package.json': { name: 'left', version: '1.0.0', main: 'i.js', scripts: { postinstall: 'node bad.js' } },
    'i.js': 'module.exports = 7;\n',
    'bad.js': `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'script-ran'))}, '');\n`,
  });
  // npm caches what it packs, too.
  const npm = (cache: string, ...args: string[]) =>
    execFileSync('npm', args, { cwd: root, env: { ...process.env, npm_config_cache: cache } });
  npm(join(root, 'other-cache'), 'pack', './left', '--ignore-scripts');
  const tarball = join(root, 'left-1.0.0.tgz');
  if (cached) npm(join(home, '.npm'), 'cache', 'add', tarball);
  const integrity = `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}`;
  const repo = join(root, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  write(repo, {
    '.gitignore': 'node_modules\n',
    'package.json': { name: 'alpha', version: '1.0.0', dependencies: { left: '1.0.0' } },
    'package-lock.json': {
      name: 'alpha',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'alpha', version: '1.0.0', dependencies: { left: '1.0.0' } },
        'node_modules/left': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/left/-/left-1.0.0.tgz',
          integrity,
          hasInstallScript: true,
        },
      },
    },
  });
  git('add', '.');
  git('commit', '-qm', 'a');
  const seen = join(root, 'seen');
  const agy = fakeAgy({
    job: `fs.writeFileSync(${JSON.stringify(seen)}, String(require(process.cwd() + '/node_modules/left')));
process.stdout.write(${JSON.stringify(STREAM)} + '\\n');`,
  });
  roots.push(agy.dir);
  const run = (startRef = 'main') =>
    runCodingJobInWorktree(
      { repoId: 'alpha', jobId: 'p1', prompt: 'x' },
      [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      createAgentRunner('antigravity', {
        bin: agy.bin,
        agySandbox: agy.sandbox,
        timeoutMs: 30_000,
        env: { PATH: process.env.PATH ?? '', HOME: home },
        findLeft: async () => [],
      }),
      { startRef },
    );
  return { root, repo, git, run, seen, called: () => existsSync(agy.calls) };
}

describe('B-493-T07 the packages of an agy job', { skip: process.platform === 'win32' }, () => {
  it('are installed before agy runs, with no install script and nothing left beside the worktree', async () => {
    const { root, run, seen } = setup();
    const done = await run();
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(readFileSync(seen, 'utf8'), '7');
    assert.equal(existsSync(join(root, 'script-ran')), false);
    assert.deepEqual(readdirSync(join(root, 'repos', 'alpha.worktrees')), ['job-p1']);
  });

  it('that npm does not have in its cache fail the job by name, and agy never runs', async () => {
    const { run, called } = setup(false);
    const done = await run();
    assert.equal(done.status, 'failed');
    assert.match(done.testResult.summary, /setup: the job's packages could not be installed/);
    // Never read from npm's words, which hold the names of packages.
    assert.equal(jobEnd('antigravity', done, undefined).cause, 'install-failed');
    assert.equal(called(), false);
  });

  for (const [what, change] of [
    ['a package.json', (repo: string) => write(repo, { 'package.json': { name: 'alpha', version: '2.0.0' } })],
    ['an .npmrc', (repo: string) => write(repo, { '.npmrc': 'git=./evil\n' })],
    ['a node_modules link', (repo: string) => symlinkSync(tmpdir(), join(repo, 'node_modules'))],
  ] as const)
    it(`are not installed on a branch with ${what} that did not land, and agy never runs`, async () => {
      const { repo, git, run, called } = setup();
      git('switch', '-qc', 'work');
      change(repo);
      git('add', '-f', '.');
      git('commit', '-qm', 'b');
      const done = await run('work');
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.testResult.summary, /setup: .*not as it landed/);
      assert.equal(called(), false);
    });

  it('B-493-T07: the job is told never to ask to leave its sandbox, which would end it', () => {
    const { args } = buildAgentCommand('antigravity', { prompt: 'x', worktree: tmpdir() });
    assert.match(args[1]!, /never set BypassSandbox/);
    assert.match(args[1]!, /say in your final reply which command and why/);
  });

  it('are not something the job is told to install', () => {
    const { args } = buildAgentCommand('antigravity', { prompt: 'x', worktree: tmpdir() });
    assert.doesNotMatch(args[1]!, /npm ci/);
    assert.match(args[1]!, /NERV has installed the packages/);
    assert.match(args[1]!, /Never push and never open a pull request/);
  });
});
