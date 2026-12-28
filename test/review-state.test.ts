// F-241-T03: where a PR stands with its review, from gh's PR list and the class NERV stored when it opened the PR, through
// the Landing zone's reader to the landing board's PR line and a batch's landing line. Invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { batchLanding, landingParts } from '../src/batch-landing.ts';
import { landingBoard } from '../src/landing-board.ts';
import { LandingZoneReader, type LandingZoneView } from '../src/landing-zone.ts';
import type { ReviewClass } from '../src/review-class.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
// @ts-expect-error a plain ES module tool without types
import { buildComment } from '../tools/post-review.mjs';
import { messages } from '../web/src/i18n.ts';

const HEAD = 'b'.repeat(40);
const OLD = 'a'.repeat(40);
const say = (verdict: string, head = HEAD, by = 'OWNER') => ({
  author: { login: 'someone' },
  authorAssociation: by,
  body: buildComment({ verdict, head, kind: 'design', findings: '1. The menu closes too early.' }),
});
const pr = (extra: Record<string, unknown> = {}) => ({
  number: 17,
  title: 'Invented 17',
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: HEAD,
  headRefName: 'coding/job-17',
  mergedAt: null,
  createdAt: '2030-01-07T08:00:00Z',
  statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  reviewDecision: '',
  comments: [],
  ...extra,
});
/** GitHub's comparison of a commit with its base, as a diff; by default nothing is known of any commit. */
type Diffs = (sha: string) => string;
const unknown: Diffs = () => {
  throw new Error('gh: Not Found (HTTP 404)');
};
const read = async (row: object, kind?: ReviewClass, diffs = unknown) => {
  const reader = new LandingZoneReader(
    (args) =>
      args[0] === 'api'
        ? diffs(/^repos\/voidbrain\/beta\/compare\/main\.\.\.(\w+)$/.exec(args[1]!)![1]!)
        : JSON.stringify([row]),
    () => Date.parse('2030-01-07T09:00:00Z'),
    () => ({ prs: [17], since: '2030-01-07T08:30:00Z' }),
    undefined,
    (repo, n) => (repo === 'beta' && n === 17 ? kind : undefined),
  );
  const view = await reader.read({ allowlist: () => ['beta'], solution: async () => ['beta'] });
  assert.equal(view.state, 'ready');
  return view as Extract<LandingZoneView, { state: 'ready' }>;
};
const reviewed = async (row: object, kind?: ReviewClass, diffs?: Diffs) =>
  (await read(row, kind, diffs)).prs[0]!.reviewed;
const change = (line: string, at = 3, more = '') =>
  `diff --git a/a.ts b/a.ts\nindex 1111111..222222${at % 10} 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -${at},2 +${at},3 @@ f${at}\n one\n+${line}\n two\n${more}`;

