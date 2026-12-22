import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { alertLine, parseAlertSnapshot, seriousAtNight, type AlertEvent } from './alerts.ts';
import type { NoticeLevel, NoticeLevels } from './notice-levels.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-122-T04: the alert ledger, one row per episode `(instance, key, since)`, in NERV's SQLite and replicated with the
 * coordinator tables, so a restart, a crash between the write and a send, or a coordinator handover never delivers the
 * same raise, escalation, reminder or clear twice (🚦 Coordinator SOLUTION.md, "Dedup and episodes"). `alert_reads`
 * keeps each instance's last successful read (shown with its module) and its current failure.
 */
export const ALERTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS alert_episodes(
  instance TEXT NOT NULL, alert_key TEXT NOT NULL, since INTEGER NOT NULL, producer TEXT NOT NULL,
  scope TEXT, level TEXT NOT NULL, message TEXT NOT NULL, serious INTEGER NOT NULL,
  announce_clear INTEGER NOT NULL DEFAULT 1, repeat_n INTEGER NOT NULL DEFAULT 0,
  seen_at TEXT NOT NULL, absent_polls INTEGER NOT NULL DEFAULT 0, cleared_at TEXT,
  PRIMARY KEY(instance, alert_key, since));
CREATE TABLE IF NOT EXISTS alert_reads(
  instance TEXT PRIMARY KEY, ok_at TEXT, failing_since TEXT, reason TEXT, skipped INTEGER NOT NULL DEFAULT 0);
