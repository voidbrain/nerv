// B-441-T12: a queue held by its repository's open-PR limit starts one lander for the green, reviewed, non-draft PRs
// (never a second: the lock is checked) and names the failing ones in one message and one log line. Invented PRs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { landGreenPrs, landGreenText, outsideLander, partitionPrs, type LandGreenResult } from '../src/queue-land.ts';
import { QueueStore } from '../src/queue-store.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps, type StartStepReply } from '../src/queue-supervisor.ts';

/** A process whose command line names merge-when-green, as a lander outside NERV. */
const fakeLander = () =>
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', 'merge-when-green'], { stdio: 'ignore' });

const sha = (n: number) => String(n).padStart(40, '0');
const pr = (
  number: number,
  extra: Record<string, unknown> = {},
  checks: Record<string, unknown>[] = [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
) => ({
  number,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: sha(number),
  baseRefName: 'main',
  headRefName: `branch-${number}`,
  reviewDecision: '',
  statusCheckRollup: checks,
  ...extra,
});

// The owner's review rule is a PR comment (main has no GitHub review rule; reviewDecision is '' everywhere).
const verdict = (v: 'APPROVE' | 'CHANGES', head: string) => ({
  author: { login: 'voidbrain' },
  body: `Review verdict: ${v}\nhead ${head}\nReviewer: design-reviewer (fresh context)\n\nInvented.`,
});
const approved = (n: number) => ({ comments: [verdict('APPROVE', sha(n))] });
const LIST = [
  pr(1, approved(1)),
  pr(2, approved(2)),
  pr(3, { isDraft: true, ...approved(3) }),
  pr(4, approved(4), [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }]),
  pr(5, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', ...approved(5) }),
  pr(6, { comments: [verdict('APPROVE', sha(6)), verdict('CHANGES', sha(6))] }),
  pr(7, approved(7), [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }]),
  // B-441-T12 review: green but never reviewed; and approved on an older head.
  pr(8, { comments: [{ author: { login: 'voidbrain' }, body: 'Looks fine to me.' }] }),
  pr(9, { comments: [verdict('APPROVE', 'a'.repeat(40))] }),
];

describe('B-441-T12 which open PRs a lander takes', () => {
  it('only an APPROVE verdict on the current head counts as reviewed: an unreviewed green PR and a stale-head APPROVE never land', () => {
    const p = partitionPrs('alpha', [pr(8), pr(9, { comments: [verdict('APPROVE', 'a'.repeat(40))] })]);
    assert.deepEqual(p.green, []);
    assert.deepEqual(
      partitionPrs('alpha', [pr(1, { reviewDecision: 'APPROVED' })]).green,
      [],
      'GitHub decision alone is not the rule',
    );
    assert.deepEqual(
      partitionPrs('alpha', [pr(2, { comments: [verdict('CHANGES', sha(2)), verdict('APPROVE', sha(2))] })]).green.map(
        (g) => g.pr,
      ),
      [2],
      'the latest verdict decides',
    );
  });

  it('green, reviewed, non-draft PRs land; failing, conflicting and sent-back ones are named; drafts and pending stay quiet', () => {
    const p = partitionPrs('alpha', LIST);
    assert.deepEqual(
      p.green.map((g) => [g.pr, g.head]),
      [
        [1, sha(1)],
        [2, sha(2)],
      ],
    );
    assert.deepEqual(
      p.failing.map((f) => f.pr),
      [4, 5, 6],
    );
    assert.match(p.failing[0]!.why, /check failed: test/);
    assert.match(p.failing[1]!.why, /conflicts/);
    assert.match(p.failing[2]!.why, /changes requested/);
  });

  it('one line names what started and what fails', () => {
    const r: LandGreenResult = { started: [1, 2], running: false, failing: partitionPrs('alpha', LIST).failing };
    const line = landGreenText(1, 'alpha', 12, 10, r);
    assert.match(line, /\(green, approved on their head\)/);
    assert.ok(!line.includes('\n'));
    assert.match(
      line,
      /^Q-01 waits on alpha's 12 open PRs \(limit 10\): NERV started a lander for #1, #2 \(green, approved on their head\)\./,
    );
    assert.match(
      line,
      /Failing: #4 \(check failed: test\), #5 \(conflicts with its base\), #6 \(changes requested\)\./,
    );
  });
});

