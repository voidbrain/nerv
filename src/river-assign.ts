/**
 * F-181-T15: the river's Unplanned zone and Assign to… (river v2, second pass point 5): the owner's steps with no kept
 * session, the next sessions a step can go to, and where a drop on a session slot places it. A night run's steps are
 * not stored yet (F-170-T15), so only sessions are places. Plain TypeScript, no I/O.
 */
import { ownerSessions, type Forecast } from './forecast.ts';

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
