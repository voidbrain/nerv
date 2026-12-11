// F-197-T01 (owner 2026-12-10; replaces F-164-T07's critical-path tree): all the work the filters leave as
// project › area › record › step, in queue order, folded by default. A folded row says its open steps and hours left; a
// row holding an open critical step is marked; a record's done steps fold into one "✓ n done" row.
export interface TreeNode {
  id: string;
  repo: string;
  area: string;
  /** The step's record ID; none on a record with no steps, which stands under its own ID. */
  parent: string | null;
  state: string;
  onCriticalPath: boolean;
  remainingHours: number | null;
}

export type TreeLevel = 'project' | 'area' | 'record';

export type TreeRow<T extends TreeNode> =
  | {
      kind: 'group';
      level: TreeLevel;
      key: string;
      depth: number;
      /** The project's id, the area's name or the record's ID. */
      name: string;
      open: number;
      done: number;
      hours: number;
      critical: boolean;
      expanded: boolean;
    }
  | { kind: 'node'; key: string; depth: number; node: T; critical: boolean }
  | { kind: 'done'; key: string; depth: number; count: number; expanded: boolean };

/** Rows of the tree. `expanded` holds the keys the owner opened: "p:<repo>", "a:<repo>:<area>", "r:<repo>:<area>:<record>", "d:…" (done steps). */
export function treeRows<T extends TreeNode>(
  nodes: readonly T[],
  rank: ReadonlyMap<string, number>,
  expanded: ReadonlySet<string>,
): TreeRow<T>[] {
  const ordered = [...nodes].sort(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
  );
  const isDone = (n: T) => n.state === 'done';
  const rows: TreeRow<T>[] = [];
  const group = (level: TreeLevel, key: string, depth: number, name: string, steps: readonly T[]) => {
    const open = steps.filter((n) => !isDone(n));
    const hours = open.reduce((h, n) => h + (n.remainingHours ?? 0), 0);
    const row = {
      kind: 'group' as const,
      level,
      key,
      depth,
      name,
      open: open.length,
      done: steps.length - open.length,
      hours: Math.round(hours * 10) / 10,
      critical: open.some((n) => n.onCriticalPath),
      expanded: expanded.has(key),
    };
    rows.push(row);
    return row.expanded;
  };
  const by = (list: readonly T[], keyOf: (n: T) => string) => {
    const out = new Map<string, T[]>();
    for (const n of list) out.set(keyOf(n), [...(out.get(keyOf(n)) ?? []), n]);
    return out;
  };
  for (const [repo, inRepo] of by(ordered, (n) => n.repo)) {
    if (!group('project', `p:${repo}`, 0, repo, inRepo)) continue;
    for (const [area, inArea] of by(inRepo, (n) => n.area)) {
      if (!group('area', `a:${repo}:${area}`, 1, area, inArea)) continue;
      for (const [record, steps] of by(inArea, (n) => n.parent ?? n.id.slice(n.id.indexOf(':') + 1))) {
        const key = `${repo}:${area}:${record}`;
        if (!group('record', `r:${key}`, 2, record, steps)) continue;
        for (const n of steps.filter((s) => !isDone(s)))
          rows.push({ kind: 'node', key: n.id, depth: 3, node: n, critical: n.onCriticalPath });
        const done = steps.filter(isDone);
        if (!done.length) continue;
        const open = expanded.has(`d:${key}`);
        rows.push({ kind: 'done', key: `d:${key}`, depth: 3, count: done.length, expanded: open });
        if (open) for (const n of done) rows.push({ kind: 'node', key: n.id, depth: 4, node: n, critical: false });
      }
    }
  }
  return rows;
}
