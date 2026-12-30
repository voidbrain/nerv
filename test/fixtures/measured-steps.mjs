// @ts-check
// F-258-T10: five closed steps with real hours, the fewest a date rests on. Closed long ago, so they add nothing to the
// speed of a day; as estimated in the middle, half as much again at the high end, like the forecast without samples.

/** Invented closed steps as the live index serves them, in no area. @param {string} [repo] */
export const measuredSteps = (repo = 'alpha') =>
  [2, 2, 2, 3, 3].map((actualHours, i) => ({
    id: `${repo}:F-900-T0${i + 1}`,
    repo,
    stepId: `F-900-T0${i + 1}`,
    parent: null,
    kind: 'step',
    title: `Invented measured step ${i + 1}`,
    status: 'closed',
    state: 'done',
    agentHours: 2,
    remainingHours: 0,
    estimate: 2,
    actualHours,
    closedOn: '2020-01-01',
    areas: [],
    area: 'misc',
    dependsOn: [],
    source: { file: `docs/work/tasks/F-900-T0${i + 1}.json`, url: null },
  }));