describe('B-441-T12 the lander starts once', () => {
  const lander = () => {
    const rows: { repo: string; pr: number; state: string }[] = [];
    const requests: number[] = [];
    return {
      requests,
      rows,
      lander: {
        rows: () => rows,
        request: (t: { repo: string; pr: number; head: string }) => {
          requests.push(t.pr);
          rows.push({ repo: t.repo, pr: t.pr, state: 'waiting' });
          return rows.at(-1)!;
        },
      },
    };
  };

  it('requests the green PRs as one train; a second call while that lander holds the repository starts nothing', async () => {
    const l = lander();
    const first = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(first.started, [1, 2]);
    assert.equal(first.running, false);
    const second = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(second.started, []);
    assert.equal(second.running, true);
    assert.deepEqual(l.requests, [1, 2], 'no second lander, no second request');
  });

  it('a lander outside NERV holding the repository lock is said, and NERV requests nothing', async () => {
    const l = lander();
    const r = await landGreenPrs('alpha', {
      lander: l.lander,
      list: async () => LIST,
      outside: () => ({ pid: 4242, prs: [7, 8] }),
    });
    assert.deepEqual(r.started, []);
    assert.deepEqual(l.requests, []);
    const line = landGreenText(1, 'alpha', 12, 10, r);
    assert.ok(!line.includes('NERV started'));
    assert.match(line, /another lander \(PID 4242, landing #7, #8\) holds alpha's landing lock; NERV starts none\./);
  });

  it("reads merge-when-green's lock as the tool does: a live lander's PID holds it; a dead one, another program or none does not", async () => {
    const cache = mkdtempSync(join(tmpdir(), 'nerv-land-lock-'));
    const child = fakeLander();
    try {
      const dir = join(cache, 'merge-when-green');
      mkdirSync(dir);
      assert.equal(outsideLander('alpha', cache), null);
      writeFileSync(join(dir, 'voidbrain@alpha.lock'), JSON.stringify({ pid: child.pid, prs: [3] }));
      assert.deepEqual(outsideLander('alpha', cache), { pid: child.pid, prs: [3] });
      assert.equal(outsideLander('beta', cache), null);
      writeFileSync(join(dir, 'voidbrain@alpha.lock'), JSON.stringify({ pid: process.pid, prs: [3] }));
      assert.equal(outsideLander('alpha', cache), null, 'a PID that runs no lander is stale, as the tool reads it');
      writeFileSync(join(dir, 'voidbrain-alpha.lock'), JSON.stringify({ pid: child.pid, prs: [] }));
      assert.deepEqual(outsideLander('alpha', cache), { pid: child.pid, prs: [] }, 'the older lock name too');
    } finally {
      child.kill();
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it('another repository is not held by it', async () => {
    const l = lander();
    await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST });
    const other = await landGreenPrs('beta', { lander: l.lander, list: async () => LIST });
    assert.deepEqual(other.started, [1, 2]);
  });
});

const node = (id: string) =>
  ({
    id,
    repo: id.split(':')[0]!,
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;

describe('B-441-T12 the queue supervisor over the open-PR limit', () => {
  it('starts a lander once for its repository, says it in the inbox and the queue log, and names the failing PRs', async () => {
    const A1 = 'alpha:F-001-T01';
    const db = new DatabaseSync(':memory:');
    const queues = new QueueStore(db);
    const notes: string[] = [];
    const logs: string[] = [];
    const asked: string[] = [];
    const cards: { id: string; args: StartBatchCard }[] = [];
    let clock = new Date('2030-01-08T09:00:00.000Z');
    const deps: QueueSupervisorDeps = {
      db,
      settings: () => ({ queues: 1 }),
      nodes: async () => [node(A1)],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => 'gemma4:26b',
      language: () => 'en',
      note: () => undefined,
      approval: () => ({ decision: null, expires: new Date(clock.getTime() + 3_600_000).toISOString() }),
      act: async (action) => {
        cards.push({ id: 'ap-1', args: action.args as unknown as StartBatchCard });
        return { approvalId: 'ap-1', outcome: 'approval', reason: 'Blue.' };
      },
      startStep: async (): Promise<StartStepReply> => assert.fail('over the limit nothing starts'),
      openPrs: () => ({ open: 12 }),
      prLimit: 10,
      notify: (m) => notes.push(m),
      log: (line) => logs.push(line),
      landGreen: async (repo) => {
        asked.push(repo);
        return { started: [1, 2], running: false, failing: partitionPrs('alpha', LIST).failing };
      },
      now: () => clock,
    };
    const supervisor = new QueueSupervisor(deps);
    queues.freeze(1, [A1]);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0]!.args as unknown as Record<string, unknown>,
      'ap-1',
    );
    for (let i = 0; i < 3; i++) {
      await supervisor.tick();
      await new Promise((r) => setImmediate(r));
      clock = new Date(clock.getTime() + 60_000);
    }
    assert.deepEqual(asked, ['alpha'], 'asked once in the spell, not every minute');
    const said = notes.filter((n) => /open PRs/.test(n));
    assert.equal(said.length, 1);
    assert.match(said[0]!, /NERV started a lander for #1, #2/);
    assert.match(said[0]!, /Failing: #4 \(check failed: test\)/);
    assert.deepEqual(logs, said, 'one line in the queue log, the same words');
  });
});

// B-441-T12 review: the join from the Runtime's supervisor dep through the nervous RPC queue.landGreen to the Store's
// lander, with a fake gh on PATH and the lock folder in a temporary cache. Invented PRs only.
describe('B-441-T12 the join: Runtime → queue.landGreen → Store', { skip: process.platform === 'win32' }, () => {
  it(
    'lands only the approved green PR, and says an outside lander instead of starting one',
    { timeout: 60_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { databasePath } = await import('../src/config.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-land-join-'));
      const bin = join(home, 'bin');
      const checkout = join(home, 'alpha');
      mkdirSync(bin);
      mkdirSync(checkout);
      writeFileSync(join(home, 'prs.json'), JSON.stringify([pr(1, approved(1)), pr(8)]));
      writeFileSync(
        join(bin, 'gh'),
        `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'list') process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(home, 'prs.json'))}, 'utf8'));
else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`,
      );
      chmodSync(join(bin, 'gh'), 0o755);
      const saved = { PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
      process.env.PATH = bin + delimiter + process.env.PATH;
      process.env.XDG_CACHE_HOME = join(home, 'cache');
      mkdirSync(join(home, 'cache', 'merge-when-green'), { recursive: true });
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ timeZone: 'UTC', codingRepos: [{ id: 'alpha', localPath: checkout, defaultBranch: 'main' }] }),
      );
      const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
      const child = fakeLander();
      try {
        await runtime.ready();
        const land = (runtime as unknown as { queueSupervisor(): { deps: QueueSupervisorDeps } }).queueSupervisor().deps
          .landGreen!;
        const lock = join(home, 'cache', 'merge-when-green', 'voidbrain@alpha.lock');
        writeFileSync(lock, JSON.stringify({ pid: child.pid, prs: [5] }));
        const held = await land('alpha');
        assert.deepEqual(held.started, []);
        assert.deepEqual(held.outside, { pid: child.pid, prs: [5] });
        rmSync(lock);
        const r = await land('alpha');
        assert.deepEqual(r.started, [1], 'the unreviewed green #8 is not landed');
        assert.equal(r.outside, undefined);
      } finally {
        child.kill();
        await runtime.close();
        process.env.PATH = saved.PATH;
        if (saved.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
        else process.env.XDG_CACHE_HOME = saved.XDG_CACHE_HOME;
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
