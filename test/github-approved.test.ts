// B-436-T12: an approved action on GitHub runs beside the nervous process's event loop. While its gh calls wait, every
// other call is answered, a second press does nothing, and a stop or a restart neither loses nor repeats it. Invented
// data only; gh is a fake in front of PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import * as executors from '../src/executors.ts';
import { inGithubTurn } from '../src/github-turn.ts';
import { openPr } from '../src/pr-worker.ts';
import { Runtime } from '../src/runtime.ts';
import { OWNER_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { removeDir, scope } from './fixtures/teardown.ts';

for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
const skip = process.platform === 'win32' ? 'the fake gh is a shell script' : false;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const HEAD = 'c'.repeat(40);
const PR = { repo: 'sample', pr: 7, head: HEAD };
const APPROVE = { ...PR, jobId: 'job-1' };
const UPDATE = 'github.update_branch';
const RERUN = 'github.rerun_failed';

/**
 * A home with one repository, a finished job in it, and a fake gh. Each call is logged as `read` or `write` when it
 * begins; with `hold(kind)` it then waits until `go(kind)`.
 */
async function bench(name: string) {
  const own = scope(name);
  const root = own.add(mkdtempSync(join(tmpdir(), 'nerv-b436t12-')), removeDir);
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'config', 'user.email', 'test@example.invalid');
  git('-C', repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'index.ts'), 'export const value = 1;\n');
  git('-C', repo, 'add', '.');
  git('-C', repo, 'commit', '-qm', 'init');
  const allowlist = [{ id: 'sample', localPath: repo, defaultBranch: 'main' }];
  await runCodingJobInWorktree(
    { repoId: 'sample', jobId: 'job-1', prompt: 'Bump the value' },
    allowlist,
    async (worktree) => {
      writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
      git('-C', worktree, 'commit', '-qam', 'bump');
      return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
    },
  );
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timeZone: 'UTC', codingRepos: allowlist }));
  const pr = {
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BEHIND',
    headRefOid: HEAD,
    headRefName: 'coding/job-1',
    baseRefName: 'main',
    headRepositoryOwner: { login: 'voidbrain' },
    statusCheckRollup: [],
  };
  const run = (id: number) => ({
    id,
    head_sha: HEAD,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'coding/job-1',
    head_repository: { full_name: 'voidbrain/sample' },
    pull_requests: [{ number: 7 }],
  });
  writeFileSync(join(root, 'pr.json'), JSON.stringify(pr));
  writeFileSync(join(root, 'runs.json'), JSON.stringify({ workflow_runs: [run(1), run(2)] }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
[ -e '${root}/traps' ] && trap 'exit 0' TERM
kind=read; case "$*" in *"-X "*|*--approve*) kind=write;; esac
echo "$kind $*" >> '${root}/calls'
n=0; while [ -e '${root}/hold-'$kind ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done
case "$*" in *runs/2/*) while [ -e '${root}/hold-second' ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done;; esac
if [ $kind = write ] && [ -e '${root}/says' ]; then cat '${root}/says' >&2; exit 1; fi
echo "end $kind" >> '${root}/calls'
case "$*" in *runs/2/*) if [ -e '${root}/second-fails' ]; then echo 'gh: invented refusal (HTTP 403)' >&2; exit 1; fi;; esac
case "$*" in "pr view"*) cat '${root}/pr.json';; *"actions/runs?"*) cat '${root}/runs.json';; esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  own.add(path, (p) => void (process.env.PATH = p));
  const file = join(home, 'nerv.sqlite');
  const lines = () => (existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').split('\n') : []);
  const until = async (what: () => unknown) => {
    for (let n = 0; n < 200 && !what(); n++) await wait(50);
    assert.ok(what(), 'waited 10 s for it');
  };
  const go = (kind: string) => removeDir(join(root, `hold-${kind}`));
  return {
    own,
    root,
    home,
    file,
    until,
    go,
    hold: (kind: 'read' | 'write' | 'second') => writeFileSync(join(root, `hold-${kind}`), ''),
    calls: (kind: string) => lines().filter((l) => l.startsWith(`${kind} `)),
    lines,
    close: async () => {
      go('read');
      go('write');
      go('second');
      appendFileSync(join(root, 'calls'), '');
      await wait(300);
      await own.close();
    },
  };
}

async function withStore(name: string) {
  const b = await bench(name);
  const open = () =>
    b.own.add(new Store(b.file, undefined, { home: b.home }), (s) => {
      if (s.db.isOpen) s.close();
    });
  const store = open();
  const kinds = (db: Store, sortieId: string) =>
    (
      db.db.prepare('SELECT kind,payload FROM events WHERE sortie_id=? ORDER BY sequence').all(sortieId) as {
        kind: string;
        payload: string;
      }[]
    ).map((e) => ({ kind: e.kind, ...(JSON.parse(e.payload) as { error?: string; result?: unknown }) }));
  return {
    ...b,
    store,
    open,
    events: kinds,
    ended: (db: Store, sortieId: string) => kinds(db, sortieId).filter((e) => /^action\.(done|failed)$/.test(e.kind)),
    used: (approvalId: string) =>
      (
        store.db
          .prepare('SELECT g.used FROM grants g JOIN approvals a ON a.action_id=g.action_id WHERE a.id=?')
          .get(approvalId) as { used: string | null }
      ).used !== null,
    card: (tool: string, args: Record<string, unknown> = PR) => {
      const sortieId = store.ledger.openSortie(OWNER_SOURCE, `An invented ${tool}`, 'trusted');
      const { approvalId } = store.runAction(sortieId, { tool, stage: 'production', args });
      assert.ok(approvalId, `${tool} waits on a card`);
      return { sortieId, approvalId };
    },
    approve: (approvalId: string) => settledOutcome(store.decide(approvalId, 'approve', 'owner')),
  };
}

for (const [tool, args] of [
  [UPDATE, PR],
  [RERUN, PR],
  ['github.land_pr', PR],
  ['coding.approve_pr', APPROVE],
] as const)
  test(`B-436-T12: while gh is slow for ${tool}, the nervous process answers every other call`, { skip }, async () => {
    const b = await bench('github-slow');
    try {
      const runtime = b.own.add(new Runtime(b.file, undefined, b.home), (r) => r.close());
      await runtime.ready();
      const sortieId = await runtime.nervous.call('sorties.open', { title: 'An invented action' });
      const card = (await runtime.nervous.call('actions.act', { sortieId, tool, stage: 'production', args })) as {
        approvalId?: string;
      };
      assert.ok(card.approvalId, 'it waits on a card');
      const kind = 'read';
      b.hold(kind);
      const decided = runtime.decide(card.approvalId, 'approve', 'cli');
      await b.until(() => b.calls(kind).length);
      const start = Date.now();
      setTimeout(() => b.go(kind), 3000);
      await runtime.nervous.call('approvals.pending', { limit: 20 });
      assert.ok(Date.now() - start < 1500, `the answer took ${Date.now() - start} ms`);
      assert.equal((await decided).error, undefined);
    } finally {
      await b.close();
    }
  });

for (const kind of ['read', 'write'] as const)
  test(`B-436-T12: a second press while gh is at its ${kind} does nothing`, { skip }, async () => {
    const b = await withStore('github-press');
    try {
      b.hold(kind);
      const { sortieId, approvalId } = b.card(UPDATE);
      const first = b.approve(approvalId);
      await b.until(() => b.calls(kind).length);
      for (const press of ['approve', 'approve', 'reject'] as const)
        try {
          const again = await settledOutcome(b.store.decide(approvalId, press, 'owner'));
          assert.equal(again.result, undefined);
        } catch (e) {
          assert.ok(e instanceof Error);
        }
      b.go(kind);
      assert.equal((await first).error, undefined, 'a second press does not take it back either');
      assert.deepEqual([b.calls('read').length, b.calls('write').length], [1, 1]);
      assert.deepEqual(
        b.ended(b.store, sortieId).map((e) => e.kind),
        ['action.done'],
      );
    } finally {
      await b.close();
    }
  });

test('B-436-T12: a second press in another process of NERV during the check sends it once', { skip }, async () => {
  const b = await withStore('github-two');
  try {
    b.hold('read');
    const { sortieId, approvalId } = b.card(UPDATE);
    const one = b.approve(approvalId);
    await b.until(() => b.calls('read').length);
    const other = b.open();
    const two = Promise.resolve()
      .then(() => settledOutcome(other.decide(approvalId, 'approve', 'owner')))
      .catch((e: unknown) => ({ error: String(e), result: undefined }));
    await wait(300);
    b.go('read');
    const answers = [await one, await two];
    assert.equal(answers.filter((a) => a.result !== undefined).length, 1, JSON.stringify(answers));
    assert.match(String(answers.find((a) => a.result === undefined)?.error), /[Aa]nother process of NERV started it/);
    assert.equal(b.calls('write').length, 1);
    assert.deepEqual(
      b.ended(b.store, sortieId).map((e) => e.kind),
      ['action.done'],
      'the other one records no failure',
    );
    assert.equal(b.store.ledger.sortie(sortieId)?.status, 'done');
  } finally {
    await b.close();
  }
});

test(
  'B-436-T12: the approval is recorded before gh is called, and used before anything is sent',
  { skip },
  async () => {
    const b = await withStore('github-order');
    try {
      b.hold('read');
      b.hold('write');
      const { sortieId, approvalId } = b.card(UPDATE);
      const answer = b.approve(approvalId);
      await b.until(() => b.calls('read').length);
      assert.ok(b.events(b.store, sortieId).some((e) => e.kind === 'grant.used'));
      assert.equal(b.used(approvalId), false, 'nothing was sent yet: a stop now means that it never happened');
      b.go('read');
      await b.until(() => b.calls('write').length);
      assert.equal(b.used(approvalId), true);
      b.go('write');
      await answer;
    } finally {
      await b.close();
    }
  },
);

test(
  'B-436-T12: stopped during the check of the PR, it is never sent, and is not listed as done',
  { skip },
  async () => {
    const b = await withStore('github-stop');
    try {
      for (const tool of [UPDATE, RERUN]) {
        b.hold('read');
        const seen = b.calls('read').length;
        const { sortieId, approvalId } = b.card(tool);
        const answer = b.approve(approvalId);
        await b.until(() => b.calls('read').length > seen);
        const stop = b.store.spear(sortieId, 'not this one');
        assert.deepEqual([stop.revoked, stop.happened], [1, []]);
        b.go('read');
        assert.match(String((await answer).error), /^Not started: .*Nothing was sent/);
      }
      assert.deepEqual(b.calls('write'), []);
    } finally {
      await b.close();
    }
  },
);

test('B-436-T12: NERV restarts during the check: nothing is sent, and the owner is told once', { skip }, async () => {
  const b = await withStore('github-restart-read');
  try {
    b.hold('read');
    const { sortieId, approvalId } = b.card(UPDATE);
    void b.approve(approvalId).catch(() => {});
    await b.until(() => b.calls('read').length);
    b.store.close();
    b.go('read');
    await b.until(() => b.calls('end').length);
    const next = b.open();
    for (let n = 0; n < 2; n++) {
      next.expire();
      next.closeUnrunApprovals();
    }
    await wait(300);
    const ended = b.ended(next, sortieId);
    assert.deepEqual(
      ended.map((e) => e.kind),
      ['action.failed'],
    );
    assert.match(ended[0]?.error ?? '', /no record that it ran|non gli risulta/);
    assert.ok(next.decide(approvalId, 'approve', 'owner').error, 'a late press runs nothing');
    assert.deepEqual([b.calls('read').length, b.calls('write').length], [1, 0]);
  } finally {
    await b.close();
  }
});

test(
  'B-436-T12: NERV restarts while it is sent: its outcome is unknown, and nothing is sent again',
  { skip },
  async () => {
    const b = await withStore('github-restart-write');
    try {
      b.hold('write');
      const { sortieId, approvalId } = b.card(UPDATE);
      void b.approve(approvalId).catch(() => {});
      await b.until(() => b.calls('write').length);
      b.store.close();
      b.go('write');
      const next = b.open();
      for (let n = 0; n < 2; n++) {
        next.expire();
        next.closeUnrunApprovals();
      }
      await settledOutcome(next.decide(approvalId, 'approve', 'owner'));
      await wait(300);
      const ended = b.ended(next, sortieId) as { kind: string; unknown?: boolean }[];
      assert.deepEqual(
        ended.map((e) => [e.kind, e.unknown]),
        [['action.failed', true]],
      );
      assert.equal(b.calls('write').length, 1);
    } finally {
      await b.close();
    }
  },
);

test('B-436-T12: two approved actions on one PR go one after the other', { skip }, async () => {
  const b = await withStore('github-turns');
  try {
    b.hold('write');
    const one = b.approve(b.card(UPDATE).approvalId);
    await b.until(() => b.calls('write').length);
    const two = b.approve(b.card(RERUN).approvalId);
    await wait(500);
    assert.equal(b.lines().filter(Boolean).length, 3, 'the second has asked nothing yet');
    b.go('write');
    assert.deepEqual([(await one).error, (await two).error], [undefined, undefined]);
    assert.equal(b.calls('write').length, 3);
  } finally {
    await b.close();
  }
});

test('B-436-T12: a gh that never answers: not started before it is sent, unknown after', { skip }, async () => {
  const b = await withStore('github-limits');
  const limits = (executors as { GITHUB_LIMITS?: { runMs: number } }).GITHUB_LIMITS;
  assert.ok(limits);
  const { runMs } = limits;
  try {
    limits.runMs = 1500;
    b.hold('read');
    assert.match(String((await b.approve(b.card(UPDATE).approvalId)).error), /^Not started: .*Nothing was sent/);
    assert.deepEqual(b.calls('write'), []);
    b.go('read');
    b.hold('write');
    const sent = await b.approve(b.card(RERUN).approvalId);
    assert.match(String(sent.error), /outcome unknown/);
    assert.equal((sent as { unknown?: boolean }).unknown, true);
    assert.equal(b.calls('write').length, 1, 'the second run is not sent after the time is over');
  } finally {
    limits.runMs = runMs;
    await b.close();
  }
});

test('B-436-T12: when one of two runs is refused, the answer says that the other was started', { skip }, async () => {
  const b = await withStore('github-part');
  try {
    writeFileSync(join(b.root, 'second-fails'), '');
    assert.match(String((await b.approve(b.card(RERUN).approvalId)).error), /1 of 2 .*invented refusal/);
  } finally {
    await b.close();
  }
});

test('B-436-T12: a stop while the first of two runs is started again stops the second', { skip }, async () => {
  const b = await withStore('github-stop-between');
  try {
    b.hold('write');
    const { sortieId, approvalId } = b.card(RERUN);
    const answer = b.approve(approvalId);
    await b.until(() => b.calls('write').length);
    b.store.spear(sortieId, 'no more');
    b.go('write');
    assert.match(String((await answer).error), /1 of 2 .*stopped/);
    assert.equal(b.calls('write').length, 1);
  } finally {
    await b.close();
  }
});

test('B-436-T12: a gh that ends well after its limit was cut off all the same', { skip }, async () => {
  const b = await withStore('github-traps');
  const { runMs } = executors.GITHUB_LIMITS;
  try {
    executors.GITHUB_LIMITS.runMs = 1500;
    writeFileSync(join(b.root, 'traps'), '');
    for (const [tool, args] of [
      [UPDATE, PR],
      ['coding.approve_pr', APPROVE],
    ] as const) {
      b.hold('write');
      const out = await b.approve(b.card(tool, args).approvalId);
      assert.match(String(out.error), /outcome unknown/, tool);
      b.go('write');
    }
  } finally {
    executors.GITHUB_LIMITS.runMs = runMs;
    await b.close();
  }
});

test('B-436-T12: a refusal of GitHub is known; a lost connection while it is sent is not', { skip }, async () => {
  const b = await withStore('github-lost');
  try {
    for (const [says, unknown] of [
      ['gh: Forbidden (HTTP 403)', undefined],
      ['GraphQL: Can not approve your own pull request (addPullRequestReview)', undefined],
      ['gh: Request Timeout (HTTP 408)', true],
      ['gh: Bad Gateway (HTTP 502)', true],
      ['non-200 OK status code: 502 Bad Gateway', true],
      ['Put "https://api.example.invalid/x": read tcp: connection reset by peer', true],
      ['unexpected EOF', true],
    ] as const) {
      writeFileSync(join(b.root, 'says'), says);
      const out = (await b.approve(b.card(UPDATE).approvalId)) as { error?: string; unknown?: boolean };
      assert.equal(out.unknown, unknown, says);
      assert.ok(out.error);
    }
  } finally {
    await b.close();
  }
});

test('B-436-T12: a second run cut off says that the first was started', { skip }, async () => {
  const b = await withStore('github-part-cut');
  const { runMs } = executors.GITHUB_LIMITS;
  try {
    executors.GITHUB_LIMITS.runMs = 2500;
    b.hold('second');
    const out = (await b.approve(b.card(RERUN).approvalId)) as { error?: string; unknown?: boolean };
    assert.match(String(out.error), /1 of 2 .*outcome unknown/);
    assert.equal(out.unknown, true);
  } finally {
    executors.GITHUB_LIMITS.runMs = runMs;
    await b.close();
  }
});

test('B-436-T12: nothing starts when its time is already over', async () => {
  const asked: string[] = [];
  const line = {
    wait: () => {},
    leave: () => (asked.push('leave'), true),
    holds: () => true,
    late: () => {},
  };
  const over = inGithubTurn(
    'sample#7',
    line,
    async (turn) => {
      await wait(80);
      turn.start();
    },
    { waitMs: 1000, runMs: 30 },
  );
  await assert.rejects(over, /^Error: Not started/);
  assert.deepEqual(asked, [], 'its approval is not used');
});

test('B-436-T12: a push that another process started is not told as one that was stopped', async () => {
  const { StartedElsewhere } = (await import('../src/action-line.ts')) as typeof import('../src/action-line.ts');
  const line = {
    wait: () => {},
    leave: () => {
      throw new StartedElsewhere('coding.push_pr');
    },
    holds: () => true,
    late: () => {},
  };
  const request = { worktreePath: '/invented' } as unknown as Parameters<typeof openPr<'coding.push_pr', unknown>>[1];
  await assert.rejects(
    Promise.resolve(openPr('coding.push_pr', request, undefined, line, () => 'opened')),
    StartedElsewhere,
  );
});

test('B-632: the approval of a PR names the commit on the card, and only that one', { skip }, async () => {
  const b = await withStore('approve-head');
  const pr = (over: Record<string, unknown>) => {
    const file = join(b.root, 'pr.json');
    const now = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...now, ...over }));
  };
  const approve = async (args: Record<string, unknown>) =>
    String((await b.approve(b.card('coding.approve_pr', args).approvalId)).error);
  try {
    assert.equal(await approve(APPROVE), 'undefined');
    assert.deepEqual(b.calls('write'), [
      `write api -X POST repos/voidbrain/sample/pulls/7/reviews -f commit_id=${HEAD} -f event=APPROVE`,
    ]);
    pr({ headRefOid: 'd'.repeat(40) });
    assert.match(await approve(APPROVE), /new head \(dddddddd\) since the card/);
    pr({ headRefOid: HEAD, headRefName: 'coding/job-2' });
    assert.match(await approve(APPROVE), /not the PR of job job-1/);
    pr({ headRefName: 'coding/job-1', state: 'MERGED' });
    assert.match(await approve(APPROVE), /is merged/);
    pr({ state: 'OPEN' });
    assert.match(await approve({ jobId: 'job-1' }), /names no commit/, 'a card made before');
    assert.match(await approve({ ...APPROVE, repo: 'other' }), /not in the owner's coding allowlist/);
    assert.equal(b.calls('write').length, 1, 'nothing else was sent');
  } finally {
    await b.close();
  }
});

test('B-632: a commit pushed while NERV reads the PR is not approved', { skip }, async () => {
  const b = await withStore('approve-moved');
  try {
    b.hold('read');
    const answer = b.approve(b.card('coding.approve_pr', APPROVE).approvalId);
    await b.until(() => b.calls('read').length);
    const file = join(b.root, 'pr.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(HEAD, 'd'.repeat(40)));
    b.go('read');
    assert.match(String((await answer).error), /new head/);
    assert.deepEqual(b.calls('write'), []);
  } finally {
    await b.close();
  }
});
