// F-238-T01: each done queue step's PR as GitHub has it (draft, open, checks passed of total, failed names, in train
// #N, merged), from the Landing zone's own gh lists. Owner 2026-12-17: "the finished are finished but waiting to
// merge? what is their situation? how many checks done/to do?". Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { LandingZoneReader } from '../src/landing-zone.ts';
import { makeServer } from '../src/server.ts';
import { batchLanding, landingParts, stepPrLine } from '../src/batch-landing.ts';
import { prLandings, stepLandings, type PrLanding } from '../src/step-landing.ts';
import { messages } from '../web/src/i18n.ts';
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

  // Review of #1885: a step done again in a later batch keeps both PRs, so each batch finds the PR its own row names.
  it('keeps each PR of a step done in two batches', () => {
    const got = stepLandings(
      [
        { step: 'alpha:F-001-T01', state: 'done', pr: 12 },
        { step: 'alpha:F-001-T01', state: 'done', pr: 11 },
        { step: 'alpha:F-001-T01', state: 'done', pr: 12 },
      ],
      prLandings('alpha', LIST),
    );
    assert.deepEqual(
      got.map((s) => [s.pr, s.landing.status]),
      [
        [12, 'draft'],
        [11, 'pending'],
      ],
    );
  });

  // F-238-T05: the list holds each repository's newest 30; a PR a batch names beyond them is read on its own.
  it('reads a named PR outside the newest 30 with gh pr view: merged reads merged, a failed read is kept briefly', async () => {
    const calls: string[][] = [];
    let now = at.getTime();
    const old = pr(5, { state: 'MERGED', mergedAt: '2030-01-07T06:00:00Z', statusCheckRollup: [] });
    const reader = new LandingZoneReader(
      (args) => {
        calls.push(args);
        if (args[0] === 'pr' && args[1] === 'view') {
          if (args[2] === '404') throw new Error('no such PR');
          return JSON.stringify(old);
        }
        return args[0] === 'pr' ? JSON.stringify(LIST) : '[]';
      },
      () => now,
    );
    const repos = { allowlist: () => ['alpha'], solution: async () => ['alpha'] };
    const named = [
      { repo: 'alpha', pr: 5 },
      { repo: 'alpha', pr: 11 },
      { repo: 'alpha', pr: 404 },
      { repo: 'gamma', pr: 6 },
    ];
    const zone = await reader.read(repos, named);
    assert.equal(zone.state, 'ready');
    const got = stepLandings(
      named.map((n) => ({ step: `${n.repo}:F-1-T${n.pr}`, state: 'done', pr: n.pr })),
      zone.state === 'ready' ? zone.prs : [],
    );
    assert.deepEqual(
      got.map((s) => [s.pr, s.landing.status]),
      [
        [5, 'merged'],
        [11, 'pending'],
        [404, 'unknown'],
        [6, 'unknown'],
      ],
    );
    // Only the PRs the list lacks, of the repositories read, are asked for.
    const views = () => calls.filter((c) => c[1] === 'view').map((c) => c[2]);
    assert.deepEqual(views(), ['5', '404']);
    // A failed read is kept a minute, as a failed list is; a merged PR never changes and is kept.
    now += 30_000;
    await reader.read(repos, named);
    assert.deepEqual(views(), ['5', '404']);
    now += 31_000;
    await reader.read(repos, named);
    assert.deepEqual(views(), ['5', '404', '404']);
    now += 10 * 60_000;
    await reader.read(repos, named);
    assert.deepEqual(views(), ['5', '404', '404', '404']);
  });

  it('is served across the queue store and the Landing zone: GET /api/live-index/step-landings', async () => {
    const store = new Store(':memory:');
    store.queues().freeze(1, ['alpha:F-001-T01', 'alpha:F-001-T02'], at);
    store.queues().progress(1, 'alpha:F-001-T01', { state: 'done', pr: 13 }, at);
    // F-238-T05: a step whose PR is outside the repository's newest 30, merged earlier in the day.
    store.queues().progress(1, 'alpha:F-001-T02', { state: 'done', pr: 5 }, at);
    const old = pr(5, { state: 'MERGED', mergedAt: '2030-01-07T06:00:00Z', statusCheckRollup: [] });
    const reader = new LandingZoneReader(
      (args) =>
        args[0] === 'pr' && args[1] === 'view' ? JSON.stringify(old) : args[0] === 'pr' ? JSON.stringify(LIST) : '[]',
      () => at.getTime(),
    );
    Object.assign(store, {
      landingZone: (named?: readonly { repo: string; pr: number }[]) =>
        reader.read({ allowlist: () => ['alpha'], solution: async () => ['alpha'] }, named),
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
          {
            step: 'alpha:F-001-T02',
            pr: 5,
            landing: {
              repo: 'alpha',
              number: 5,
              status: 'merged',
              checks: { passed: 0, total: 0 },
              failed: [],
              mergedAt: '2030-01-07T06:00:00Z',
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

describe('F-238-T02 a batch card: its steps finished apart from its landing', () => {
  const landing = (number: number, status: PrLanding['status'], extra: Partial<PrLanding> = {}): PrLanding => ({
    repo: 'alpha',
    number,
    status,
    checks: { passed: 14, total: 14 },
    failed: [],
    mergedAt: null,
    train: null,
    ...extra,
  });
  // The River's own words, both languages (web/src/i18n.ts).
  const words = (language: 'en' | 'it') => {
    const t = messages[language];
    return {
      review: t.rvLandReview,
      approved: t.rvLandApproved,
      outdated: t.rvLandOutdated,
      checks: t.rvLandChecks,
      sentBack: t.rvLandSentBack,
      failed: t.rvLandFailed,
      conflict: t.rvLandConflict,
      behind: t.rvLandBehind,
      closed: t.rvLandClosed,
      merged: t.rvLandMerged,
    };
  };
  const done = (n: number, pr: number | null) => ({ step: `alpha:F-001-T0${n}`, state: 'done', pr });

  it("counts a batch's PRs by what each waits on, and is finished only when every PR read merged", () => {
    const prs = [
      landing(11, 'green', { train: 30 }),
      landing(12, 'pending', { checks: { passed: 9, total: 14 }, train: 31 }),
      landing(13, 'draft'),
      landing(14, 'merged', { mergedAt: '2030-01-07T08:30:00Z', train: 29 }),
    ];
    const l = batchLanding([done(1, 11), done(2, 12), done(3, 13), done(4, 14), done(5, null)], prs)!;
    assert.equal(l.finished, false);
    assert.deepEqual(l.train, { repo: 'alpha', number: 31 });
    // The acceptance's line: waiting for review, checks passed of total with a loader, sent back with the hand.
    assert.deepEqual(landingParts(l, words('en')), [
      '1 waiting for review',
      '1 PR checks 9/14 ⏳',
      '1 sent back ✋',
      '1 merged',
    ]);
    assert.deepEqual(landingParts(l, words('it')), [
      '1 in attesa di revisione',
      '1 PR con controlli 9/14 ⏳',
      '1 da rifare ✋',
      '1 in main',
    ]);
    // Every PR merged: finished.
    assert.equal(batchLanding([done(1, 14)], prs)!.finished, true);
    // No PR opened: nothing to say.
    assert.equal(batchLanding([done(1, null), { step: 'alpha:F-001-T02', state: 'skipped', pr: null }], prs), null);
  });

  it('sums the checks of pending PRs and names every other wait, one and many in both languages', () => {
    const prs = [
      landing(11, 'pending', { checks: { passed: 2, total: 5 } }),
      landing(12, 'pending', { checks: { passed: 3, total: 4 } }),
      landing(13, 'failed', { failed: ['unit'] }),
      landing(14, 'conflict'),
      landing(15, 'behind'),
      landing(16, 'closed'),
      landing(17, 'fork'),
      landing(18, 'failed', { failed: ['lint'] }),
      landing(19, 'closed'),
    ];
    const one = batchLanding([done(3, 13), done(6, 16)], prs)!;
    assert.deepEqual(landingParts(one, words('en')), ['1 PR checks failed ✋', '1 closed unmerged ✋']);
    assert.deepEqual(landingParts(one, words('it')), ['1 PR con controlli falliti ✋', '1 chiusa senza unione ✋']);
    const many = batchLanding(
      [
        done(1, 11),
        done(2, 12),
        done(3, 13),
        done(4, 14),
        done(5, 15),
        done(6, 16),
        done(7, 17),
        done(8, 18),
        done(9, 19),
      ],
      prs,
    )!;
    assert.deepEqual(landingParts(many, words('en')), [
      '1 waiting for review',
      '2 PRs checks 5/9 ⏳',
      '2 PRs checks failed ✋',
      '1 in conflict ✋',
      '1 behind main ⏳',
      '2 closed unmerged ✋',
    ]);
    assert.deepEqual(landingParts(many, words('it')), [
      '1 in attesa di revisione',
      '2 PR con controlli 5/9 ⏳',
      '2 PR con controlli falliti ✋',
      '1 in conflitto ✋',
      '1 indietro rispetto a main ⏳',
      '2 chiuse senza unione ✋',
    ]);
  });

  // Review of #1885: the status comes from what was read. A PR not read (the landings not loaded or failed, or a PR
  // outside its repository's recent list) never makes a batch wait: it is left out, and a batch with none read says
  // nothing (it keeps Finished). This replaces the first version's "1 not read", which turned such a batch Waiting.
  it('leaves out every PR not read: a batch with none read has no landing, and one never waits on it', () => {
    const prs = [landing(11, 'merged'), landing(12, 'pending', { checks: { passed: 1, total: 2 } })];
    assert.equal(batchLanding([done(1, 11), done(2, null)], null), null);
    assert.equal(batchLanding([done(1, 99)], prs), null);
    const l = batchLanding([done(1, 11), done(2, 99)], prs)!;
    assert.deepEqual([l.finished, landingParts(l, words('en'))], [true, ['1 merged']]);
    // A step of another repository matches only its own repository's PR.
    assert.equal(batchLanding([{ step: 'beta:F-002-T01', state: 'done', pr: 12 }], prs), null);
  });
});

describe("F-238-T03 a tick's hover: the step's PR and its state", () => {
  const pr = (status: PrLanding['status'], checks = { passed: 9, total: 14 }): PrLanding => ({
    repo: 'alpha',
    number: 18,
    status,
    checks,
    failed: [],
    mergedAt: null,
    train: null,
  });

  it('names the PR and its state in English and Italian', () => {
    const said = (
      ['pending', 'green', 'draft', 'failed', 'conflict', 'behind', 'closed', 'merged', 'fork'] as const
    ).map((status) => [stepPrLine(18, pr(status), messages.en), stepPrLine(18, pr(status), messages.it)]);
    assert.deepEqual(said, [
      ['PR #18: checks 9/14', 'PR #18: controlli 9/14'],
      ['PR #18: checks passed', 'PR #18: controlli superati'],
      ['PR #18: sent back', 'PR #18: da rifare'],
      ['PR #18: checks failed', 'PR #18: controlli falliti'],
      ['PR #18: in conflict', 'PR #18: in conflitto'],
      ['PR #18: behind main', 'PR #18: indietro rispetto a main'],
      ['PR #18: closed unmerged', 'PR #18: chiusa senza unione'],
      ['PR #18: merged', 'PR #18: in main'],
      ['PR #18: from a fork', 'PR #18: da un fork'],
    ]);
  });

  it('says checks waiting before a PR has any, and only the PR when it was not read', () => {
    assert.equal(stepPrLine(18, pr('pending', { passed: 0, total: 0 }), messages.en), 'PR #18: checks waiting');
    assert.equal(stepPrLine(18, undefined, messages.en), 'PR #18');
  });
});
