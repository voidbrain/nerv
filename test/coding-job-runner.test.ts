import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { databasePath, readConfig } from '../src/config.ts';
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
    // B-436-T02: the job reaches its agent after its git calls, asynchronous child processes.
    for (const end = Date.now() + 10_000; !seen.length && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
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

  it("F-128-T04: admits each job against its route's window; a refused job reaches the inbox with the numbers and no worktree", async () => {
    const { root, repo } = makeRepo();
    // About 50,000 instruction tokens (characters ÷ 4): more than a 40,000-token window holds.
    writeFileSync(join(repo, 'AGENTS.md'), 'x'.repeat(200_000));
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const ran: string[] = [];
    const asked: string[] = [];
    const inbox: string[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: (agent) => async () => {
        ran.push(agent);
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      contextWindow: async (agent, model) => {
        asked.push(`${agent}:${model}`);
        return agent === 'opencode' ? 40_000 : agent === 'codex' ? undefined : 200_000;
      },
      notify: (message) => inbox.push(message),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const refused = jobs.start(
      { repoId: 'sample', agent: 'opencode', model: 'small:7b', prompt: 'Bump a.txt' },
      sortie,
    );
    assert.equal(await jobs.settled(refused.jobId), undefined);
    assert.deepEqual(ran, [], 'the agent never ran');
    assert.equal(existsSync(join(root, 'sample.worktrees', `job-${refused.jobId}`)), false, 'no worktree');
    assert.equal(inbox.length, 1);
    assert.match(
      inbox[0]!,
      /could not run: Coding route refused: 50,000 instruction tokens \+ 3 task tokens \+ 16,384 headroom need 66,387, but the route's context window holds 40,000/,
    );

    const unknown = jobs.start({ repoId: 'sample', agent: 'codex', prompt: 'Bump a.txt' }, sortie);
    await jobs.settled(unknown.jobId);
    assert.match(inbox[1]!, /could not run: .*context window of codex is not known.*codingContextWindows/);

    const admitted = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Bump a.txt' }, sortie);
    assert.equal((await jobs.settled(admitted.jobId))?.status, 'completed');
    assert.deepEqual(ran, ['claude']);
    assert.deepEqual(asked, ['opencode:small:7b', 'codex:undefined', 'claude:undefined']);
  });

  it('F-128-T04: stopping a job while its window is looked up cancels the lookup and runs nothing', async () => {
    const { root, repo } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const ran: string[] = [];
    const inbox: string[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: (agent) => async () => {
        ran.push(agent);
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      contextWindow: (_agent, _model, signal) =>
        new Promise((done) => signal.addEventListener('abort', () => done(200_000))),
      notify: (message) => inbox.push(message),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const job = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Bump a.txt' }, sortie);
    jobs.stop(job.jobId);
    assert.equal(await jobs.settled(job.jobId), undefined);
    assert.deepEqual(ran, []);
    assert.match(inbox[0]!, /could not run: Cancelled before the agent started/);
  });

  it(
    'F-128-T04: the service reads config.json codingContextWindows for its coding jobs',
    { skip: process.platform === 'win32' ? 'codingRepos takes POSIX paths only' : false },
    async () => {
      const { root, repo } = makeRepo();
      const home = join(root, 'home');
      mkdirSync(home);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'Europe/Rome',
          models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
          base: { id: 'NERV-01', name: 'NERV-01' },
          codingRepos: [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
          codingContextWindows: { claude: { default: 40_000 } },
        }),
      );
      const store = new Store(databasePath(home), undefined, { home });
      stores.push(store);
      const ran: string[] = [];
      store.codingAgentRunner = (agent) => async () => {
        ran.push(agent);
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      };
      writeFileSync(join(repo, 'AGENTS.md'), 'x'.repeat(200_000));
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const job = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'Bump a.txt' }, sortie);
      assert.equal(await store.codingJobs!.settled(job.jobId), undefined);
      assert.deepEqual(ran, []);
      const inbox = store.db.prepare("SELECT message FROM deliveries WHERE kind='coding_job'").all() as {
        message: string;
      }[];
      assert.match(inbox[0]!.message, /Coding route refused: .* context window holds 40,000/);
    },
  );

  it('B-410-T02: a package restart whose launch throws ends its EVA row failed with the reason and reports the first end', async () => {
    const { root, repo } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const inbox: string[] = [];
    const ends: string[] = [];
    let bound = 0;
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      // The restart's launch asks for its runner after jobs.begin: that is where it throws.
      runnerFor: () => {
        if (++bound > 1) throw new Error('runner binding failed');
        return async () => ({
          testPassed: false,
          testSummary: 'I need a package.\nNERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.2.3","why":"dates"}',
          tokens: 1,
          costUsd: 0,
        });
      },
      packageAllowlist: () => ['tiny-date@1.2.3'],
      installPackage: async () => ({ ok: true, commit: 'a'.repeat(40) }),
      notify: (message) => inbox.push(message),
      onEnded: (e) => ends.push(e.runId),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Add dates' }, sortie);
    await jobs.settled(jobId);
    assert.match(inbox.join('\n'), /could not restart: runner binding failed/);
    assert.deepEqual(ends, [jobId], 'the first job end is reported once');
    const rows = store.db.prepare("SELECT state, detail FROM eva_jobs WHERE id LIKE 'coding-%-p%'").all() as {
      state: string;
      detail: string;
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.state, 'failed');
    assert.match(rows[0]!.detail, /runner binding failed/);
  });

  // B-410-T01: a lane job (claude-sdk or opencode, a step, a start commit) whose success handler throws still
  // reports its end to the lane, once, as a failure with the reason; without that the lane waits for an end forever.
  const laneStart = (repo: string) => ({
    repoId: 'sample',
    agent: 'opencode' as const,
    model: 'local-small',
    prompt: 'p',
    stepId: 'F-001-T01',
    laneId: 'lane-1',
    startRef: execFileSync('git', ['-C', repo, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(),
  });

  it('B-410-T01: a throw in the success handler still reports the lane end once, as a failure with the reason', async () => {
    const { root, repo } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const ends: { laneId?: string; error?: string; result?: unknown }[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () => ({ testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 }),
      notify: () => {
        throw new Error('notify broke');
      },
      onEnded: (e) => ends.push(e),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const job = jobs.start(laneStart(repo), sortie);
    await jobs.settled(job.jobId)?.catch(() => undefined);
    assert.equal(ends.length, 1, 'the lane hears the job end once');
    assert.equal(ends[0]!.laneId, 'lane-1');
    assert.match(ends[0]!.error ?? '', /notify broke/);
    assert.equal(ends[0]!.result, undefined);
  });

  it('B-410-T01: a throw in the restart notice after a package restart leaves the lane end to the restarted job', async () => {
    const { root, repo } = makeRepo();
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const ends: { runId: string; laneId?: string; error?: string }[] = [];
    let runs = 0;
    const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () =>
        ++runs === 1
          ? {
              testPassed: false,
              testSummary:
                'I need a package.\nNERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.2.3","why":"dates"}',
              tokens: 1,
              costUsd: 0,
            }
          : { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 },
      packageAllowlist: () => ['tiny-date@1.2.3'],
      installPackage: async () => ({ ok: true, commit }),
      notify: (_message, _actor, notice) => {
        if (notice?.outcome === 'started') throw new Error('notify broke');
      },
      onEnded: (e) => ends.push(e),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = jobs.start(laneStart(repo), sortie);
    await jobs.settled(jobId)?.catch(() => undefined);
    const restarted = jobs.list().find((j) => j.jobId !== jobId)!;
    assert.ok(restarted, 'the job restarted');
    await jobs.settled(restarted.jobId);
    assert.deepEqual(
      ends.map((e) => [e.runId, e.laneId, e.error]),
      [[restarted.jobId, 'lane-1', undefined]],
      'only the restarted job reports the lane end',
    );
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
    // An Ollama `-cloud` tag runs remotely: the rule of a lane (src/lanes.ts) holds for one job too.
    for (const model of ['qwen3-coder:480b-cloud', 'not a model'])
      assert.throws(
        () => jobs.start({ repoId: 'nope', agent: 'opencode', model, prompt: 'p' }, sortie),
        /needs a local model name/,
        model,
      );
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