describe('F-241-T03 where a PR stands with its review', () => {
  it('approved on its head, out of date once the head moved, else needed when its class asks for one', async () => {
    assert.equal(await reviewed(pr({ comments: [say('APPROVE')] }), 'design'), 'approved');
    assert.equal(await reviewed(pr({ comments: [say('APPROVE', OLD)] }), 'design'), 'outdated');
    assert.equal(await reviewed(pr({ comments: [say('CHANGES', OLD)] }), 'design'), 'outdated');
    assert.equal(await reviewed(pr({ comments: [say('APPROVE', OLD), say('APPROVE')] })), 'approved');
    for (const kind of ['quick', 'design', 'security'] as const) assert.equal(await reviewed(pr(), kind), 'needed');
  });
  describe('F-241-T05 an approval on an earlier head', () => {
    const commit = (oid: string, messageHeadline: string) => ({ oid, messageHeadline });
    const merge = (oid: string) => commit(oid, "Merge branch 'main' into coding/job-17");
    const first = commit(OLD, 'feat: invented change');
    const mid = 'c'.repeat(40);
    const state = (commits: object[] | undefined, diffs?: Diffs) =>
      reviewed(pr({ comments: [say('APPROVE', OLD)], ...(commits ? { commits } : {}) }), 'design', diffs);
    /** The PR's own change at the approved commit and at its head. */
    const both =
      (approved: string, head: string): Diffs =>
      (sha) =>
        sha === OLD ? approved : head;

    it('holds when every later commit is a merge of main and the PR changes the same lines', async () => {
      const same = both(change('mine', 3), change('mine', 40));
      assert.equal(await state([first, merge(HEAD)], same), 'approved');
      assert.equal(await state([first, merge(mid), merge(HEAD)], same), 'approved');
    });

    it('is out of date when a "merge" also changes something: an edit, a file, a conflict resolved by hand, a picture', async () => {
      const picture = (id: string) =>
        change(
          'mine',
          3,
          `diff --git a/p.png b/p.png\nindex 1..${id} 100644\nBinary files a/p.png and b/p.png differ\n`,
        );
      for (const [before, after] of [
        [change('mine'), change('mine, then more')],
        [change('mine'), change('mine', 3, 'diff --git a/evil.ts b/evil.ts\nnew file mode 100644\n')],
        [change('mine'), ''],
        [picture('2'), picture('3')],
        ['', ''],
      ] as const)
        assert.equal(await state([first, merge(HEAD)], both(before, after)), 'outdated');
    });

    it('is out of date when GitHub does not say, and with any other commit, another branch, an unknown head or no commits', async () => {
      const same = both(change('mine'), change('mine'));
      assert.equal(await state([first, merge(HEAD)]), 'outdated');
      assert.equal(await state([first, merge(mid), commit(HEAD, 'fix: another change')], same), 'outdated');
      assert.equal(await state([first, commit(HEAD, "Merge branch 'feature' into coding/job-17")], same), 'outdated');
      assert.equal(await state([merge(HEAD)], same), 'outdated', 'a force-push took the approved commit away');
      assert.equal(await state(undefined, same), 'outdated');
    });
  });
  it('says nothing of a PR that needs none, whose class is not known, that was sent back, or that is no longer open', async () => {
    assert.equal(await reviewed(pr(), 'none'), undefined);
    assert.equal(await reviewed(pr()), undefined);
    const back = (await read(pr({ comments: [say('CHANGES')] }), 'design')).prs[0]!;
    assert.deepEqual([back.reviewed, !!back.sentBack], [undefined, true]);
    assert.equal(await reviewed(pr({ state: 'MERGED', comments: [say('APPROVE')] }), 'design'), undefined);
  });
  it('hears only the repository’s own account, and GitHub’s own decision', async () => {
    assert.equal(await reviewed(pr({ comments: [say('APPROVE', HEAD, 'NONE')] }), 'design'), 'needed');
    assert.equal(await reviewed(pr({ reviewDecision: 'APPROVED' }), 'design'), 'approved');
    assert.equal(await reviewed(pr({ reviewDecision: 'REVIEW_REQUIRED' })), 'needed');
    assert.equal(await reviewed(pr({ reviewDecision: 'APPROVED', comments: [say('APPROVE', OLD)] })), 'outdated');
  });
  it('a list cut at 100 comments may miss the newest verdict: it says nothing', async () => {
    const comments = [say('APPROVE'), ...Array.from({ length: 99 }, () => ({ body: 'x', authorAssociation: 'NONE' }))];
    assert.equal(await reviewed(pr({ comments }), 'design'), undefined);
  });

  it('the landing board says it on the PR’s line, beside checks still running', async () => {
    const running = { statusCheckRollup: [{ name: 'unit', status: 'IN_PROGRESS' }] };
    const why = async (row: object, language: 'en' | 'it', kind: ReviewClass = 'design') =>
      landingBoard(await read(row, kind), [], messages[language])[0]!.waiting.map((w) => [w.why, w.state])[0];
    assert.deepEqual(await why(pr({ comments: [say('APPROVE')] }), 'en'), ['approved ✓', 'waiting']);
    assert.deepEqual(await why(pr({ comments: [say('APPROVE')] }), 'it'), ['approvata ✓', 'waiting']);
    assert.deepEqual(await why(pr({ comments: [say('APPROVE', OLD)] }), 'en'), ['review out of date', 'waiting']);
    assert.deepEqual(await why(pr({ comments: [say('APPROVE', OLD)] }), 'it'), ['revisione superata', 'waiting']);
    assert.deepEqual(await why(pr(), 'en'), ['needs review', 'waiting']);
    assert.deepEqual(await why(pr(), 'it'), ['da rivedere', 'waiting']);
    assert.deepEqual(await why(pr(), 'en', 'none'), ['ready', 'waiting']);
    assert.deepEqual(await why(pr({ ...running, comments: [say('APPROVE')] }), 'en'), [
      'checks 0/1 · approved ✓',
      'running',
    ]);
    assert.deepEqual(await why(pr({ comments: [say('CHANGES')] }), 'en'), ['changes requested', 'sent-back']);
  });

  it('a batch’s landing line counts approved, out of date and sent back apart from what waits for review', async () => {
    const line = async (row: object, language: 'en' | 'it') => {
      const t = messages[language];
      const l = batchLanding([{ step: 'beta:F-001-T01', state: 'done', pr: 17 }], (await read(row, 'design')).prs)!;
      return landingParts(l, {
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
      });
    };
    assert.deepEqual(await line(pr({ comments: [say('APPROVE')] }), 'en'), ['1 approved ✓']);
    assert.deepEqual(await line(pr({ comments: [say('APPROVE')] }), 'it'), ['1 approvata ✓']);
    assert.deepEqual(await line(pr({ comments: [say('APPROVE', OLD)] }), 'en'), ['1 review out of date ⏳']);
    assert.deepEqual(await line(pr({ comments: [say('APPROVE', OLD)] }), 'it'), ['1 con revisione superata ⏳']);
    assert.deepEqual(await line(pr(), 'en'), ['1 waiting for review']);
    // A PR sent back with its checks passed waited "for review" before.
    assert.deepEqual(await line(pr({ comments: [say('CHANGES')] }), 'en'), ['1 sent back ✋']);
  });

  it('the class comes from what NERV stored when it opened the PR', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-review-state-'));
    const path = join(home, 'nerv.sqlite');
    const store = new Store(path);
    const runtime = new Runtime(path);
    try {
      store.prThreads.watch('https://github.com/voidbrain/beta/pull/17', 'security');
      assert.equal(runtime.prReviewClass('beta', 17), 'security');
      assert.equal(runtime.prReviewClass('beta', 18), undefined);
      assert.equal(runtime.prReviewClass('alpha', 17), undefined);
    } finally {
      runtime.close();
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
