// F-191-T08 (docs/design/F-191-T02.md, build part 4): the buttons an open PR offers and the one result said beside
// them. Land, Add to train, Update from main and Rerun failed check; a conflict offers Send to an agent instead of Land
// and Update, never an automatic resolution. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { conflictPrompt, prButtons, prWord } from '../src/pr-buttons.ts';
import type { PrState } from '../src/pr-state.ts';
import type { LandingTrainView } from '../src/landing-zone.ts';

const pr = (extra: Partial<PrState> = {}): PrState => ({
  repo: 'alpha',
  pr: 12,
  state: 'open',
  draft: false,
  fork: false,
  mergeable: 'mergeable',
  mergeState: 'clean',
  head: 'a'.repeat(40),
  base: 'main',
  headBranch: 'feature/x',
  headOwner: 'owner',
  checks: 'passed',
  failed: [],
  status: 'green',
  ...extra,
});
const train = (members: number[], extra: Partial<LandingTrainView> = {}): LandingTrainView => ({
  repo: 'alpha',
  number: 30,
  members,
  checks: 'running',
  failed: [],
  landed: false,
  mergedAt: null,
  startedAt: null,
  prs: [],
  ...extra,
});

describe('F-191-T08 the buttons of a PR', () => {
  it('a green, pending or behind PR: Land, Add to train and Update from main', () => {
    for (const status of ['green', 'pending', 'behind'] as const)
      assert.deepEqual(prButtons(pr({ status })), ['land', 'train', 'update'], status);
  });
  it('a failed check: Rerun failed check and Update, never Land', () => {
    assert.deepEqual(prButtons(pr({ status: 'failed', checks: 'failed', failed: ['lint'] })), ['update', 'rerun']);
  });
  it('a conflict: Send to an agent instead of Land and Update, Rerun beside it when a check failed', () => {
    assert.deepEqual(prButtons(pr({ status: 'conflict', mergeable: 'conflicting' })), ['agent']);
    assert.deepEqual(prButtons(pr({ status: 'conflict', mergeable: 'conflicting', checks: 'failed' })), [
      'agent',
      'rerun',
    ]);
  });
  it('a merged, closed, draft or fork PR: no buttons', () => {
    for (const status of ['merged', 'closed', 'draft', 'fork'] as const)
      assert.deepEqual(prButtons(pr({ status })), [], status);
  });
});

describe('F-191-T08 the result in words', () => {
  it('a card made: waiting for the approval; a refusal: stopped with its reason', () => {
    assert.deepEqual(prWord(pr(), [], { outcome: 'approval' }), { kind: 'approval' });
    assert.deepEqual(prWord(pr(), [], { outcome: 'denied', reason: 'check lint failed' }), {
      kind: 'stopped',
      reason: 'check lint failed',
    });
  });
  it('in an open train: the other PRs it lands with; landed once merged', () => {
    assert.deepEqual(prWord(pr(), [train([12, 14, 16])], null), { kind: 'train', with: [14, 16] });
    assert.deepEqual(prWord(pr(), [train([12])], null), { kind: 'landing' });
    assert.equal(prWord(pr(), [train([12, 14], { landed: true }), train([3, 4])], null), null);
    assert.deepEqual(prWord(pr({ state: 'merged', status: 'merged' }), [train([12, 14])], null), { kind: 'landed' });
  });
  it('a failed check stops it with the check named; a conflict says so', () => {
    assert.deepEqual(prWord(pr({ status: 'failed', checks: 'failed', failed: ['lint', 'test'] }), [], null), {
      kind: 'stopped',
      reason: 'lint, test',
      checks: true,
    });
    assert.deepEqual(prWord(pr({ status: 'conflict', mergeable: 'conflicting' }), [], null), { kind: 'conflict' });
    assert.equal(prWord(pr(), [], null), null);
    // Another repository's train with the same number is not this PR's.
    assert.equal(prWord(pr(), [train([12], { repo: 'beta' })], null), null);
  });
});

describe('F-191-T08 Send to an agent', () => {
  it('names the PR, its branch and base, and asks for a merge that keeps both sides, never a rebase', () => {
    const text = conflictPrompt(pr({ status: 'conflict' }));
    assert.match(text, /alpha#12/);
    assert.match(text, /feature\/x/);
    assert.match(text, /merge origin\/main into it/i);
    assert.match(text, /never push/i);
    assert.match(text, /never rebase/);
    assert.match(text, /both sides/);
  });
});
