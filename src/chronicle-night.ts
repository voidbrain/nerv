import type { DatabaseSync } from 'node:sqlite';
import { localClock } from './brief.ts';
import {
  ensureEvaChronicleDay,
  readEvaChronicleEntry,
  type ChronicleDay,
  type ChronicleRetellOptions,
  type StoredEvaEntry,
} from './chronicle.ts';

/** Maximum number of missing past days written in a single nightly pass, so a long gap cannot occupy the night. */
export const DEFAULT_NIGHT_CHRONICLE_MAX_DAYS = 3;

/** Width of the night window in minutes starting from Instrumentality's scheduled time. */
export const NIGHT_WINDOW_MINUTES = 180;

const IDLE_NIGHT_START_MINUTES = 60; // 01:00 local time
const IDLE_NIGHT_END_MINUTES = 360; // 06:00 local time

const parseClockMinutes = (hhmm: string): number | undefined => {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return undefined;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return undefined;
  return h * 60 + m;
};

/**
 * Returns true when `now` falls inside the nightly chronicle window derived from Instrumentality's schedule
 * (no separate schedule setting): `[at, at + 3h)` for `{ at }`, or `01:00–06:00` local time for `{ when: 'idle' }`.
 */
export function isInChronicleNightWindow(
  now: Date,
  timeZone: string,
  mode: { at: string } | { when: 'idle' } | undefined,
): boolean {
  if (!mode) return false;
  const { minutes } = localClock(now, timeZone);
  if ('at' in mode) {
    const start = parseClockMinutes(mode.at);
    if (start === undefined) return false;
    const elapsed = (minutes - start + 1440) % 1440;
    return elapsed < NIGHT_WINDOW_MINUTES;
  }
  return minutes >= IDLE_NIGHT_START_MINUTES && minutes < IDLE_NIGHT_END_MINUTES;
}

export interface NightChroniclePassOptions {
  db: DatabaseSync;
  days: ChronicleDay[];
  language: 'it' | 'en';
  timeZone: string;
  mode: { at: string } | { when: 'idle' } | undefined;
  now?: Date;
  maxDays?: number;
  /** Returns true when another night model run (Instrumentality or a Gauntlet run) is active. */
  otherRunActive?: () => boolean | Promise<boolean>;
  /** Serialises each model call through the single-model queue so at most one call runs at a time. */
  enqueueModelCall?: <T>(fn: () => Promise<T>) => Promise<T>;
  askModel: (prompt: string) => Promise<string>;
  retellOptions?: ChronicleRetellOptions;
}

export interface NightChroniclePassResult {
  written: StoredEvaEntry[];
  skippedReason?: 'outside-window' | 'other-run-active';
}

/**
 * Runs one nightly pass to write missing completed Eva chronicle days (strictly before today), one day at a time,
 * through the single-model queue. Persists each day immediately so a restart neither repeats nor skips a day,
 * and caps the number of days per night so a long gap cannot occupy the night.
 */
export async function runNightChroniclePass(options: NightChroniclePassOptions): Promise<NightChroniclePassResult> {
  const now = options.now ?? new Date();
  if (!isInChronicleNightWindow(now, options.timeZone, options.mode)) {
    return { written: [], skippedReason: 'outside-window' };
  }
  if (await options.otherRunActive?.()) {
    return { written: [], skippedReason: 'other-run-active' };
  }

  const today = localClock(now, options.timeZone).date;
  const maxDays = Math.max(1, Math.floor(options.maxDays ?? DEFAULT_NIGHT_CHRONICLE_MAX_DAYS));
  const missing = options.days
    .filter((d) => d.day < today && !readEvaChronicleEntry(options.db, d.day, options.language))
    .slice(0, maxDays);

  if (!missing.length) return { written: [] };

  const runQueued = options.enqueueModelCall ?? (<T>(fn: () => Promise<T>) => fn());
  const askQueued = (prompt: string) => runQueued(() => options.askModel(prompt));
  const retellOptions: ChronicleRetellOptions | undefined = options.retellOptions
    ? {
        ...options.retellOptions,
        ...(options.retellOptions.fallbackModel
          ? { fallbackModel: (prompt: string) => runQueued(() => options.retellOptions!.fallbackModel!(prompt)) }
          : {}),
      }
    : undefined;

  const written: StoredEvaEntry[] = [];
  for (const day of missing) {
    if (await options.otherRunActive?.()) break;
    const entry = await ensureEvaChronicleDay(options.db, day, askQueued, options.language, {
      ...retellOptions,
      now: () => now,
    });
    written.push(entry);
  }
  return { written };
}
