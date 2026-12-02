import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { readConfig } from '../src/config.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  // Windows keeps an open SQLite file locked: close the stores before removing their folders.
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const makeRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-start-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.email=t@example.invalid',
    '-c',
    'user.name=t',
    'commit',
    '-qam',
    'init',
    '--allow-empty',
  ]);
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  return { root, repo };
};

describe('F-090-T07 coding job from NERV', () => {
  it('starts only after the owner card, runs in a worktree, locks the repository and reports to the inbox', async () => {
    const { root, repo } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: (agent, model) => async (worktree, prompt) => {
        seen.push(`${agent}:${model}:${prompt}:${worktree.includes('.worktrees')}`);
        await gate;
        return { testPassed: true, testSummary: 'all good', tokens: 12, costUsd: 0 };
      },
      notify: (message) =>
        store.db
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run('n-' + Math.random(), message, new Date().toISOString()),
    });
    const sortie = store.ledger.openSortie('owner', 'Start a coding job', 'trusted');
    const args = {
      repoId: 'sample',
      agent: 'opencode',
      model: 'qwen3-coder:30b',
      prompt: 'Bump a.txt',
      stepId: 'F-090-T07',
    };
    const proposed = store.runAction(sortie, { tool: 'coding.start_job', stage: 'production', args });
    assert.equal(proposed.outcome, 'approval');
    assert.equal(proposed.pattern, 'blue');
    assert.deepEqual(seen, [], 'nothing runs before the owner approves');

    const decided = store.decide(proposed.approvalId!, 'approve', 'owner');
    const job = (await decided.result) as { jobId: string; state: string };
    assert.equal(job.state, 'running');
    assert.deepEqual(seen, ['opencode:qwen3-coder:30b:Bump a.txt:true']);

    // A second job on the same repository waits for the first: the EVA lock refuses it.
    assert.throws(
      () => store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'other' }, sortie),
      /lock|held|running/i,
    );

    release();
    const done = await store.codingJobs!.settled(job.jobId);
    assert.equal(done?.status, 'completed');
    const inbox = store.db.prepare("SELECT message FROM deliveries WHERE kind='coding_job'").all() as {
      message: string;
    }[];
    assert.equal(inbox.length, 1);
    assert.match(
      inbox[0]!.message,
      /sample, opencode qwen3-coder:30b\) completed: agent reports success; branch coding\/f-090-t07-/,
    );
    // The lock is released once the job ended.
    const second = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'other' }, sortie);
    await store.codingJobs!.settled(second.jobId);
  });

  it('refuses a repository outside the allowlist, a bad agent, a bad step id and an empty prompt', () => {
    const { root } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [],
      runnerFor: () => async () => ({ testPassed: true, testSummary: '', tokens: 0, costUsd: 0 }),
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    assert.throws(
      () => jobs.start({ repoId: 'nope', agent: 'claude', prompt: 'p' }, sortie),
      /not in the owner's coding allowlist/,
    );
    assert.throws(() => jobs.start({ repoId: 'nope', agent: 'gpt' as 'claude', prompt: 'p' }, sortie), /agent must be/);
    assert.throws(() => jobs.start({ repoId: 'nope', agent: 'opencode', prompt: 'p' }, sortie), /needs a local model/);
    assert.throws(
      () => jobs.start({ repoId: 'nope', agent: 'claude', prompt: 'p', stepId: 'rm -rf' }, sortie),
      /stepId/,
    );
  });

  it('validates config codingRepos', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-coding-config-'));
    dirs.push(home);
    const base = {
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      models: { local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' } },
      base: { id: 'NERV-01', name: 'NERV-01' },
    };
    const write = (extra: object) => writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, ...extra }));
    write({ codingRepos: [{ id: 'nerv', localPath: '/Users/x/nerv', defaultBranch: 'main' }] });
    assert.deepEqual(readConfig(home).codingRepos, [{ id: 'nerv', localPath: '/Users/x/nerv', defaultBranch: 'main' }]);
    for (const bad of [
      'nope',
      [{ id: 'Bad Id', localPath: '/x', defaultBranch: 'main' }],
      [{ id: 'a', localPath: 'relative', defaultBranch: 'main' }],
      [{ id: 'a', localPath: '/x', defaultBranch: 'main', token: 's' }],
      [
        { id: 'a', localPath: '/x', defaultBranch: 'main' },
        { id: 'a', localPath: '/y', defaultBranch: 'main' },
      ],
    ]) {
      write({ codingRepos: bad });
      assert.throws(() => readConfig(home), /Invalid codingRepos/);
    }
  });
});
