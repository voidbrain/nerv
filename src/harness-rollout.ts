/**
 * F-256-T61: a new version of the harness is brought to the projects by a role, not carried by a session from project
 * to project. This is the plan: one order for each project that is behind the newest version, none for a project that
 * has it, does not use the harness or whose version is not known. The orders become one pull request for each project,
 * prepared by that project's queue and read by a second model. Plain TypeScript.
 */
import { versionMark } from './workshop-health.ts';

export interface RolloutProject {
  project: string;
  /** The version in the project's .harness.json: null when it does not use the harness, undefined when not read. */
  version: string | null | undefined;
}

export interface RolloutOrder {
  project: string;
  from: string;
  to: string;
  /** What the project's job is told. */
  brief: string;
}

export function planRollout(newest: string, projects: readonly RolloutProject[]): RolloutOrder[] {
  const orders: RolloutOrder[] = [];
  for (const { project, version } of projects) {
    if (typeof version !== 'string' || versionMark(version, newest) !== 'behind') continue;
    orders.push({
      project,
      from: version,
      to: newest,
      brief: `Bring ${project} from harness ${version} to ${newest}, as the maintenance page says: one pull request, the checks run, a second model reads it.`,
    });
  }
  return orders;
}
