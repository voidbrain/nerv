// F-191-T03: the river's Landing zone reads each repository's merge trains (train/<numbers> PRs) through gh: the
// open ones land, the ones merged in the last day move to the past; each names its PRs, its checks in words and each
// failed check with the link that opens its run. Neutral invented data.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { heldLanding, landingTrains, LandingZoneReader } from '../src/landing-zone.ts';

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
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.slice(0, 4), ['pr', 'list', '--repo', 'voidbrain/alpha']);
    await reader.read(repos(['alpha']));
    assert.equal(calls.length, 1);
    now += 5 * 60_000;
    await reader.read(repos(['alpha']));
    assert.equal(calls.length, 2);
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
