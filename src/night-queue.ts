/**
 * F-170-T15: a night queue is one of NERV's numbered queues marked night (owner 2026-12-13), with its runner, a model
 * from that runner's list and its From and To hours (23:00 to 05:00 by default; a To at or before the From is the next
 * morning). Run at night drafts a step into its next batch; a draft packs into the first night with room for its hours
 * and runs only once the owner confirms the batch. Plain TypeScript, no I/O; times are local.
 */
import { RUNNERS, runnerModels, type Runner } from './queue-runs.ts';

export const NIGHT_FROM = '23:00';
export const NIGHT_TO = '05:00';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEYS = new Set(['runner', 'model', 'from', 'to']);

export interface NightQueue {
  queue: number;
  runner: Runner;
  model: string;
  /** When each night starts and ends, HH:MM local time. */
  from: string;
  to: string;
}

/** A night queue as the service serves it: its confirmed batch's open steps and its drafts, in order. */
export interface NightPlan extends NightQueue {
  /** The latest batch while it has open steps: when it was frozen and those steps. */
  batch: { frozen: string; steps: string[] } | null;
  drafts: string[];
}

/** A night queue's settings, checked: the runner's own model list, From and To as HH:MM, never the same time. */
export function parseNightQueue(queue: number, value: unknown): NightQueue {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.has(k)))
    throw new Error('A night queue takes runner, model, from and to.');
  if (!RUNNERS.includes(v.runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
  const runner = v.runner as Runner;
  const models = runnerModels(runner);
  const model = v.model ?? 'default';
  if (typeof model !== 'string' || !models.includes(model))
    throw new Error(`model is one of ${runner}'s: ${models.join(', ')}.`);
  const from = v.from ?? NIGHT_FROM;
  const to = v.to ?? NIGHT_TO;
  if (typeof from !== 'string' || !TIME.test(from) || typeof to !== 'string' || !TIME.test(to))
    throw new Error('from and to are times of day, HH:MM.');
  if (from === to) throw new Error('a night ends at another time than it starts.');
  return { queue, runner, model, from, to };
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** A night's length in hours. */
export function nightLength(n: Pick<NightQueue, 'from' | 'to'>): number {
  const d = minutes(n.to) - minutes(n.from);
  return (d > 0 ? d : d + 1440) / 60;
}

/** The night starting on the calendar day of `t` (local), `days` days later. */
function startOn(t: number, from: string, days = 0): number {
  const d = new Date(t);
  d.setDate(d.getDate() + days);
  d.setHours(Number(from.slice(0, 2)), Number(from.slice(3)), 0, 0);
  return d.getTime();
}

/** The first night that has not started at `at`: a draft never runs in a night already under way. */
export function nightAfter(n: Pick<NightQueue, 'from'>, at: number): number {
  const s = startOn(at, n.from);
  return s >= at ? s : startOn(at, n.from, 1);
}

/** The night running at `at`, or the next one. */
export function nightAt(n: Pick<NightQueue, 'from' | 'to'>, at: number): number {
  const before = startOn(at, n.from, startOn(at, n.from) > at ? -1 : 0);
  // The end on the wall clock (the next morning when To is at or before From), so a DST night ends at its To.
  const end = startOn(before, n.to, minutes(n.to) > minutes(n.from) ? 0 : 1);
  return end > at ? before : nightAfter(n, at);
}

export interface NightPlace {
  step: string;
  /** The night's start (epoch ms) and the step's start within it. */
  night: number;
  start: number;
  hours: number;
}

/**
 * Packs steps, in order, into nights from the one starting at `first`: each goes to the first night with room for its
 * hours, so small steps share a night until it is full; a step longer than a night takes an empty night of its own.
 * Unknown hours count as none. `used` holds the hours each night (by its start) already holds, and is updated.
 */
export function packNights(
  steps: readonly { id: string; hours: number | null }[],
  n: Pick<NightQueue, 'from' | 'to'>,
  first: number,
  used = new Map<number, number>(),
): NightPlace[] {
  const length = nightLength(n);
  return steps.map((s) => {
    const hours = Math.max(0, s.hours ?? 0);
    for (let day = 0; ; day++) {
      const night = startOn(first, n.from, day);
      const held = used.get(night) ?? 0;
      if (held === 0 || held + hours <= length + 1e-9) {
        used.set(night, held + hours);
        return { step: s.id, night, start: night + held * 3_600_000, hours };
      }
    }
  });
}
