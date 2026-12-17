// F-238-T01: each done queue step's PR as GitHub has it (draft, open, checks passed of total, failed names, in train
// #N, merged), from the Landing zone's own gh lists. Owner 2026-12-17: "the finished are finished but waiting to
// merge? what is their situation? how many checks done/to do?". Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { LandingZoneReader } from '../src/landing-zone.ts';
import { makeServer } from '../src/server.ts';
import { prLandings, stepLandings } from '../src/step-landing.ts';
import { Store } from '../src/store.ts';

const at = new Date('2030-01-07T09:00:00Z');
const pr = (n: number, extra: Record<string, unknown> = {}) => ({
  number: n,
  title: `Invented ${n}`,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  headRefOid: 'b'.repeat(40),
  headRefName: `coding/job-${n}`,
  baseRefName: 'main',
  headRepositoryOwner: { login: 'voidbrain' },
  mergedAt: null,
  createdAt: '2030-01-07T08:00:00Z',
  statusCheckRollup: [
    { name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED' },
    { name: 'browser', status: 'IN_PROGRESS', conclusion: '' },
  ],
  ...extra,
});
const LIST = [
  pr(11),
  pr(12, { isDraft: true }),
  pr(13, {
    statusCheckRollup: [
      { name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' },
      { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  }),
  pr(14, { state: 'MERGED', mergedAt: '2030-01-07T08:30:00Z', statusCheckRollup: [] }),
  pr(20, { headRefName: 'train/11-14' }),
];

describe('F-238-T01 the landing of each done queue step', () => {
  it('reads each PR of a list: status, checks passed of total, failed names, merged time and its train', () => {
    const byNumber = new Map(prLandings('alpha', LIST).map((p) => [p.number, p]));
    assert.deepEqual(byNumber.get(11), {
      repo: 'alpha',
      number: 11,
      status: 'pending',
      checks: { passed: 2, total: 3 },
      failed: [],
      mergedAt: null,
      train: 20,
    });
    assert.equal(byNumber.get(12)!.status, 'draft');
    assert.deepEqual([byNumber.get(13)!.status, byNumber.get(13)!.failed], ['failed', ['unit']]);
    assert.deepEqual(
      [byNumber.get(14)!.status, byNumber.get(14)!.mergedAt, byNumber.get(14)!.train],
      ['merged', '2030-01-07T08:30:00Z', 20],
    );
    assert.deepEqual(prLandings('alpha', 'not a list'), []);
    // Review of #1877: gh lists newest first; a closed train carries nothing, and the newest open or landed one wins.
    const trains = [
      pr(25, { headRefName: 'train/11-12' }),
      pr(21, { headRefName: 'train/12', state: 'CLOSED' }),
      pr(20, { headRefName: 'train/11', state: 'MERGED', mergedAt: '2030-01-07T07:00:00Z' }),
      pr(12),
      pr(11),
    ];
    const t = new Map(prLandings('alpha', trains).map((p) => [p.number, p.train]));
    assert.deepEqual([t.get(11), t.get(12)], [25, 25]);
    assert.equal(prLandings('alpha', [pr(30, { headRefName: 'train/31', state: 'CLOSED' }), pr(31)])[1]!.train, null);
  });

  it("matches done steps to their repository's PRs; a PR not in the list is unknown; open or skipped steps have none", () => {
    const steps = [
      { step: 'alpha:F-001-T01', state: 'done', pr: 12 },
      { step: 'alpha:F-001-T02', state: 'done', pr: 99 },
      { step: 'beta:F-002-T01', state: 'done', pr: 12 },
      { step: 'alpha:F-001-T03', state: 'open' },
      { step: 'alpha:F-001-T04', state: 'skipped' },
      { step: 'alpha:F-001-T05', state: 'done', pr: null },
      { step: 'no-colon', state: 'done', pr: 12 },
    ];
    const got = stepLandings(steps, prLandings('alpha', LIST));
    assert.deepEqual(
      got.map((s) => [s.step, s.landing.status]),
      [
        ['alpha:F-001-T01', 'draft'],
        ['alpha:F-001-T02', 'unknown'],
        ['beta:F-002-T01', 'unknown'],
      ],
    );
  });

  it('is served across the queue store and the Landing zone: GET /api/live-index/step-landings', async () => {
    const store = new Store(':memory:');
    store.queues().freeze(1, ['alpha:F-001-T01', 'alpha:F-001-T02'], at);
    store.queues().progress(1, 'alpha:F-001-T01', { state: 'done', pr: 13 }, at);
    const reader = new LandingZoneReader(
      (args) => (args[0] === 'pr' ? JSON.stringify(LIST) : '[]'),
      () => at.getTime(),
    );
    Object.assign(store, {
      landingZone: () => reader.read({ allowlist: () => ['alpha'], solution: async () => ['alpha'] }),
    });
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const get = (q = '') =>
        fetch(origin + '/api/live-index/step-landings' + q, { headers: { authorization: 'Bearer ' + token } });
      const r = await get();
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), {
        state: 'ready',
        steps: [
          {
            step: 'alpha:F-001-T01',
            pr: 13,
            landing: {
              repo: 'alpha',
              number: 13,
              status: 'failed',
              checks: { passed: 1, total: 2 },
              failed: ['unit'],
              mergedAt: null,
              train: null,
            },
          },
        ],
      });
      assert.equal((await get('?x=1')).status, 400);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
