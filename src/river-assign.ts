/**
 * F-181-T15: the river's Unplanned zone and Assign to… (river v2, second pass point 5): the owner's steps with no kept
 * session, the next sessions a step can go to, and where a drop on a session slot places it. F-170-T15: an agent step
 * goes to a night queue's draft (Run at night) or leaves it (Not at night). Plain TypeScript, no I/O.
 */
import { ownerSessions, type Forecast } from './forecast.ts';
import type { NightBatch } from './night-queues.ts';

/** A session a step can be kept in: its calendar id, its day and, when not the evening session, its time. */
export interface AssignSlot {
  id: string;
  day: string;
  time?: string;
}

/** The owner's open steps with no kept session, in forecast order. */
export function unplannedSteps(f: Forecast, confirmed: Readonly<Record<string, string>> = {}): string[] {
  const sessions = ownerSessions(f, confirmed);
  return f.items.filter((i) => i.lane === 'owner' && !sessions.get(i.id)?.kept).map((i) => i.id);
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

/** F-170-T15: what the menu offers an agent step at night: Run at night in each night queue, or Not at night. */
export type NightChoice = { queue: number; add: boolean };

/**
 * F-170-T15: a step in a night queue's draft can only leave it (Not at night); a step in a confirmed night batch is
 * frozen, so nothing; any other step can go to each night queue's draft (Run at night).
 */
export function nightChoices(nights: readonly NightBatch[], step: string): NightChoice[] {
  const drafted = nights.find((n) => n.draft.includes(step));
  if (drafted) return [{ queue: drafted.queue, add: false }];
  if (nights.some((n) => n.steps.includes(step))) return [];
  return nights.map((n) => ({ queue: n.queue, add: true }));
}

/** F-170-T15: when a step in a night starts there (epoch ms), the "→ Mon 23:00" its card says; null when not at night. */
export function nightStart(f: Forecast, step: string): number | null {
  const i = f.items.find((x) => x.id === step && x.night);
  return i ? i.start : null;
}
