// B-493-T16 (review of #2616): a job can bring a folder agy runs hooks from as a submodule. NERV's Git settings, and the
// job's own .gitmodules, can leave submodules out of a list of changed files; what decides on a push names them all.
// Invented repositories only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readCodingJobChanges, readCodingJobDiff } from '../src/coding-job-changes.ts';
import { readCodingJobView, type CodingJobLocation } from '../src/coding-job-view.ts';
import { jobBranchCommits, pushedFiles, standingPushRefusal } from '../src/coding-job.ts';

describe('B-493-T16: a submodule a job adds is named wherever its push is decided', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-submodule-')));
  const repo = join(root, 'alpha');
  const job: CodingJobLocation = {
    jobId: 'one',
    repoPath: repo,
    worktreePath: join(root, 'alpha.worktrees', 'job-one'),
    branch: 'coding/one',
    baseBranch: 'main',
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
  let head = '';
  before(() => {
    mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git('add', '.');
    git('commit', '-qm', 'a');
    git('init', '-q', '--bare', join(root, 'remote.git'));
    git('remote', 'add', 'origin', join(root, 'remote.git'));
    git('push', '-q', 'origin', 'main');
    const start = git('rev-parse', 'HEAD');
    git('worktree', 'add', '-q', '-b', job.branch, job.worktreePath);
    const inJob = (...args: string[]) => git('-C', job.worktreePath, ...args);
    // The commit it names is any other project's: here one that exists nowhere, and one with the name of a document.
    for (const path of ['.agents', 'notes.md'])
      inJob('update-index', '--add', '--cacheinfo', `160000,${start},${path}`);
    mkdirSync(join(job.worktreePath, 'notes.md'));
    const module = (path: string) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ./x\n\tignore = all\n`;
    writeFileSync(join(job.worktreePath, '.gitmodules'), module('.agents') + module('notes.md'));
    inJob('add', '.gitmodules');
    inJob('commit', '-qm', 'b');
    head = git('rev-parse', job.branch);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('asks the owner although a standing approval would cover the push', async () => {
    assert.match(
      (await standingPushRefusal({ worktreePath: job.worktreePath, baseBranch: 'main', head })) ?? 'it goes out',
      /^Not covered by the standing approval: it changes guard or harness files \(\.agents\)\.$/,
    );
  });

  it('is among the files of the push, in what the job changed, and in the text and the numbers of its card', async () => {
    const all = ['.agents', '.gitmodules', 'notes.md'];
    assert.deepEqual(pushedFiles({ ...job }, { remote: 'origin', head }), all);
    const { files } = await readCodingJobChanges(job);
    assert.deepEqual(
      files.map((f) => [f.path, f.state]),
      all.map((path) => [path, 'added']),
    );
    const diff = await readCodingJobDiff(job, head, null, 100_000);
    assert.match(diff === 'moved' ? '' : diff.text, /b\/\.agents[\s\S]*\+Subproject commit [0-9a-f]{40}/);
    const view = readCodingJobView(job, () => {
      throw new Error('no PR yet');
    });
    assert.match(view.diff, /b\/\.agents[\s\S]*\+Subproject commit [0-9a-f]{40}/);
    const repoOf = { id: 'alpha', localPath: repo, defaultBranch: 'main' };
    assert.match((await jobBranchCommits(repoOf, job.branch)).stat, /\.agents/);
  });
});
