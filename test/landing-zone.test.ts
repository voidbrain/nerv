// F-191-T03: the river's Landing zone reads each repository's merge trains (train/<numbers> PRs) through gh: the
// open ones land, the ones merged in the last day move to the past; each names its PRs, its checks in words and each
// failed check with the link that opens its run. Neutral invented data.
import { after, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { failedTest, heldLanding, landingTrains, LandingZoneReader, trainJobs } from '../src/landing-zone.ts';

const NOW = Date.parse('2026-12-12T22:00:00Z');
const RUN = 'https://github.com/voidbrain/alpha/actions/runs/7/job/8';
const pr = (n: number, branch: string, extra: Record<string, unknown> = {}) => ({
  number: n,
  title: `Train ${n}`,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: 'a'.repeat(40),
  headRefName: branch,
  baseRefName: 'main',
  headRepositoryOwner: { login: 'voidbrain' },
  mergedAt: null,
  statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS', conclusion: '' }],
  ...extra,
});

describe('landingTrains', () => {
  it('keeps train branches only: open ones landing, merged in the last day landed, older ones out', () => {
    const list = [
      pr(101, 'train/11-12-13'),
      pr(102, 'feat/not-a-train'),
      pr(103, 'train/14', {
        state: 'MERGED',
        mergedAt: '2026-12-12T20:00:00Z',
        statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      }),
      pr(104, 'train/9-10', { state: 'MERGED', mergedAt: '2026-12-10T20:00:00Z' }),
      pr(105, 'train/15-16', {
        statusCheckRollup: [
          { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
          { name: 'browser (it)', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: RUN },
        ],
      }),
    ];
    assert.deepEqual(landingTrains('alpha', list, NOW), [
      {
        repo: 'alpha',
        number: 101,
        members: [11, 12, 13],
        checks: 'running',
        failed: [],
        landed: false,
        mergedAt: null,
        startedAt: null,
        prs: [11, 12, 13].map((number) => ({ number, title: null, checks: null, merged: false })),
      },
      {
        repo: 'alpha',
        number: 103,
        members: [14],
        checks: 'passed',
        failed: [],
        landed: true,
        mergedAt: '2026-12-12T20:00:00Z',
        startedAt: null,
        prs: [{ number: 14, title: null, checks: null, merged: false }],
      },
      {
        repo: 'alpha',
        number: 105,
        members: [15, 16],
        checks: 'failed',
        failed: [{ name: 'browser (it)', url: RUN }],
        landed: false,
        mergedAt: null,
        startedAt: null,
        prs: [15, 16].map((number) => ({ number, title: null, checks: null, merged: false })),
      },
    ]);
  });

  // Batch 56 (river v2 mock, Landing zone): each PR cell names its title and its own checks in words, read from the
  // same gh list, and the train says when it started; a member not in the list keeps its number alone.
  it('names each member PR with its title, its own checks and whether it merged, and the train its start', () => {
    const list = [
      pr(201, 'train/21-22-23', { createdAt: '2026-12-12T21:10:00Z' }),
      pr(21, 'queue-b/batch-6', {
        title: 'Queue B batch 6',
        state: 'MERGED',
        mergedAt: '2026-12-12T21:30:00Z',
        statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      }),
      pr(22, 'records/x', { title: 'Records' }),
      pr(23, 'queue-a/batch-13', { title: 'Queue A batch 13', statusCheckRollup: [] }),
    ];
    const [train] = landingTrains('alpha', list, NOW);
    assert.equal(train!.startedAt, '2026-12-12T21:10:00Z');
    assert.deepEqual(train!.prs, [
      { number: 21, title: 'Queue B batch 6', checks: 'passed', merged: true },
      { number: 22, title: 'Records', checks: 'running', merged: false },
      { number: 23, title: 'Queue A batch 13', checks: 'waiting', merged: false },
    ]);
  });

  it('a train with no checks yet is waiting; an answer that is not a list throws', () => {
    assert.equal(landingTrains('alpha', [pr(101, 'train/1', { statusCheckRollup: [] })], NOW)[0]!.checks, 'waiting');
    assert.throws(() => landingTrains('alpha', { nope: 1 }, NOW), /not a list/);
  });
});

describe('LandingZoneReader', () => {
  const repos = (solution: string[]) => ({ allowlist: () => ['alpha', 'beta'], solution: async () => solution });

  it('reads each repository of the solution in the allowlist once per 5 minutes', async () => {
    const calls: string[][] = [];
    let now = NOW;
    const reader = new LandingZoneReader(
      (args) => {
        calls.push(args);
        return JSON.stringify([pr(101, 'train/11')]);
      },
      () => now,
    );
    const view = await reader.read(repos(['alpha', 'gamma']));
    assert.equal(view.state, 'ready');
    assert.deepEqual(view.state === 'ready' && view.trains.map((t) => `${t.repo}#${t.number}`), ['alpha#101']);
    // F-191-T13, deliberate: an open train adds one `gh run list` (its reruns); the cache counts the PR lists
    calls.splice(0, calls.length, ...calls.filter((c) => c[0] === 'pr'));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.slice(0, 4), ['pr', 'list', '--repo', 'voidbrain/alpha']);
    await reader.read(repos(['alpha']));
    assert.equal(calls.filter((c) => c[0] === 'pr').length, 1);
    now += 5 * 60_000;
    await reader.read(repos(['alpha']));
    assert.equal(calls.filter((c) => c[0] === 'pr').length, 2);
  });

  it('says why when gh fails or the solution cannot be read', async () => {
    const failing = new LandingZoneReader(() => {
      throw Object.assign(new Error('x'), { stderr: 'HTTP 502: Bad Gateway\nmore' });
    });
    assert.deepEqual(await failing.read(repos(['alpha'])), {
      state: 'failed',
      reason: 'gh failed for alpha: HTTP 502: Bad Gateway',
    });
    // review of #1559: a failed read is kept briefly too, so a down gh is not asked again at every view
    let asked = 0;
    const flaky = new LandingZoneReader(() => {
      asked++;
      throw new Error('gh down');
    });
    await flaky.read(repos(['alpha']));
    await flaky.read(repos(['alpha']));
    assert.equal(asked, 1);
    const down = new LandingZoneReader(() => '[]');
    assert.deepEqual(
      await down.read({
        allowlist: () => ['alpha'],
        solution: async () => {
          throw new Error('the live index is down');
        },
      }),
      { state: 'failed', reason: "The solution's repositories cannot be read: the live index is down" },
    );
  });

  // F-260-T10: GitHub answers 404 for a commit it no longer has (a force-push): that never changes, so the reading says
  // so once and the approval does not hold: the PR is read again from main, not asked about at every list.
  it('a commit GitHub can never compare is said once, is not asked again, and holds no approval', async () => {
    const approved = 'b'.repeat(40);
    const head = 'c'.repeat(40);
    const list = [
      pr(51, 'feat/gone', {
        headRefOid: head,
        comments: [
          {
            author: { login: 'voidbrain' },
            authorAssociation: 'OWNER',
            body: `Review verdict: APPROVE\nhead ${approved}\n`,
            createdAt: '2026-12-12T20:00:00Z',
          },
        ],
        commits: [
          { oid: approved, messageHeadline: 'Invented change' },
          { oid: head, messageHeadline: "Merge branch 'main' into feat/gone" },
        ],
      }),
    ];
    let compares = 0;
    let now = NOW;
    const reader = new LandingZoneReader(
      (args) => {
        if (args[0] === 'api' && args[1]!.includes('/compare/')) {
          compares++;
          throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' });
        }
        return JSON.stringify(list);
      },
      () => now,
    );
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      for (let i = 0; i < 3; i++) {
        await reader.read({ allowlist: () => ['alpha'], solution: async () => ['alpha'] });
        now += 6 * 60_000;
      }
      assert.equal(compares, 1, 'GitHub is asked once, not at every list');
      assert.equal(warn.mock.callCount(), 1, 'said once');
      assert.equal((list[0] as Record<string, unknown>).sameSince, undefined);
    } finally {
      warn.mock.restore();
    }
  });
});

