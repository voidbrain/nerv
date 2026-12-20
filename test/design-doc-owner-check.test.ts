import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { Store } from '../src/store.ts';

// B-464: a job that writes a design document leaves an owner-check step for it. Across the join: a fake agent commits a
// design document in the real job worktree, CodingJobs ends the run, and the task file is on the job's branch.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

const ok: CodingJobAgentOutput = { testPassed: true, testSummary: 'checks pass', tokens: 1, costUsd: 0 };
const writes = (files: Record<string, string>) => (worktree: string) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(worktree, path, '..'), { recursive: true });
    writeFileSync(join(worktree, path), text);
  }
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'work');
  return ok;
};

function setup(steps: ((worktree: string) => CodingJobAgentOutput)[]) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-design-check-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  writeFileSync(join(repo, 'docs/work/tasks/B-900-T01.json'), '{"id":"B-900-T01"}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree) => steps.shift()!(worktree),
    notify: () => {},
  });
  const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
  const run = async (stepId?: string) => {
    const { jobId } = store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', prompt: 'work', ...(stepId ? { stepId } : {}) },
      sortie,
    );
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  const tree = (jobId: string) => git(repo, 'ls-tree', '-r', '--name-only', `coding/${jobId}`, '--', 'docs/work/tasks');
  const task = (jobId: string, id: string) =>
    JSON.parse(git(repo, 'show', `coding/${jobId}:docs/work/tasks/${id}.json`)) as Record<string, unknown>;
  return { store, sortie, run, tree, task };
}

describe('B-464 a design-document job leaves an owner-check step', () => {
  it('names the document and the job branch in a new owner-check task that waits on the step', async () => {
    const { run, tree, task } = setup([writes({ 'docs/design/B-900-T01.md': '# Design\n' })]);
    const jobId = await run('B-900-T01');
    assert.match(tree(jobId), /B-900-T02\.json/);
    const t = task(jobId, 'B-900-T02');
    assert.equal(t.category, 'owner-check');
    assert.equal(t.parent, 'B-900');
    assert.equal(t.status, 'planned');
    assert.deepEqual(t.dependsOn, ['B-900-T01']);
    assert.equal(t.ownerLink, 'docs/design/B-900-T01.md');
    assert.match(JSON.stringify(t.acceptance), /docs\/design\/B-900-T01\.md/);
    assert.match(JSON.stringify(t.acceptance), new RegExp(`coding/${jobId}`));
  });

  it('adds nothing when the job wrote no design document, or ran for no step', async () => {
    const { run, tree } = setup([writes({ 'src/a.ts': 'export {};\n' }), writes({ 'docs/design/x.md': '# x\n' })]);
    assert.doesNotMatch(await run('B-900-T01').then(tree), /B-900-T02/);
    assert.doesNotMatch(await run().then(tree), /T02/);
  });

  it('a follow-up run on the same job adds no second step for the same document', async () => {
    const { store, sortie, run, tree } = setup([
      writes({ 'docs/design/d.md': '# d\n' }),
      writes({ 'docs/design/d.md': '# d changed\n' }),
    ]);
    const jobId = await run('B-900-T01');
    const follow = store.codingJobs!.followUp({ jobId, prompt: 'more' }, sortie);
    await store.codingJobs!.settled(follow.runId);
    assert.deepEqual(tree(jobId).trim().split('\n').sort(), [
      'docs/work/tasks/B-900-T01.json',
      'docs/work/tasks/B-900-T02.json',
    ]);
  });
});
