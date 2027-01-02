/**
 * F-185-T78: a queue set to whole projects: what each project gives it now and what it leaves out, and the projects
 * nobody works on. The freeze itself is QueueStore.next. Plain TypeScript, also read by the page.
 */
import { agentCanStart, isOwnersStep, liveClaim, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification, stepAgentHours, waitsOnPrerequisite } from './queues.ts';

/** A queue of whole projects leaves out a step planned at more agent hours than this: it is split first (F-185-T79). */
export const BIG_STEP_HOURS = 3;
const isBig = (n: WorkGraphNode) => stepAgentHours(n) > BIG_STEP_HOURS;

/** What one project gives a queue: the steps an agent can start now, and those left out, each counted once. */
export interface ProjectTake {
  repo: string;
  takes: number;
  big: number;
  owner: number;
  waits: number;
}

/**
 * Each project with an open step and each of `kept` (those a queue has already), by name; a step that is built and
 * waits for its check is no work to count.
 */
export function projectTakes(nodes: readonly WorkGraphNode[], now: Date, kept: readonly string[] = []): ProjectTake[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const none = (repo: string): ProjectTake => ({ repo, takes: 0, big: 0, owner: 0, waits: 0 });
  const out = new Map(kept.map((repo) => [repo, none(repo)]));
  for (const n of nodes) {
    if (n.kind !== 'step' || n.state === 'done' || awaitsVerification(n)) continue;
    const of = out.get(n.repo) ?? none(n.repo);
    out.set(n.repo, of);
    if (isOwnersStep(n)) of.owner++;
    else if (!agentCanStart(n) || waitsOnPrerequisite(n, byId) || liveClaim(n.claim, now)) of.waits++;
    else if (isBig(n)) of.big++;
    else of.takes++;
  }
  return [...out.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

/**
 * The projects with a step to start that nobody works on: no queue holds one of their steps (`held`, repo:ID), no
 * coding job runs there (`jobs`, repositories) and no session has claimed a step there.
 */
export function freeProjects(
  nodes: readonly WorkGraphNode[],
  { held, jobs }: { held: Iterable<string>; jobs: Iterable<string> },
  now: Date,
): string[] {
  const busy = new Set([
    ...[...held].map((id) => id.slice(0, id.indexOf(':'))),
    ...jobs,
    ...nodes.filter((n) => liveClaim(n.claim, now)).map((n) => n.repo),
  ]);
  return projectTakes(nodes, now)
    .filter((p) => p.takes && !busy.has(p.repo))
    .map((p) => p.repo);
}

/** Whether a queue of `projects` leaves the step out; with none named, no step for its project or size. */
export const leftOut = (n: WorkGraphNode, projects: readonly string[] | undefined): boolean =>
  !!projects && (!projects.includes(n.repo) || isBig(n));

/** The steps that are too big for a queue of whole projects, among `ready` (repo:ID). */
export function bigSteps(nodes: readonly WorkGraphNode[], ready: readonly string[]): [string, 'size'][] {
  const asked = new Set(ready);
  return nodes.filter((n) => asked.has(n.id) && isBig(n)).map((n) => [n.id, 'size']);
}
