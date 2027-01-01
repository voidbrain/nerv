import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification } from './queues.ts';

/** F-185-T78: a repository's id is the part of a "repo:ID" step before the colon. */
const repoOf = (step: string) => step.split(':')[0]!;

/**
 * F-185-T78: the steps a queue on whole projects does not take: every step of a project it does not name. With no
 * projects named, none.
 */
export function outsideProjects(nodes: readonly WorkGraphNode[], projects: readonly string[] | undefined): string[] {
  if (!projects?.length) return [];
  return nodes.filter((n) => !projects.includes(n.repo)).map((n) => n.id);
}

/**
 * F-185-T78: the projects nobody works on: no queue holds a step of the project (`queued`), no coding job runs in it
 * (`running`) and no session has claimed a step there (`claimed`); each a list of "repo:ID" steps.
 */
export function idleProjects(
  repos: readonly string[],
  busy: { queued: readonly string[]; running: readonly string[]; claimed: readonly string[] },
): string[] {
  const used = new Set([...busy.queued, ...busy.running, ...busy.claimed].map(repoOf));
  return repos.filter((r) => !used.has(r));
}

/**
 * F-185-T78: what a queue on whole projects leaves out, counted so the owner sees it: steps too big for a job (`big`),
 * steps of the owner, and steps that wait (a dependency open, parked). Done steps and steps awaiting verification are
 * no work left, so not counted.
 */
export function leftOutInProjects(
  nodes: readonly WorkGraphNode[],
  projects: readonly string[],
  big: ReadonlySet<string>,
): { owner: number; waiting: number; big: number } {
  const out = { owner: 0, waiting: 0, big: 0 };
  for (const n of nodes) {
    if (n.kind !== 'step' || !projects.includes(n.repo) || n.state === 'done' || awaitsVerification(n)) continue;
    if (big.has(n.id)) out.big++;
    else if (isOwnersStep(n)) out.owner++;
    else if (!agentCanStart(n)) out.waiting++;
  }
  return out;
}
