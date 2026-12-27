// F-170-T07 (owner 2026-12-05: "planned agents status bar? just in code page or in workshop too?", then "yes"): the
// header strip lists the running coding jobs, project and step each, oldest first; finished jobs and jobs without a
// step name their project only. F-174-T11: each also carries its job id and agent, for the Dashboard's one line per
// running job. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { jobCounts, projectName, runningAgents } from '../src/running-agents.ts';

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
        { jobId: 'nerv2026-12-06T10:00:00Z', project: 'NERV', step: 'F-164-T53', agent: 'claude' },
        { jobId: 'project-harness2026-12-06T10:05:00Z', project: 'Harness', step: 'F-119-T12', agent: 'claude' },
        { jobId: 'grover2026-12-06T10:10:00Z', project: 'Grover', step: '', agent: 'claude' },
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

it('F-216-T05: counts the jobs that run, wait for their limit and failed in the last day', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const ended = (at: string, state = 'failed', over = {}) => ({
    ...job('nerv', 'F-164-T53', at, state),
    ended: at,
    ...over,
  });
  assert.deepEqual(
    jobCounts(
      [
        job('nerv', 'F-164-T53', '2026-12-06T10:00:00Z'),
        // Its process has ended, and it goes on by itself: it waits, it has not failed.
        ended('2026-12-06T11:00:00Z', 'failed', { goesOn: '2026-12-06T15:00:00Z' }),
        ended('2026-12-06T11:30:00Z'),
        ended('2026-12-05T11:30:00Z'),
        // Its agent ended well and its tests did not pass.
        ended('2026-12-06T09:00:00Z', 'completed', { result: 'failed' as const }),
        ended('2026-12-06T09:30:00Z', 'completed'),
        ended('2026-12-06T09:40:00Z', 'cancelled'),
      ],
      now,
    ),
    { running: 1, waiting: 1, failed: 2 },
  );
});
