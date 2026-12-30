// F-185-T17: a batch is sized to what one agent finishes in one context, measured from past batches' reports.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { messages } from '../web/src/i18n.ts';
import { batchBudgetText } from '../src/queue-page-words.ts';
import { BATCH_HOURS } from '../src/queues.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');
const REPORT = 'Landed: x\nFailed: none\nWaiting on the owner: none\nNext batch: y';

function node(id: string, placement: number, agentHours = 1): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:${stepId.slice(0, 5)}`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement,
    ownerKind: null,
    remainingHours: agentHours,
    agentHours,
    ownerHours: null,
    estimate: 1,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

/** Freezes, settles and reports one batch of Q-01 with its hours done and whether the context ran out. */
function ran(q: QueueStore, steps: string[], effort: { hours: number; contextOut: boolean }, skip = false): void {
  q.freeze(1, steps, at);
  steps.forEach((s, i) =>
    q.progress(1, s, skip && i === 0 ? { state: 'skipped', note: 'blocked' } : { state: 'done', pr: 1 }, at),
  );
  q.sweep(1, 'done', '#2', at);
  q.report(1, REPORT, at, effort);
}

describe('F-185-T17 the batch budget', () => {
  it('is the default until a report records its hours, then the median of the last batches that ran out of context or finished (skipped steps count as finished)', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.deepEqual(q.budget(1), { hours: BATCH_HOURS, batches: [] });
    ran(q, ['a:F-001-T01', 'a:F-001-T02'], { hours: 3, contextOut: true });
    ran(q, ['a:F-001-T03'], { hours: 5, contextOut: false });
    // Review of #1799 (deliberate change): a batch whose every step is done or skipped finished, and counts.
    ran(q, ['a:F-001-T04', 'a:F-001-T05'], { hours: 20, contextOut: false }, true);
    ran(q, ['a:F-001-T06', 'a:F-001-T07'], { hours: 4, contextOut: true }, true);
    assert.deepEqual(q.budget(1), { hours: 4.5, batches: [4, 20, 5, 3] });
    assert.deepEqual(q.effort(1, 1), { hours: 3, contextOut: true });
    assert.equal(q.effort(1, 9), null);
    assert.deepEqual(q.budget(2), { hours: BATCH_HOURS, batches: [] }, 'per queue');
    for (const bad of [0, -1, 25, Number.NaN])
      assert.throws(() => q.report(1, REPORT, at, { hours: bad, contextOut: false }), /hours done/);
    assert.throws(() => q.report(1, REPORT, at, { hours: 2, contextOut: 'yes' as unknown as boolean }), /context/);
  });

  it('the freeze stops at the budget, and a step bigger than the budget still freezes alone', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    ran(q, ['a:F-001-T01'], { hours: 3, contextOut: true });
    ran(q, ['a:F-001-T02'], { hours: 4, contextOut: true });
    ran(q, ['a:F-001-T03'], { hours: 5, contextOut: true });
    const nodes = [1, 2, 3, 4].map((i) => node(`a:F-002-T0${i}`, i, 1.5));
    // Budget 4 h: 1.5 + 1.5 = 3; a third step would make 4.5.
    assert.deepEqual(
      q.next(1, nodes, at).batch!.steps.map((s) => s.step),
      ['a:F-002-T01', 'a:F-002-T02'],
    );
    const r = new QueueStore(new DatabaseSync(':memory:'));
    ran(r, ['a:F-001-T01'], { hours: 2, contextOut: true });
    const big = [node('a:F-003-T01', 1, 9), node('a:F-003-T02', 2, 1)];
    assert.deepEqual(
      r.next(1, big, at).batch!.steps.map((s) => s.step),
      ['a:F-003-T01'],
    );
  });

  it('says the budget and its basis in Italian and English', () => {
    assert.equal(
      batchBudgetText({ hours: 4, batches: [4, 5, 3] }, 'Q-01', messages.en),
      'Q-01 batch: up to 4 agent hours, the median of the hours done in its last measured batches (4; 5; 3)',
    );
    assert.equal(
      batchBudgetText({ hours: 4.5, batches: [4.5] }, 'Q-01', messages.it),
      'Lotto di Q-01: fino a 4,5 ore agente, la mediana delle ore fatte nei suoi ultimi lotti misurati (4,5)',
    );
    assert.equal(
      batchBudgetText({ hours: BATCH_HOURS, batches: [] }, 'Q-02', messages.en),
      'Q-02 batch: up to 6 agent hours, the default until a batch report records its hours done',
    );
    assert.equal(
      batchBudgetText({ hours: BATCH_HOURS, batches: [] }, 'Q-02', messages.it),
      'Lotto di Q-02: fino a 6 ore agente, il valore predefinito finché un resoconto non registra le ore fatte',
    );
  });
});
