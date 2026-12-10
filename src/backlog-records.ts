import type { WorkGraphNode, WorkGraphRecord } from './live-index.ts';
import { stepHours, type Forecast } from './forecast.ts';

/**
 * F-200-T01: one record of a project's backlog in the Workshop: its area (its first open step's), its steps (open ones
 * in the order's placement, then done ones), the hours its open steps have left and when the last of them lands in the
 * same forecast the Timeline draws.
 */
export interface BacklogRow extends WorkGraphRecord {
  area: string | null;
  hoursLeft: number;
  end: number | null;
  endHigh: number | null;
  atLeast: boolean;
  done: boolean;
  stepIds: string[];
}

const DONE_STATUS = new Set(['Closed', 'Verified']);
const priorityRank = (p: string | null) => (p === null ? 9 : Number(p.slice(1)));
const place = (n: WorkGraphNode) => n.placement ?? Number.POSITIVE_INFINITY;

/** F-200-T01: a project's records, open ones by their first placed step, then priority, then ID; done ones at the end. */
export function backlogRows(
  records: readonly WorkGraphRecord[],
  nodes: readonly WorkGraphNode[],
  f: Forecast,
  repo: string,
): BacklogRow[] {
  const items = new Map(f.items.map((i) => [i.id, i]));
  const rows = records
    .filter((r) => r.repo === repo)
    .map((r): BacklogRow & { first: number } => {
      const own = nodes.filter((n) => n.kind === 'step' && n.repo === repo && n.parent === r.recordId);
      const open = own.filter((n) => n.state !== 'done').sort((a, b) => place(a) - place(b));
      const landed = open.map((n) => items.get(n.id)).filter((i) => i !== undefined);
      return {
        ...r,
        area: (open[0] ?? own[0])?.area ?? null,
        hoursLeft: open.reduce((sum, n) => sum + (stepHours(n) ?? 0), 0),
        end: landed.length ? Math.max(...landed.map((i) => i.end)) : null,
        endHigh: landed.length ? Math.max(...landed.map((i) => i.endHigh)) : null,
        atLeast: landed.some((i) => i.atLeast),
        done: DONE_STATUS.has(r.status) || (r.steps > 0 && r.stepsDone === r.steps),
        stepIds: [...open, ...own.filter((n) => n.state === 'done')].map((n) => n.id),
        first: open.length ? place(open[0]!) : Number.POSITIVE_INFINITY,
      };
    });
  rows.sort(
    (a, b) =>
      Number(a.done) - Number(b.done) ||
      a.first - b.first ||
      priorityRank(a.priority) - priorityRank(b.priority) ||
      a.recordId.localeCompare(b.recordId),
  );
  return rows.map(({ first: _first, ...row }) => row);
}
