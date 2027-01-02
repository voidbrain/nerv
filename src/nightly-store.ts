import { ChatPictures, PICTURE_DAYS } from './chat-pictures.ts';
import type { readConfig } from './config.ts';
import type { KajiLink } from './kaji-link.ts';
import type { NoticeWay } from './notice-level.ts';
import { type NumberCheck, runningJobs, startNumberCheck } from './number-check.ts';
import { nightlyPrune } from './retention.ts';
import { startSnapshots } from './snapshots.ts';

/** The night's work on the database: its snapshot, the copies of it, and then what is past its limit goes. */
export function startNightlyStore(o: {
  home: string;
  path: () => string;
  settings: () => Pick<ReturnType<typeof readConfig>, 'timeZone' | 'language' | 'backup' | 'chatPictureDays'>;
  kaji: () => Pick<KajiLink, 'sendBackup'> | undefined;
  notice: (message: string, options: NoticeWay) => Promise<void>;
  /** F-256-T68: the running jobs as the jobs list shows them, compared once a day with their source. */
  running: NumberCheck['shown'];
}): () => Promise<void> {
  startPictureSweep(o.home, o.settings);
  startNumberCheck({
    home: o.home,
    checks: [runningJobs(o.path(), o.running)],
    language: () => o.settings().language,
    say: (line) => o.notice(line, { inboxOnly: true }),
  });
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

/**
 * F-142-T03: deletes the pictures given to Misato that are past their days: at the start and every hour, on its own, so
 * that a snapshot that fails never keeps one longer. Returns its end.
 */
export function startPictureSweep(
  home: string,
  settings: () => { chatPictureDays?: number },
  everyMs = 3_600_000,
): () => void {
  const pictures = new ChatPictures(home);
  const sweep = () => {
    try {
      pictures.sweep(settings().chatPictureDays ?? PICTURE_DAYS);
    } catch (e) {
      console.error(`The pictures of the chat could not be swept: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  sweep();
  const timer = setInterval(sweep, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
