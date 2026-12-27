// F-238-T04: the landing board's data (owner layout 2026-12-18): one lander per repository with a lander running, the
// PRs it waits on and why in plain words, the queues its PRs came from, and its trains in flight or why there is none.
// Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { landingBoard } from '../src/landing-board.ts';
import { LandingZoneReader, type LandingZoneView } from '../src/landing-zone.ts';
import { messages } from '../web/src/i18n.ts';

const NOW = Date.parse('2030-01-07T09:00:00Z');
const PASSED = [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const RUNNING = [...PASSED, { name: 'browser', status: 'IN_PROGRESS', conclusion: '' }];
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
  mergedAt: null,
  createdAt: '2030-01-07T08:00:00Z',
  statusCheckRollup: PASSED,
  ...extra,
});
/** The view the server serves, read through the Landing zone's own reader: gh's lists and the landers' locks. */
const read = async (
  lists: Record<string, object[]>,
  held: Record<string, number[]>,
): Promise<Extract<LandingZoneView, { state: 'ready' }>> => {
  const reader = new LandingZoneReader(
    (args) => {
      if (args[0] !== 'pr' || args[1] !== 'list') throw new Error('not listed');
      return JSON.stringify(lists[args[args.indexOf('--repo') + 1]!.split('/')[1]!]);
    },
    () => NOW,
    (repo) => (held[repo] ? { prs: held[repo], since: '2030-01-07T08:30:00Z' } : null),
  );
  const repos = Object.keys(lists);
  const view = await reader.read({ allowlist: () => repos, solution: async () => repos });
  assert.equal(view.state, 'ready');
  return view as Extract<LandingZoneView, { state: 'ready' }>;
};
const row = (repo: string, n: number) => ({ step: `${repo}:F-001-T${n}`, pr: n });

const RUN = 'https://github.com/voidbrain/alpha/actions/runs/7/job/8';

