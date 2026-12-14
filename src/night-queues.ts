/**
 * F-170-T15 (owner 2026-12-13): a night queue is one of NERV's numbered queues marked night, with its own runner and
 * model (a pick list, never free text) and the hours it runs, From to To (23:00 to 05:00 by default; a To at or before
 * the From ends the next morning). Its batches, report and river are the other queues'; its next batch is the owner's
 * draft until Confirm batch freezes it. Kept in NERV's SQLite by src/queue-store.ts. Plain TypeScript.
 */
import { RUNNERS, runnerModels, type Runner } from './queue-runs.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const NIGHT_FROM = '23:00';
export const NIGHT_TO = '05:00';

export interface NightQueue {
  queue: number;
  runner: Runner;
  model: string;
  /** HH:MM, local time. */
  from: string;
  /** HH:MM, local time; at or before `from`: the next morning. */
  to: string;
}

/** A night queue with its open batch steps (confirmed, frozen) and its draft, both in their order. */
export interface NightBatch extends NightQueue {
  steps: string[];
  draft: string[];
}

const KEYS = new Set(['runner', 'model', 'from', 'to']);

/** A night queue's settings, checked: a runner, a model from that runner's list, From and To as HH:MM. */
export function parseNight(queue: number, value: unknown): NightQueue {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.has(k)))
    throw new Error('A night queue takes runner, model, from and to.');
  if (!RUNNERS.includes(v.runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
  const runner = v.runner as Runner;
  if (typeof v.model !== 'string' || !runnerModels(runner).includes(v.model))
    throw new Error(`${runner} offers: ${runnerModels(runner).join(', ')}.`);
  const from = v.from ?? NIGHT_FROM;
  const to = v.to ?? NIGHT_TO;
  if (typeof from !== 'string' || !TIME.test(from) || typeof to !== 'string' || !TIME.test(to))
    throw new Error('from and to are times of day, HH:MM.');
  if (from === to) throw new Error('A night ends at another time than it starts.');
  return { queue, runner, model: v.model, from, to };
}

const minutes = (t: string) => {
  const m = TIME.exec(t)!;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** The hours a night runs, From to To (past midnight when To is at or before From). */
export function nightLength(q: Pick<NightQueue, 'from' | 'to'>): number {
  const d = minutes(q.to) - minutes(q.from);
  return (d > 0 ? d : d + 24 * 60) / 60;
}

/** The start (epoch ms) of the night that runs at `at`, or of the next one when none runs then. */
export function nightAt(q: Pick<NightQueue, 'from' | 'to'>, at: number): number {
  const start = new Date(at);
  start.setHours(0, minutes(q.from), 0, 0);
  const length = nightLength(q) * HOUR;
  if (start.getTime() - DAY + length > at) return start.getTime() - DAY;
  return start.getTime() + length > at ? start.getTime() : start.getTime() + DAY;
}

/**
 * Where a step of `hours` goes in the queue's nights, no earlier than `ready`: the first night with room for all of
 * it (small steps pack into one night, in the order), and a step longer than a night from an empty night on. `used`
 * holds the hours taken in each night (by its start) and is updated.
 */
export function placeInNights(
  q: Pick<NightQueue, 'from' | 'to'>,
  ready: number,
  hours: number,
  used: Map<number, number>,
): { start: number; end: number; nights: { at: number; hours: number }[] } {
  const length = nightLength(q);
  let at = nightAt(q, ready);
  for (let guard = 0; guard < 400; guard++, at += DAY) {
    const done = used.get(at) ?? 0;
    const begin = Math.max(at + done * HOUR, ready);
    const room = (at + length * HOUR - begin) / HOUR;
    if (hours <= length ? room + 1e-9 < hours : done > 0 || begin > at) continue;
    const nights: { at: number; hours: number }[] = [];
    let left = hours;
    let night = at;
    let from = begin;
    let end = begin;
    while (left > 1e-9) {
      const take = Math.min(left, (night + length * HOUR - from) / HOUR);
      used.set(night, (used.get(night) ?? 0) + take);
      nights.push({ at: night, hours: take });
      end = from + take * HOUR;
      left -= take;
      night += DAY;
      from = night;
    }
    return { start: begin, end, nights };
  }
  return { start: at, end: at, nights: [] };
}
