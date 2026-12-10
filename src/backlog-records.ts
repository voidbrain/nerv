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

/** F-201-T01: the share of a record's steps that are done, in whole percent; null for a record with no steps. */
export function percentDone(r: { steps: number; stepsDone: number }): number | null {
  return r.steps > 0 ? Math.round((r.stepsDone / r.steps) * 100) : null;
}

/** F-201-T01: the words a Backlog table row is written with, in the page's language. */
export interface BacklogWords {
  mark: string;
  feature: string;
  bug: string;
  status: Readonly<Record<string, string>>;
  steps: string;
  hoursLeft: string;
  atLeast: string;
  none: string;
  date: (ms: number) => string;
}

/** F-201-T01: a record as one table row, a text per column, so % done reads without opening the row. */
export function backlogCells(r: BacklogRow, w: BacklogWords): Record<string, string> {
  const percent = percentDone(r);
  return {
    id: `${w.mark} ${r.recordId}`,
    title: r.title,
    kind: r.kind === 'B' ? w.bug : w.feature,
    priority: r.priority ?? w.none,
    status: w.status[r.status] ?? r.status,
    area: r.area ?? w.none,
    steps: w.steps.replace('{done}', String(r.stepsDone)).replace('{total}', String(r.steps)),
    percent: percent === null ? w.none : `${percent}%`,
    hours: r.done ? w.none : w.hoursLeft.replace('{h}', String(Math.round(r.hoursLeft * 10) / 10)),
    ends: r.endHigh === null ? w.none : (r.atLeast ? w.atLeast + ' ' : '') + w.date(r.endHigh),
  };
}
