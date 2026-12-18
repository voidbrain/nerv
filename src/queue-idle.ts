/**
 * B-441-T01: a queue that should work and starts nothing. A queue is on (no Pause or Stop, within the queue count),
 * has a batch to run and no job: after 10 minutes like that it is idle, with the supervisor's own wait reason, its
 * kinds, since when and what NERV is doing about it. Served by GET /api/queues/health and named in the idle stall
 * notice (src/stall-notices.ts). Plain TypeScript.
 */
import type { DateLanguage } from './dates.ts';

/** Why a queue starts nothing, as the supervisor knows it. */
export type QueueCause =
  'pr-limit' | 'repo-held' | 'prerequisite' | 'release' | 'card' | 'update-uncertain' | 'disk' | 'index' | 'other';

/** How long a queue that should work may start nothing before it is idle. */
export const QUEUE_IDLE_AFTER_MS = 10 * 60_000;

/** What the supervisor says of one queue after a pass (src/queue-supervisor.ts QueueStatus). */
export interface QueueIdleStatus {
  queue: number;
  control: string | null;
  /** B-441-T04: NERV's own pause (src/queue-hold.ts), or null. */
  held?: string | null;
  /** B-441-T04, review of #1907: the hold lasted past QUEUE_HOLD_STUCK_MS (src/queue-hold.ts): it counts as idle again. */
  heldStuck?: boolean;
  batch: number | null;
  job: unknown;
  wait: string | null;
  causes: readonly QueueCause[];
}

export interface QueueHealth {
  queue: number;
  /** working: a job runs or the queue need not work; waiting: starts nothing (or NERV holds it), under 10 minutes; idle: 10 or more. */
  state: 'working' | 'waiting' | 'idle';
  batch: number | null;
  /** The supervisor's wait reason, in NERV's language; null while it works. */
  wait: string | null;
  causes: QueueCause[];
  /** Since when it starts nothing (ISO); null while it works. */
  since: string | null;
  /** What NERV does about it, in NERV's language; null while it works. */
  action: string | null;
}

const ACTIONS: Record<DateLanguage, Record<QueueCause, string>> = {
  en: {
    'pr-limit': 'starts the next step once the open PRs fall under the limit',
    'repo-held': "starts once the repository's job or lander ends",
    prerequisite: 'starts once the prerequisite is done or merged',
    release: 'starts once the release is published',
    card: 'waits for your card in the inbox',
    'update-uncertain': 'waits for you to reconcile (nerv eva reconcile)',
    disk: 'starts once the disk has room again',
    index: 'reads the live index again every minute',
    other: 'checks again every minute',
  },
  it: {
    'pr-limit': 'avvia il passo successivo quando le PR aperte scendono sotto il limite',
    'repo-held': 'avvia quando il job o il lander del repository finisce',
    prerequisite: 'avvia quando il prerequisito è fatto o unito',
    release: 'avvia quando la release è pubblicata',
    card: 'aspetta la tua carta nella posta',
    'update-uncertain': 'aspetta che tu riconcili (nerv eva reconcile)',
    disk: 'avvia quando il disco ha di nuovo spazio',
    index: "rilegge l'indice live ogni minuto",
    other: 'ricontrolla ogni minuto',
  },
};

/** Whether the queue should be working: on, not held by NERV (or held past its limit), within the count, a batch to run, no job. */
export const shouldWork = (s: QueueIdleStatus, count: number): boolean =>
  s.control === null && (!s.held || !!s.heldStuck) && s.queue <= count && s.batch !== null && !s.job;

/**
 * Keeps, per queue, since when it should work and starts nothing: a queue that works again, or need not, drops out.
 * Returns the new map; `prev` is left as it is.
 */
export function trackIdle(
  prev: ReadonlyMap<number, string>,
  statuses: readonly QueueIdleStatus[],
  count: number,
  now: Date,
): Map<number, string> {
  const next = new Map<number, string>();
  for (const s of statuses) if (shouldWork(s, count)) next.set(s.queue, prev.get(s.queue) ?? now.toISOString());
  return next;
}

/** Each queue's health: idle once it has started nothing for 10 minutes while it should work. */
export function queueHealth(
  statuses: readonly QueueIdleStatus[],
  since: ReadonlyMap<number, string>,
  now: Date,
  language: DateLanguage,
): QueueHealth[] {
  return statuses.map((s) => {
    const from = since.get(s.queue);
    if (from === undefined) {
      // B-441-T08: "working" only while a job runs or the queue need not work; NERV's own hold starts nothing, so it waits.
      if (!s.job && s.control === null && s.batch !== null && s.held && !s.heldStuck)
        return {
          queue: s.queue,
          state: 'waiting',
          batch: s.batch,
          wait: s.wait ?? s.held,
          causes: ['prerequisite'],
          since: null,
          action: ACTIONS[language].prerequisite,
        };
      return { queue: s.queue, state: 'working', batch: s.batch, wait: null, causes: [], since: null, action: null };
    }
    const causes: QueueCause[] = s.causes.length ? [...s.causes] : ['other'];
    return {
      queue: s.queue,
      state: now.getTime() - Date.parse(from) >= QUEUE_IDLE_AFTER_MS ? 'idle' : 'waiting',
      batch: s.batch,
      wait: s.wait,
      causes,
      since: from,
      action: causes.map((c) => ACTIONS[language][c]).join('; '),
    };
  });
}
