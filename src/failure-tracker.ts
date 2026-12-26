import { readFileSync, writeFileSync } from 'node:fs';
import { formatDate } from './dates.ts';
import type { NoticeLevel } from './notice-levels.ts';
/**
 * B-161: failures in a row per class (the nightly snapshot, each off-host copy, push delivery, the daily update check),
 * kept in one file in the data home so a restart between two failures still counts two, and so the processes that
 * track (the service, the store) and the Health page share it. The second failure in a row tells the owner once, with
 * the reason only; the next success after that tells them it works again. One failure only logs.
 */
export const FAILURES_FILE = 'backup-failures.json';

type Failures = Record<string, { date: string; nights: number; first?: string; label?: string }>;

const read = (file: string): Failures => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Failures;
  } catch {
    return {}; // no failure yet
  }
};

export type FailureTracker = ReturnType<typeof failureTracker>;

export function failureTracker(file: string, notify: (message: string, level: NoticeLevel) => unknown) {
  const write = (all: Failures) => writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  /**
   * A notice that could not be written puts the class's entry back, so the next attempt tells it; the other classes
   * stay as they are now. A write still going counts as told: the entry stays, so the next attempt does not send it
   * twice.
   */
  const tell = (kind: string, before: Failures, message: string, level: NoticeLevel) => {
    const putBack = () => {
      const { [kind]: _, ...rest } = read(file);
      write(before[kind] ? { ...rest, [kind]: before[kind] } : rest);
    };
    try {
      void Promise.resolve(notify(message, level))
        .catch((e: unknown) => {
          const why = e instanceof Error ? e.message : String(e);
          console.error(`A failure notice was not written (${why}); NERV tries again.`);
          putBack();
        })
        .catch(() => console.error('A failure notice was not written and its entry could not be put back.'));
    } catch (e) {
      putBack();
      throw e;
    }
  };
  return {
    /**
     * `key` names the attempt (a night, a day, a delivery), so the same attempt again is counted once. With `apartMs`,
     * for something tried all the time, each count needs that long after the one before.
     */
    failed(
      kind: string,
      key: string,
      label: string,
      why: string,
      words: { inARow: string; next: string; at?: Date; apartMs?: number } = {
        inARow: 'two nights in a row',
        next: 'NERV tries again tomorrow.',
      },
    ) {
      const all = read(file);
      const was = all[kind];
      if (was?.date === key) return;
      const nights = (was?.nights ?? 0) + 1;
      const at = words.at ?? new Date();
      const first = was?.first ?? at.toISOString();
      if (was && words.apartMs && at.getTime() - Date.parse(first) < was.nights * words.apartMs) return;
      write({ ...all, [kind]: { date: key, nights, first, label } });
      // F-249: with no fresh backup the owner must hear it; push and the update check are tried again by NERV.
      const level = kind === 'push' || kind === 'update-check' ? 'info' : 'important';
      if (nights === 2) tell(kind, all, `${label} failed ${words.inARow} (${why}); ${words.next}`, level);
    },
    succeeded(kind: string, label: string) {
      const all = read(file);
      const was = all[kind];
      if (!was) return;
      const { [kind]: _, ...rest } = all;
      write(rest);
      if (was.nights >= 2) tell(kind, all, `${label} works again.`, 'info');
    },
  };
}

/** B-161-T03: the classes failing now (twice or more in a row), for the Health page: label and first failure time. */
export function failingNow(file: string): { kind: string; label: string; first: string; times: number }[] {
  return Object.entries(read(file))
    .filter(([, f]) => f.nights >= 2 && f.first && f.label)
    .map(([kind, f]) => ({ kind, label: f.label!, first: f.first!, times: f.nights }));
}

/** B-161-T03: one line per class failing now, for the degraded list of doctor and the Health page. */
export function failingReasons(file: string, timeZone?: string, now = new Date()): string[] {
  return failingNow(file).map((f) => {
    const since = formatDate(f.first, 'en', { now, timeZone });
    return `${f.label} failing since ${since.short} ${since.time} (${f.times} times in a row).`;
  });
}
