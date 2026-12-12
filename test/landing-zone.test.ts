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
      },
      {
        repo: 'alpha',
        number: 103,
        members: [14],
        checks: 'passed',
        failed: [],
        landed: true,
        mergedAt: '2026-12-12T20:00:00Z',
      },
      {
        repo: 'alpha',
        number: 105,
        members: [15, 16],
        checks: 'failed',
        failed: [{ name: 'browser (it)', url: RUN }],
        landed: false,
        mergedAt: null,
      },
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
