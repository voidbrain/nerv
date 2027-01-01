import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { openPrerequisites, waitsOnPrerequisite } from './queues.ts';
import type { StuckReason } from './queue-store.ts';

/** B-435-T04: the reasons kept for a stuck queue, the first in Workshop order. */
const STUCK_REASONS = 10;

/**
 * B-435-T04: why nothing was frozen, for each step an agent could start but for NERV's own rules (held, in a PR, a
 * prerequisite still open, an unreleased one), in Workshop order; with none, the steps that only wait on one open
 * prerequisite (locked, no block on their chain, not the owner's: review of #1884, so "it can start once that step is
 * done" holds); with none of those either, `none`. At most STUCK_REASONS.
 */
export function stuckReasons(
  nodes: readonly WorkGraphNode[],
  held: ReadonlyMap<string, StuckReason>,
  waitsRelease: (n: WorkGraphNode) => string | undefined,
): StuckReason[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const order = (a: WorkGraphNode, b: WorkGraphNode) =>
    (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);
  const steps = nodes.filter((n) => n.kind === 'step' && n.state !== 'done').sort(order);
  const why = (n: WorkGraphNode): StuckReason | undefined => {
    const h = held.get(n.id);
    if (h) return h;
    const on = waitsOnPrerequisite(n, byId);
    if (on) return { kind: 'prerequisite', step: n.id, on };
    const release = waitsRelease(n);
    return release ? { kind: 'release', step: n.id, on: release } : undefined;
  };
  let reasons = steps.filter(agentCanStart).flatMap((n) => why(n) ?? []);
  if (!reasons.length)
    reasons = steps
      .filter((n) => n.state === 'locked' && n.block === null && !isOwnersStep(n))
      .flatMap((n) => {
        const on = openPrerequisites(n, byId);
        return on.length === 1 ? [{ kind: 'prerequisite' as const, step: n.id, on: on[0]! }] : [];
      });
  return reasons.length ? reasons.slice(0, STUCK_REASONS) : [{ kind: 'none' }];
}

/** B-435-T04 (review of #1884): the causes of stuck reasons, a sorted set: steps and their order do not count. */
export function stuckCauses(reasons: readonly StuckReason[]): string[] {
  const key = (r: StuckReason) =>
    r.kind === 'prerequisite'
      ? `prerequisite:${r.on}`
      : r.kind === 'queue'
        ? `queue:${r.queue}`
        : r.kind === 'pr'
          ? `pr:${r.pr}`
          : r.kind === 'release'
            ? `release:${r.on}`
            : r.kind === 'skipped' || r.kind === 'undoable'
              ? `${r.kind}:${r.step}`
              : r.kind;
  return [...new Set(reasons.map(key))].sort();
}
