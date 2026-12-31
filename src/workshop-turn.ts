/**
 * F-164-T75: the Your turn tab's groups. The owner's open steps are Now (available), Waiting (on unfinished steps, each
 * named) or Blocked. Now is most urgent first: on the critical path, then the least slack (the hours a step can wait
 * before it delays the longest chain, work_graph's node.slack), then the steps without a slack, each tie in queue order.
 */
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';

export interface YourTurn {
  now: WorkGraphNode[];
  waiting: { node: WorkGraphNode; waitsOn: string[] }[];
  blocked: WorkGraphNode[];
}

/** F-256-T69: the one answer to "is it the owner's turn": an available step whose notBefore is not still ahead. */
export function isOwnersTurnNow(n: WorkGraphNode, today?: string): boolean {
  return isOwnersStep(n) && n.state === 'available' && !(today && n.notBefore && n.notBefore > today);
}

/** B-587: with a today (YYYY-MM-DD), an available step whose notBefore is still ahead is not the owner's turn yet. */
export function yourTurn(nodes: readonly WorkGraphNode[], order: readonly string[], today?: string): YourTurn {
  const pos = new Map(order.map((id, i) => [id, i]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const urgency = (n: WorkGraphNode) => (n.onCriticalPath ? -1 : (n.slack ?? Infinity));
  const queue = (a: WorkGraphNode, b: WorkGraphNode) =>
    (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id);
  const open = nodes.filter((n) => isOwnersStep(n) && n.state !== 'done').sort(queue);
  return {
    now: open.filter((n) => isOwnersTurnNow(n, today)).sort((a, b) => urgency(a) - urgency(b) || queue(a, b)),
    waiting: open
      .filter((n) => n.state === 'locked')
      .map((node) => ({ node, waitsOn: node.dependsOn.filter((id) => byId.get(id)?.state !== 'done') })),
    blocked: open.filter((n) => n.state === 'blocked'),
  };
}

/** F-185-T19: a step a queue skipped twice in a row, as GET /api/live-index/queue-batches serves it. */
export interface SkippedTwiceEntry {
  queue: number;
  batch: number;
  step: string;
  reason: string | null;
}

const NO_ACTION_STATUSES = new Set(['implemented', 'closed', 'superseded']);

/** B-428-T02: what only a person gives: a decision or an answer, an approval, a purchase, hardware, a secret. */
const PERSON =
  /\bowner|🧑|\bdecision|\bdecide|\bquestion|\banswer|\bapprov|\bpurchase|\bbuy\b|\bhardware|\bphone\b|\bdevice\b|\bsecret|\bcredential|\bpassword|\btaste\b|\bconfirm|\bby hand\b|\bpicks?\b|\bchooses?\b/i;
/** B-428-T02: other work the agents wait for: a step or record, a release or version, an open PR. */
const WORK =
  /\b(waits?|waiting) (on|for)\b|\bdepends on\b|\bblocked by\b|\bdependency\b|\b[A-Z]-\d{2,}(-T\d+)?\b|\brelease|\bv?\d+\.\d+\.\d+\b|\bPR\b|\bpull request\b|#\d+/i;

/**
 * B-428-T02: whether a skip waits on a person (it shows in Your turn) rather than on other work (it stays with the
 * agents). A reason that names what a person gives counts as a person even when it also names a step; no reason, or
 * one that names neither, counts as a person too, so the owner looks.
 */
export function skipNeedsPerson(reason: string | null): boolean {
  if (!reason || PERSON.test(reason)) return true;
  return !WORK.test(reason);
}

/**
 * F-185-T19: the open steps a queue skipped twice in a row, which wait on the owner: each once, with its latest skip's
 * reason, in queue order. A step done since, or not in the graph, is left out; so is one
 * whose status is implemented, closed or superseded (B-428): nobody has to act on it; so is one whose latest skip
 * waits on other work, a dependency, a release or an open PR (B-428-T02): it stays with the agents.
 */
export function skippedTwice(
  nodes: readonly WorkGraphNode[],
  entries: readonly SkippedTwiceEntry[],
  order: readonly string[],
): { node: WorkGraphNode; reason: string | null }[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pos = new Map(order.map((id, i) => [id, i]));
  const latest = new Map<string, SkippedTwiceEntry>();
  for (const e of entries) {
    const was = latest.get(e.step);
    if (!was || e.batch > was.batch) latest.set(e.step, e);
  }
  return [...latest.values()]
    .flatMap((e) => {
      const node = byId.get(e.step);
      return node && node.state !== 'done' && !NO_ACTION_STATUSES.has(node.status) && skipNeedsPerson(e.reason)
        ? [{ node, reason: e.reason }]
        : [];
    })
    .sort(
      (a, b) =>
        (pos.get(a.node.id) ?? Infinity) - (pos.get(b.node.id) ?? Infinity) || a.node.id.localeCompare(b.node.id),
    );
}

export interface TurnLines {
  /** The unfinished steps the group waits on that are not in it (shown for their line), then the group's steps. */
  cards: WorkGraphNode[];
  /** The ids of the cards shown only for their line. */
  context: Set<string>;
  /** One line per dependency between the cards, from the step waited on to the step that waits. */
  edges: { from: string; to: string }[];
}

/**
 * F-164-T82: a Your turn group drawn with its dependency lines. A group whose steps wait on no unfinished step has no
 * edges, and stays a grid of cards.
 */
export function turnLines(group: readonly WorkGraphNode[], nodes: readonly WorkGraphNode[]): TurnLines {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inGroup = new Set(group.map((n) => n.id));
  const context: WorkGraphNode[] = [];
  const edges: { from: string; to: string }[] = [];
  for (const n of group)
    for (const id of n.dependsOn) {
      const before = byId.get(id);
      if (!before || before.state === 'done') continue;
      edges.push({ from: id, to: n.id });
      if (!inGroup.has(id) && !context.includes(before)) context.push(before);
    }
  return { cards: [...context, ...group], context: new Set(context.map((n) => n.id)), edges };
}
