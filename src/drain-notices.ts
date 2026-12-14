import type { DatabaseSync } from 'node:sqlite';
import { formatDate } from './dates.ts';
import { activeDrain, drainFor, liveRunningJobs } from './eva-jobs.ts';
import { transaction } from './sqlite-transaction.ts';
import { drainUntil } from './update-drain.ts';

/**
 * F-226-T02: the owner hears on Telegram (through the inbox) that NERV drains, once per drain, and that it ended, once.
 * The service tells it on its watch poll, outside the watch's quiet hours: a drain is taken by a process outside the
 * service, and its end may come after a restart. A drain with no job to wait for ends in seconds and says nothing.
 */
const SCHEMA =
  'CREATE TABLE IF NOT EXISTS drain_notices(drain TEXT PRIMARY KEY,started_delivery TEXT NOT NULL,ended_delivery TEXT)';

const IT_FOR: Record<string, string> = {
  update: 'un aggiornamento',
  stop: 'un arresto del servizio',
  uninstall: 'una disinstallazione',
};

function startText(language: 'en' | 'it', reason: string, jobs: string[], time: string): string {
  return language === 'it'
    ? `NERV si sta svuotando per ${IT_FOR[reason] ?? IT_FOR.update}: nessun nuovo job di coding parte. Attendo ${jobs.join(', ')} fino alle ${time} al massimo; il lavoro in corso non viene mai interrotto. \`nerv update --cancel-drain\` annulla.`
    : `NERV is draining for ${drainFor(reason)}: no new coding job starts. Waiting for ${jobs.join(', ')} until ${time} at the latest; running work is never stopped. \`nerv update --cancel-drain\` cancels.`;
}

const endText = (language: 'en' | 'it'): string =>
  language === 'it'
    ? 'NERV non si sta più svuotando: i job di coding possono ripartire.'
    : 'NERV is no longer draining: coding jobs can start again.';

/** Sends what is due; returns how many notices it sent. */
export function drainNotices(
  db: DatabaseSync,
  o: { quiet: boolean; language: 'en' | 'it'; timeZone: string; send: (message: string) => string },
): number {
  if (o.quiet) return 0;
  db.exec(SCHEMA);
  return transaction(db, () => {
    const drain = activeDrain(db);
    const key = drain ? `${drain.started}:${drain.owner}` : '';
    let sent = 0;
    const ended = db.prepare('SELECT drain FROM drain_notices WHERE ended_delivery IS NULL AND drain<>?').all(key) as {
      drain: string;
    }[];
    for (const row of ended) {
      db.prepare('UPDATE drain_notices SET ended_delivery=? WHERE drain=?').run(o.send(endText(o.language)), row.drain);
      sent++;
    }
    if (!drain || db.prepare('SELECT 1 FROM drain_notices WHERE drain=?').get(key)) return sent;
    const jobs = liveRunningJobs(db);
    if (!jobs.length) return sent;
    const until = drainUntil(
      Date.parse(drain.started),
      jobs.map((j) => j.started),
    );
    const text = startText(
      o.language,
      drain.reason,
      jobs.map((j) => j.id),
      formatDate(until, o.language, { timeZone: o.timeZone }).time,
    );
    db.prepare('INSERT INTO drain_notices(drain,started_delivery) VALUES(?,?)').run(key, o.send(text));
    return sent + 1;
  });
}
