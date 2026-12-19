import assert from 'node:assert/strict';
import test from 'node:test';
import { builtinTools } from '../src/executors.ts';
import { ballot, defaultPolicy, type Action } from '../src/policy.ts';

// B-424-T02: docs/decisions/workshop-v2.md (l.11, l.61) puts every solution PR behind the owner's Orange card.
// Casper approving at confidence 1 gives Sync Ratio 90 (0.9 write-external x 1 production x 1), which is >= 80 and
// used to grant these tools on their own.
const CARD_TOOLS = [
  'solution.positions_pr',
  'solution.area_edit_pr',
  'solution.notes_pr',
  'solution.new_record_pr',
] as const;

for (const name of CARD_TOOLS) {
  test(`${name} waits for the owner's card at Sync Ratio 90`, () => {
    const tool = builtinTools.find((t) => t.name === name);
    const action: Action = { tool: name, args: {}, trust: 'trusted', stage: 'production', cost: 0 };
    const casper = { seat: 'casper', vote: 'approve', reason: 'ok', confidence: 1 } as const;
    const result = ballot(action, tool, defaultPolicy, 0, casper);
    assert.equal(result.sync.value, 90);
    assert.equal(result.outcome, 'approval');
    assert.equal(result.reason, 'Every call of this tool waits for the owner.');
  });
}
