/** Why a queue froze nothing (B-435-T04), from the graph and what the freeze held. Plain TypeScript. */
import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { openPrerequisites, waitsOnPrerequisite } from './queues.ts';
import type { UndoableNeed } from './queue-undoable.ts';

/**
 * B-435-T04: why a step that could be work is not frozen: it waits on a prerequisite still open (`on`), is held by
 * another queue's batch, is done in a batch whose PR is still open, is drafted for a night, waits on a release of `on`,
 * or was skipped twice, or (B-445-T01, `once`) skipped with nothing changed for it since, or (B-467) its task file says a
 * job cannot finish it; `none` when no step in the graph is ready for an agent at all.
 */
export type StuckReason =
  | { kind: 'prerequisite'; step: string; on: string }
  | { kind: 'queue'; step: string; queue: number }
  | { kind: 'pr'; step: string; pr: number }
  | { kind: 'night'; step: string }
  | { kind: 'release'; step: string; on: string }
  | { kind: 'skipped'; step: string; note: string; once?: true }
  | { kind: 'undoable'; step: string; need: UndoableNeed }
  | { kind: 'none' };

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
  projects?: readonly string[],
): StuckReason[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const order = (a: WorkGraphNode, b: WorkGraphNode) =>
    (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);
  const steps = nodes
    .filter((n) => n.kind === 'step' && n.state !== 'done' && (projects?.includes(n.repo) ?? true))
    .sort(order);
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
