/**
 * F-256-T78: a built step waits for its look at the running thing, and a repair nobody saw working must not grow old
 * unseen. It has seven days from the day it read implemented; older is a finding of the project keeper, one for each
 * step. Plain TypeScript.
 */
import type { Found, Reading } from './keeper.ts';
import type { WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';

/** The days a built step has for its look. */
export const LOOK_DAYS = 7;
const DAY_MS = 86_400_000;

/** The built steps of a project whose look is older than `LOOK_DAYS`, from the day each read implemented. */
export function lateLooks(
  nodes: readonly (Pick<WorkGraphNode, 'id' | 'repo' | 'kind' | 'status' | 'implementedOn'> & { state: string })[],
  project: string,
  now: Date,
): Reading {
  const found: Found[] = [];
  for (const n of nodes) {
    if (n.repo !== project || n.kind !== 'step' || !toVerify(n) || !n.implementedOn) continue;
    const day = Date.parse(n.implementedOn);
    if (Number.isNaN(day)) continue;
    const due = day + LOOK_DAYS * DAY_MS;
    if (now.getTime() <= due) continue;
    found.push({
      subject: n.id,
      what: `${n.id} has waited for its look since ${n.implementedOn}, more than ${LOOK_DAYS} days.`,
      clears: 'The step is looked at and closed, or opened again with what is missing.',
      since: new Date(due).toISOString(),
    });
  }
  return { found };
}
