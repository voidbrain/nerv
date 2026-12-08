// F-184-T09: one reader each for in-progress steps (inProgress / runningStepIds) and owner paste texts (pasteTexts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inProgress, pasteTexts, readWorkGraphAnswer, runningStepIds } from '../src/live-index.ts';
import { buildAgenda, pasteTexts as agendaPasteTexts } from '../src/agenda.ts';
import { kanbanColumn } from '../web/src/work-graph-layout.ts';

describe('F-184-T09 unified inProgress, runningStepIds and pasteTexts readers', () => {
  it('kanbanColumn and buildAgenda agree through inProgress and runningStepIds', () => {
    const { nodes } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Running step',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'alpha:F-001-T02',
          repo: 'alpha',
          stepId: 'F-001-T02',
          parent: 'F-001',
          kind: 'step',
          title: 'Claimed step',
          state: 'available',
          claim: { owner: 'claude', branch: 'feat/x', since: '2026-12-07', expires: null },
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'alpha:F-001-T03',
          repo: 'alpha',
          stepId: 'F-001-T03',
          parent: 'F-001',
          kind: 'step',
          title: 'Open PR step',
          state: 'available',
          prs: [{ number: 99, state: 'open', url: 'https://github.com/example/alpha/pull/99' }],
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'alpha:F-001-T04',
          repo: 'alpha',
          stepId: 'F-001-T04',
          parent: 'F-001',
          kind: 'step',
          title: 'Next available step',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
        },
      ],
      edges: [],
    });
    const jobs = [
      {
        jobId: 'j1',
        repoId: 'alpha',
        stepId: 'F-001-T01',
        agent: 'claude',
        state: 'running' as const,
        started: '2026-12-07T08:00:00Z',
        title: 'Run',
        branch: null,
        prUrl: null,
        ended: null,
        summary: null,
        worktreeJob: '',
        model: null,
      },
    ];
    const running = runningStepIds(jobs);
    assert.deepEqual([...running], ['alpha:F-001-T01']);
    assert.equal(inProgress(nodes[0]!, running), true);
    assert.equal(inProgress(nodes[1]!, running), true);
    assert.equal(inProgress(nodes[2]!, running), true);
    assert.equal(inProgress(nodes[3]!, running), false);

    assert.equal(kanbanColumn(nodes[0]!, running), 'progress');
    assert.equal(kanbanColumn(nodes[1]!, running), 'progress');
    assert.equal(kanbanColumn(nodes[2]!, running), 'pr');
    assert.equal(kanbanColumn(nodes[3]!, running), 'planned');

    const agenda = buildAgenda({ day: '2026-12-07', nodes, merged: [], jobs });
    assert.deepEqual(
      agenda.next.map((s) => s.id),
      ['alpha:F-001-T04'],
    );
  });

  it('pasteTexts is the single reader shared by live-index and agenda', () => {
    assert.equal(agendaPasteTexts, pasteTexts);
    assert.deepEqual(
      pasteTexts(JSON.stringify({ acceptance: ['Run `nerv update` then `nerv doctor`', 'Repeat `nerv update`'] })),
      ['nerv update', 'nerv doctor'],
    );
  });
});
