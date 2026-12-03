// F-164-T07 (design 5b, "Critical-path tree"): the goal's prerequisites as nested rows. The critical chain is open; a
// node the owner opened shows its whole subtree (a chain node the owner closed folds); blocked prerequisites off the chain fold into one line with their count
// and owner hours, done ones into "N done"; a node shown already, or a chain node met off the chain, is a reference.
export interface TreeNode {
  id: string;
  state: string;
  dependsOn: string[];
  unlocks: string[];
  onCriticalPath: boolean;
  ownerHours: number | null;
}

export type TreeRow<T extends TreeNode> =
  | {
      kind: 'node';
      key: string;
      depth: number;
      node: T;
      critical: boolean;
      hasChildren: boolean;
      expanded: boolean;
      repeat: boolean;
    }
  | { kind: 'blocked' | 'done'; key: string; depth: number; count: number; ownerHours: number; expanded: boolean };

const byRank = (rank: ReadonlyMap<string, number>) => (a: { id: string }, b: { id: string }) =>
  (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.id.localeCompare(b.id);

/** Rows of the tree from `goalId`. `expanded` holds the ids the owner toggled (a chain node closes, any other opens) and group keys ("<parent id>/blocked", "…/done"). */
export function treeRows<T extends TreeNode>(
  nodes: readonly T[],
  goalId: string,
  rank: ReadonlyMap<string, number>,
  expanded: ReadonlySet<string>,
): TreeRow<T>[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const goal = byId.get(goalId);
  if (!goal) return [];
  const order = byRank(rank);
  const prerequisites = (n: T) =>
    n.dependsOn
      .map((id) => byId.get(id))
      .filter((x): x is T => !!x)
      .sort(order);
  const subtree = (n: T, seen: Set<string>): T[] => {
    if (seen.has(n.id)) return [];
    seen.add(n.id);
    return [n, ...prerequisites(n).flatMap((p) => subtree(p, seen))];
  };
  // The critical chain from the goal down: shown in full only along itself.
  const chain = new Set<string>();
  for (let c: T | undefined = goal; c?.onCriticalPath; c = prerequisites(c).find((p) => p.onCriticalPath)) {
    if (chain.has(c.id)) break;
    chain.add(c.id);
  }
  const shown = new Set<string>();
  const rows: TreeRow<T>[] = [];
  const visit = (n: T, depth: number, parent: T | null, path: string, forced: boolean): void => {
    const key = path ? `${path}/${n.id}` : n.id;
    const repeat = chain.has(n.id) ? !!parent && !chain.has(parent.id) : shown.has(n.id);
    const children = repeat ? [] : prerequisites(n);
    const open = children.length > 0 && (chain.has(n.id) ? !expanded.has(n.id) : forced || expanded.has(n.id));
    rows.push({
      kind: 'node',
      key,
      depth,
      node: n,
      critical: n.onCriticalPath,
      hasChildren: children.length > 0,
      expanded: open,
      repeat,
    });
    if (repeat) return;
    shown.add(n.id);
    if (!open) return;
    const below = forced || (expanded.has(n.id) && !chain.has(n.id));
    const folds = (p: T, state: string) => !below && !chain.has(p.id) && p.state === state;
    const blocked = children.filter((p) => folds(p, 'blocked'));
    const done = children.filter((p) => folds(p, 'done'));
    for (const p of children) if (!blocked.includes(p) && !done.includes(p)) visit(p, depth + 1, n, key, below);
    for (const [kind, group] of [
      ['blocked', blocked],
      ['done', done],
    ] as const) {
      if (!group.length) continue;
      const seen = new Set<string>();
      const members = group.flatMap((p) => subtree(p, seen));
      const isOpen = expanded.has(`${n.id}/${kind}`);
      rows.push({
        kind,
        key: `${key}/${kind}`,
        depth: depth + 1,
        count: members.length,
        ownerHours: members.reduce((h, m) => h + (m.ownerHours ?? 0), 0),
        expanded: isOpen,
      });
      if (isOpen) for (const p of group) visit(p, depth + 1, n, key, true);
    }
  };
  visit(goal, 0, null, '', false);
  return rows;
}

/** Goals to start the tree from: open steps no open step waits on; the end of the critical path first, then by rank. */
export function treeGoals<T extends TreeNode>(
  nodes: readonly T[],
  criticalPath: readonly string[],
  rank: ReadonlyMap<string, number>,
): string[] {
  const open = new Set(nodes.filter((n) => n.state !== 'done').map((n) => n.id));
  const sinks = nodes.filter((n) => open.has(n.id) && !n.unlocks.some((id) => open.has(id))).sort(byRank(rank));
  const end = criticalPath.at(-1);
  return [...sinks.filter((n) => n.id === end), ...sinks.filter((n) => n.id !== end)].map((n) => n.id);
}
