import type { WorkGraphNode, WorkGraphRecord } from './live-index.ts';
import { landsAt, landsHigh, stepHours, type Forecast } from './forecast.ts';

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
  /** F-201-T03: the place of the record's area in the solution area order; null when unranked. */
  areaRank: number | null;
  /** F-201-T03: the other areas its open steps sit in, by area rank. */
  otherAreas: string[];
}

/** F-201-T03: the picker's value for every project together. */
export const ALL_PROJECTS = '*';

const DONE_STATUS = new Set(['Closed', 'Verified']);
const priorityRank = (p: string | null) => (p === null ? 9 : Number(p.slice(1)));
const place = (n: WorkGraphNode) => n.placement ?? Number.POSITIVE_INFINITY;

const rank = (n: WorkGraphNode) => n.areaRank ?? Number.POSITIVE_INFINITY;

/**
 * F-200-T01: a project's records, open ones by their first placed step, then priority, then ID; done ones at the end.
 * F-201-T03: with ALL_PROJECTS, every project's records, by their area's rank first. A record sits under the
 * first-ranked area of its open steps (the first placed one when none is ranked) and names the others.
 */
export function backlogRows(
  records: readonly WorkGraphRecord[],
  nodes: readonly WorkGraphNode[],
  f: Forecast,
  repo: string,
): BacklogRow[] {
  const all = repo === ALL_PROJECTS;
  const items = new Map(f.items.map((i) => [i.id, i]));
  const rows = records
    .filter((r) => all || r.repo === repo)
    .map((r): BacklogRow & { first: number } => {
      const own = nodes.filter((n) => n.kind === 'step' && n.repo === r.repo && n.parent === r.recordId);
      const open = own.filter((n) => n.state !== 'done').sort((a, b) => place(a) - place(b));
      // No date from too few measured steps (F-258-T10).
      const landed = (f.tooFew === undefined ? open : []).map((n) => items.get(n.id)).filter((i) => i !== undefined);
      const home = [...(open.length ? open : own)].sort((a, b) => rank(a) - rank(b))[0];
      const areas = [...new Set([...open].sort((a, b) => rank(a) - rank(b)).map((n) => n.area))];
      return {
        ...r,
        area: home?.area ?? null,
        hoursLeft: open.reduce((sum, n) => sum + (stepHours(n) ?? 0), 0),
        end: landed.length ? Math.max(...landed.map(landsAt)) : null,
        endHigh: landed.length ? Math.max(...landed.map(landsHigh)) : null,
        atLeast: landed.some((i) => i.atLeast),
        done: DONE_STATUS.has(r.status) || (r.steps > 0 && r.stepsDone === r.steps),
        stepIds: [...open, ...own.filter((n) => n.state === 'done')].map((n) => n.id),
        areaRank: home?.areaRank ?? null,
        otherAreas: areas.filter((a) => a !== home?.area),
        first: open.length ? place(open[0]!) : Number.POSITIVE_INFINITY,
      };
    });
  rows.sort(
    (a, b) =>
      Number(a.done) - Number(b.done) ||
      (all ? (a.areaRank ?? Number.POSITIVE_INFINITY) - (b.areaRank ?? Number.POSITIVE_INFINITY) : 0) ||
      a.first - b.first ||
      priorityRank(a.priority) - priorityRank(b.priority) ||
      a.repo.localeCompare(b.repo) ||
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
  project: string;
  /** "{area}, also {others}" */
  alsoIn: string;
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
    project: w.project,
    title: r.title,
    kind: r.kind === 'B' ? w.bug : w.feature,
    priority: r.priority ?? w.none,
    status: w.status[r.status] ?? r.status,
    area: backlogArea(r, w) ?? w.none,
    steps: w.steps.replace('{done}', String(r.stepsDone)).replace('{total}', String(r.steps)),
    percent: percent === null ? w.none : `${percent}%`,
    hours: r.done ? w.none : w.hoursLeft.replace('{h}', String(Math.round(r.hoursLeft * 10) / 10)),
    ends: r.endHigh === null ? w.none : (r.atLeast ? w.atLeast + ' ' : '') + w.date(r.endHigh),
  };
}

/**
 * B-340-T01: the values the records table sorts by: its order (the rank it is shown at), priority (none last), % done
 * (none first), hours left (a done record has none) and the end (none last).
 */
export function backlogSort(r: BacklogRow, rank: number): Record<string, number> {
  return {
    order: rank,
    priority: priorityRank(r.priority),
    percent: percentDone(r) ?? -1,
    hours: r.done ? 0 : r.hoursLeft,
    ends: r.endHigh ?? Number.MAX_SAFE_INTEGER,
  };
}

/** F-201-T03: the record's area, naming the other areas its open steps sit in; null when it has none. */
export function backlogArea(r: BacklogRow, w: Pick<BacklogWords, 'alsoIn'>): string | null {
  if (r.area === null) return null;
  return r.otherAreas.length ? w.alsoIn.replace('{area}', r.area).replace('{others}', r.otherAreas.join(', ')) : r.area;
}
