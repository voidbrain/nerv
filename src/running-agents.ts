/**
 * F-170-T07: the header strip's running agents, pure parts: the running coding jobs, oldest first, each with its
 * project's display name, its step (empty when the job names none) and agent; F-174-T11: the job id keys the
 * Dashboard's one line per running job. No framework, no I/O.
 */
import type { CodingJobSummary } from './coding-job-output.ts';

export interface RunningAgent {
  jobId: string;
  project: string;
  step: string;
  agent: string;
}

/** The solution's project names where they are not the repository id capitalised. */
const NAMES: Record<string, string> = {
  nerv: 'NERV',
  'project-harness': 'Harness',
  fpvbuddy: 'FPVBuddy',
  'gauntlet-protocol': 'Gauntlet',
  openbando: 'OpenBando',
};

export function projectName(repoId: string): string {
  return NAMES[repoId] ?? repoId.charAt(0).toUpperCase() + repoId.slice(1);
}

export function runningAgents(jobs: readonly CodingJobSummary[]): RunningAgent[] {
  return jobs
    .filter((j) => j.state === 'running')
    .sort((a, b) => a.started.localeCompare(b.started))
    .map((j) => ({ jobId: j.jobId, project: projectName(j.repoId), step: j.stepId ?? '', agent: j.agent }));
}
