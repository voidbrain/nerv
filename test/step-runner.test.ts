// F-185-T03: a step's runner, written into its task file in its own repository through a PR behind the owner's card.
// Unit tests for the edit, the request check and the gate; the join lives in test/solution-order.test.ts. Neutral
// invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRunnerPrRequest, withRunner } from '../src/step-runner.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';
import { builtinTools } from '../src/executors.ts';

const step = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'F-001-T01', status: 'planned', title: 'Paint the shed', ...extra }, null, 2) + '\n';

describe('F-185-T03 the runner edit', () => {
  it('sets, replaces and removes runner and keeps the rest as the work tools write it', () => {
    const set = withRunner(step(), 'codex');
    assert.equal(set, step({ runner: 'codex' }));
    assert.equal(
      withRunner(step({ runner: 'agent', areas: ['core'] }), 'claude'),
      step({ runner: 'claude', areas: ['core'] }),
    );
    assert.equal(withRunner(set, null), step());
  });

  it('refuses a closed step, an unchanged runner, an owner or night step and a file that is not a step', () => {
    assert.throws(() => withRunner(step({ status: 'closed' }), 'codex'), /closed steps keep their runner/);
    assert.throws(() => withRunner(step({ status: 'verified' }), 'codex'), /closed steps keep their runner/);
    assert.throws(() => withRunner(step({ runner: 'codex' }), 'codex'), /already codex/);
    assert.throws(() => withRunner(step(), null), /already without a runner/);
    assert.throws(() => withRunner(step({ runner: 'owner' }), 'claude'), /owner edits it by hand/);
    assert.throws(() => withRunner(step({ runner: 'night' }), null), /owner edits it by hand/);
    assert.throws(() => withRunner('[]', 'codex'), /not a step/);
  });
});

describe('F-185-T03 a runner PR request is checked', () => {
  const one = { ref: 'alpha:F-001-T01', runner: 'codex' };
  it('takes 1 to 50 distinct steps, each a known runner or null, with optional evidence', () => {
    assert.deepEqual(parseRunnerPrRequest({ runners: [one] }), { runners: [one] });
    const evidence = { ref: 'alpha:F-001-T02', runner: null, evidence: 'coding pack: m 0.9, 2026-12-10' };
    assert.deepEqual(parseRunnerPrRequest({ runners: [evidence] }), { runners: [evidence] });
  });
  it('refuses an empty list, 51 steps, a duplicate ref, a bad ref, an unknown runner and an unknown key', () => {
    for (const bad of [
      { runners: [] },
      {
        runners: Array.from({ length: 51 }, (_, i) => ({ ...one, ref: `alpha:F-001-T${String(i).padStart(2, '0')}` })),
      },
      { runners: [one, one] },
      { runners: [{ ...one, ref: 'alpha:F-001' }] },
      { runners: [{ ...one, runner: 'gemini' }] },
      { runners: [{ ...one, runner: 'owner' }] },
      { runners: [{ ...one, extra: 1 }] },
      { runners: [{ ...one, evidence: '' }] },
      { runners: [one], extra: 1 },
      null,
    ])
      assert.throws(() => parseRunnerPrRequest(bad), Error, JSON.stringify(bad)?.slice(0, 80));
  });
});

describe('F-185-T03 the gate', () => {
  it('always asks the owner on a card, even at Sync Ratio 100 with Casper approving', () => {
    const tool = builtinTools.find((t) => t.name === 'solution.runner_pr');
    assert.ok(tool, 'solution.runner_pr is registered');
    const act = {
      tool: 'solution.runner_pr',
      args: {},
      stage: 'production' as const,
      trust: 'trusted' as const,
      cost: 0,
      proactive: false,
    };
    const casper = { seat: 'casper' as const, vote: 'approve' as const, reason: 'Asked for.', confidence: 1 };
    const policy = { ...defaultPolicy, syncThreshold: 0 };
    const out = ballot(act, tool, policy, 0, casper);
    assert.deepEqual([out.pattern, out.outcome], ['orange', 'approval']);
    // A write-external tool registered without card: true is granted in the same case: the card is what holds this one.
    // (B-424-T02 deliberately put solution.notes_pr behind the card too, so the control is gmail.draft.)
    const draft = builtinTools.find((t) => t.name === 'gmail.draft');
    assert.equal(ballot({ ...act, tool: 'gmail.draft' }, draft, policy, 0, casper).outcome, 'grant');
  });
});
