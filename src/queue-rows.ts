/**
 * F-221-T03: one row per queue with its state and its Pause, Stop and Resume: the Timeline's rows and the agents panel
 * (F-174-T07). The state comes from the queue's stored control (GET /api/queues/controls) first, then its health (GET
 * /api/queues/health); what was not read is `unknown`. Plain TypeScript, no I/O.
 */
import type { ForecastSettings } from './forecast.ts';
import type { NightPlan } from './night-queue.ts';
import { queueHealthWait, type QueueHealth } from './queue-idle.ts';
import type { QueueControlState } from './queue-runs.ts';

export interface ControlRow {
  queue: number;
  /** Its night settings, for a night queue. */
  night: NightPlan | null;
  state: 'working' | 'waiting' | 'stuck' | 'idle' | 'paused' | 'stopped' | 'unknown';
  /** Paused or stopped while its job still runs: the step ends first, or the stop is on its way. */
  ending: boolean;
  /** Why it starts nothing and what NERV does about it; null when nothing says. */
  why: string | null;
  /** Since when it starts nothing (ISO). */
  since: string | null;
  /** The button that holds the queue or lets it go on; null when the controls were not read, or for a Pause above the number. */
  hold: 'pause' | 'resume' | null;
  stop: boolean;
}

type Saved = Pick<Partial<ForecastSettings>, 'queues' | 'nights'>;
type HealthByQueue = ReadonlyMap<number, QueueHealth>;

/**
 * The saved queues, the night queues, and the queues above the number that still work or hold a batch (B-505-T02);
 * without the removed ones, which the River's Run block brings back (F-185-T43).
 */
export function shownQueues(
  saved: Saved,
  health: HealthByQueue | null,
  controls: readonly QueueControlState[] | null,
): number[] {
  const removed = new Set(controls?.flatMap((c) => (c.removed ? [c.queue] : [])));
  const above = [...(health?.values() ?? [])].filter((h) => h.state === 'working' || h.noEnd === 'drain');
  const queues = [
    ...Array.from({ length: saved.queues ?? 1 }, (_, i) => i + 1),
    ...(saved.nights ?? []).map((n) => n.queue),
    ...above.map((h) => h.queue),
  ];
  return [...new Set(queues)].filter((q) => !removed.has(q)).sort((a, b) => a - b);
}

/** `controls` and `health` are null when they could not be read. */
export function controlRows(
  saved: Saved,
  controls: readonly QueueControlState[] | null,
  health: HealthByQueue | null,
): ControlRow[] {
  return shownQueues(saved, health, controls).map((queue) => {
    const night = saved.nights?.find((n) => n.queue === queue) ?? null;
    const row = { queue, night, ending: false, why: null, since: null };
    if (!controls) return { ...row, state: 'unknown', hold: null, stop: false };
    const control = controls.find((c) => c.queue === queue)?.control ?? null;
    const h = health?.get(queue);
    const above = !night && queue > (saved.queues ?? 1);
    const buttons = { hold: control ? 'resume' : above ? null : 'pause', stop: control !== 'stopped' } as const;
    if (control) return { ...row, ...buttons, state: control, ending: h?.state === 'working' };
    // A health older than the owner's Resume still says paused or stopped.
    if (!h || h.state === 'paused' || h.state === 'stopped') return { ...row, ...buttons, state: 'unknown' };
    const state = h.state === 'idle' ? 'stuck' : h.state === 'waiting' && h.batch === null ? 'idle' : h.state;
    return { ...row, ...buttons, state, why: queueHealthWait(h), since: h.since };
  });
}

/** Whether every one of these queues is paused or stopped, some are, or none is. */
export function allHeld(queues: readonly number[], controls: readonly QueueControlState[]): 'all' | 'some' | 'none' {
  const held = queues.filter((q) => controls.some((c) => c.queue === q)).length;
  return held === 0 ? 'none' : held === queues.length ? 'all' : 'some';
}
