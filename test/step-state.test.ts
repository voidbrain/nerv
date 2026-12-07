// F-184-T05: one step state (src/step-state.ts) and one set of words across Graph, Kanban, List, search, recap and Summary.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { stepState, stepStateWord, stepStateWords, toVerify } from '../src/step-state.ts';
import { kanbanColumn } from '../web/src/work-graph-layout.ts';
import { messages } from '../web/src/i18n.ts';

describe('F-184-T05 one step state and one set of words', () => {
  it('computes canonical stepState and agrees with kanbanColumn and toVerify', () => {
    const { nodes } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'a:F-001-T01',
          repo: 'a',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Avail',
          state: 'available',
          areas: ['c'],
          area: 'c',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'a:F-001-T02',
          repo: 'a',
          stepId: 'F-001-T02',
          parent: 'F-001',
          kind: 'step',
          title: 'Run',
          state: 'available',
          areas: ['c'],
          area: 'c',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'a:F-001-T03',
          repo: 'a',
          stepId: 'F-001-T03',
          parent: 'F-001',
          kind: 'step',
          title: 'PR',
          state: 'available',
          prs: [{ number: 5, state: 'open', url: 'https://github.com/example/a/pull/5' }],
          areas: ['c'],
          area: 'c',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'a:F-001-T04',
          repo: 'a',
          stepId: 'F-001-T04',
          parent: 'F-001',
          kind: 'step',
          title: 'Verify',
          state: 'available',
          status: 'implemented',
          areas: ['c'],
          area: 'c',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'a:F-001-T05',
          repo: 'a',
          stepId: 'F-001-T05',
          parent: 'F-001',
          kind: 'step',
          title: 'Blocked',
          state: 'blocked',
          areas: ['c'],
          area: 'c',
          remainingHours: 1,
          dependsOn: [],
        },
        {
          id: 'a:F-001-T06',
          repo: 'a',
          stepId: 'F-001-T06',
          parent: 'F-001',
          kind: 'step',
          title: 'Done',
          state: 'done',
          areas: ['c'],
          area: 'c',
          remainingHours: 0,
          dependsOn: [],
        },
      ],
      edges: [],
    });
    const running = new Set(['a:F-001-T02']);
    assert.equal(stepState(nodes[0]!, running), 'available');
    assert.equal(stepState(nodes[1]!, running), 'progress');
    assert.equal(stepState(nodes[2]!, running), 'pr');
    assert.equal(stepState(nodes[3]!, running), 'verify');
    assert.equal(stepState(nodes[4]!, running), 'blocked');
    assert.equal(stepState(nodes[5]!, running), 'done');

    assert.equal(toVerify(nodes[3]!), true);
    assert.equal(toVerify(nodes[5]!), false);
    assert.equal(kanbanColumn(nodes[1]!, running), 'progress');
    assert.equal(kanbanColumn(nodes[2]!, running), 'pr');
    assert.equal(kanbanColumn(nodes[3]!, running), 'verify');
    assert.equal(kanbanColumn(nodes[5]!, running), 'done');
  });

  it('uses the exact same words across Graph, List and search for one invented step (EN and IT)', () => {
    for (const lang of ['en', 'it'] as const) {
      const words = stepStateWords(messages[lang]);
      // Graph/List use canonical graph states; search hits use ready/waiting/to verify/blocked/done aliases.
      assert.equal(stepStateWord('available', words), stepStateWord('ready', words));
      assert.equal(stepStateWord('locked', words), stepStateWord('waiting', words));
      assert.equal(stepStateWord('verify', words), stepStateWord('to verify', words));
      assert.equal(stepStateWord('blocked', words), stepStateWord('blocked', words));
      assert.equal(stepStateWord('done', words), stepStateWord('done', words));
    }
  });
});