// B-368-T02 (owner 2026-12-13, "i think i still dont see situation real time"): a lander running, whoever started it
// (the main session's merge-when-green or NERV's own), shows in the Landing zone while it waits for checks, before any
// train branch exists: its PRs come from the tool's lock (F-141-T01), their checks from the same gh list.
describe('B-368-T02 a running lander in the Landing zone', () => {
  const since = '2026-12-12T21:50:00.000Z';
  it('draws the held PRs as one lander, its checks the worst of theirs; PRs on an open train are not drawn twice', () => {
    const list = [
      pr(31, 'feat/a', {
        title: 'Feature A',
        statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      }),
      pr(32, 'feat/b', {
        statusCheckRollup: [{ name: 'lint', status: 'IN_PROGRESS', conclusion: null }],
      }),
    ];
    const [lander] = landingTrains('alpha', list, NOW, { prs: [31, 32, 33], since });
    assert.deepEqual(
      { ...lander, prs: lander!.prs.map((p) => [p.number, p.title, p.checks]) },
      {
        repo: 'alpha',
        number: null,
        members: [31, 32, 33],
        checks: 'running',
        failed: [],
        landed: false,
        mergedAt: null,
        startedAt: since,
        prs: [
          [31, 'Feature A', 'passed'],
          [32, 'Train 32', 'running'],
          [33, null, null],
        ],
      },
    );
    const trained = landingTrains('alpha', [pr(101, 'train/31-32')], NOW, { prs: [31, 32], since });
    assert.deepEqual(
      trained.map((t) => t.number),
      [101],
    );
  });

  it('reads the lock each time, outside the 5-minute cache of the gh list', async () => {
    let held: { prs: number[]; since: string } | null = null;
    const reader = new LandingZoneReader(
      () => JSON.stringify([]),
      () => NOW,
      () => held,
    );
    const repos = { allowlist: () => ['alpha'], solution: async () => ['alpha'] };
    const first = await reader.read(repos);
    assert.deepEqual(first.state === 'ready' && first.trains, []);
    held = { prs: [41], since };
    const next = await reader.read(repos);
    assert.deepEqual(next.state === 'ready' && next.trains.map((t) => [t.number, t.members]), [[null, [41]]]);
  });

  const skip = process.platform === 'win32' ? 'the fake gh is a shell script' : false;
  it(
    'across the join: the real merge-when-green holding alpha shows its PRs; once it ends, none',
    { skip, timeout: 60_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-landing-lock-'));
      after(() => rmSync(dir, { recursive: true, force: true }));
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      // gh never answers: the lander holds the repository and waits, as one waiting for checks does
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec sleep 30\n');
      chmodSync(join(bin, 'gh'), 0o755);
      const env = {
        ...process.env,
        PATH: bin + delimiter + process.env.PATH,
        XDG_CACHE_HOME: join(dir, 'cache'),
        GH_REPO: 'voidbrain/alpha',
      };
      const lander = spawn(process.execPath, [join(process.cwd(), 'tools/merge-when-green.mjs'), '51', '52'], {
        cwd: dir,
        env,
        detached: true,
        stdio: 'ignore',
      });
      const ended = new Promise((done) => lander.once('exit', done));
      try {
        const lock = join(dir, 'cache', 'merge-when-green', 'voidbrain@alpha.lock');
        for (let i = 0; i < 200 && !existsSync(lock); i++) await new Promise((done) => setTimeout(done, 50));
        const hold = heldLanding('alpha', env);
        assert.deepEqual(hold?.prs, [51, 52]);
        assert.match(hold!.since, /^\d{4}-\d\d-\d\dT/);
      } finally {
        process.kill(-lander.pid!, 'SIGKILL');
        await ended;
      }
      assert.equal(heldLanding('alpha', env), null);
      assert.equal(heldLanding('beta', env), null);
    },
  );
});

