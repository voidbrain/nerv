// F-193-T01 (docs/decisions/specialist-orchestration.md §1 and §3): a plan of pieces is validated before anything runs:
// its size, its dependency depth, no cycles or unknown ids, no nested plans, each refusal with its named error.
// Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlanError, validatePlan } from '../src/orchestration-plan.ts';

const piece = (id: string, dependsOn: string[] = [], over: Record<string, unknown> = {}) => ({
  id,
  goal: `Invented goal ${id}`,
  dependsOn,
  items: [`item:${id}`],
  domain: 'code',
  ...over,
});
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof PlanError, String(e));
    return e.code;
  }
  assert.fail('the plan was not refused');
};

describe('F-193-T01: plan validation', () => {
  it('takes a plan of pieces within the limits, in its order', () => {
    const plan = validatePlan({ pieces: [piece('a'), piece('b', ['a']), piece('c', ['a', 'b'])] });
    assert.deepEqual(
      plan.pieces.map((p) => [p.id, p.dependsOn]),
      [
        ['a', []],
        ['b', ['a']],
        ['c', ['a', 'b']],
      ],
    );
  });

  it('refuses more than 8 pieces by default, and more than 16 whatever the limit says', () => {
    const many = (n: number) => ({ pieces: Array.from({ length: n }, (_, i) => piece(`p${i}`)) });
    assert.equal(validatePlan(many(8)).pieces.length, 8);
    assert.equal(
      code(() => validatePlan(many(9))),
      'plan_chunk_limit_exceeded',
    );
    assert.equal(validatePlan(many(16), { maxChunksPerRun: 16 }).pieces.length, 16);
    assert.throws(() => validatePlan(many(1), { maxChunksPerRun: 17 }), /16/);
  });

  it('refuses a chain deeper than 4 by default, and a limit over 6', () => {
    const chain = (n: number) => ({
      pieces: Array.from({ length: n }, (_, i) => piece(`p${i}`, i ? [`p${i - 1}`] : [])),
    });
    // Five pieces in a chain are four dependencies deep.
    assert.equal(validatePlan(chain(5)).pieces.length, 5);
    assert.equal(
      code(() => validatePlan(chain(6))),
      'plan_depth_limit_exceeded',
    );
    assert.equal(validatePlan(chain(7), { maxDependencyDepth: 6 }).pieces.length, 7);
    assert.throws(() => validatePlan(chain(1), { maxDependencyDepth: 7 }), /6/);
  });

  it('refuses a cycle, an unknown or repeated id, a piece depending on itself, and a nested plan', () => {
    for (const bad of [
      { pieces: [piece('a', ['b']), piece('b', ['a'])] },
      { pieces: [piece('a', ['a'])] },
      { pieces: [piece('a', ['zz'])] },
      { pieces: [piece('a'), piece('a')] },
      { pieces: [piece('a', [], { pieces: [piece('x')] })] },
      { pieces: [piece('a', [], { plan: { pieces: [] } })] },
    ])
      assert.equal(
        code(() => validatePlan(bad)),
        'invalid_plan_dag',
        JSON.stringify(bad),
      );
  });

  it('refuses a plan that is not a list of well-formed pieces', () => {
    for (const bad of [
      null,
      [],
      { pieces: [] },
      { pieces: 'a' },
      { pieces: [piece('a')], other: 1 },
      { pieces: [{ ...piece('a'), goal: '' }] },
      { pieces: [{ ...piece('a'), id: 'has space' }] },
      { pieces: [{ ...piece('a'), items: 'x' }] },
      { pieces: [{ ...piece('a'), domain: 3 }] },
      { pieces: [{ ...piece('a'), dependsOn: 'b' }] },
    ])
      assert.equal(
        code(() => validatePlan(bad)),
        'invalid_plan',
        JSON.stringify(bad),
      );
  });
});
