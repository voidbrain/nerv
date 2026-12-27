/**
 * F-181-T15: the river's Unplanned zone and Assign to… (river v2, second pass point 5): the owner's steps with no kept
 * session and the night-run steps in no night, the next sessions or nights a step can go to, and where a drop on a
 * session slot places it. An agent step goes to a night queue's draft (F-170-T15). Plain TypeScript, no I/O.
 */
import { isoDay, ownerSessions, type Forecast } from './forecast.ts';
import type { WorkGraphNode } from './live-index.ts';
import { nightAfter, packNights, type NightPlan } from './night-queue.ts';

/** A session a step can be kept in: its calendar id, its day and, when not the evening session, its time. */
export interface AssignSlot {
  id: string;
  day: string;
  time?: string;
}

/** A night a step can go to: its calendar id, its night queue, its day and From. */
export interface AssignNight {
  id: string;
  queue: number;
  day: string;
  time: string;
}

/** The night-run steps no queue's batch holds: a batch's step cannot be drafted for a night. */
export function nightRunSteps(
  nodes: readonly Pick<WorkGraphNode, 'id' | 'category'>[],
  batches: readonly { steps: readonly { step: string; state: string }[] }[],
): Set<string> {
  const held = new Set(batches.flatMap((b) => b.steps.flatMap((s) => (s.state === 'released' ? [] : [s.step]))));
  return new Set(nodes.flatMap((n) => (n.category === 'night-run' && !held.has(n.id) ? [n.id] : [])));
}

/** The owner's open steps with no kept session and the `nightRun` steps in no night, in forecast order. */
export function unplannedSteps(
  f: Forecast,
  confirmed: Readonly<Record<string, string>> = {},
  nightRun: ReadonlySet<string> = new Set(),
): string[] {
  const sessions = ownerSessions(f, confirmed);
  return f.items
    .filter((i) => (i.lane === 'owner' ? !sessions.get(i.id)?.kept : nightRun.has(i.id) && i.night === undefined))
    .map((i) => i.id);
}

/** Per night queue, the first night not started with room for a step of `hours`: where its draft goes. */
export function assignNights(
  f: Forecast,
  plans: readonly NightPlan[],
  hours: number | null,
  now: number,
): AssignNight[] {
  return plans.map((plan) => {
    const used = new Map(f.nights.filter((n) => n.queue === plan.queue).map((n) => [n.start, n.hours]));
    const [place] = packNights([{ id: '', hours }], plan, nightAfter(plan, now), used);
    const day = isoDay(place!.night);
    return { id: `night-${plan.queue}-${day}`, queue: plan.queue, day, time: plan.from };
  });
}

const slotOf = (s: Forecast['sessions'][number]): AssignSlot => ({
  id: 'session-' + s.day + (s.time ? 'T' + s.time : ''),
  day: s.day,
  ...(s.time ? { time: s.time } : {}),
});

/** The sessions from `today` (YYYY-MM-DD) on, at most `max`: the places Assign to… offers. */
export function assignSlots(f: Forecast, today: string, max = 5): AssignSlot[] {
  return f.sessions
    .filter((s) => s.day >= today)
    .slice(0, max)
    .map(slotOf);
}

/** The session a calendar slot id names; null for a night or an id no session has. */
export function slotPlace(f: Forecast, slotId: string): AssignSlot | null {
  return f.sessions.map(slotOf).find((s) => s.id === slotId) ?? null;
}
