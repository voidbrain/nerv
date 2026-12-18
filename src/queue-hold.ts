/**
 * B-441-T04: NERV pauses a queue whose every open step waits on something no agent of this repository can finish: a
 * prerequisite in another repository (its unreleased work), a prerequisite whose open PR fails its check, or the
 * owner's decision (an owner step, or the owner block its chain reaches). The hold is read again on every supervisor
 * pass, so the queue resumes by itself once the cause clears; it never touches the owner's own Pause or Stop.
 * Plain TypeScript.
 */
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import type { DateLanguage } from './dates.ts';

/**
 * Review of #1907: how long NERV's hold lasts before the queue is stuck. Queues have no time-based stuck threshold of
 * their own (stuck is a failed job or a freeze with nothing to run; idle is 10 minutes, QUEUE_IDLE_AFTER_MS), so 2 h.
 */
export const QUEUE_HOLD_STUCK_MS = 2 * 60 * 60_000;

/** What one step waits on, when it is outside this repository's agent work; null otherwise. */
function heldOn(id: string, byId: ReadonlyMap<string, WorkGraphNode>, queued: ReadonlySet<string>): string | null {
  const n = byId.get(id);
  // As nextInQueue: the first prerequisite not done holds the step; one in a queue's batch is NERV's own work.
  const d = n?.dependsOn.find((p) => byId.get(p)?.state !== 'done');
  if (!n || !d || queued.has(d)) return null;
  const p = byId.get(d);
  // B-441-T08: merged is not verified; an implemented prerequisite is waiting for its verification, which no step run does.
  const merged = p?.status === 'implemented' ? p.prs.find((pr) => pr.state === 'merged') : undefined;
  if (merged) return `${d} to be verified (merged in #${merged.number})`;
  if (!p || p.repo !== n.repo) return d;
  const failing = p.prs.find((pr) => pr.state === 'open' && /fail/i.test(pr.ci ?? ''));
  if (failing) return `${d} #${failing.number}`;
  if (p.block?.kind === 'owner') return p.block.id;
  return isOwnersStep(p) ? d : null;
}

/**
 * What each open step waits on, once each, when every one of them is held; null when one is not, or there are none.
 * `queued`: the steps in any queue's batch (a prerequisite there is NERV's own work, never a hold).
 */
export function nervHold(
  steps: readonly string[],
  nodes: readonly WorkGraphNode[],
  queued: ReadonlySet<string> = new Set(),
): string[] | null {
  if (!steps.length) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const on = new Set<string>();
  for (const s of steps) {
    const h = heldOn(s, byId, queued);
    if (h === null) return null;
    on.add(h);
  }
  return [...on];
}

/** The queue's wait while NERV holds it. */
export const heldText = (on: readonly string[], language: DateLanguage): string =>
  language === 'it' ? `in pausa da NERV: aspetta ${on.join(', ')}` : `paused by NERV: waits on ${on.join(', ')}`;
