// B-441-T12: a queue held by its repository's open-PR limit starts one lander for the green, reviewed, non-draft PRs
// (never a second: the lock is checked) and names the failing ones in one message and one log line. Invented PRs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { WorkGraphNode } from '../src/live-index.ts';
import {
  landFailure,
  landGreenPrs,
  landGreenText,
  outsideLander,
  partitionPrs,
  readOpenPrList,
  type LandGreenResult,
  type LanderLike,
} from '../src/queue-land.ts';
import { PrReviews } from '../src/pr-reviews.ts';
import { QueueStore } from '../src/queue-store.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { Lander } from '../src/lander.ts';
import { approvedIn, mayLandIn } from './fixtures/comment-approvals.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps, type StartStepReply } from '../src/queue-supervisor.ts';

/** A process whose command line names merge-when-green, as a lander outside NERV. */
const fakeLander = () =>
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', 'merge-when-green'], { stdio: 'ignore' });

/** The end of a fake `gh` program: what it answers of the PRs in a file (test/fixtures/gh-prs.ts). */
const answers = (prs: string) =>
  `import(${JSON.stringify(new URL('./fixtures/gh-prs.ts', import.meta.url).href)}).then((gh) => process.stdout.write(gh.ghAnswer(JSON.parse(require('node:fs').readFileSync(${JSON.stringify(prs)}, 'utf8')), a)));`;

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
const verdict = (v: 'APPROVE' | 'CHANGES', head: string, author = 'voidbrain', authorAssociation = 'OWNER') => ({
  author: { login: author },
  authorAssociation,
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

const partition = (list: ReturnType<typeof pr>[]) => partitionPrs('alpha', list, null, approvedIn(list));

describe('B-441-T12 which open PRs a lander takes', () => {
  // Review of #2023 (security, public repository): anyone can comment, so only a verdict by the gh user NERV runs as, or
  // by an OWNER, MEMBER or COLLABORATOR of the repository, counts.
  it("a stranger's APPROVE never lands a PR, alone or after the owner's CHANGES", () => {
    const stranger = verdict('APPROVE', sha(7), 'passer-by', 'NONE');
    const p = partitionPrs(
      'alpha',
      [pr(7, { comments: [verdict('CHANGES', sha(7)), stranger] }), pr(8, { comments: [stranger] })],
      'voidbrain',
    );
    assert.deepEqual(p.green, []);
    assert.deepEqual(p.failing, [{ pr: 7, why: 'changes requested' }], "the owner's CHANGES still stands");
    assert.deepEqual(
      partitionPrs('alpha', [pr(9, { comments: [verdict('APPROVE', sha(9), 'passer-by', 'CONTRIBUTOR')] })]).green,
      [],
      'a contributor is no reviewer',
    );
  });

  it('only an APPROVE verdict on the current head counts as reviewed: an unreviewed green PR and a stale-head APPROVE never land', () => {
    const p = partition([pr(8), pr(9, { comments: [verdict('APPROVE', 'a'.repeat(40))] })]);
    assert.deepEqual(p.green, []);
    assert.deepEqual(
      partitionPrs('alpha', [pr(1, { reviewDecision: 'APPROVED' })]).green,
      [],
      'GitHub decision alone is not the rule',
    );
    assert.deepEqual(
      partition([pr(2, { comments: [verdict('CHANGES', sha(2)), verdict('APPROVE', sha(2))] })]).green.map((g) => g.pr),
      [2],
      'the latest verdict decides',
    );
  });

  // Review of #2023: a verdict is the comment's first line, and its head is a line of its own; a quoted older verdict
  // inside a later comment is no verdict.
  it('a quoted older APPROVE, or a head named inside a sentence, never counts as a verdict', () => {
    const quote = {
      author: { login: 'voidbrain' },
      authorAssociation: 'OWNER',
      body: `Recap of the thread, invented.\n> Review verdict: APPROVE\n> head ${sha(1)}`,
    };
    assert.deepEqual(partition([pr(1, { comments: [quote] })]).green, [], 'a quoted APPROVE');
    assert.deepEqual(
      partitionPrs('alpha', [pr(2, { comments: [verdict('CHANGES', sha(2)), quote] })]).failing,
      [{ pr: 2, why: 'changes requested' }],
      'a quoted APPROVE does not override CHANGES',
    );
    const inline = {
      author: { login: 'voidbrain' },
      authorAssociation: 'OWNER',
      body: `Review verdict: APPROVE\nEarlier the reviewer read head ${sha(3)} only.`,
    };
    assert.deepEqual(partition([pr(3, { comments: [inline] })]).green, [], 'a head inside a sentence');
  });

  it('green, reviewed, non-draft PRs land; failing, conflicting and sent-back ones are named; drafts and pending stay quiet', () => {
    const p = partition(LIST);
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
    const r: LandGreenResult = { started: [1, 2], running: false, failing: partition(LIST).failing };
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
    const rows: ReturnType<LanderLike['rows']> = [];
    const requests: number[] = [];
    const modes: string[] = [];
    const bys: string[] = [];
    return {
      requests,
      modes,
      bys,
      rows,
      lander: {
        rows: () => rows,
        request: (t: { repo: string; pr: number; head: string }, mode: string, by: string) => {
          requests.push(t.pr);
          modes.push(mode);
          bys.push(by);
          rows.push({ repo: t.repo, pr: t.pr, state: 'waiting' });
          return rows.at(-1)!;
        },
      },
    };
  };

  it('requests the green PRs as one train; a second call while that lander holds the repository starts nothing', async () => {
    const l = lander();
    const first = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST, mayLand: mayLandIn(LIST) });
    assert.deepEqual(first.started, [1, 2]);
    assert.equal(first.running, false);
    const second = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST, mayLand: mayLandIn(LIST) });
    assert.deepEqual(second.started, []);
    assert.equal(second.running, true);
    assert.deepEqual(l.requests, [1, 2], 'no second lander, no second request');
    // Review of #2023 (security): a train of one joins every other green PR (tools/merge-when-green.mjs, F-141-T02),
    // with no verdict or fork check; --no-join lands only the PRs named (B-538).
    assert.deepEqual(l.modes, ['one', 'one'], 'each approved PR is requested alone, so the tool runs with --no-join');
    // B-562: the lander takes the PRs the queue asked for together as one run of the tool (test/lander.test.ts).
    assert.deepEqual(l.bys, ['queue', 'queue']);
  });

  // B-538: a PR sent back on its head waits for a new head; one that failed its own checks, or ended otherwise, may be
  // asked for again. A failed train names the PR that went back and the others are asked for again (B-562).
  it('a PR sent back on the same head is not asked for again; the others are', async () => {
    const l = lander();
    l.rows.push(
      {
        repo: 'alpha',
        pr: 1,
        state: 'not-ready',
        head: sha(1),
        exit_code: 3,
        reason: 'still not landed with its own checks green: invented',
      },
      { repo: 'alpha', pr: 2, state: 'failed', head: sha(2), exit_code: 3, reason: 'check failed: test' },
    );
    const r = await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST, mayLand: mayLandIn(LIST) });
    assert.deepEqual(r.started, [2]);
    assert.deepEqual(l.requests, [2]);
    assert.match(
      r.failing.find((f) => f.pr === 1)!.why,
      /^did not land: a check failed; NERV does not try it again until its head changes$/,
    );
  });

  it('a lander outside NERV holding the repository lock is said, and NERV requests nothing', async () => {
    const l = lander();
    const r = await landGreenPrs('alpha', {
      lander: l.lander,
      list: async () => LIST,
      mayLand: mayLandIn(LIST),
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
      // On Windows ps does not exist, so a live PID holds the lock whatever it runs, as the tool reads it.
      if (process.platform !== 'win32') {
        writeFileSync(join(dir, 'voidbrain@alpha.lock'), JSON.stringify({ pid: process.pid, prs: [3] }));
        assert.equal(outsideLander('alpha', cache), null, 'a PID that runs no lander is stale, as the tool reads it');
      }
      rmSync(join(dir, 'voidbrain@alpha.lock'));
      writeFileSync(join(dir, 'voidbrain-alpha.lock'), JSON.stringify({ pid: child.pid, prs: [] }));
      assert.deepEqual(outsideLander('alpha', cache), { pid: child.pid, prs: [] }, 'the older lock name too');
    } finally {
      child.kill();
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it(
    'a live PID whose command ps cannot read holds the lock, as merge-when-green reads it',
    { skip: process.platform === 'win32' },
    () => {
      const cache = mkdtempSync(join(tmpdir(), 'nerv-land-ps-'));
      const bin = join(cache, 'bin');
      const saved = process.env.PATH;
      try {
        mkdirSync(join(cache, 'merge-when-green'));
        mkdirSync(bin);
        writeFileSync(join(bin, 'ps'), '#!/bin/sh\nexit 1\n');
        chmodSync(join(bin, 'ps'), 0o755);
        writeFileSync(
          join(cache, 'merge-when-green', 'voidbrain@alpha.lock'),
          JSON.stringify({ pid: process.pid, prs: [4] }),
        );
        process.env.PATH = bin + delimiter + saved;
        assert.deepEqual(outsideLander('alpha', cache), { pid: process.pid, prs: [4] });
      } finally {
        process.env.PATH = saved;
        rmSync(cache, { recursive: true, force: true });
      }
    },
  );

  it('another repository is not held by it', async () => {
    const l = lander();
    await landGreenPrs('alpha', { lander: l.lander, list: async () => LIST, mayLand: mayLandIn(LIST) });
    const other = await landGreenPrs('beta', { lander: l.lander, list: async () => LIST, mayLand: mayLandIn(LIST) });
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
        return { started: [1, 2], running: false, failing: partition(LIST).failing };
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
// lander, with a fake gh on PATH, HOME and XDG_CACHE_HOME (so the lock folder $XDG_CACHE_HOME/merge-when-green) in a
// temporary folder: the nervous process gets PATH, LANG, HOME and XDG_CACHE_HOME (src/process-client.ts). Invented PRs.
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
      // #1 approved by the gh user NERV runs as (association read as NONE); #10 approved by a stranger only.
      const self = verdict('APPROVE', sha(1), 'voidbrain', 'NONE');
      const stranger = verdict('APPROVE', sha(10), 'passer-by', 'NONE');
      writeFileSync(
        join(home, 'prs.json'),
        JSON.stringify([pr(1, { comments: [self] }), pr(8), pr(10, { comments: [stranger] })]),
      );
      writeFileSync(
        join(bin, 'gh'),
        `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'list') process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(home, 'prs.json'))}, 'utf8'));
else ${answers(join(home, 'prs.json'))}
`,
      );
      chmodSync(join(bin, 'gh'), 0o755);
      const saved = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
      process.env.PATH = bin + delimiter + process.env.PATH;
      process.env.HOME = home;
      // Review of #2023: merge-when-green writes its lock under $XDG_CACHE_HOME when set; the service's children see it too.
      process.env.XDG_CACHE_HOME = join(home, 'xdg');
      mkdirSync(join(home, 'xdg', 'merge-when-green'), { recursive: true });
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ timeZone: 'UTC', codingRepos: [{ id: 'alpha', localPath: checkout, defaultBranch: 'main' }] }),
      );
      // B-472: what lands is what NERV had read, not what a comment says.
      const db = new DatabaseSync(databasePath(home));
      const reviews = new PrReviews(db);
      const row = reviews.ask(
        { repo: 'alpha', pr: 1, head: sha(1), base: 'main', class: 'design', builders: [] },
        new Date(),
      );
      reviews.begins(row.id, { reader: 'r', model: 'claude-opus-5-5', why: 'invented' }, new Date());
      reviews.says(row.id, 'r', { verdict: 'APPROVE', findings: [], tokens: 1 }, new Date());
      db.close();
      const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
      const child = fakeLander();
      try {
        await runtime.ready();
        const land = (runtime as unknown as { queueSupervisor(): { deps: QueueSupervisorDeps } }).queueSupervisor().deps
          .landGreen!;
        const lock = join(home, 'xdg', 'merge-when-green', 'voidbrain@alpha.lock');
        writeFileSync(lock, JSON.stringify({ pid: child.pid, prs: [5] }));
        const held = await land('alpha');
        assert.deepEqual(held.started, []);
        assert.deepEqual(held.outside, { pid: child.pid, prs: [5] });
        rmSync(lock);
        const r = await land('alpha');
        assert.deepEqual(r.started, [1], 'the unreviewed green #8 and the stranger-approved #10 are not landed');
        assert.equal(r.outside, undefined);
      } finally {
        child.kill();
        await runtime.close();
        process.env.PATH = saved.PATH;
        process.env.HOME = saved.HOME;
        if (saved.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
        else process.env.XDG_CACHE_HOME = saved.XDG_CACHE_HOME;
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

// B-540: with some 37 open PRs gh needs almost 5 s for the list, the nervous client's usual limit, before the user is read.
describe('B-540 a slow PR list', { skip: process.platform === 'win32' }, () => {
  it('is waited for: what the lander did comes back to the queue log', { timeout: 60_000 }, async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const { databasePath } = await import('../src/config.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-land-slow-'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'list') setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify([pr(8)]))}), 5500);
else ${answers(join(home, 'prs.json'))}
`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const saved = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
    process.env.PATH = bin + delimiter + process.env.PATH;
    process.env.HOME = home;
    process.env.XDG_CACHE_HOME = join(home, 'xdg');
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ timeZone: 'UTC', codingRepos: [{ id: 'alpha', localPath: home, defaultBranch: 'main' }] }),
    );
    writeFileSync(join(home, 'prs.json'), JSON.stringify([pr(8)]));
    const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
    try {
      await runtime.ready();
      const land = (runtime as unknown as { queueSupervisor(): { deps: QueueSupervisorDeps } }).queueSupervisor().deps
        .landGreen!;
      assert.deepEqual(await land('alpha'), { started: [], running: false, failing: [] });
    } finally {
      await runtime.close();
      process.env.PATH = saved.PATH;
      process.env.HOME = saved.HOME;
      if (saved.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = saved.XDG_CACHE_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// B-540 review: the nervous process hides an ordinary error as "Internal error.", so its reason is a fixed word; gh's own
// text, which can hold the command and paths, never reaches the log.
describe('B-540 a gh that fails, through the Runtime', { skip: process.platform === 'win32' }, () => {
  const cases: [string, string, string][] = [
    ['not signed in', 'HTTP 401: Bad credentials (https://api.github.com/graphql)', 'gh is not signed in'],
    ['offline', 'error connecting to api.github.com', 'no network'],
    ['anything else', 'invented failure in /invented/path', 'other error'],
  ];
  it('logs a fixed reason, never the text of gh', { timeout: 60_000 }, async (t) => {
    const { Runtime } = await import('../src/runtime.ts');
    const { databasePath } = await import('../src/config.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-land-fail-'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env node
process.stderr.write(require('node:fs').readFileSync(${JSON.stringify(join(home, 'said'))}, 'utf8'));
process.exitCode = 1;
`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ timeZone: 'UTC', codingRepos: [{ id: 'alpha', localPath: home, defaultBranch: 'main' }] }),
    );
    const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
    process.env.PATH = bin + delimiter + process.env.PATH;
    process.env.HOME = home;
    const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
    const errors: string[] = [];
    try {
      await runtime.ready();
      t.mock.method(console, 'error', (line: string) => errors.push(String(line)));
      const supervisor = (runtime as unknown as { queueSupervisor(): object }).queueSupervisor() as {
        landOverLimit(q: number, wait: object, now: Date): void;
      };
      let clock = Date.parse('2030-01-08T09:00:00.000Z');
      for (const [what, said, reason] of cases) {
        writeFileSync(join(home, 'said'), said);
        errors.length = 0;
        clock += 3_600_000;
        supervisor.landOverLimit(1, { repo: 'alpha', open: 12, limit: 10 }, new Date(clock));
        const mine = () => errors.filter((line) => line.startsWith('Lander start'));
        for (let i = 0; i < 400 && !mine().length; i++) await new Promise((r) => setTimeout(r, 25));
        assert.deepEqual(mine(), [`Lander start for alpha failed: ${reason}`], what);
      }
    } finally {
      await runtime.close();
      process.env.PATH = saved.PATH;
      process.env.HOME = saved.HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('B-540 why the lander did not start', () => {
  it('a gh stopped at its time limit reads as a time-out', () => {
    const stopped = Object.assign(new Error('Command failed: gh pr list'), { killed: true, signal: 'SIGTERM' });
    assert.equal(landFailure(stopped), 'gh timed out');
    assert.equal(landFailure(new Error('Unexpected end of JSON input')), 'other error');
  });
});

describe('B-540 a failed lander start', () => {
  it('says why in the service log', async (t) => {
    const db = new DatabaseSync(':memory:');
    const errors: string[] = [];
    t.mock.method(console, 'error', (line: string) => errors.push(line));
    const supervisor = new QueueSupervisor({
      db,
      landGreen: async () => {
        throw new Error('gh: invented failure');
      },
    } as unknown as QueueSupervisorDeps);
    (supervisor as unknown as { landOverLimit(q: number, wait: object, now: Date): void }).landOverLimit(
      1,
      { repo: 'alpha', open: 12, limit: 10 },
      new Date('2030-01-08T09:00:00.000Z'),
    );
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(errors, ['Lander start for alpha failed: gh: invented failure']);
    db.close();
  });
});

// Review of #2023: `gh pr list --json comments` returns a PR's first 100 comments only, so a longer thread's latest
// verdict is read again from its last 100.
describe('B-441-T12 a long review thread', { skip: process.platform === 'win32' }, () => {
  it('reads the latest verdict past the first 100 comments', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-land-long-'));
    const saved = process.env.PATH;
    try {
      const chatter = { author: { login: 'voidbrain' }, authorAssociation: 'OWNER', body: 'Invented note.' };
      const first = [verdict('APPROVE', sha(11)), ...Array.from({ length: 99 }, () => chatter)];
      const last = [...Array.from({ length: 99 }, () => chatter), verdict('CHANGES', sha(11))];
      writeFileSync(join(home, 'prs.json'), JSON.stringify([pr(11, { comments: first }), pr(1, approved(1))]));
      writeFileSync(
        join(home, 'last.json'),
        JSON.stringify({ data: { repository: { pullRequest: { comments: { nodes: last } } } } }),
      );
      writeFileSync(
        join(home, 'gh'),
        `#!/usr/bin/env node
const a = process.argv.slice(2);
const read = (f) => require('node:fs').readFileSync(require('node:path').join(${JSON.stringify(home)}, f), 'utf8');
if (a[0] === 'pr' && a[1] === 'list') process.stdout.write(read('prs.json'));
else if (a[0] === 'api' && a[1] === 'graphql' && a.includes('number=11')) process.stdout.write(read('last.json'));
else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`,
      );
      chmodSync(join(home, 'gh'), 0o755);
      process.env.PATH = home + delimiter + saved;
      const p = partition((await readOpenPrList('alpha')) as typeof LIST);
      assert.deepEqual(
        p.green.map((g) => g.pr),
        [1],
      );
      assert.deepEqual(p.failing, [{ pr: 11, why: 'changes requested' }]);
    } finally {
      process.env.PATH = saved;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// Review of #2023 (security): the join across NERV's request and the real tools/merge-when-green.mjs (fake gh on PATH,
// as test/lander.test.ts runs it). A train of one joins every other green, non-draft PR of the base (F-141-T02), with
// no verdict or fork check; NERV's landing must merge the approved PR and nothing else.
// The fake gh keeps the PRs in a state file; `pr merge` marks one merged; anything unknown fails loudly.
const fakeGh = (state: string) => `#!/usr/bin/env node
const fs = require('node:fs');
const f = ${JSON.stringify(state)};
const a = process.argv.slice(2), prs = JSON.parse(fs.readFileSync(f, 'utf8'));
const out = (v) => process.stdout.write(JSON.stringify(v));
if (a[0] === 'pr' && a[1] === 'view') {
  const p = prs[a[2]], o = {};
  for (const k of a[a.indexOf('--json') + 1].split(',')) o[k] = p[k];
  out(o);
} else if (a[0] === 'pr' && a[1] === 'list') out(Object.values(prs).filter((p) => p.state === 'OPEN'));
else if (a[0] === 'pr' && a[1] === 'merge') { prs[a[2]].state = 'MERGED'; fs.writeFileSync(f, JSON.stringify(prs)); }
else if (a[0] === 'repo' && a[1] === 'view') out({ nameWithOwner: 'voidbrain/alpha', defaultBranchRef: { name: 'main' } });
else if (a[0] === 'api' && a[1] === 'graphql') out({ data: { repository: { pullRequest: { isMergeQueueEnabled: false, isInMergeQueue: false } } } });
else if (a[0] === 'api' && a[1].includes('/contents/.harness.json')) { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); } // B-538: no planner
else if (a[0] === 'api') out({ behind_by: 0, base_commit: { sha: 'c'.repeat(40) } });
else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`;

describe('B-441-T12 the lander NERV starts lands only the approved PR', { skip: process.platform === 'win32' }, () => {
  const full = (n: number, extra: Record<string, unknown>) => ({
    ...pr(n, extra),
    title: `PR ${n}`,
    headRepositoryOwner: { login: n === 2 ? 'passer-by' : 'voidbrain' },
  });

  // B-562: the approved PRs NERV asks for together are one run of the real tool (a wrapper logs its arguments), with
  // --no-join, so a fork PR, an unreviewed one and one sent back join nothing.
  it(
    'two approved PRs land in one run, started once with --no-join, and no other PR joins it',
    { timeout: 60_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-land-two-'));
      const bin = join(home, 'bin');
      const checkout = join(home, 'alpha');
      mkdirSync(bin);
      mkdirSync(checkout);
      const state = join(home, 'state.json');
      writeFileSync(
        state,
        JSON.stringify({
          '1': full(1, approved(1)),
          '2': full(2, { isCrossRepository: true, comments: [] }),
          '3': full(3, { comments: [verdict('CHANGES', sha(3))] }),
          '4': full(4, approved(4)),
          '5': full(5, { comments: [] }),
        }),
      );
      writeFileSync(join(bin, 'gh'), fakeGh(state));
      chmodSync(join(bin, 'gh'), 0o755);
      const log = join(home, 'runs');
      const wrapper = join(home, 'merge-when-green-runs.mjs');
      writeFileSync(
        wrapper,
        `import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const tool = ${JSON.stringify(fileURLToPath(new URL('../tools/merge-when-green.mjs', import.meta.url)))};
process.exit(spawnSync(process.execPath, [tool, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1);
`,
      );
      const saved = { PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
      process.env.PATH = bin + delimiter + process.env.PATH;
      process.env.XDG_CACHE_HOME = join(home, 'cache');
      const lander = new Lander({
        db: new DatabaseSync(':memory:'),
        checkout: (repo) => (repo === 'alpha' ? checkout : undefined),
        notify: () => {},
        tool: wrapper,
        every: 1,
      });
      try {
        const r = await landGreenPrs('alpha', {
          lander,
          list: readOpenPrList,
          mayLand: async (repo, n) => mayLandIn((await readOpenPrList(repo)) as { number: number }[])(repo, n),
        });
        assert.deepEqual(r.started, [1, 4]);
        await lander.settled('alpha');
        const after = JSON.parse(readFileSync(state, 'utf8')) as Record<string, { state: string }>;
        assert.deepEqual(
          Object.values(after).map((p) => p.state),
          ['MERGED', 'OPEN', 'OPEN', 'MERGED', 'OPEN'],
          'only the two approved PRs merge',
        );
        const runs = readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[]);
        assert.deepEqual(runs, [
          ['--no-join', '1', '4', '--expect', `1=${sha(1)}`, '--expect', `4=${sha(4)}`, '--every', '1'],
        ]);
      } finally {
        lander.stop();
        process.env.PATH = saved.PATH;
        if (saved.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
        else process.env.XDG_CACHE_HOME = saved.XDG_CACHE_HOME;
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it(
    'a green fork PR and a green PR sent back (CHANGES) stay open while the approved one merges',
    { timeout: 60_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-land-only-'));
      const bin = join(home, 'bin');
      const checkout = join(home, 'alpha');
      mkdirSync(bin);
      mkdirSync(checkout);
      const state = join(home, 'state.json');
      writeFileSync(
        state,
        JSON.stringify({
          '1': full(1, approved(1)),
          '2': full(2, { isCrossRepository: true, comments: [] }),
          '3': full(3, { comments: [verdict('CHANGES', sha(3))] }),
        }),
      );
      writeFileSync(join(bin, 'gh'), fakeGh(state));
      chmodSync(join(bin, 'gh'), 0o755);
      const saved = { PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
      process.env.PATH = bin + delimiter + process.env.PATH;
      process.env.XDG_CACHE_HOME = join(home, 'cache');
      const lander = new Lander({
        db: new DatabaseSync(':memory:'),
        checkout: (repo) => (repo === 'alpha' ? checkout : undefined),
        notify: () => {},
        every: 1,
      });
      try {
        const r = await landGreenPrs('alpha', {
          lander,
          list: readOpenPrList,
          mayLand: async (repo, n) => mayLandIn((await readOpenPrList(repo)) as { number: number }[])(repo, n),
        });
        assert.deepEqual(r.started, [1]);
        await lander.settled('alpha');
        const after = JSON.parse((await import('node:fs')).readFileSync(state, 'utf8')) as Record<
          string,
          { state: string }
        >;
        assert.deepEqual(
          [after['1']!.state, after['2']!.state, after['3']!.state],
          ['MERGED', 'OPEN', 'OPEN'],
          'the fork PR and the sent-back PR never join the landing',
        );
      } finally {
        lander.stop();
        process.env.PATH = saved.PATH;
        if (saved.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
        else process.env.XDG_CACHE_HOME = saved.XDG_CACHE_HOME;
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
