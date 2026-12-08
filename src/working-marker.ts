// F-164-T05 (owner 2026-12-05: "will a 'working on this' status on the working cards be useful? updated? honest?"):
// whether a step is being worked on, shown only from evidence that names its source. Plain TypeScript.
import type { WorkGraphNode } from './live-index.ts';
import type { CodingJobSummary } from './coding-job-output.ts';

export type WorkingMarker =
  | { source: 'job'; job: string; agent: string; since: string }
  | { source: 'claim'; owner: string; since: string | null }
  | { source: 'pr'; pr: number };

/**
 * The evidence that a step is being worked on, strongest first: a NERV coding job running on it (the newest), a claim
 * lease that has not expired, an open PR naming it. Null when there is none, or the step is done: a session outside
 * NERV with no claim is not visible here.
 */
export function workingMarker(
  node: Pick<WorkGraphNode, 'id' | 'state' | 'claim' | 'prs'>,
  jobs: readonly Pick<CodingJobSummary, 'jobId' | 'repoId' | 'stepId' | 'agent' | 'started' | 'state'>[],
  now: Date,
): WorkingMarker | null {
  if (node.state === 'done') return null;
  const job = jobs
    .filter((j) => j.state === 'running' && j.stepId && `${j.repoId}:${j.stepId}` === node.id)
    .sort((a, b) => b.started.localeCompare(a.started))[0];
  if (job) return { source: 'job', job: job.jobId, agent: job.agent, since: job.started };
  const c = node.claim;
  if (c && (c.expires === null || Date.parse(c.expires) > now.getTime()))
    return { source: 'claim', owner: c.owner, since: c.since };
  const pr = node.prs.find((p) => p.state === 'open');
  return pr ? { source: 'pr', pr: pr.number } : null;
}
