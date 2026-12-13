// F-185-T03: a runner proposed from evidence: the F-155 selector over the Gauntlet `coding` pack picks the cheapest
// model passing at the owner's threshold, and its route names the runner. It writes nothing: the owner's card does.
// Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRunnerSuggestRequest, suggestRunners } from '../src/step-runner.ts';
import type { ChoiceCandidate, LedgerRow } from '../src/pilot-model-choice.ts';

const NOW = '2026-12-13T10:00:00.000Z';
const local: ChoiceCandidate = { model: 'coder:30b', route: 'local', digest: 'coder:30b', paramsMillions: 30 };
const claude: ChoiceCandidate = {
  model: 'claude-sonnet-5-5',
  route: 'cloud',
  digest: 'claude-sonnet-5-5',
  price: { model: 'claude-sonnet-5-5', route: 'cloud', input: 3, output: 15 } as ChoiceCandidate['price'],
};
const other: ChoiceCandidate = {
  model: 'other-cloud',
  route: 'cloud',
  digest: 'other-cloud',
  price: { model: 'other-cloud', route: 'cloud', input: 1, output: 1 } as ChoiceCandidate['price'],
};
const runs = (digest: string, passed: number, failed: number, finished = '2026-12-10T08:00:00.000Z'): LedgerRow[] => [
  ...Array.from({ length: passed }, () => ({ pack: 'coding', status: 'passed', finished, modelDigest: digest })),
  ...Array.from({ length: failed }, () => ({ pack: 'coding', status: 'failed', finished, modelDigest: digest })),
];
const refs = ['alpha:F-001-T01', 'alpha:F-001-T02'];
const base = { threshold: 0.8, maxAgeDays: 30, now: NOW };

describe('F-185-T03 a runner proposed from the coding pack', () => {
  it('a local model passing proposes opencode-local for every step, with the evidence line', () => {
    const out = suggestRunners(refs, { ...base, candidates: [local, claude], entries: runs('coder:30b', 9, 1) });
    assert.ok(out.ok);
    const evidence = 'coding pack: coder:30b 0.90, 2026-12-10, F-155 table; one pack for every step until F-185-T25';
    assert.deepEqual(out.runners, [
      { ref: 'alpha:F-001-T01', runner: 'opencode-local', evidence },
      { ref: 'alpha:F-001-T02', runner: 'opencode-local', evidence },
    ]);
  });

  it('only a Claude model passing proposes claude; another cloud winner proposes nothing and says why', () => {
    const c = suggestRunners(refs.slice(0, 1), {
      ...base,
      candidates: [local, claude],
      entries: [...runs('coder:30b', 1, 9), ...runs('claude-sonnet-5-5', 10, 0)],
    });
    assert.ok(c.ok);
    assert.equal(c.runners[0]!.runner, 'claude');
    assert.match(c.runners[0]!.evidence, /^coding pack: claude-sonnet-5-5 1\.00, 2026-12-10/);
    const o = suggestRunners(refs, { ...base, candidates: [other], entries: runs('other-cloud', 10, 0) });
    assert.deepEqual(o, { ok: false, message: 'other-cloud passes the coding pack, but no runner runs it.' });
  });

  it('nothing passing proposes nothing with the reason; a run older than the age limit is not evidence', () => {
    const none = suggestRunners(refs, { ...base, candidates: [local], entries: runs('coder:30b', 1, 9) });
    assert.equal(none.ok, false);
    assert.match(
      !none.ok ? none.message : '',
      /^No runner to propose: no candidate passes coding at 80% — coder:30b: 1\/10 passes/,
    );
    const old = suggestRunners(refs, {
      ...base,
      candidates: [local],
      entries: runs('coder:30b', 10, 0, '2026-11-01T08:00:00.000Z'),
    });
    assert.equal(old.ok, false);
    assert.match(!old.ok ? old.message : '', /coder:30b: stale ledger entry/);
  });

  it('takes 1 to 50 distinct step refs and refuses anything else', () => {
    assert.deepEqual(parseRunnerSuggestRequest({ refs }), { refs });
    for (const bad of [{ refs: [] }, { refs: ['alpha:F-001'] }, { refs: [refs[0], refs[0]] }, { refs, x: 1 }, null])
      assert.throws(() => parseRunnerSuggestRequest(bad), Error);
  });
});
