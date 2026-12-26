/**
 * F-170-T11, F-170-T12: the Timeline's Gantt bars from the forecast. Each bar carries the project icon and the step ID
 * for the left column, the title on the bar, and its queue, start, landing and hours as details; rows go by step, by
 * batch (one row per queue) or by area (the area's name and colour, the Now pins first, closed areas last in the order
 * they closed). Starts and ends are local instants ("2030-01-07T19:00"), so a step starts when its queue frees, an owner
 * session at 19:00 and a night run at 23:00. Plain TypeScript, no I/O.
 */
import { queueName } from './queue-runs.ts';
import { stepHours, type Forecast } from './forecast.ts';
import type { WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';

export type TimelineRows = 'step' | 'queue' | 'area';
export const TIMELINE_ROWS: readonly TimelineRows[] = ['step', 'queue', 'area'];

/** A saved rows choice; areas when absent or unknown. */
export function readTimelineRows(value: unknown): TimelineRows {
  return TIMELINE_ROWS.includes(value as TimelineRows) ? (value as TimelineRows) : 'area';
}

/** One bar, in bx-gantt's item shape. */
export interface TimelineBar {
  id: string;
  label: string;
  group: string;
  groupLabel: string;
  colorKey?: string;
  /** F-170-T36: the area's colour token on the cards (`areaTokens`, B-213), drawn by bx-gantt instead of its slot. */
  colorToken?: string;
  icon?: string;
  short: string;
  detail: string;
  start: string;
  end: string;
  tone: 'accent' | 'ok' | 'warn' | 'danger' | 'neutral';
}

export interface TimelineWords {
  /** The single group of the Steps rows. */
  steps: string;
  now: string;
  you: string;
  night: string;
  /** "Queue {n}". */
  queue: string;
  /** The queue column of a bar's details: "you", "night", Q1. */
  youShort: string;
  nightShort: string;
  atLeast: string;
  /** "{n} to verify": an area's steps merged and waiting for verification. */
  toVerify: string;
  /** "closed". */
  closed: string;
  /** "critical path", in a bar's details: the bars carry their area's colour, so the path is said in words. */
  critical: string;
}

export interface TimelineInput {
  forecast: Forecast;
  /** The steps shown (their hours, status and area). */
  nodes: readonly WorkGraphNode[];
  rows: TimelineRows;
  /** F-170-T36: each area ID's token, as the cards take it (`areaTokens` over the whole graph). */
  areaTokens: ReadonlyMap<string, string>;
  words: TimelineWords;
  /** An area's display name; its slug when unknown. */
  areaTitle: (repo: string, area: string) => string;
  /** The project's icon (emoji), or null. */
  icon: (repo: string) => string | null;
  /** An instant in the page's words ("Mon 7 Jan 09:00"). */
  when: (t: number) => string;
  /** A day in the page's words ("12 Jan"). */
  day: (isoDay: string) => string;
  /** F-178-T10: an owner step's label (its kind's face and word); the plain short "You" without it. */
  you?: (id: string) => string;
  /** F-185-T12: a queue's row heading (with its open PR wait); "Queue N" without it. */
  queueLabel?: (queue: number) => string;
}

/** A local instant as "YYYY-MM-DDTHH:MM", read by bx-gantt as written. */
export function localInstant(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const hoursText = (h: number | null) => (h === null ? '? h' : `${Math.round(h * 100) / 100} h`);

export function timelineBars(input: TimelineInput): TimelineBar[] {
  const { forecast: f, nodes, rows, words: w } = input;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Rows by area ID: bx-gantt colours a row by its key, and an area ID has one colour in every project (B-213).
  const ref = (n: { area: string }) => n.area;
  const colour = (area: string) => {
    const colorToken = input.areaTokens.get(area);
    return colorToken ? { colorToken } : {};
  };
  // An area's steps merged and waiting for verification (implemented, or open with 0 hours left): a mark on its row,
  // never a bar, so the row starts at its first step with work left (owner 2026-12-08).
  const verify = new Map<string, number>();
  for (const n of nodes)
    if (n.kind === 'step' && (toVerify(n) || (n.state !== 'done' && stepHours(n) === 0)))
      verify.set(ref(n), (verify.get(ref(n)) ?? 0) + 1);
  const areaLabel = (repo: string, area: string) => {
    const k = verify.get(area);
    const name = input.areaTitle(repo, area);
    return k ? `${name} · ${w.toVerify.replace('{n}', String(k))}` : name;
  };
  const items = f.items.filter((i) => {
    const n = byId.get(i.id);
    return n !== undefined && stepHours(n) !== 0;
  });
  const rank = (i: (typeof items)[number]) =>
    rows === 'queue'
      ? i.lane === 'owner'
        ? 0
        : i.queue === -1
          ? 1e6
          : i.queue
      : rows === 'area'
        ? i.pinned
          ? -1
          : (i.areaRank ?? 1e6)
        : 0;
  const bars = [...items]
    .sort((a, b) => rank(a) - rank(b) || a.start - b.start)
    .map((i): TimelineBar => {
      const n = byId.get(i.id)!;
      const who =
        i.lane === 'owner'
          ? (input.you?.(i.id) ?? w.youShort)
          : i.queue === -1
            ? w.nightShort
            : i.held && input.queueLabel
              ? input.queueLabel(i.queue)
              : queueName(i.queue);
      const lo = input.when(i.end);
      const hi = input.when(i.endHigh);
      const lands = (i.atLeast ? w.atLeast + ' ' : '') + (lo === hi ? lo : `${lo}–${hi}`);
      const group =
        rows === 'step'
          ? { group: 'steps', groupLabel: w.steps }
          : rows === 'queue'
            ? i.lane === 'owner'
              ? { group: 'you', groupLabel: w.you }
              : i.queue === -1
                ? { group: 'night', groupLabel: w.night }
                : {
                    group: `q${i.queue}`,
                    groupLabel: input.queueLabel?.(i.queue) ?? w.queue.replace('{n}', queueName(i.queue)),
                  }
            : i.pinned
              ? { group: 'now', groupLabel: w.now }
              : { group: ref(n), groupLabel: areaLabel(n.repo, n.area) };
      const icon = input.icon(n.repo);
      return {
        id: i.id,
        label: i.title,
        ...group,
        colorKey: n.area,
        ...colour(n.area),
        ...(icon ? { icon } : {}),
        short: n.stepId,
        detail: `${n.stepId} · ${i.title} · ${who} · ${input.when(i.start)} → ${lands} · ${hoursText(stepHours(n))}${i.critical ? ' · ' + w.critical : ''}`,
        start: localInstant(i.start),
        end: localInstant(i.endHigh),
        tone: i.lane === 'owner' ? 'warn' : i.critical ? 'danger' : i.atLeast ? 'neutral' : 'accent',
      };
    });
  if (rows !== 'area') return bars;
  // Closed areas after the open ones, in the order they closed: one bar from their first to their last closing.
  const open = new Set(bars.map((b) => b.group));
  const closed = new Map<string, { repo: string; area: string; from: string; to: string }>();
  for (const n of nodes) {
    if (n.kind !== 'step' || n.area === 'misc') continue;
    const k = ref(n);
    if (open.has(k) || verify.has(k)) continue;
    if (n.state !== 'done' || !n.closedOn) {
      open.add(k);
      closed.delete(k);
      continue;
    }
    const from = n.implementedOn && n.implementedOn < n.closedOn ? n.implementedOn : n.closedOn;
    const c = closed.get(k);
    closed.set(k, {
      repo: n.repo,
      area: n.area,
      from: c && c.from < from ? c.from : from,
      to: c && c.to > n.closedOn ? c.to : n.closedOn,
    });
  }
  const done = [...closed.entries()]
    .sort((a, b) => a[1].to.localeCompare(b[1].to) || a[0].localeCompare(b[0]))
    .map(([k, c]): TimelineBar => {
      const name = input.areaTitle(c.repo, c.area);
      const icon = input.icon(c.repo);
      return {
        id: `closed:${k}`,
        label: `${name} · ${w.closed}`,
        group: k,
        groupLabel: `${name} · ${w.closed}`,
        colorKey: c.area,
        ...colour(c.area),
        ...(icon ? { icon } : {}),
        short: w.closed,
        detail: `${name} · ${w.closed} ${input.day(c.to)}`,
        start: c.from,
        end: c.to,
        tone: 'ok',
      };
    });
  return [...bars, ...done];
}