describe('F-238-T04 the landing board', () => {
  it('names each PR a lander waits on with its reason, and why no train runs yet, en and it', async () => {
    const view = await read(
      {
        alpha: [
          pr(11),
          pr(12, { statusCheckRollup: RUNNING }),
          pr(13, { isDraft: true }),
          pr(14, { mergeable: 'CONFLICTING' }),
          pr(15, {
            statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: RUN }],
          }),
          pr(16, { reviewDecision: 'REVIEW_REQUIRED' }),
          pr(17, { reviewDecision: 'CHANGES_REQUESTED' }),
        ],
      },
      { alpha: [11, 12, 13, 14, 15, 16, 17, 99] },
    );
    const board = (t: (typeof messages)['en']) => landingBoard(view, [], t);
    const [en] = board(messages.en);
    assert.deepEqual(
      en!.waiting.map((w) => [w.number, w.why, w.state]),
      [
        [11, 'ready', 'waiting'],
        [12, 'checks 1/2', 'running'],
        [13, 'sent back', 'sent-back'],
        [14, 'in conflict', 'failed'],
        [15, 'checks failed', 'failed'],
        [16, 'needs review', 'waiting'],
        [17, 'changes requested', 'sent-back'],
        [99, 'not read', 'waiting'],
      ],
    );
    assert.deepEqual(view.prs.find((p) => p.number === 15)?.runs, [{ name: 'unit', url: RUN }], 'its run');
    assert.equal(en!.waiting[0]!.title, 'Invented 11');
    assert.deepEqual(en!.trains, []);
    assert.equal(en!.noTrainReason, '1 PR waits for its checks');
    const [it] = board(messages.it as unknown as (typeof messages)['en']);
    assert.deepEqual(
      it!.waiting.map((w) => w.why),
      [
        'pronta',
        'controlli 1/2',
        'da rifare',
        'in conflitto',
        'controlli falliti',
        'da rivedere',
        'modifiche chieste',
        'non letta',
      ],
    );
    assert.equal(it!.noTrainReason, '1 PR aspetta i controlli');
  });

  it('leaves a merged PR out of what a lander waits on, its lock keeping the list it started with', async () => {
    const merged = { state: 'MERGED', mergedAt: '2030-01-07T08:50:00Z' };
    const view = await read({ alpha: [pr(11, merged), pr(12, { statusCheckRollup: RUNNING })] }, { alpha: [11, 12] });
    // A status this page does not know is not a failure.
    view.prs.push({ ...view.prs.find((p) => p.number === 12)!, number: 13, status: 'queued' as never });
    view.landers!.find((l) => l.repo === 'alpha')!.prs.push(13);
    assert.deepEqual(
      landingBoard(view, [], messages.en)[0]!.waiting.map((w) => [w.number, w.why, w.state]),
      [
        [12, 'checks 1/2', 'running'],
        [13, 'not read', 'waiting'],
      ],
    );
  });

  it('says the lander is making a train only while one runs', async () => {
    const view = await read({ alpha: [pr(11)] }, { alpha: [11] });
    const own = { ...view.trains[0]!, repo: 'alpha', number: null, members: [11], landed: false };
    const why = (t: (typeof messages)['en']) =>
      landingBoard({ ...view, landers: [], trains: [own] }, [], t)[0]!.noTrainReason;
    assert.equal(landingBoard(view, [], messages.en)[0]!.noTrainReason, 'the lander is making it');
    assert.equal(why(messages.en), 'no lander is running');
    assert.equal(why(messages.it as unknown as (typeof messages)['en']), 'nessun lander in funzione');
  });

  it('puts every open train under its lander, a carried PR out of what it waits on', async () => {
    const view = await read(
      {
        alpha: [
          pr(101, { headRefName: 'train/11-12', statusCheckRollup: RUNNING }),
          pr(102, { headRefName: 'train/13' }),
          pr(90, { headRefName: 'train/8', state: 'MERGED', mergedAt: '2030-01-07T08:10:00Z' }),
          pr(11),
          pr(12),
          pr(13),
          pr(14),
        ],
      },
      { alpha: [11, 12, 13, 14] },
    );
    const [alpha] = landingBoard(view, [], messages.en);
    assert.deepEqual(
      alpha!.trains.map((x) => x.number),
      [101, 102],
    );
    assert.deepEqual(
      alpha!.waiting.map((w) => w.number),
      [14],
    );
  });

  it('keeps the card of a lander whose PRs all ride a train, and leaves out a repository with no lander', async () => {
    const view = await read({ alpha: [pr(101, { headRefName: 'train/11' }), pr(11)], beta: [pr(21)] }, { alpha: [11] });
    const board = landingBoard(view, [], messages.en);
    assert.deepEqual(
      board.map((l) => [l.repo, l.waiting.length, l.trains.length]),
      [['alpha', 0, 1]],
    );
  });

  it('names the queues whose steps opened its PRs, many to many, and none for a PR no queue opened', async () => {
    const view = await read(
      { alpha: [pr(101, { headRefName: 'train/11' }), pr(11), pr(12), pr(13)], beta: [pr(11)] },
      { alpha: [11, 12, 13], beta: [11] },
    );
    const queues = [
      { queue: 2, steps: [row('alpha', 12), { step: 'alpha:F-001-T50', pr: null }] },
      { queue: 1, steps: [row('alpha', 11), row('beta', 11)] },
      { queue: 1, steps: [row('alpha', 12)] },
    ];
    assert.deepEqual(
      landingBoard(view, queues, messages.en).map((l) => [l.repo, l.queues]),
      [
        ['alpha', [1, 2]],
        ['beta', [1]],
      ],
    );
    assert.deepEqual(landingBoard(view, [], messages.en)[0]!.queues, []);
  });

  // The approved drawing (docs/design/river-v2/matrix-1440.png, owner 2026-12-22).
  it('puts the train nearest landing first, whatever the order of the lists', async () => {
    const view = await read(
      { alpha: [pr(102, { headRefName: 'train/12' }), pr(101, { headRefName: 'train/11' }), pr(12), pr(11)] },
      { alpha: [11, 12] },
    );
    assert.deepEqual(
      landingBoard(view, [], messages.en)[0]!.trains.map((x) => x.number),
      [101, 102],
    );
  });

  it('shows a train in flight with no lander reported, and nothing for a repository with neither', async () => {
    const view = await read({ alpha: [pr(101, { headRefName: 'train/11' }), pr(11)], beta: [pr(21)] }, {});
    assert.deepEqual(
      landingBoard(view, [], messages.en).map((l) => [l.repo, l.waiting.length, l.trains.length]),
      [['alpha', 0, 1]],
    );
  });

  it('says which queue each PR came from, waiting or in a train', async () => {
    const view = await read(
      { alpha: [pr(101, { headRefName: 'train/11' }), pr(11), pr(12), pr(13)], beta: [pr(12)] },
      { alpha: [11, 12, 13] },
    );
    const queues = [
      { queue: 2, steps: [row('alpha', 11), row('alpha', 12), row('beta', 13)] },
      { queue: 1, steps: [row('alpha', 12)] },
    ];
    const [alpha] = landingBoard(view, queues, messages.en);
    assert.deepEqual(
      [...alpha!.queuesOf],
      [
        [11, [2]],
        [12, [1, 2]],
        [13, []],
      ],
    );
  });

  it('always says why there is no train: checks still running, a train to come, or no PR ready', async () => {
    const why = async (prs: object[], held: number[]) =>
      landingBoard(await read({ alpha: prs }, { alpha: held }), [], messages.en)[0]!.noTrainReason;
    const checks = { statusCheckRollup: RUNNING };
    assert.equal(await why([pr(11, checks), pr(12, checks), pr(13)], [11, 12, 13]), '2 PRs wait for their checks');
    assert.equal(await why([pr(11), pr(12, { isDraft: true })], [11, 12]), 'the lander is making it');
    assert.equal(await why([pr(11, { isDraft: true })], [11]), 'no PR is ready to land');
    assert.equal(await why([pr(11, { reviewDecision: 'REVIEW_REQUIRED' })], [11]), 'no PR is ready to land');
  });
});
