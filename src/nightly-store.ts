import type { readConfig } from './config.ts';
import type { KajiLink } from './kaji-link.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { nightlyPrune } from './retention.ts';
import { startSnapshots } from './snapshots.ts';

/** The night's work on the database: its snapshot, the copies of it, and then what is past its limit goes. */
export function startNightlyStore(o: {
  home: string;
  path: () => string;
  settings: () => Pick<ReturnType<typeof readConfig>, 'timeZone' | 'backup'>;
  kaji: () => Pick<KajiLink, 'sendBackup'> | undefined;
  notice: (message: string, options: { level?: NoticeLevel; inboxOnly?: boolean }) => Promise<void>;
}): () => Promise<void> {
  return startSnapshots(
    o.home,
    o.path,
    () => o.settings().timeZone,
    undefined,
    undefined,
    () => o.settings().backup,
    // F-062-T06: copies to peers go over the Kaji line once it is up; before that they wait.
    (peer, date, copy) =>
      o.kaji()?.sendBackup(peer, date, copy) ??
      Promise.reject(Object.assign(new Error('Kaji line not started'), { code: 'EUNREACHABLE' })),
    undefined,
    // B-161-T02: a snapshot or off-host copy failing two nights in a row reaches the owner's inbox once.
    (message, level) =>
      void o
        .notice(message, { level })
        .catch((error) => console.error(`Backup notice: ${error instanceof Error ? error.message : String(error)}`)),
    undefined,
    // F-137-T03: only once the night's snapshot is there.
    (date, stopped) =>
      nightlyPrune(o.path(), o.home, date, { stopped, notice: (line) => o.notice(line, { inboxOnly: true }) }),
  );
}
