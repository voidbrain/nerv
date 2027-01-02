/**
 * F-256-T13: how often a finding was tried, whatever was said of it and whichever repair it was: jobs that ended with nothing
 * to show, and jobs that were interrupted, which say nothing of the finding but cost the same. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { OutcomeRow } from './keeper-outcome.ts';

/** Tries in `WITHIN_MS`; then it stops and the owner is asked once. */
const TRIES = 2;
/** Interrupted jobs in the same time. */
const BREAKS = 3;
const WITHIN_MS = 14 * 24 * 3_600_000;

type About = Pick<OutcomeRow, 'project' | 'kind' | 'subject'>;

/** Causes that say nothing about the repair: the job never had its chance. */
export const NOT_ITS_FAULT = [
  'runner-missing',
  'signed-out',
  'bad-config',
  'quota',
  'rate-limit',
  'use-limit',
  'day-credit',
  'cancelled',
  'session-resume',
  'git-settings',
  /** B-651-T12: NERV could not add the package the job asked for. */
  'package',
];

export class KeeperTries {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS keeper_tries(project TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,ref TEXT NOT NULL,at TEXT NOT NULL,broke INTEGER NOT NULL,PRIMARY KEY(project,kind,subject,ref))',
    );
  }

  /** Each is kept once, by the job or step it is of. */
  keep(about: readonly About[], of: readonly { ref: string; at: string | null }[], now: Date, broke = false): void {
    const keep = this.db.prepare('INSERT OR IGNORE INTO keeper_tries VALUES(?,?,?,?,?,?)');
    for (const o of about)
      for (const { ref, at } of of) keep.run(o.project, o.kind, o.subject, ref, at ?? now.toISOString(), Number(broke));
  }

  /** Why no job starts for it any more; null while one may. */
  spent(o: About, now: Date): string | null {
    const since = new Date(now.getTime() - WITHIN_MS).toISOString();
    // B-651-T12: tries kept for a job that ended for NERV's own reason count no more.
    const ours = NOT_ITS_FAULT.map((c) => `'${c}'`).join(',');
    const rows = this.db
      .prepare(
        `SELECT broke,count(*) AS n FROM keeper_tries WHERE project=? AND kind=? AND subject=? AND at>?
         AND ref NOT IN (SELECT job_id FROM queue_jobs WHERE cause IN (${ours}))
         GROUP BY broke`,
      )
      .all(o.project, o.kind, o.subject, since) as { broke: number; n: number }[];
    const count = (broke: number) => rows.find((r) => r.broke === broke)?.n ?? 0;
    if (count(0) >= TRIES) return 'It was tried twice.';
    return count(1) >= BREAKS ? 'It was interrupted three times.' : null;
  }
}
