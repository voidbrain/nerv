// F-185-T28: the card menu's Suggest runner item: a loader, then the runner with its coding cases; disabled with its
// reason when there is no candidate or no Gauntlet run; a check linking the card once posted; an error beside it.
// Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { suggestMenuItems, suggestStateOf, type SuggestWords } from '../src/runner-suggest-menu.ts';

const t: SuggestWords = {
  wgMenuSuggestRunner: 'Suggest runner',
  wgSuggestLoading: 'Suggest runner …',
  wgSuggestReady: 'Suggest: {runner} ({n}/{m} coding cases)',
  wgSuggestAlready: 'Suggest: {runner} · already set',
  wgSuggestNoRuns: 'Suggest runner · No Gauntlet runs yet',
  wgSuggestRunPack: 'Run the coding pack ↗',
  wgSuggestNone: 'Suggest runner · no runner passes the coding pack',
  wgSuggestPosting: 'Posting the card …',
  wgSuggestPosted: '✓ Card posted · open',
  wgSuggestError: '⚠ {message}',
};
const runners = ['alpha:F-001-T01', 'alpha:F-001-T02'].map((ref) => ({ ref, runner: 'claude', evidence: 'e' }));

describe('F-185-T28 Suggest runner in the card menu', () => {
  it('an answer leaves out the steps that already have the runner; all of them is already', () => {
    const answer = { ok: true as const, runners, passed: 9, cases: 10 };
    const ready = suggestStateOf(answer, (ref) => (ref === 'alpha:F-001-T01' ? 'claude' : null));
    assert.deepEqual(ready, {
      state: 'ready',
      runner: 'claude',
      passed: 9,
      cases: 10,
      refs: ['alpha:F-001-T02'],
      evidence: 'e',
    });
    assert.deepEqual(suggestMenuItems(ready, t), [{ value: 'suggest', label: 'Suggest: claude (9/10 coding cases)' }]);
    assert.deepEqual(
      suggestMenuItems(
        suggestStateOf(answer, () => 'claude'),
        t,
      ),
      [{ value: 'suggest', label: 'Suggest: claude · already set', disabled: true }],
    );
  });

  it('no run disables the item with its reason and links the coding pack; no candidate disables it too', () => {
    assert.deepEqual(
      suggestMenuItems(
        suggestStateOf({ ok: false, message: 'x', noRuns: true }, () => null),
        t,
      ),
      [
        { value: 'suggest', label: 'Suggest runner · No Gauntlet runs yet', disabled: true },
        { value: 'suggest-pack', label: 'Run the coding pack ↗' },
      ],
    );
    assert.deepEqual(
      suggestMenuItems(
        suggestStateOf({ ok: false, message: 'x' }, () => null),
        t,
      ),
      [{ value: 'suggest', label: 'Suggest runner · no runner passes the coding pack', disabled: true }],
    );
  });

  it('loading and posting are disabled loaders, posted opens the card, an error sits beside a retry', () => {
    assert.deepEqual(suggestMenuItems({ state: 'loading' }, t), [
      { value: 'suggest', label: 'Suggest runner …', disabled: true },
    ]);
    assert.deepEqual(suggestMenuItems({ state: 'posting' }, t), [
      { value: 'suggest', label: 'Posting the card …', disabled: true },
    ]);
    assert.deepEqual(suggestMenuItems({ state: 'posted' }, t), [
      { value: 'suggest-open', label: '✓ Card posted · open' },
    ]);
    assert.deepEqual(suggestMenuItems({ state: 'error', message: 'offline' }, t), [
      { value: 'suggest-retry', label: 'Suggest runner' },
      { value: 'suggest-error', label: '⚠ offline', disabled: true },
    ]);
  });
});