// F-191-T13 (the rest of F-191-T03's Landing zone): each train names its CI jobs with their state in words (queued,
// running, passed, failed, rerun, cancelled), counts its reruns from its workflow runs' attempts, and NERV's own
// landings (the landings table of F-191-T07) show before any lander holds their repository; the read is redone at once
// when those landings change, not after the 5-minute cache. Neutral invented data.
describe('F-191-T13 CI jobs, reruns and NERV landings in the Landing zone', () => {
  const JOB_RUN = 'https://github.com/voidbrain/alpha/actions/runs/9/job/10';
  it('trainJobs: each job by name with its state in words; skipped jobs left out; reruns from the attempts', () => {
    const raw = pr(101, 'train/11', {
      statusCheckRollup: [
        { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', workflowName: 'CI' },
        { name: 'browser (it)', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: JOB_RUN, workflowName: 'CI' },
        { name: 'test', status: 'IN_PROGRESS', conclusion: '', workflowName: 'CI' },
        { name: 'native-macos', status: 'COMPLETED', conclusion: 'CANCELLED', workflowName: 'Native' },
        { name: 'docs', status: 'QUEUED', conclusion: '', workflowName: 'Docs' },
        { name: 'optional', status: 'COMPLETED', conclusion: 'SKIPPED', workflowName: 'CI' },
        { context: 'legacy/status', state: 'PENDING', targetUrl: 'https://example.invalid/x' },
      ],
    });
    assert.deepEqual(trainJobs(raw, { CI: 3, Native: 1 }), {
      jobs: [
        { name: 'lint', state: 'passed', url: '' },
        { name: 'browser (it)', state: 'failed', url: JOB_RUN },
        { name: 'test', state: 'rerun', url: '' },
        { name: 'native-macos', state: 'cancelled', url: '' },
        { name: 'docs', state: 'queued', url: '' },
        { name: 'legacy/status', state: 'queued', url: '' },
      ],
      reruns: 2,
    });
    assert.deepEqual(trainJobs(pr(102, 'train/12', { statusCheckRollup: [] }), {}), { jobs: [], reruns: 0 });
  });

  it('the reader asks gh for an open train’s workflow runs and adds its jobs and reruns', async () => {
    const calls: string[][] = [];
    const reader = new LandingZoneReader(
      (args) => {
        calls.push(args);
        if (args[0] === 'run')
          return JSON.stringify([
            { workflowName: 'CI', attempt: 2 },
            { workflowName: 'Native', attempt: 1 },
          ]);
        return JSON.stringify([
          pr(101, 'train/11', {
            statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS', conclusion: '', workflowName: 'CI' }],
          }),
        ]);
      },
      () => NOW,
      () => null,
    );
    const view = await reader.read({ allowlist: () => ['alpha'], solution: async () => ['alpha'] });
    assert.ok(view.state === 'ready');
    assert.deepEqual(
      view.trains.map((t) => [t.number, t.jobs, t.reruns]),
      [[101, [{ name: 'test', state: 'rerun', url: '' }], 1]],
    );
    assert.deepEqual(
      calls.find((c) => c[0] === 'run'),
      [
        'run',
        'list',
        '--repo',
        'voidbrain/alpha',
        '--branch',
        'train/11',
        '--limit',
        '20',
        '--json',
        'workflowName,attempt',
      ],
    );
  });

  it('NERV’s own waiting landings show as one NERV landing per repository, unless a train or a lander has them', async () => {
    let own = [
      {
        repo: 'alpha',
        pr: 61,
        state: 'waiting',
        requested: '2026-12-12T21:40:00.000Z',
        updated: '2026-12-12T21:40:00.000Z',
      },
      {
        repo: 'alpha',
        pr: 62,
        state: 'waiting',
        requested: '2026-12-12T21:41:00.000Z',
        updated: '2026-12-12T21:41:00.000Z',
      },
      {
        repo: 'alpha',
        pr: 11,
        state: 'running',
        requested: '2026-12-12T21:30:00.000Z',
        updated: '2026-12-12T21:35:00.000Z',
      },
    ];
    let lists = 0;
    const reader = new LandingZoneReader(
      (args) => {
        if (args[0] === 'pr') lists++;
        return args[0] === 'run'
          ? '[]'
          : JSON.stringify([pr(101, 'train/11'), pr(61, 'feat/a', { title: 'Feature A' })]);
      },
      () => NOW,
      () => null,
      () => own,
    );
    const repos = { allowlist: () => ['alpha'], solution: async () => ['alpha'] };
    const view = await reader.read(repos);
    assert.ok(view.state === 'ready');
    const nerv = view.trains.find((t) => t.nerv);
    assert.deepEqual(
      nerv && {
        number: nerv.number,
        members: nerv.members,
        startedAt: nerv.startedAt,
        titles: nerv.prs.map((p) => p.title),
      },
      { number: null, members: [61, 62], startedAt: '2026-12-12T21:40:00.000Z', titles: ['Feature A', null] },
    );
    // NERV starts a landing: the read is redone at once, inside the 5-minute cache
    assert.equal(lists, 1);
    own = own.map((r) => (r.pr === 61 ? { ...r, state: 'running', updated: '2026-12-12T21:59:00.000Z' } : r));
    await reader.read(repos);
    assert.equal(lists, 2);
    await reader.read(repos);
    assert.equal(lists, 2);
  });
});

describe('F-238-T12 the test that failed, from the job’s log', () => {
  const log = (job: string, ...lines: string[]) =>
    lines.map((l) => `${job}\tUNKNOWN STEP\t2026-12-12T21:00:00.1234567Z ${l}`).join('\n');
  const unit = log(
    'tests-2',
    '✔ adds two numbers (1.2ms)',
    '✖ the whole group (30.5ms)',
    '✖ failing tests:',
    'test at test/sums.test.ts:9:3',
    '✖ keeps a sum above zero (12.67155ms)',
    '##[error]Process completed with exit code 1.',
  );

  it('a unit job: under "failing tests:", or in the quiet report, before its totals', () => {
    assert.equal(failedTest(unit), 'keeps a sum above zero');
    assert.equal(
      failedTest(log('windows-2', '✖ keeps a sum above zero (test\\sums.test.ts:56)', '✖ tests 9, fail 1, 499 ms')),
      'keeps a sum above zero',
    );
  });
  it('a browser job: the first "not ok" of its TAP report, a test to do left out', () => {
    const tap = ['ok 1 - opens', 'not ok 2 - draws a map # TODO later', 'not ok 3 - the list shows its rows (en)'];
    assert.equal(failedTest(log('browser-3', ...tap, '# fail 1')), 'the list shows its rows (en)');
  });
  it('a format job has no test', () => {
    assert.equal(
      failedTest(log('checks', '[warn] src/sums.ts', '[warn] Code style issues found in the above file.')),
      null,
    );
    assert.equal(failedTest(''), null);
  });
  it('is one short plain line with no secret, markup or colour code in it', () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const said = failedTest(log('browser-3', `not ok 1 - \u001b[31mtoken=${secret} <b>is\u200b hidden</b>`))!;
    assert.doesNotMatch(said, /a1B2|[<>\p{Cc}\p{Cf}]/u);
    const long = failedTest(log('browser-3', `not ok 1 - ${'word '.repeat(90)}`))!;
    assert.ok(long.length <= 60 && long.endsWith('…'), long);
  });

  it('an odd log does not hold the service up, and a hidden character does not keep a secret in view', () => {
    const from = performance.now();
    const gap = ' '.repeat(100_000);
    assert.equal(
      failedTest(log('tests-2', `✖ a${gap}b`, '✖ failing tests:', `✖ a${gap}b`, '✖ keeps a sum (1ms)')),
      'a',
    );
    assert.equal(failedTest(log('windows-2', `✖ a${gap}b`, '✖ keeps a sum (test\\sums.test.ts:56)')), 'keeps a sum');
    assert.equal(failedTest(log('browser-3', `not ok 1 - a${gap}b`)), 'a');
    assert.ok(performance.now() - from < 1000, 'under a second');
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const split = `${secret.slice(0, 12)}\u200b${secret.slice(12)}`;
    assert.doesNotMatch(failedTest(log('browser-3', `not ok 1 - opens ${split}`))!, /a1B2/);
    // cut in the middle, a secret leaves no piece
    assert.doesNotMatch(failedTest(log('browser-3', `not ok 1 - ${secret} ${'x'.repeat(940)} ${secret}`))!, /a1B2/);
    assert.equal(failedTest(log('browser-3', `not ok 1 - ${secret.repeat(30)}`)), null);
  });

  it('is read once per failed job and kept with its train; a log that cannot be read is asked again', async () => {
    const rollup = [
      { name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: RUN },
      { name: 'format', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: RUN.replace('/8', '/9') },
      { name: 'other', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://example.com/build/1' },
    ];
    const asked: string[] = [];
    let now = NOW;
    let down = true;
    const reader = new LandingZoneReader(
      (args) => {
        if (args[0] === 'pr') return JSON.stringify([pr(101, 'train/11', { statusCheckRollup: rollup })]);
        if (args[1] !== 'view') return '[]';
        assert.deepEqual(args, ['run', 'view', '--repo', 'voidbrain/alpha', '--job', args[5], '--log-failed']);
        asked.push(args[5]!);
        if (args[5] === '8') return unit;
        if (down) throw new Error('gh down');
        return '';
      },
      () => now,
      () => null,
    );
    const failed = async () => {
      const view = await reader.read({ allowlist: () => ['alpha'], solution: async () => ['alpha'] });
      assert.ok(view.state === 'ready');
      return view.trains[0]!.failed.map((f) => [f.name, f.test]);
    };
    const said = [
      ['unit', 'keeps a sum above zero'],
      ['format', undefined],
      ['other', undefined],
    ];
    assert.deepEqual(await failed(), said);
    down = false;
    for (let i = 0; i < 2; i++) {
      now += 5 * 60_000;
      assert.deepEqual(await failed(), said);
    }
    assert.deepEqual(asked, ['8', '9', '9']);
  });
});
