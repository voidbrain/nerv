import type { RiverPlanBatch } from './batch-river.ts';
import type { WorkGraphNode } from './live-index.ts';
import { awaitsVerification } from './queues.ts';

/**
 * B-505-T03: the open steps with no day to give, each with the queue whose wait has no known end (`unknown`,
 * unknownWaitQueues): that queue's own open steps, those a queue without a lane holds (heldElsewhere), and every step
 * that needs one of them, also through others.
 */
export function noEndSteps(
  nodes: readonly WorkGraphNode[],
  plan: readonly RiverPlanBatch[],
  unknown: ReadonlySet<number>,
  held: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of plan)
    if (unknown.has(b.queue)) for (const s of b.steps) if (!s.done && !s.skipped) out.set(s.id, b.queue);
  for (const n of nodes)
    if (n.state !== 'done' && !awaitsVerification(n) && held.has(n.id)) out.set(n.id, held.get(n.id)!);
  for (let before = -1; before !== out.size;) {
    before = out.size;
    for (const n of nodes) {
      const on = n.state === 'done' || out.has(n.id) ? undefined : n.dependsOn.find((d) => out.has(d));
      if (on !== undefined) out.set(n.id, out.get(on)!);
    }
  }
  return out;
}
