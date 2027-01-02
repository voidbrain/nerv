/**
 * F-256-T13: how many of the keepers' repairs began in the last 24 hours over all projects, with their tokens, against
 * the limits of config.json (`repairsPerDay`, `repairTokensPerDay`). Counted from the receipts, which stand before a job
 * starts, so two queues never take the same last place. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { RepairLimits, Switches } from './config-switches.ts';
import { KEEPERS_SCHEDULE } from './keeper-duties.ts';

export const REPAIRS_PER_DAY = 12;
export const REPAIR_TOKENS_PER_DAY = 40_000_000;
/** F-256-T78: how many of them may be late looks at built steps: many are due at once, and none is urgent. */
export const LATE_LOOKS_PER_DAY = 2;
/** What one may use: the next one, one that runs, and one that did not say. Nine coding jobs in ten used less. */
export const REPAIR_SHARE = 4_000_000;
const DAY_MS = 24 * 3_600_000;

/** Why a queue lets a repair go: no failed try (src/keeper-repair.ts offers it again under a new step). */
export const NEXT_DAY = 'It waits for the next day: the repairs of the last 24 hours reached their limit.';

/** Why a queue lets a repair go when the repairs are off; no failed try either. */
export const REPAIRS_OFF = 'The repairs are switched off, or the look of the project keepers is paused.';

/** Why a queue lets a repair go when somebody has it in hand at its start; no failed try. */
export const REPAIR_HELD = 'Somebody has it in hand, or it waits for the owner.';
/** Each reason by what the job waits for. */
export const LET_GO: Readonly<Record<string, string>> = {
  'repair-day': NEXT_DAY,
  'repair-off': REPAIRS_OFF,
  'repair-held': REPAIR_HELD,
};
/** None of them is a try; who has it in hand may follow. */
export const letGo = (note: string | null): boolean =>
  [NEXT_DAY, REPAIRS_OFF, REPAIR_HELD].some((why) => note?.startsWith(why));

export interface RepairDay {
  ran: number;
  limit: number;
  tokens: number;
  tokenLimit: number;
  /** None starts now. */
  full: boolean;
  /** When the next may start; null when one may now, or when a limit is 0. */
  next: string | null;
}

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

/** No repair starts or goes on: `autoRepair` is off in config.json, or the owner paused the keepers' look. */
export const repairsOff = (db: DatabaseSync, { autoRepair = true }: Switches): boolean =>
  !autoRepair ||
  (has(db, 'schedules') &&
    db.prepare("SELECT 1 FROM schedules WHERE id=? AND state='paused'").get(KEEPERS_SCHEDULE) !== undefined);

export interface LookDay {
  ran: number;
  limit: number;
}
/** The late looks that began in the last 24 hours or still run, over all projects. */
export function lookDay(db: DatabaseSync, now = new Date()): LookDay {
  const { ran } =
    has(db, 'eva_jobs') && has(db, 'keeper_repairs')
      ? (db
          .prepare(
            `SELECT count(*) AS ran FROM eva_jobs WHERE id GLOB 'coding-k-[0-9]*' AND lock_key LIKE 'coding:%'
              AND (started>? OR state IN ('running','uncertain'))
              AND CAST(substr(id,length('coding-k-')+1) AS INTEGER) IN (SELECT n FROM keeper_repairs WHERE kind='late-looks')`,
          )
          .get(new Date(now.getTime() - DAY_MS).toISOString()) as { ran: number })
      : { ran: 0 };
  return { ran, limit: LATE_LOOKS_PER_DAY };
}

export function repairDay(db: DatabaseSync, limits: RepairLimits, now = new Date()): RepairDay {
  const { repairsPerDay: limit = REPAIRS_PER_DAY, repairTokensPerDay: tokenLimit = REPAIR_TOKENS_PER_DAY } = limits;
  const spent = has(db, 'coding_runs')
    ? "(SELECT tokens FROM coding_runs WHERE run_id=substr(eva_jobs.id,length('coding-')+1))"
    : 'NULL';
  const rows = has(db, 'eva_jobs')
    ? (db
        .prepare(
          `SELECT started,${spent} AS tokens FROM eva_jobs WHERE id GLOB 'coding-k-[0-9]*' AND lock_key LIKE 'coding:%'
            AND (started>? OR state IN ('running','uncertain')) ORDER BY started`,
        )
        .all(new Date(now.getTime() - DAY_MS).toISOString()) as { started: string; tokens: number | null }[])
    : [];
  const sum = (list: typeof rows) => list.reduce((n, r) => n + (r.tokens ?? REPAIR_SHARE), 0);
  const never = limit === 0 || tokenLimit === 0;
  // A limit below one share still lets one start.
  const fits = (list: typeof rows) =>
    !never && list.length < limit && sum(list) + Math.min(REPAIR_SHARE, tokenLimit) <= tokenLimit;
  const full = !fits(rows);
  let gone = 0;
  while (full && !never && gone < rows.length && !fits(rows.slice(gone))) gone++;
  const last = rows[gone - 1];
  const at = last && Math.max(Date.parse(last.started) + DAY_MS, now.getTime());
  return { ran: rows.length, limit, tokens: sum(rows), tokenLimit, full, next: at ? new Date(at).toISOString() : null };
}