`;

/** Absent from this many consecutive successful reads, an episode is cleared (one missing read is absorbed). */
export const CLEAR_AFTER_ABSENT_READS = 2;

/** A delivery kind: `alert` goes to the phone first and Telegram as fallback; `alert_inbox` stays in the inbox. */
export type AlertDeliveryKind = 'alert' | 'alert_inbox';

/** What one read did: the inbox items written (the ones to push first) and what the ledger now holds. */
export interface AlertIngest {
  delivered: { id: string; kind: AlertDeliveryKind; event: AlertEvent; message: string }[];
  skipped: number;
}

export interface AlertRead {
  instance: string;
  okAt: string | null;
  failingSince: string | null;
  reason: string | null;
  skipped: number;
}

interface EpisodeRow {
  alert_key: string;
  since: number;
  producer: string;
  scope: string | null;
  level: string;
  message: string;
  announce_clear: number;
  repeat_n: number;
  absent_polls: number;
  cleared_at: string | null;
}

/** The deterministic inbox id of one delivery: `<instance>:<key>:<since>:<event>`, hashed to fit an inbox id. */
export function alertDeliveryId(instance: string, key: string, since: number, event: string): string {
  return 'alert-' + createHash('sha256').update(`${instance}:${key}:${since}:${event}`).digest('hex').slice(0, 40);
}

export class StoreAlerts {
  private readonly db: DatabaseSync;
  private readonly noticeLevels: NoticeLevels;
  private readonly queuePushFirst: (deliveryId: string, now: Date) => void;

  constructor(db: DatabaseSync, queuePushFirst: (deliveryId: string, now: Date) => void, noticeLevels: NoticeLevels) {
    this.db = db;
    this.noticeLevels = noticeLevels;
    this.queuePushFirst = queuePushFirst;
    db.exec(ALERTS_SCHEMA);
  }

  /**
   * One read of a producer instance: its tool's text, or why the read failed. A successful read is diffed against the
   * ledger in one transaction (raise, escalation, reminder, clear after two absent reads); a failed one, or an answer
   * that is not alerts/1, changes no episode: absence from a failed read is never a clear.
   */
  ingest(
    instance: string,
    read: { text: string } | { error: string },
    language: 'it' | 'en',
    now = new Date(),
  ): AlertIngest {
    if (typeof instance !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(instance))
      throw new Error('Invalid alert producer.');
    const at = now.toISOString();
    let snapshot;
    try {
      if ('error' in read) throw new Error(read.error);
      snapshot = parseAlertSnapshot(read.text);
    } catch (e) {
      const reason = (e instanceof Error ? e.message : 'read failed').replace(/[^\x20-\x7e]/g, ' ').slice(0, 200);
      this.db
        .prepare(
          `INSERT INTO alert_reads(instance, failing_since, reason) VALUES(?, ?, ?)
           ON CONFLICT(instance) DO UPDATE SET failing_since=COALESCE(failing_since, excluded.failing_since), reason=excluded.reason`,
        )
        .run(instance, at, reason);
      return { delivered: [], skipped: 0 };
    }
    const { producer, alerts, skipped } = snapshot;
    return transaction(this.db, () => {
      const delivered: AlertIngest['delivered'] = [];
      const deliver = (
        row: Pick<EpisodeRow, 'alert_key' | 'since' | 'producer' | 'scope' | 'message'>,
        event: AlertEvent,
        kind: AlertDeliveryKind,
        level: NoticeLevel,
        suffix: string = event,
        durationMs = 0,
      ) => {
        const id = alertDeliveryId(instance, row.alert_key, row.since, suffix);
        const message = alertLine(row.producer, row, event, language, durationMs);
        const inserted = this.db
          .prepare(
            'INSERT OR IGNORE INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,?,?,?,NULL)',
          )
          .run(id, kind, message, at);
        if (!inserted.changes) return;
        // F-249-T02: bad is important, warn and a clear are info. An inbox-only clear is no notice: it has no level, so
        // the digest never tells it.
        if (kind === 'alert' && !this.noticeLevels.mark(id, level)) this.queuePushFirst(id, now);
        delivered.push({ id, kind, event, message });
      };
      const get = this.db.prepare(
        'SELECT alert_key, since, producer, scope, level, message, announce_clear, repeat_n, absent_polls, cleared_at FROM alert_episodes WHERE instance=? AND alert_key=? AND since=?',
      );
      const present = new Set<string>();
      for (const a of alerts) {
        present.add(`${a.key}@${a.since}`);
        const byLevel = a.level === 'bad' ? 'important' : 'info';
        const row = get.get(instance, a.key, a.since) as EpisodeRow | undefined;
        const fields = {
          alert_key: a.key,
          since: a.since,
          producer,
          scope: a.scope ?? null,
          message: a.message,
        };
        if (!row) {
          this.db
            .prepare(
              `INSERT INTO alert_episodes(instance, alert_key, since, producer, scope, level, message, serious, announce_clear, repeat_n, seen_at)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              instance,
              a.key,
              a.since,
              producer,
              a.scope ?? null,
              a.level,
              a.message,
              seriousAtNight(producer, a) ? 1 : 0,
              a.announceClear ? 1 : 0,
              a.repeat?.n ?? 0,
              at,
            );
          deliver(fields, 'raised', 'alert', byLevel);
          continue;
        }
        if (row.cleared_at) continue;
        // F-122-T05: a level rising from warn to bad on an open episode is delivered once; a falling one is not.
        if (row.level === 'warn' && a.level === 'bad') deliver(fields, 'escalated', 'alert', 'important');
        // A higher repeat.n delivers one reminder, for the highest n: a missed one is not sent again.
        const n = a.repeat?.n ?? 0;
        if (n > row.repeat_n) deliver(fields, 'repeat', 'alert', byLevel, `repeat-${n}`);
        this.db
          .prepare(
            `UPDATE alert_episodes SET absent_polls=0, level=?, message=?, scope=?, serious=?, announce_clear=?, repeat_n=MAX(repeat_n, ?)
             WHERE instance=? AND alert_key=? AND since=?`,
          )
          .run(
            a.level,
            a.message,
            a.scope ?? null,
            seriousAtNight(producer, a) ? 1 : 0,
            a.announceClear ? 1 : 0,
            n,
            instance,
            a.key,
            a.since,
          );
      }
      const open = this.db
        .prepare(
          'SELECT alert_key, since, producer, scope, level, message, announce_clear, repeat_n, absent_polls, cleared_at FROM alert_episodes WHERE instance=? AND cleared_at IS NULL',
        )
        .all(instance) as unknown as EpisodeRow[];
      for (const row of open) {
        if (present.has(`${row.alert_key}@${row.since}`)) continue;
        const absent = row.absent_polls + 1;
        if (absent < CLEAR_AFTER_ABSENT_READS) {
          this.db
            .prepare('UPDATE alert_episodes SET absent_polls=? WHERE instance=? AND alert_key=? AND since=?')
            .run(absent, instance, row.alert_key, row.since);
          continue;
        }
        this.db
          .prepare(
            'UPDATE alert_episodes SET absent_polls=?, cleared_at=? WHERE instance=? AND alert_key=? AND since=?',
          )
          .run(absent, at, instance, row.alert_key, row.since);
        // F-122-T06: a clear the owner caused (announceClear false) is recorded in the inbox only.
        deliver(
          row,
          'cleared',
          row.announce_clear ? 'alert' : 'alert_inbox',
          'info',
          'cleared',
          now.getTime() - row.since,
        );
      }
      this.db
        .prepare(
          `INSERT INTO alert_reads(instance, ok_at, skipped) VALUES(?, ?, ?)
           ON CONFLICT(instance) DO UPDATE SET ok_at=excluded.ok_at, failing_since=NULL, reason=NULL, skipped=excluded.skipped`,
        )
        .run(instance, at, skipped);
      return { delivered, skipped };
    });
  }

  /** Each instance's last successful read and current failure, for its module row and doctor. */
  reads(): AlertRead[] {
    return (
      this.db
        .prepare('SELECT instance, ok_at, failing_since, reason, skipped FROM alert_reads ORDER BY instance')
        .all() as {
        instance: string;
        ok_at: string | null;
        failing_since: string | null;
        reason: string | null;
        skipped: number;
      }[]
    ).map((r) => ({
      instance: r.instance,
      okAt: r.ok_at,
      failingSince: r.failing_since,
      reason: r.reason,
      skipped: r.skipped,
    }));
  }
}
