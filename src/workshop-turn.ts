/**
 * F-164-T75: the Your turn tab's groups. The owner's open steps are Now (available), Waiting (on unfinished steps, each
 * named) or Blocked. Now is most urgent first: on the critical path, then the least slack (the hours a step can wait
 * before it delays the longest chain, work_graph's node.slack), then the steps without a slack, each tie in queue order.
 */
import type { WorkGraphNode } from './live-index.ts';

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
  const open = nodes.filter((n) => n.ownerKind && n.state !== 'done').sort(queue);
  return {
    now: open.filter((n) => n.state === 'available').sort((a, b) => urgency(a) - urgency(b) || queue(a, b)),
    waiting: open
      .filter((n) => n.state === 'locked')
      .map((node) => ({ node, waitsOn: node.dependsOn.filter((id) => byId.get(id)?.state !== 'done') })),
    blocked: open.filter((n) => n.state === 'blocked'),
  };
}
