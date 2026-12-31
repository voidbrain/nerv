// F-256-T69: invented states put through every page that shows them. Each state is one work_graph answer (neutral,
// invented) plus the answers every page must give from it. A state once shown wrongly is added here, with its answer.
// test/shown-states.test.ts asks each page's code; test/shown-states.browser.mjs asks the pages.

export const TODAY = '2026-12-23';

export interface ShownState {
  nodes: Record<string, unknown>[];
  /** The ids of the owner's steps that can be done today. */
  yourTurn: string[];
  /** The owner's hours of those steps. */
  hours: number;
}

const node = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: `alpha:${id}`,
  repo: 'alpha',
  stepId: id,
  parent: id.slice(0, 5),
  kind: 'step',
  title: `Invented ${id}`,
  areas: ['core'],
  area: 'core',
  state: 'available',
  ownerKind: 'procedure',
  ownerHours: 1,
  remainingHours: 1,
  dependsOn: [],
  ...extra,
});

/** The browser test tells one state from the next by the number of steps: two in a row have different numbers. */
export const STATES: Record<string, ShownState> = {
  'two owner steps ready': {
    nodes: [node('F-001-T01'), node('F-001-T02', { ownerKind: 'decision', ownerHours: 0.5 })],
    yourTurn: ['alpha:F-001-T01', 'alpha:F-001-T02'],
    hours: 1.5,
  },
  'nothing for the owner': {
    nodes: [node('F-004-T01', { ownerKind: null, category: 'code', agentHours: 1, ownerHours: 0 })],
    yourTurn: [],
    hours: 0,
  },
  'a step that waits for its day': {
    nodes: [node('F-002-T01'), node('F-002-T02', { notBefore: '2027-03-13', ownerHours: 2 })],
    yourTurn: ['alpha:F-002-T01'],
    hours: 1,
  },
  'a step that waits for another, one blocked, one done': {
    nodes: [
      node('F-003-T01', { state: 'done', ownerHours: 0, remainingHours: 0 }),
      node('F-003-T02', { state: 'locked', dependsOn: ['alpha:F-003-T03'] }),
      node('F-003-T03', { ownerKind: null, category: 'code', agentHours: 1, ownerHours: 0 }),
      node('F-003-T04', { state: 'blocked' }),
    ],
    yourTurn: [],
    hours: 0,
  },
};
