/**
 * F-170-T07: the header strip's running agents, pure parts: the running coding jobs, oldest first, each with its
 * project's display name, its step (empty when the job names none) and agent; F-174-T11: the job id keys the
 * Dashboard's one line per running job. No framework, no I/O.
 */
import type { CodingJobSummary } from './coding-job-output.ts';
import { jobResultOf } from './job-panel.ts';

export interface RunningAgent {
  jobId: string;
  /** Empty for an outside agent without a step (F-276-T01). */
  project: string;
  step: string;
  agent: string;
  /** B-368-T04: what an outside agent says it is doing, and its PR, when it named them. */
  what?: string;
  pr?: number;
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

/** A step's full ID (repo:ID) as a person reads it: "NERV F-164-T53". */
export function stepName(id: string): string {
  const at = id.indexOf(':');
  return `${projectName(id.slice(0, at))} ${id.slice(at + 1)}`;
}

/**
 * B-368-T03: each queue's agent that said it runs (`nerv queue N start STEP --runner R`) and has not ended, as a
 * read-only running job of the list: NERV did not start it, so it has no output of its own to follow.
 */
export function externalAgentJobs(
  batches: readonly {
    queue: number;
    agent: { runner: string; step: string; since: string; ended: string | null } | null;
  }[],
): CodingJobSummary[] {
  return batches.flatMap(({ queue, agent }) => {
    if (!agent || agent.ended) return [];
    const [repoId = '', ...id] = agent.step.split(':');
    return [
      {
        jobId: `queue-${queue}`,
        worktreeJob: `queue-${queue}`,
        repoId,
        agent: agent.runner,
        model: null,
        stepId: id.join(':') || null,
        started: agent.since,
        state: 'running' as const,
        external: true as const,
      },
    ];
  });
}

export function runningAgents(jobs: readonly CodingJobSummary[]): RunningAgent[] {
  return jobs
    .filter((j) => j.state === 'running')
    .sort((a, b) => a.started.localeCompare(b.started))
    .map((j) => ({
      jobId: j.jobId,
      project: j.repoId ? projectName(j.repoId) : '',
      step: j.stepId ?? '',
      agent: j.agent,
      ...(j.what ? { what: j.what } : {}),
      ...(j.pr ? { pr: j.pr } : {}),
    }));
}

const DAY_MS = 86_400_000;
/** F-216-T05: how many jobs run, wait for their usage limit to go on, and failed in the last day. */
export function jobCounts(
  jobs: readonly CodingJobSummary[],
  now: number,
): { running: number; waiting: number; failed: number } {
  const count = (test: (j: CodingJobSummary) => boolean) => jobs.filter(test).length;
  return {
    running: count((j) => j.state === 'running'),
    waiting: count((j) => !!j.goesOn),
    failed: count((j) => !j.goesOn && jobResultOf(j) === 'failed' && Date.parse(j.ended ?? j.started) > now - DAY_MS),
  };
}

/** One agent as the header strip names it: project and step, or its own name without them, then what an outside agent is doing and its PR. */
export function agentLabel(a: RunningAgent): string {
  const name = [a.project, a.step].filter(Boolean).join(' ') || a.agent;
  return name + (a.what ? `: ${a.what}` : '') + (a.pr ? ` (#${a.pr})` : '');
}
