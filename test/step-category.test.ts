// F-164-T03: each work_graph step carries its category (project-harness F-127), whether an agent can start it now and
// the active claim on it (coordinator F-033-T30). NERV reads them with a fallback for an index that does not send them:
// owner checks, purchases and hardware are the owner's to-dos, night runs and evaluations are never an agent's next
// step, and a claimed step is in progress. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildAgenda } from '../src/agenda.ts';
import { agentCanStart, inProgress, isOwnersStep, readWorkGraphAnswer } from '../src/live-index.ts';
import { kanbanColumn } from '../web/src/work-graph-layout.ts';

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  repo: id.split(':')[0],
  parent: id.split(':')[1]!.slice(0, 5),
  title: `Invented ${id}`,
  state: 'available',
  areas: ['core'],
  remainingHours: 1,
  ...extra,
});
const claim = {
  owner: 'agent-a',
  branch: 'feat/x',
  since: '2026-12-07T08:00:00Z',
  // B-265: an expired lease is no longer in progress; this fixture's claim stands for a live one.
  expires: null,
};
const { nodes } = readWorkGraphAnswer({
  version: 1,
  nodes: [
    step('alpha:F-001-T01', { placement: 1, category: 'night-run', agentReady: false }),
    step('alpha:F-001-T02', { placement: 2, category: 'owner-check', agentReady: false, lane: 'owner' }),
    step('alpha:F-001-T03', { placement: 3, category: 'code', agentReady: true, claim }),
    step('alpha:F-001-T04', { placement: 4, category: 'docs', agentReady: true }),
    step('alpha:F-001-T05', { placement: 5, category: 'gardening', agentReady: 'yes', claim: { owner: 7 } }),
    // An index from before coordinator F-033-T30: no category, no agentReady, no claim.
    step('beta:F-002-T01', { placement: 6 }),
    step('beta:F-002-T02', { placement: 7, ownerKind: 'decision' }),
  ],
  edges: [],
});
const at = (id: string) => nodes.find((n) => n.id === id)!;

describe('F-164-T03: category, agent-ready and claim per step', () => {
  it('reads category, agentReady and claim, and refuses what it does not know', () => {
    assert.equal(at('alpha:F-001-T03').category, 'code');
    assert.equal(at('alpha:F-001-T03').agentReady, true);
    assert.deepEqual(at('alpha:F-001-T03').claim, claim);
    assert.equal(at('alpha:F-001-T05').category, null, 'an unknown category');
    assert.equal(at('alpha:F-001-T05').agentReady, null, 'not a boolean');
    assert.equal(at('alpha:F-001-T05').claim, null, 'a claim without an owner name');
    assert.equal(at('beta:F-002-T01').category, null);
    assert.equal(at('beta:F-002-T01').agentReady, null);
    assert.equal(at('beta:F-002-T01').claim, null);
  });

  it('an agent can start what the coordinator says, else an available step that is not the owner’s', () => {
    assert.equal(agentCanStart(at('alpha:F-001-T01')), false, 'a night run');
    assert.equal(agentCanStart(at('alpha:F-001-T02')), false, 'an owner check');
    assert.equal(agentCanStart(at('alpha:F-001-T04')), true);
    assert.equal(agentCanStart(at('beta:F-002-T01')), true, 'fallback: available, not the owner’s');
    assert.equal(agentCanStart(at('beta:F-002-T02')), false, 'fallback: the owner’s decision');
  });

  it('owner checks, purchases and hardware are the owner’s, even with no owner kind', () => {
    assert.equal(isOwnersStep(at('alpha:F-001-T02')), true);
    assert.equal(isOwnersStep(at('beta:F-002-T02')), true);
    assert.equal(isOwnersStep(at('alpha:F-001-T04')), false);
    assert.equal(isOwnersStep(at('alpha:F-001-T01')), false, 'a night run is no one’s to-do');
  });

  it('a claimed step, a running job or an open PR is in progress', () => {
    assert.equal(inProgress(at('alpha:F-001-T03'), new Set()), true, 'claimed');
    assert.equal(inProgress(at('alpha:F-001-T04'), new Set(['alpha:F-001-T04'])), true, 'a job runs it');
    assert.equal(
      inProgress({ ...at('alpha:F-001-T04'), prs: [{ number: 3, state: 'open', ci: null }] }, new Set()),
      true,
    );
    assert.equal(inProgress(at('alpha:F-001-T04'), new Set()), false);
    assert.equal(kanbanColumn(at('alpha:F-001-T03'), new Set()), 'progress', 'Kanban: a claim is In progress');
  });

  it('the agenda lists owner checks as to-dos and never gives a night run as an agent’s next step', () => {
    const a = buildAgenda({ day: '2026-12-07', nodes, merged: null, jobs: [] });
    assert.deepEqual(
      a.todo.map((s) => s.id),
      ['alpha:F-001-T02', 'beta:F-002-T02'],
    );
    // alpha: T01 is a night run, T02 the owner's, T03 claimed (in progress): T04 is next.
    assert.deepEqual(
      a.next.map((s) => s.id),
      ['alpha:F-001-T04', 'beta:F-002-T01'],
    );
  });
});
