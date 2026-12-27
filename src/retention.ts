import { DatabaseSync } from 'node:sqlite';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-137-T03: how long each table with personal content keeps its rows. The limits are the owner's option A
 * (F-137-T02, docs/design/personal-content-inventory.md). Tables that already prune themselves (health and prompt
 * samples, sign-in tickets, the replication log, coding job history) are not listed here.
 */
export const RETENTION = {
  /** Tool results, arguments, card text and request titles of a closed sortie. */
  ledgerDays: 90,
  episodeDays: 365,
  /** The history of a forgotten fact or removed document. */
  forgottenHistoryDays: 30,
  diaryDays: 365,
  reminderDays: 180,
  inboxDays: 90,
  watchDays: 90,
  /** Work sent to another base, orchestration runs, coding job detail, ticked list items. */
  workDays: 30,
  pantryDays: 365,
  milestoneDays: 365,
  crashDays: 730,
  retiredBatteryDays: 365,
} as const;

type Db = DatabaseSync;
const run = (db: Db, sql: string, ...args: string[]) => Number(db.prepare(sql).run(...args).changes);

/**
 * Changes rows of an append-only table: its guard trigger is dropped for the one statement and put back in the same
 * transaction. Only the prune does this; the guard still refuses every other writer.
 */
function guarded(db: Db, table: string, kind: 'update' | 'delete', message: string, work: () => number): number {
  const name = `${table}_no_${kind}`;
  db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  try {
    return work();
  } finally {
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS ${name} BEFORE ${kind.toUpperCase()} ON ${table} BEGIN SELECT RAISE(ABORT,'${message}'); END`,
    );
  }
}

/** The nightly prune on the database file, on its own short connection (the service keeps its own open). */
export function pruneDatabase(path: string, now: Date = new Date()): Record<string, number> {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return pruneRetention(db, now);
  } finally {
    db.close();
  }
}

/**
 * Prunes every table to its limit and returns the rows touched per rule (all zero on a repeat run). A row a running job
 * still needs is never touched: ledger rows wait for their sortie to close, runs and jobs for their end. Runs in one
 * transaction, so a failure leaves the database as it was.
 */
export function pruneRetention(db: Db, now: Date = new Date()): Record<string, number> {
  const cut = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const ledger = cut(RETENTION.ledgerDays),
    work = cut(RETENTION.workDays),
    forgotten = cut(RETENTION.forgottenHistoryDays);
  const closed = 'sortie_id IN (SELECT id FROM sorties WHERE closed IS NOT NULL AND closed < ?)';
  const done: Record<string, number> = {};
  transaction(db, () => {
    done.events = guarded(db, 'events', 'update', 'events are append-only', () =>
      run(db, `UPDATE events SET payload='{}' WHERE payload<>'{}' AND ${closed}`, ledger),
    );
    done.sorties = run(db, "UPDATE sorties SET title='' WHERE title<>'' AND closed IS NOT NULL AND closed < ?", ledger);
    done.actions = run(db, `UPDATE actions SET args='{}' WHERE args<>'{}' AND ${closed}`, ledger);
    done.approvals = run(
      db,
      `UPDATE approvals SET card='{}' WHERE card<>'{}' AND action_id IN (SELECT id FROM actions WHERE ${closed})`,
      ledger,
    );

    const oldEpisode = `created < ? AND id <> (SELECT id FROM episodes ORDER BY until DESC LIMIT 1)`;
    const episodeCut = cut(RETENTION.episodeDays);
    run(db, `DELETE FROM episodes_fts WHERE episode_id IN (SELECT id FROM episodes WHERE ${oldEpisode})`, episodeCut);
    done.episodes = run(db, `DELETE FROM episodes WHERE ${oldEpisode}`, episodeCut);

    done.fact_history = guarded(db, 'fact_history', 'delete', 'fact history is append-only', () =>
      run(
        db,
        "DELETE FROM fact_history WHERE fact_id IN (SELECT id FROM facts WHERE status='forgotten' AND updated < ?)",
        forgotten,
      ),
    );
    done.saved_document_history = guarded(
      db,
      'saved_document_history',
      'delete',
      'saved document history is append-only',
      () =>
        run(
          db,
          "DELETE FROM saved_document_history WHERE document_id IN (SELECT id FROM saved_documents WHERE status<>'active' AND updated < ?)",
          forgotten,
        ),
    );

    done.chronicle_eva_entries = run(
      db,
      'DELETE FROM chronicle_eva_entries WHERE written_at < ?',
      cut(RETENTION.diaryDays),
    );

    const staleReminder = 'COALESCE(delivered, cancelled) < ?';
    const reminderCut = cut(RETENTION.reminderDays);
    run(
      db,
      `UPDATE deliveries SET reminder_id=NULL WHERE reminder_id IN (SELECT id FROM reminders WHERE ${staleReminder})`,
      reminderCut,
    );
    run(
      db,
      `DELETE FROM reminder_done WHERE reminder_id IN (SELECT id FROM reminders WHERE ${staleReminder})`,
      reminderCut,
    );
    done.reminders = run(db, `DELETE FROM reminders WHERE ${staleReminder}`, reminderCut);

    const finishedWatch = 'sortie_id IN (SELECT sortie_id FROM watch_runs WHERE finished < ?)';
    const watchCut = cut(RETENTION.watchDays);
    run(db, `DELETE FROM watch_notices WHERE ${finishedWatch}`, watchCut);
    done.watch_runs = run(db, 'DELETE FROM watch_runs WHERE finished < ?', watchCut);

    const readInbox = 'SELECT id FROM deliveries WHERE read_at < ?';
    const inboxCut = cut(RETENTION.inboxDays);
    run(db, `DELETE FROM delivery_channels WHERE delivery_id IN (${readInbox})`, inboxCut);
    run(db, `DELETE FROM approval_deliveries WHERE delivery_id IN (${readInbox})`, inboxCut);
    run(db, `DELETE FROM watch_notices WHERE delivery_id IN (${readInbox})`, inboxCut);
    done.deliveries = run(db, 'DELETE FROM deliveries WHERE read_at < ?', inboxCut);

    run(db, 'DELETE FROM kaji_outbox_pilots WHERE id IN (SELECT id FROM kaji_outbox WHERE done < ?)', work);
    done.kaji_outbox = run(db, 'DELETE FROM kaji_outbox WHERE done < ?', work);

    const endedRun =
      "SELECT id FROM orchestration_runs WHERE status IN ('completed','failed','blocked','cancelled') AND updated_at < ?";
    guarded(db, 'orchestration_handoffs', 'delete', 'handoffs are append-only', () =>
      run(db, `DELETE FROM orchestration_handoffs WHERE run_id IN (${endedRun})`, work),
    );
    run(db, `DELETE FROM orchestration_chunks WHERE run_id IN (${endedRun})`, work);
    run(db, `DELETE FROM orchestration_piece_sorties WHERE run_id IN (${endedRun})`, work);
    guarded(db, 'orchestration_plan_calls', 'delete', 'the count only grows', () =>
      run(
        db,
        `DELETE FROM orchestration_plan_calls WHERE sortie_id IN (SELECT sortie_id FROM orchestration_runs WHERE id IN (${endedRun}))`,
        work,
      ),
    );
    done.orchestration_runs = run(db, `DELETE FROM orchestration_runs WHERE id IN (${endedRun})`, work);

    done.eva_jobs = run(db, 'DELETE FROM eva_jobs WHERE ended < ?', work);
    done.list_items = run(db, 'DELETE FROM list_items WHERE done=1 AND updated < ?', work);
    done.pantry_purchases = run(db, 'DELETE FROM pantry_purchases WHERE purchased_at < ?', cut(RETENTION.pantryDays));
    done.milestones = guarded(db, 'milestones', 'delete', 'milestones are append-only', () =>
      run(db, 'DELETE FROM milestones WHERE at < ?', cut(RETENTION.milestoneDays)),
    );
    done.drone_crashes = run(db, 'DELETE FROM drone_crashes WHERE crashed_at < ?', cut(RETENTION.crashDays));

    const retired = 'SELECT id FROM batteries WHERE retired_at IS NOT NULL AND retired_at < ?';
    const retiredCut = cut(RETENTION.retiredBatteryDays);
    done.battery_usage_records = run(
      db,
      `DELETE FROM battery_usage_records WHERE battery_id IN (${retired})`,
      retiredCut,
    );
    done.battery_resistance_records = run(
      db,
      `DELETE FROM battery_resistance_records WHERE battery_id IN (${retired})`,
      retiredCut,
    );
  });
  return done;
}
