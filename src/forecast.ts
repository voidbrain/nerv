/**
 * F-170-T02: the forecast behind the Workshop's Timeline (docs/decisions/forecast.md, model B, owner 2026-12-07).
 * Open steps are walked in the committed queue order (placement); each agent step goes to the queue that can start it
 * first, no earlier than its last prerequisite lands; the owner's steps go into 30-minute evening sessions. Every
 * landing is a range: once with the median ratio of actual to estimated hours, once with the 80th percentile. A step
 * with no estimate makes itself and everything after it on its queue "at least". Plain TypeScript, no I/O.
 */
import type { WorkGraphNode } from './live-index.ts';

const DAY = 86_400_000;
/** The owner's evening session (owner decision 2, F-170-T08): starts at 19:00 local time, 30 minutes long. */
export const SESSION_HOUR = 19;
export const SESSION_MINUTES = 30;
/** With fewer than this many measured steps the ratios fall back to 1 and 1.5 and say so. */
const MIN_SAMPLES = 5;
/** Agent hours per queue per day when nothing was measured: an assumption the page labels as one. */
export const ASSUMED_HOURS_PER_DAY = 4;

export interface ForecastSettings {
  queues: number;
  /** Agent hours one queue delivers per calendar day. */
  hoursPerDay: number;
}

export interface Speed {
  /** Agent hours per day measured over the last 14 days (all queues together); null when nothing landed. */
  hoursPerDay: number | null;
  medianRatio: number;
  highRatio: number;
  /** How many closed steps with both an estimate and actual hours the ratios come from. */
  samples: number;
}

export interface ForecastItem {
  id: string;
  title: string;
  area: string;
  areaRank: number | null;
  pinned: boolean;
  lane: 'agent' | 'owner';
  /** 1-based queue for agent steps; 0 for the owner's sessions. */
  queue: number;
  start: number;
  /** Landing with the median ratio, and with the 80th percentile. */
  end: number;
  endHigh: number;
  atLeast: boolean;
  critical: boolean;
}

export interface Forecast {
  items: ForecastItem[];
  /** The last landing (high end); null with nothing open. */
  last: number | null;
}

const isOwner = (n: WorkGraphNode) => n.ownerKind !== null || ((n.agentHours ?? 0) === 0 && (n.ownerHours ?? 0) > 0);
const hoursOf = (n: WorkGraphNode): number | null =>
  isOwner(n) ? (n.ownerHours ?? n.remainingHours) : (n.remainingHours ?? n.agentHours);
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;

/** Speed and estimate ratios from the graph's own closed steps. */
export function measuredSpeed(nodes: readonly WorkGraphNode[], now: number): Speed {
  const since = now - 14 * DAY;
  let recent = 0;
  const ratios: number[] = [];
  for (const n of nodes) {
    if (n.kind !== 'step' || isOwner(n)) continue;
    const landed = Date.parse(n.closedOn ?? n.implementedOn ?? '');
    const actual = n.actualHours;
    if (Number.isFinite(landed) && landed >= since && landed <= now) recent += actual ?? n.agentHours ?? 0;
    if (actual !== null && actual > 0 && (n.agentHours ?? n.estimate ?? 0) > 0)
      ratios.push(actual / (n.agentHours ?? n.estimate)!);
  }
  ratios.sort((a, b) => a - b);
  const enough = ratios.length >= MIN_SAMPLES;
  return {
    hoursPerDay: recent > 0 ? Math.round((recent / 14) * 10) / 10 : null,
    medianRatio: enough ? quantile(ratios, 0.5) : 1,
    highRatio: enough ? Math.max(quantile(ratios, 0.8), quantile(ratios, 0.5)) : 1.5,
    samples: ratios.length,
  };
}

/** The next owner session that starts at or after `t` (19:00 local time). */
function sessionAt(t: number): number {
  const d = new Date(t);
  d.setHours(SESSION_HOUR, 0, 0, 0);
  return d.getTime() >= t ? d.getTime() : d.getTime() + DAY;
}

function schedule(
  open: readonly WorkGraphNode[],
  settings: ForecastSettings,
  ratio: number,
  now: number,
): Map<string, { start: number; end: number; queue: number; atLeast: boolean }> {
  const out = new Map<string, { start: number; end: number; queue: number; atLeast: boolean }>();
  const free = Array.from({ length: Math.max(1, settings.queues) }, () => ({ at: now, atLeast: false }));
  const sessionUsed = new Map<number, number>();
  const msPerHour = DAY / Math.max(0.1, settings.hoursPerDay);
  for (const n of open) {
    let ready = now;
    let atLeast = false;
    for (const dep of n.dependsOn) {
      const d = out.get(dep);
      if (d) {
        ready = Math.max(ready, d.end);
        atLeast ||= d.atLeast;
      }
    }
    const hours = hoursOf(n);
    const unknown = hours === null || n.estimateMissing;
    if (isOwner(n)) {
      const minutes = Math.max(1, Math.round((hours ?? 0) * 60));
      let session = sessionAt(ready);
      while ((sessionUsed.get(session) ?? 0) > 0 && (sessionUsed.get(session) ?? 0) + minutes > SESSION_MINUTES)
        session += DAY;
      sessionUsed.set(session, (sessionUsed.get(session) ?? 0) + minutes);
      out.set(n.id, { start: session, end: session + minutes * 60_000, queue: 0, atLeast: atLeast || unknown });
      continue;
    }
    let q = 0;
    for (let i = 1; i < free.length; i++) if (Math.max(free[i]!.at, ready) < Math.max(free[q]!.at, ready)) q = i;
    const start = Math.max(free[q]!.at, ready);
    const end = start + (hours ?? 0) * ratio * msPerHour;
    const less = atLeast || unknown || free[q]!.atLeast;
    free[q] = { at: end, atLeast: less };
    out.set(n.id, { start, end, queue: q + 1, atLeast: less });
  }
  return out;
}

/** The forecast of every open step, in the committed order (placement; unplaced steps last, by id). */
export function forecast(
  nodes: readonly WorkGraphNode[],
  settings: ForecastSettings,
  speed: Speed,
  now: number,
): Forecast {
  const open = nodes
    .filter((n) => n.kind === 'step' && n.state !== 'done')
    .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id));
  const low = schedule(open, settings, speed.medianRatio, now);
  const high = schedule(open, settings, speed.highRatio, now);
  const items = open.map((n): ForecastItem => {
    const l = low.get(n.id)!;
    return {
      id: n.id,
      title: n.title,
      area: n.area,
      areaRank: n.areaRank,
      pinned: n.pinned,
      lane: isOwner(n) ? 'owner' : 'agent',
      queue: l.queue,
      start: l.start,
      end: l.end,
      endHigh: Math.max(l.end, high.get(n.id)!.end),
      atLeast: l.atLeast,
      critical: n.onCriticalPath,
    };
  });
  return { items, last: items.length ? Math.max(...items.map((i) => i.endHigh)) : null };
}

/** A local calendar day as YYYY-MM-DD (the Gantt's day cells). */
export function isoDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
