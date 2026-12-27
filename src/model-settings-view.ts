/**
 * F-130-T40: the model settings of the old dashboard on /full: how long the local model stays loaded (F-144-T07) and the
 * first reply cold and warm (F-144-T05). Plain TypeScript, no framework and no Node built-ins, so web/src/ imports it.
 */
import type { FirstTokenMedian } from './first-token.ts';
import type { LocalRoute } from './model.ts';

const ALWAYS = 'always';
/** What the service uses when nothing is saved (DEFAULT_KEEP_ALIVE in model.ts, which a page cannot import). */
export const DEFAULT_KEEP_LOADED = '30m';
export const KEEP_LOADED_CHOICES: readonly string[] = ['15m', '30m', '1h', '2h', '4h', '8h', '12h', '24h', ALWAYS];

/** The choice the saved local route stands for. */
export function keepLoadedValue(local?: LocalRoute): string {
  return local?.alwaysLoaded ? ALWAYS : (local?.keepAlive ?? DEFAULT_KEEP_LOADED);
}

/** The `warm` part of PUT /api/models for a choice: a duration also ends Always. */
export function keepLoadedChange(choice: string): { keepAlive?: string; alwaysLoaded: boolean } {
  return choice === ALWAYS ? { alwaysLoaded: true } : { keepAlive: choice, alwaysLoaded: false };
}

export interface FirstReplyRow {
  model: string;
  coldMs: number | null;
  coldSamples: number;
  warmMs: number | null;
  warmSamples: number;
}

/** One row per model from doctor's `firstToken`; none while it is still words ("no data yet") or not read. */
export function firstReplyRows(firstToken: unknown): FirstReplyRow[] {
  if (!firstToken || typeof firstToken !== 'object') return [];
  return Object.entries(firstToken as Record<string, { cold: FirstTokenMedian; warm: FirstTokenMedian }>).map(
    ([model, { cold, warm }]) => ({
      model,
      coldMs: cold.medianMs,
      coldSamples: cold.samples,
      warmMs: warm.medianMs,
      warmSamples: warm.samples,
    }),
  );
}
