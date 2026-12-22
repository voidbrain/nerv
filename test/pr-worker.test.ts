// B-436-T03: an approved push and its PR run beside the nervous process's event loop: while a slow git push or gh runs,
// every other call is answered. Before it, each push held approvals.pending, Telegram delivery and the pages' reads,
// and the waiting calls filled the queue. Invented data only; git and gh are fakes in front of PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { openPr } from '../src/pr-worker.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { removeDir, scope } from './fixtures/teardown.ts';

for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
const skip = process.platform === 'win32' ? 'the fake git and gh are shell scripts' : false;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A finished job in a repository with a bare remote, its Open PR card on a real Runtime, and the fakes in PATH. */
async function setup(fakes: { push: string; gh: string }) {
  const own = scope('pr-worker');
  const root = own.add(mkdtempSync(join(tmpdir(), 'nerv-b436t03-')), removeDir);
  const repo = join(root, 'sample');
  const remote = join(root, 'remote.git');
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '--bare', '-b', 'main', remote);
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'config', 'user.email', 'test@example.invalid');
  git('-C', repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'index.ts'), 'export const value = 1;\n');
  git('-C', repo, 'add', '.');
  git('-C', repo, 'commit', '-qm', 'init');
  git('-C', repo, 'remote', 'add', 'origin', remote);
  git('-C', repo, 'push', '-q', 'origin', 'main');
  const job = await runCodingJobInWorktree(
    { repoId: 'sample', jobId: 'slow', prompt: 'Bump the value' },
    [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    async (worktree) => {
      writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
      git('-C', worktree, 'commit', '-qam', 'bump');
      return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
    },
  );
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fake = (name: string, script: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake('git', `if [ "$1" = push ]; then ${fakes.push}; fi\nexec '${real}' "$@"`);
  fake('gh', fakes.gh);
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timeZone: 'UTC' }));
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  let runtime: Runtime;
  try {
    runtime = own.add(new Runtime(join(home, 'nerv.sqlite'), undefined, home), (r) => r.close());
    await runtime.ready();
  } finally {
    process.env.PATH = path;
  }
  const head = git('-C', job.worktreePath, 'rev-parse', 'HEAD');
  const sortieId = await runtime.nervous.call('sorties.open', { title: 'Open the PR' });
  const card = (await runtime.nervous.call('actions.act', {
    sortieId,
    tool: 'coding.push_pr',
    stage: 'production',
    args: {
      worktreePath: job.worktreePath,
      branch: job.branch,
      baseBranch: 'main',
      title: 'Bump the value',
      diffSummary: job.diffSummary,
      head,
    },
  })) as { approvalId?: string };
  assert.ok(card.approvalId, 'the push waits on a card');
  return {
    runtime,
    approvalId: card.approvalId,
    head,
    pushed: () => git('ls-remote', '--heads', remote, job.branch).split('\t')[0],
    close: () => own.close(),
  };
}

test(
  'B-436-T03: while an approved push and its PR take seconds, the nervous process answers every other call',
  {
    skip,
  },
  async () => {
    const url = 'https://example.invalid/org/sample/pull/9';
    const t = await setup({ push: 'sleep 2', gh: `sleep 1\necho ${url}` });
    try {
      let done = false;
      const decided = t.runtime.decide(t.approvalId, 'approve', 'cli').finally(() => (done = true));
      await wait(300);
      let slowest = 0;
      let asked = 0;
      while (!done) {
        const start = Date.now();
        await t.runtime.nervous.call('reminders.pending');
        await t.runtime.nervous.call('approvals.pending', { limit: 20 });
        slowest = Math.max(slowest, Date.now() - start);
        asked++;
        await wait(50);
      }
      const { result, error } = await decided;
      assert.equal(error, undefined);
      assert.equal((result as { prUrl?: string }).prUrl, url);
      assert.equal(t.pushed(), t.head, 'the approved commit is on the remote');
      assert.ok(slowest < 1000, `the slowest answer took ${slowest} ms`);
      assert.ok(asked > 5, `asked ${asked} times during the push`);
    } finally {
      await t.close();
    }
  },
);

test('B-436-T03: a refused push comes back with the words of git, and nothing is opened', { skip }, async () => {
  const t = await setup({
    push: 'echo "remote: Permission denied to sample" >&2; exit 1',
    gh: 'echo opened >&2; exit 9',
  });
  try {
    const { result, error } = await t.runtime.decide(t.approvalId, 'approve', 'cli');
    assert.equal(result, undefined);
    assert.match(error ?? '', /Permission denied to sample/);
    assert.equal(t.pushed(), '');
  } finally {
    await t.close();
  }
});

test('B-436-T03: the owner who approves a slow push from the dashboard gets its answer, not a closed connection', async () => {
  const store = new Store(':memory:');
  const decide = async () => {
    await wait(700);
    return { decision: 'approve', result: { prUrl: 'https://example.invalid/org/sample/pull/9' } };
  };
  const token = 'f'.repeat(32);
  const server = makeServer(Object.assign(store, { decide }) as never, token);
  server.timeout = 200; // 15 s in the service
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as { port: number };
    const answer = await fetch(`http://127.0.0.1:${port}/api/approvals/0a1b2c3d-0000-4000-8000-000000000000`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: '{"decision":"approve"}',
    });
    assert.equal(answer.status, 200);
    assert.match(await answer.text(), /pull\/9/);
  } finally {
    await new Promise<void>((done) => (server.close(() => done()), server.closeAllConnections()));
    store.close();
  }
});

test(
  'B-436-T03: an approved PR counts its own time only, and one that waited too long says it never started',
  { skip },
  async () => {
    const own = scope('pr-worker-line');
    const root = own.add(mkdtempSync(join(tmpdir(), 'nerv-b436t03-line-')), removeDir);
    const log = join(root, 'log');
    writeFileSync(
      join(root, 'git'),
      `#!/bin/sh\necho "$*" >> '${log}'\nsleep 1.5\necho 'invented refusal' >&2\nexit 1\n`,
    );
    chmodSync(join(root, 'git'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${root}${delimiter}${path}`;
    const open = (name: string, limits: { waitMs: number; runMs: number }) => {
      mkdirSync(join(root, name, '.git'), { recursive: true });
      const request = {
        worktreePath: join(root, name),
        repoPath: join(root, name),
        branch: `coding/${name}`,
        baseBranch: 'main',
        title: 'Bump the value',
        diffSummary: '1 file changed',
        head: 'a'.repeat(40),
      };
      return Promise.resolve(openPr('coding.push_pr', request, undefined, () => 'opened', limits)).catch(
        (e: unknown) => (e as Error).message,
      );
    };
    const ran = (name: string) => existsSync(log) && readFileSync(log, 'utf8').includes(`/${name}/.git/`);
    try {
      const first = open('first', { waitMs: 60_000, runMs: 300 });
      const second = open('second', { waitMs: 400, runMs: 60_000 });
      const third = open('third', { waitMs: 60_000, runMs: 60_000 });
      assert.match(await first, /outcome unknown.*coding\/first.*open PRs on GitHub.*before you ask again/);
      assert.match(await second, /^Not started: .*Nothing was sent/);
      assert.doesNotMatch(await third, /Not started|unknown/, 'its own time began when the first really ended');
      assert.deepEqual([ran('first'), ran('second'), ran('third')], [true, false, true]);
    } finally {
      process.env.PATH = path;
      await own.close();
    }
  },
);
