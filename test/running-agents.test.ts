// F-170-T07 (owner 2026-12-05: "planned agents status bar? just in code page or in workshop too?", then "yes"): the
// header strip lists the running coding jobs, project and step each, oldest first; finished jobs and jobs without a
// step name their project only. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { projectName, runningAgents } from '../src/running-agents.ts';

const job = (repoId: string, stepId: string | null, started: string, state = 'running') => ({
  jobId: repoId + started,
  worktreeJob: repoId + started,
  repoId,
  agent: 'claude',
  model: null,
  stepId,
  started,
  state: state as 'running',
});

describe('F-170-T07 running agents', () => {
  it('lists the running jobs, oldest first, with project and step', () => {
    assert.deepEqual(
      runningAgents([
        job('project-harness', 'F-119-T12', '2026-12-06T10:05:00Z'),
        job('nerv', 'F-164-T53', '2026-12-06T10:00:00Z'),
        job('nerv', 'F-164-T54', '2026-12-06T09:00:00Z', 'completed'),
        job('grover', null, '2026-12-06T10:10:00Z'),
      ]),
      [
        { project: 'NERV', step: 'F-164-T53' },
        { project: 'Harness', step: 'F-119-T12' },
        { project: 'Grover', step: '' },
      ],
    );
    assert.deepEqual(runningAgents([]), []);
  });

  it('names a project as the solution does', () => {
    assert.deepEqual(
      ['nerv', 'project-harness', 'coordinator', 'fpvbuddy', 'gauntlet-protocol', 'openbando'].map(projectName),
      ['NERV', 'Harness', 'Coordinator', 'FPVBuddy', 'Gauntlet', 'OpenBando'],
    );
  });
});
