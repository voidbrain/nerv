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
const read = async (row: object, kind?: ReviewClass) => {
  const reader = new LandingZoneReader(
    () => JSON.stringify([row]),
    () => Date.parse('2030-01-07T09:00:00Z'),
    () => ({ prs: [17], since: '2030-01-07T08:30:00Z' }),
    undefined,
    (repo, n) => (repo === 'beta' && n === 17 ? kind : undefined),
  );
  const view = await reader.read({ allowlist: () => ['beta'], solution: async () => ['beta'] });
  assert.equal(view.state, 'ready');
  return view as Extract<LandingZoneView, { state: 'ready' }>;
};
const reviewed = async (row: object, kind?: ReviewClass) => (await read(row, kind)).prs[0]!.reviewed;

describe('F-241-T03 where a PR stands with its review', () => {
  it('approved on its head, out of date once the head moved, else needed when its class asks for one', async () => {
    assert.equal(await reviewed(pr({ comments: [say('APPROVE')] }), 'design'), 'approved');
    assert.equal(await reviewed(pr({ comments: [say('APPROVE', OLD)] }), 'design'), 'outdated');
    assert.equal(await reviewed(pr({ comments: [say('CHANGES', OLD)] }), 'design'), 'outdated');
    assert.equal(await reviewed(pr({ comments: [say('APPROVE', OLD), say('APPROVE')] })), 'approved');
    for (const kind of ['quick', 'design', 'security'] as const) assert.equal(await reviewed(pr(), kind), 'needed');
  });
  it('F-241-T05: an approval on an earlier head holds when every later commit is a merge of main, else it is out of date', async () => {
    const commit = (oid: string, messageHeadline: string) => ({ oid, messageHeadline });
    const merge = (oid: string) => commit(oid, "Merge branch 'main' into coding/job-17");
    const first = commit(OLD, 'feat: invented change');
    const approved = [say('APPROVE', OLD)];
    assert.equal(await reviewed(pr({ comments: approved, commits: [first, merge(HEAD)] }), 'design'), 'approved');
    const mid = 'c'.repeat(40);
    const twoMerges = [first, merge(mid), merge(HEAD)];
    assert.equal(await reviewed(pr({ comments: approved, commits: twoMerges }), 'design'), 'approved');
    const other = [first, merge(mid), commit(HEAD, 'fix: another change')];
    assert.equal(await reviewed(pr({ comments: approved, commits: other }), 'design'), 'outdated');
    const branchMerge = [first, commit(HEAD, "Merge branch 'feature' into coding/job-17")];
    assert.equal(await reviewed(pr({ comments: approved, commits: branchMerge }), 'design'), 'outdated');
    // the approved head is not among the commits, or no commits are known: no exception
    assert.equal(await reviewed(pr({ comments: approved, commits: [merge(HEAD)] }), 'design'), 'outdated');
    assert.equal(await reviewed(pr({ comments: approved }), 'design'), 'outdated');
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
