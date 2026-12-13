// F-191-T03: the river's Landing zone reads each repository's merge trains (train/<numbers> PRs) through gh: the
// open ones land, the ones merged in the last day move to the past; each names its PRs, its checks in words and each
// failed check with the link that opens its run. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { landingTrains, LandingZoneReader } from '../src/landing-zone.ts';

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
