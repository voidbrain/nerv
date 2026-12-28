// B-436-T03: an approved push and its PR run beside the nervous process's event loop: while a slow git push or gh runs,
// every other call is answered. Before it, each push held approvals.pending, Telegram delivery and the pages' reads,
// and the waiting calls filled the queue. Invented data only; git and gh are fakes in front of PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import type { CodingPrProposal } from '../src/coding-job-runner.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { OutcomeUnknown, PR_LIMITS } from '../src/executors.ts';
import { openPr, workerAnswer } from '../src/pr-worker.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { waitingJobCards } from '../src/step-taken.ts';
import { SWEEP_SOURCE } from '../src/sweep-pr.ts';
import { OWNER_SOURCE, settledOutcome, Store } from '../src/store.ts';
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
      return Promise.resolve(openPr('coding.push_pr', request, undefined, undefined, () => 'opened', limits)).catch(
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

/**
 * A real Store with a repository and a bare remote; each `card` is a finished job's push the owner can approve. A push
 * waits until its file `go-<job>` exists, so a test says when it ends.
 */
async function bench() {
  const own = scope('pr-worker-bench');
  const root = own.add(mkdtempSync(join(tmpdir(), 'nerv-b436t03-bench-')), removeDir);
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
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fake = (name: string, script: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake(
    'git',
    `if [ "$1" = push ] && [ "$3" != --delete ]; then job=\${3##*/}; : > '${root}/began-'$job; n=0; while [ ! -e '${root}/go-'$job ] && [ ! -e '${root}/go-all' ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done; fi\nexec '${real}' "$@"`,
  );
  // As the real gh: a branch that has a PR gets no second one, and the error names the first. Its search for the step's
  // other PRs (B-516-T02) finds none, or waits until the test answers with them (`others`, once `searched` is there).
  fake(
    'gh',
    `if [ "$2" = list ]; then if [ ! -e '${root}/ask' ]; then echo '[]'; exit 0; fi; : > '${root}/searched'; while [ ! -e '${root}/others' ]; do sleep 0.1; done; cat '${root}/others'; exit 0; fi\npr='${root}/pr-'\${4##*/}; url=https://example.invalid/org/sample/pull/9\nif [ -e "$pr" ]; then printf 'a pull request for branch "%s" into branch "main" already exists:\\n%s\\n' "$4" "$url" >&2; exit 1; fi\n: > "$pr"; echo "$4" >> '${root}/opened'; echo "$url"`,
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  own.add(path, (p) => void (process.env.PATH = p));
  const file = join(root, 'nerv.sqlite');
  const store = new Store(file);
  own.add(store, (s) => {
    if (s.db.isOpen) s.close();
  });
  const until = async (what: () => unknown) => {
    for (let n = 0; n < 200 && !what(); n++) await wait(50);
    assert.ok(what(), 'waited 10 s for it');
  };
  return {
    store,
    root,
    file,
    until,
    go: (job: string) => writeFileSync(join(root, `go-${job}`), ''),
    began: (job: string) => existsSync(join(root, `began-${job}`)),
    pushed: (job: string) => git('ls-remote', '--heads', remote, `coding/${job}`) !== '',
    status: (sortieId: string) =>
      (store.db.prepare('SELECT status FROM sorties WHERE id=?').get(sortieId) as { status: string }).status,
    ended: (sortieId: string) =>
      (
        store.db
          .prepare(
            "SELECT kind,payload FROM events WHERE sortie_id=? AND kind IN ('action.done','action.failed') ORDER BY sequence",
          )
          .all(sortieId) as { kind: string; payload: string }[]
      ).map((e) => ({ kind: e.kind, ...(JSON.parse(e.payload) as { error?: string; result?: { prUrl?: string } }) })),
    /** A push card in a sortie of the owner, or of Misato, which then waits for it. */
    card: async (jobId: string, source: string = OWNER_SOURCE) => {
      const job = await runCodingJobInWorktree(
        { repoId: 'sample', jobId, prompt: 'Bump the value' },
        [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        async (worktree) => {
          writeFileSync(join(worktree, 'index.ts'), `export const value = '${jobId}';\n`);
          git('-C', worktree, 'commit', '-qam', 'bump');
          return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
        },
      );
      const sortieId = store.ledger.openSortie(source, `Open the PR of ${jobId}`, 'trusted');
      const args = {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Bump the value',
        diffSummary: job.diffSummary,
        head: git('-C', job.worktreePath, 'rev-parse', 'HEAD'),
      };
      const { approvalId } = store.runAction(sortieId, { tool: 'coding.push_pr', stage: 'production', args });
      assert.ok(approvalId);
      if (source === 'misato') store.ledger.note(sortieId, 'misato.waiting', { approvalIds: [approvalId] });
      return { sortieId, approvalId, args };
    },
    approve: (approvalId: string) => settledOutcome(store.decide(approvalId, 'approve', 'owner')),
    /** A test that failed half-way leaves no push behind: the next test's would wait for it. */
    close: async () => {
      writeFileSync(join(root, 'go-all'), '');
      await wait(1500);
      await own.close();
    },
  };
}

test(
  'B-436-T03: while a push runs, Misato is not told that it ran, and expiry does not fail its sortie',
  { skip },
  async () => {
    const b = await bench();
    try {
      const asked = await b.card('asked', 'misato');
      const answer = b.approve(asked.approvalId);
      await b.until(() => b.began('asked'));
      assert.deepEqual(b.store.ledger.resumable(), [], 'its push still runs');
      b.go('asked');
      await answer;
      assert.deepEqual(b.store.ledger.resumable(), [asked.sortieId], 'it goes on with the result');

      const own = await b.card('own');
      const opened = b.approve(own.approvalId);
      await b.until(() => b.began('own'));
      b.store.expire();
      assert.equal(b.status(own.sortieId), 'open');
      b.go('own');
      assert.equal((await opened).error, undefined);
      assert.equal(b.status(own.sortieId), 'done');
    } finally {
      await b.close();
    }
  },
);

test(
  'B-436-T03: a push cut off by a stop is settled as unknown at the next start, so nothing waits for it forever',
  { skip },
  async () => {
    const b = await bench();
    try {
      const asked = await b.card('asked', 'misato');
      void b.approve(asked.approvalId);
      await b.until(() => b.began('asked'));
      const next = new Store(b.file); // what the next start reads
      try {
        next.expire();
        assert.deepEqual(next.ledger.resumable(), [asked.sortieId]);
        assert.deepEqual(
          b
            .ended(asked.sortieId)
            .map((e) => [e.kind, /does not know whether coding\.push_pr took effect/.test(e.error ?? '')]),
          [['action.failed', true]],
        );
      } finally {
        next.close();
      }
      b.go('asked');
    } finally {
      await b.close();
    }
  },
);

test('B-436-T03: a PR stopped while it waits in line never starts, and is not listed as done', { skip }, async () => {
  const b = await bench();
  try {
    const first = await b.card('first');
    const second = await b.card('second');
    const one = b.approve(first.approvalId);
    const two = b.approve(second.approvalId);
    // A push a queue's grant approved, and the queue was paused or stopped meanwhile.
    const queued = await b.card('queued');
    const three = b.approve(queued.approvalId);
    b.store.db.prepare("UPDATE approvals SET source='grant:ended' WHERE id=?").run(queued.approvalId);
    await b.until(() => b.began('first'));
    const stop = b.store.spear(second.sortieId, 'the owner stopped it');
    assert.deepEqual([stop.revoked, stop.happened], [1, []]);
    assert.equal(b.store.spear(first.sortieId, 'too late for this one').happened.length, 1);
    b.go('first');
    b.go('second');
    await one;
    for (const stopped of [two, three]) assert.match(String((await stopped).error), /^Not started: .*Nothing was sent/);
    assert.equal(b.began('queued'), false);
    assert.deepEqual([b.began('second'), b.pushed('first'), b.pushed('second')], [false, true, false]);
  } finally {
    await b.close();
  }
});

test('B-436-T03: once the service stops, no waiting PR starts', { skip }, async () => {
  const b = await bench();
  try {
    const first = await b.card('first');
    const second = await b.card('second');
    void b.approve(first.approvalId);
    const two = b.approve(second.approvalId);
    await b.until(() => b.began('first'));
    b.store.close();
    b.go('first');
    b.go('second');
    await two;
    assert.deepEqual([b.began('second'), b.pushed('second')], [false, false]);
  } finally {
    await b.close();
  }
});

test('B-436-T03: a PR that opens after its time was over is still recorded and followed, once', { skip }, async () => {
  const b = await bench();
  const limits = PR_LIMITS.runMs;
  const followed: string[] = [];
  Object.assign(b.store, { watchPr: (url: string) => void followed.push(url) });
  try {
    PR_LIMITS.runMs = 1000;
    const { sortieId, approvalId } = await b.card('late');
    assert.match(String((await b.approve(approvalId)).error), /outcome unknown/);
    b.go('late');
    await b.until(() => b.ended(sortieId).length === 2);
    const [unknown, done] = b.ended(sortieId);
    assert.deepEqual(
      [unknown?.kind, done?.kind, done?.result?.prUrl],
      ['action.failed', 'action.done', 'https://example.invalid/org/sample/pull/9'],
    );
    await b.approve(approvalId);
    assert.deepEqual(followed, ['https://example.invalid/org/sample/pull/9']);

    const refused = await b.card('refused');
    const answer = b.approve(refused.approvalId);
    await b.until(() => b.began('refused'));
    rmSync(join(b.root, 'remote.git'), { recursive: true });
    assert.match(String((await answer).error), /outcome unknown/);
    b.go('refused');
    await b.until(() => b.ended(refused.sortieId).length === 2);
    assert.match(b.ended(refused.sortieId)[1]?.error ?? '', /git push/, 'the owner can read why it failed');
  } finally {
    PR_LIMITS.runMs = limits;
    await b.close();
  }
});

test('B-436-T03: the check for a running action finds its result by an index, however long the history is', () => {
  const store = new Store(':memory:');
  try {
    const asked: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = (sql) => (asked.push(sql), prepare(sql));
    store.ledger.running();
    store.ledger.resumable();
    store.db.prepare = prepare;
    const plans = asked
      .filter((sql) => sql.includes('g.used IS NOT NULL'))
      .map((sql) => (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((p) => p.detail));
    assert.ok(plans.length);
    for (const plan of plans)
      assert.ok(
        plan.some((d) => /^SEARCH e USING .*INDEX events_sortie/.test(d)),
        plan.join('; '),
      );
  } finally {
    store.close();
  }
});

test('B-436-T03: an error in the last check before a PR starts stops that PR only', { skip }, async () => {
  const b = await bench();
  try {
    const [one, two, three] = [await b.card('one'), await b.card('two'), await b.card('three')];
    b.go('one');
    b.go('two');
    const { ledger } = b.store;
    const leave = ledger.leaveLine.bind(ledger);
    ledger.leaveLine = () => {
      ledger.leaveLine = leave;
      throw new Error('disk I/O error');
    };
    assert.match(String((await b.approve(one.approvalId)).error), /^Not started: .*Nothing was sent/);
    const running = b.approve(two.approvalId);
    assert.equal((await running).error, undefined, 'the next one opens');
    assert.deepEqual([b.began('one'), b.pushed('two')], [false, true]);

    // The same error when it waited too long.
    void b.approve(three.approvalId);
    await b.until(() => b.began('three'));
    const line = {
      wait: () => {},
      leave: () => {
        throw new Error('disk I/O error');
      },
      holds: () => true,
      late: () => {},
    };
    await assert.rejects(
      Promise.resolve(
        openPr('coding.push_pr', one.args, undefined, line, () => 'opened', { waitMs: 50, runMs: 60_000 }),
      ),
      /^Error: Not started: .*Nothing was sent/,
    );
  } finally {
    await b.close();
  }
});

test('B-436-T03: an outside call whose result was never recorded does not hold its request', () => {
  const store = new Store(':memory:');
  try {
    const tool = 'mcp:notes.add';
    store.ledger.setExternal([{ name: tool, effect: 'write-external' }]);
    const sortieId = store.ledger.openSortie('misato', 'Add a neutral note', 'trusted');
    const card = store.ledger.propose(sortieId, { tool, stage: 'production', args: {} });
    assert.ok(card.approvalId);
    store.ledger.note(sortieId, 'misato.waiting', { approvalIds: [card.approvalId] });
    const { grantId } = store.ledger.decide(card.approvalId, 'approve', 'owner');
    store.ledger.authorize(grantId!, tool, {});
    assert.deepEqual(store.ledger.resumable(), [sortieId]);
  } finally {
    store.close();
  }
});

test('B-436-T03: asking again for a PR that opened late finds that PR and leaves its branch', { skip }, async () => {
  const b = await bench();
  const limits = PR_LIMITS.runMs;
  try {
    PR_LIMITS.runMs = 1000;
    const { sortieId, approvalId, args } = await b.card('late');
    assert.match(String((await b.approve(approvalId)).error), /outcome unknown/);
    b.go('late');
    await b.until(() => b.ended(sortieId).length === 2);
    PR_LIMITS.runMs = limits;
    const again = b.store.runAction(b.store.ledger.openSortie(OWNER_SOURCE, 'Open the PR again', 'trusted'), {
      tool: 'coding.push_pr',
      stage: 'production',
      args,
    });
    const { result, error } = await b.approve(again.approvalId!);
    assert.equal(b.pushed('late'), true, 'a PR whose branch is deleted would close');
    assert.deepEqual(
      [error, (result as { prUrl?: string }).prUrl],
      [undefined, 'https://example.invalid/org/sample/pull/9'],
    );
  } finally {
    PR_LIMITS.runMs = limits;
    await b.close();
  }
});

test('B-436-T03: a queue leaves a step alone while the push of its job runs or waits in line', { skip }, async () => {
  const b = await bench();
  try {
    const jobs = ['f-900-t01-0a1b2c3d', 'f-900-t02-0a1b2c3d'] as const;
    const [one, two] = [await b.card(jobs[0]), await b.card(jobs[1])];
    const held = () => [...waitingJobCards(b.store.db, new Date()).keys()].sort();
    const both = ['sample:F-900-T01', 'sample:F-900-T02'];
    assert.deepEqual(held(), both, 'their cards wait for the owner');
    const answers = [b.approve(one.approvalId), b.approve(two.approvalId)];
    await b.until(() => b.began(jobs[0]));
    assert.deepEqual(held(), both, 'approved, and no PR on GitHub yet');
    b.go(jobs[0]);
    await answers[0];
    assert.deepEqual(held(), [both[1]]);
    b.go(jobs[1]);
    await answers[1];
    assert.deepEqual(held(), []);
  } finally {
    await b.close();
  }
});

test(
  'B-436-T03: a step stays held after a restart during its push, until its result or its time is over',
  { skip },
  async () => {
    const b = await bench();
    try {
      const job = 'f-900-t03-0a1b2c3d';
      const { sortieId, approvalId } = await b.card(job);
      const held = (at = Date.now()) => [...waitingJobCards(b.store.db, new Date(at)).keys()];
      const answer = b.approve(approvalId);
      await b.until(() => b.began(job));
      const restarted = new Store(b.file);
      try {
        restarted.expire();
      } finally {
        restarted.close();
      }
      assert.equal(b.ended(sortieId).length, 1, 'the new process says that nobody knows the outcome');
      assert.deepEqual(held(), ['sample:F-900-T03'], 'the push may still go through');
      assert.deepEqual(held(Date.now() + PR_LIMITS.waitMs + PR_LIMITS.runMs + 60_000), [], 'never for good');
      b.go(job);
      await answer;
      assert.deepEqual(held(), [], 'it answered');

      // A queue grant approved this one, and NERV stopped before its push began: it runs after the restart.
      const next = await b.card('f-900-t04-0a1b2c3d');
      b.store.ledger.decide(next.approvalId, 'approve', 'grant:invented');
      assert.deepEqual(held(), ['sample:F-900-T04']);
      b.store.ledger.spear(next.sortieId, 'its queue grant ended');
      assert.deepEqual(held(), []);

      const refused = await b.card('f-900-t05-0a1b2c3d');
      rmSync(join(b.root, 'remote.git'), { recursive: true });
      b.go('f-900-t05-0a1b2c3d');
      assert.match(String((await b.approve(refused.approvalId)).error), /git push/);
      assert.deepEqual(held(), [], 'a push that failed holds nothing');
    } finally {
      await b.close();
    }
  },
);

test(
  "B-436-T03: the search for a step's other PRs runs in the worker, and its words come back unchanged",
  { skip },
  async () => {
    const b = await bench();
    // The fake gh waits for this process: one blocked on that gh could not answer, and the push would go on after 5 s.
    const timer = setInterval(() => {
      if (!existsSync(join(b.root, 'searched'))) return;
      writeFileSync(
        join(b.root, 'others.new'),
        JSON.stringify([
          {
            number: 645,
            url: 'https://github.com/voidbrain/sample/pull/645',
            title: 'F-900-T06: done',
            state: 'OPEN',
            headRefName: 'x',
            files: [],
            mergeCommit: null,
          },
        ]),
      );
      // Whole at once: the fake gh reads the file as soon as it is there, and found it empty once (B-444-T15).
      renameSync(join(b.root, 'others.new'), join(b.root, 'others'));
    }, 20);
    try {
      const job = 'f-900-t06-0a1b2c3d';
      const { approvalId } = await b.card(job);
      writeFileSync(join(b.root, 'ask'), '');
      b.go(job);
      assert.match(String((await b.approve(approvalId)).error), /^PR #645 already has /);
      assert.equal(b.pushed(job), false);
    } finally {
      clearInterval(timer);
      await b.close();
    }
  },
);

/** A finished queue job's push that a live grant of its queue covers, as the runner proposes it, with its inbox line. */
async function covered(b: Awaited<ReturnType<typeof bench>>, jobs: string[]) {
  b.store.forecastSettings().save({ queues: 1 });
  const { grants } = b.store.queues();
  grants.setStanding({ queue: 1, runner: 'claude', model: 'default', base: null }, 'invented-save');
  const grant = grants.standing(1)!;
  const cover = grants.pushCover.bind(grants);
  const pushes: CodingPrProposal['args'][] = [];
  grants.pushCover = () => grants.standingById(grant.id);
  for (const jobId of jobs) {
    const { args, approvalId } = await b.card(jobId);
    b.store.decide(approvalId, 'reject', 'owner');
    pushes.push({ ...args, body: '' });
    await b.store.proposeCodingPr({
      jobId,
      args: pushes.at(-1)!,
      line: { message: `Coding job ${jobId} completed.`, notice: { outcome: 'done', jobId, repoId: 'sample' } },
    });
  }
  grants.pushCover = cover;
  return pushes;
}
const lines = (store: Store) => store.db.prepare('SELECT job_id FROM grant_push_lines').all().length;
const told = (store: Store, jobId: string) =>
  (
    store.db.prepare("SELECT message FROM deliveries WHERE kind='coding_job' ORDER BY rowid").all() as {
      message: string;
    }[]
  )
    .map((d) => d.message)
    .filter((m) => m.includes(jobId));
const used = (store: Store, branch: string) =>
  store.db
    .prepare(
      "SELECT g.used IS NOT NULL AS used FROM grants g JOIN actions x ON x.id=g.action_id WHERE json_extract(x.args,'$.branch')=? ORDER BY g.rowid",
    )
    .all(`coding/${branch}`)
    .map((r) => (r as { used: number }).used);

test(
  'B-436-T03: a stop with one covered push running and one in line loses neither: both PRs open once, both jobs are told',
  { skip },
  async () => {
    const b = await bench();
    const rejected: unknown[] = [];
    const onRejection = (e: unknown) => void rejected.push(e);
    process.on('unhandledRejection', onRejection);
    const logged: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    try {
      const [one, two] = ['f-901-t01-0a1b2c3d', 'f-901-t02-0a1b2c3d'] as const;
      await covered(b, [one, two]);
      await b.until(() => b.began(one));
      assert.deepEqual([used(b.store, one), used(b.store, two)], [[1], [0]], 'only a push that started used its grant');
      b.store.close();
      const next = new Store(b.file);
      try {
        next.resumeGrantPushes();
        next.expire();
        next.closeUnrunApprovals();
        b.go(one);
        b.go(two);
        await b.until(() => b.pushed(one) && b.pushed(two) && lines(next) === 0);
        await wait(300);
        assert.deepEqual(readFileSync(join(b.root, 'opened'), 'utf8').trim().split('\n').sort(), [
          `coding/${one}`,
          `coding/${two}`,
        ]);
        assert.equal(told(next, one).length, 1);
        assert.match(told(next, one)[0]!, /NERV stopped while .*Look at the open PRs on GitHub/);
        assert.deepEqual(told(next, two), [`Coding job ${two} completed.`]);
        next.resumeGrantPushes();
        next.expire();
        assert.deepEqual([told(next, one).length, told(next, two).length], [1, 1]);
      } finally {
        next.close();
      }
      assert.deepEqual(rejected, []);
      assert.deepEqual(
        logged.filter((l) => /database is not open/.test(l)),
        [],
      );
    } finally {
      console.error = error;
      process.off('unhandledRejection', onRejection);
      await b.close();
    }
  },
);

test(
  'B-436-T03: a push the owner approved that was still in line at a stop is told as not run, never as unknown',
  { skip },
  async () => {
    const b = await bench();
    try {
      const [first, second] = [await b.card('first'), await b.card('second')];
      void b.approve(first.approvalId);
      const waiting = b.approve(second.approvalId);
      await b.until(() => b.began('first'));
      // While it waits it counts as approved and busy: no second Approve runs it, nothing takes it back.
      b.store.closeUnrunApprovals();
      assert.equal(b.store.decide(second.approvalId, 'approve', 'owner').pending, undefined);
      assert.ok(b.store.ledger.busySorties().has(second.sortieId));
      b.store.close();
      const next = new Store(b.file);
      try {
        next.resumeGrantPushes();
        next.expire();
        next.closeUnrunApprovals();
        next.expire();
        b.go('first');
        b.go('second');
        await waiting;
        const [end, ...more] = next.ledger
          .events(second.sortieId)
          .filter((e) => e.kind === 'action.failed')
          .map((e) => e.payload as { error: string; unknown?: true });
        assert.deepEqual(more, []);
        assert.match(end!.error, /NERV stopped and has no record that it ran/);
        assert.equal(end!.unknown, undefined);
        assert.equal(b.pushed('second'), false);
        const inbox = next.db.prepare('SELECT message FROM deliveries').all() as { message: string }[];
        assert.equal(inbox.filter((d) => /Open the PR of second/.test(d.message)).length, 1);
      } finally {
        next.close();
      }
    } finally {
      await b.close();
    }
  },
);

test(
  'B-436-T03: a covered push whose queue was stopped while it waited is told once, and its branch can get a card',
  { skip },
  async () => {
    const b = await bench();
    try {
      const [one, two] = ['f-902-t01-0a1b2c3d', 'f-902-t02-0a1b2c3d'] as const;
      const args = await covered(b, [one, two]);
      await b.until(() => b.began(one));
      b.store.queues().setControl(1, 'stopped');
      b.go(one);
      b.go(two);
      await b.until(() => lines(b.store) === 0);
      assert.match(told(b.store, two)[0]!, /Not started/);
      b.store.resumeGrantPushes();
      assert.deepEqual([b.began(two), told(b.store, two).length, used(b.store, two)], [false, 1, [0]]);
      assert.deepEqual([...waitingJobCards(b.store.db, new Date()).keys()], []);
      assert.ok(b.store.proposeCodingPr({ jobId: two, args: args[1]! }), 'a new card waits for the owner');
    } finally {
      await b.close();
    }
  },
);

test(
  'F-268-T04: a covered push that waits in line opens its PR though the owner saved the queue again meanwhile',
  { skip },
  async () => {
    const b = await bench();
    try {
      const [one, two] = ['f-903-t01-0a1b2c3d', 'f-903-t02-0a1b2c3d'] as const;
      await covered(b, [one, two]);
      await b.until(() => b.began(one));
      b.store.queues().grants.endStanding(1, 'the owner saved the queue again');
      b.go(one);
      b.go(two);
      await b.until(() => lines(b.store) === 0);
      assert.deepEqual([b.began(one), b.began(two)], [true, true]);
      assert.deepEqual(used(b.store, two), [1]);
    } finally {
      await b.close();
    }
  },
);

test('B-436-T03: a PR worker that crashes leaves its outcome unknown, not a known failure', async () => {
  const crash = new Worker("throw new Error('out of memory')", { eval: true });
  await assert.rejects(workerAnswer('coding.push_pr', crash), (e: Error) => {
    assert.ok(e instanceof OutcomeUnknown);
    assert.match(e.message, /outcome unknown.*open PRs on GitHub/);
    return true;
  });
});

/** A bench whose gh is at GitHub's request limit until `renew`; `pr create` works after it. */
async function limited() {
  const b = await bench();
  const gh = join(b.root, 'bin', 'gh');
  renameSync(gh, `${gh}-open`);
  const reset = Math.floor(Date.now() / 1000) + 1200;
  writeFileSync(join(b.root, 'limit'), '');
  writeFileSync(
    gh,
    `#!/bin/sh\nif [ "$1 $2" = 'api graphql' ]; then printf 'HTTP/2.0 200 OK\\nX-Ratelimit-Remaining: 0\\nX-Ratelimit-Reset: ${reset}\\n\\n'; exit 0; fi\nif [ "$1" = api ]; then exit 0; fi\nif [ "$2" = create ] && [ -e '${b.root}/limit' ]; then echo 'GraphQL: API rate limit already exceeded for user ID 1.' >&2; exit 1; fi\nexec '${gh}-open' "$@"\n`,
  );
  chmodSync(gh, 0o755);
  const failed = () =>
    b.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='action.failed'").get() as { n: number };
  return {
    ...b,
    failed: () => failed().n,
    renew: () => rmSync(join(b.root, 'limit')),
    before: new Date((reset - 60) * 1000),
    after: new Date((reset + 120) * 1000),
    opened: () => {
      const file = join(b.root, 'opened');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
    },
    waiting: () => b.store.ledger.pendingApprovals(new Date(), 20).filter((a) => a.card.tool === 'coding.push_pr'),
  };
}

test(
  "B-516-T15: a covered push that met GitHub's request limit runs again by itself after it, once, under its queue's grant",
  { skip },
  async () => {
    const b = await limited();
    try {
      const job = 'f-902-t01-0a1b2c3d';
      b.go(job);
      const [args] = await covered(b, [job]);
      await b.until(() => b.failed() === 1);
      await b.until(() => told(b.store, job).length === 1);
      assert.match(told(b.store, job)[0]!, /request limit is used up.*renews at .*NERV tries again by itself/);
      assert.equal(lines(b.store), 1, "the job's own line waits for the PR");
      b.renew();
      b.store.retryLimitedPushes(b.before);
      await wait(300);
      assert.deepEqual(b.opened(), [], 'not before it renews');
      b.store.retryLimitedPushes(b.after);
      b.store.retryLimitedPushes(b.after);
      await b.until(() => lines(b.store) === 0);
      assert.deepEqual(b.opened(), [args!.branch]);
      assert.equal(told(b.store, job).at(-1), `Coding job ${job} completed.`);
      assert.deepEqual(b.waiting(), []);
      b.store.retryLimitedPushes(b.after);
      await wait(300);
      assert.deepEqual(b.opened(), [args!.branch]);
    } finally {
      await b.close();
    }
  },
);

test(
  "B-516-T15: when the queue's grant no longer holds, or the owner approved the card himself, a new card asks after the limit",
  { skip },
  async () => {
    for (const byOwner of [false, true]) {
      const b = await limited();
      try {
        const job = 'f-902-t02-0a1b2c3d';
        b.go(job);
        if (byOwner) {
          const said = await b.approve((await b.card(job)).approvalId);
          assert.match(String(said.error), /request limit is used up/);
        } else {
          await covered(b, [job]);
          await b.until(() => b.failed() === 1);
          b.store.queues().setControl(1, 'stopped');
        }
        const before = told(b.store, job).length;
        b.renew();
        b.store.retryLimitedPushes(b.before);
        assert.equal(b.waiting().length, 0);
        b.store.retryLimitedPushes(b.after);
        b.store.retryLimitedPushes(b.after);
        const asked = b.waiting();
        assert.equal(asked.length, 1, 'one card, and nothing pushed without it');
        assert.equal(asked[0]!.card.args.branch, `coding/${job}`);
        const said = told(b.store, job).slice(before);
        if (byOwner) assert.deepEqual(said, []);
        else assert.match(said.join('\n'), /completed\. .*queue no longer covers it: a new card asks you/);
        assert.equal(lines(b.store), 0);
        await wait(300);
        assert.deepEqual(b.opened(), []);
        assert.equal((await b.approve(asked[0]!.id)).error, undefined);
        assert.deepEqual(b.opened(), [`coding/${job}`]);
      } finally {
        await b.close();
      }
    }
  },
);

test('B-516-T15: a real refusal is told as before and never tried again', { skip }, async () => {
  const b = await limited();
  try {
    b.renew();
    const job = 'f-902-t03-0a1b2c3d';
    writeFileSync(join(b.root, 'bin', 'gh'), "#!/bin/sh\necho 'GraphQL: Something is wrong' >&2\nexit 1\n");
    b.go(job);
    await covered(b, [job]);
    await b.until(() => told(b.store, job).length === 1);
    assert.match(told(b.store, job)[0]!, /did not open: gh pr create failed: GraphQL: Something is wrong Open it from/);
    b.store.retryLimitedPushes(b.after);
    await wait(300);
    assert.equal(b.failed(), 1);
    assert.deepEqual(b.waiting(), []);
  } finally {
    await b.close();
  }
});

test("B-516-T15: the closing sweep's own PR keeps its own next look, and asks on no card", { skip }, async () => {
  const b = await limited();
  try {
    const job = 'f-902-t04-0a1b2c3d';
    b.go(job);
    const { approvalId } = await b.card(job);
    const said = await settledOutcome(b.store.decide(approvalId, 'approve', SWEEP_SOURCE));
    assert.match(String(said.error), /request limit is used up/);
    b.renew();
    b.store.retryLimitedPushes(b.after);
    assert.deepEqual(b.waiting(), []);
    assert.deepEqual(b.opened(), []);
  } finally {
    await b.close();
  }
});
