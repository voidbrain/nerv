/**
 * F-256-T78: a built step waits for its look at the running thing, and a repair nobody saw working must not grow old
 * unseen. It has seven days from the day it read implemented; older is a finding of the project keeper, one for each
 * step. A look that only the owner can make is no finding: it stands with what waits for him. Plain TypeScript.
 */
import type { Found, Reading } from './keeper.ts';
import { inProgress, type LiveIndexGraphView, type WorkGraphNode } from './live-index.ts';
import { queueCanLook, toVerify } from './step-state.ts';

/** The days a built step has for its look. */
export const LOOK_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * The built steps of a project whose look is older than `LOOK_DAYS`, from the day each read implemented. One that a
 * queue has (`queued`), a claim or an open pull request is held: somebody is at it.
 */
export function lateLooks(
  nodes: readonly WorkGraphNode[],
  project: string,
  now: Date,
  queued: ReadonlySet<string> = new Set(),
): Reading {
  const found: Found[] = [];
  const held: string[] = [];
  let undated = 0;
  for (const n of nodes) {
    if (n.repo !== project || n.kind !== 'step' || !toVerify(n) || !queueCanLook(n)) continue;
    if (!n.implementedOn) {
      undated++;
      continue;
    }
    const due = Date.parse(n.implementedOn) + LOOK_DAYS * DAY_MS;
    if (now.getTime() <= due) continue;
    if (inProgress(n, queued, now)) held.push(n.id);
    else
      found.push({
        subject: n.id,
        // Its job needs the number; what the owner reads leaves it out (`plainFinding`). A title is one sentence here.
        what: `A built step waits for its look since ${n.implementedOn}: "${n.title.replace(/[.!?] +/g, ', ')}" (${n.id}).`,
        clears:
          'The step is looked at and closed, opened again with what is missing, or waits for a step of the owner.',
        since: new Date(due).toISOString(),
      });
  }
  if (undated && !found.length && !held.length)
    return { unread: `The live index does not say since when ${undated} built steps wait for their look.` };
  return { found, ...(held.length ? { held } : {}) };
}

/** The same from the live index's answer: a graph that was not read, or does not hold the project, says nothing of it. */
export function lateLookReading(
  graph: LiveIndexGraphView,
  project: string,
  now: Date,
  queued: ReadonlySet<string>,
): Reading {
  if (graph.state !== 'ready') return { unread: 'The step graph was not read.' };
  if (graph.unknown.some((u) => u.repo === project)) return { unread: 'The step graph does not have this project.' };
  return lateLooks(graph.graph.nodes, project, now, queued);
}
