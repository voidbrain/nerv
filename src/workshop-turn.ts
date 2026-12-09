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

export function yourTurn(nodes: readonly WorkGraphNode[], order: readonly string[]): YourTurn {
  const pos = new Map(order.map((id, i) => [id, i]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const urgency = (n: WorkGraphNode) => (n.onCriticalPath ? -1 : (n.slack ?? Infinity));
  const queue = (a: WorkGraphNode, b: WorkGraphNode) =>
    (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id);
  const open = nodes.filter((n) => isOwnersStep(n) && n.state !== 'done').sort(queue);
  return {
    now: open.filter((n) => n.state === 'available').sort((a, b) => urgency(a) - urgency(b) || queue(a, b)),
    waiting: open
      .filter((n) => n.state === 'locked')
      .map((node) => ({ node, waitsOn: node.dependsOn.filter((id) => byId.get(id)?.state !== 'done') })),
    blocked: open.filter((n) => n.state === 'blocked'),
  };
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
