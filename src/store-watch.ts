import type { NoticeLevel } from './notice-levels.ts';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readConfig } from './config.ts';
import { transaction } from './sqlite-transaction.ts';
import { forgetOutboxArgs } from './store-kaji-outbox.ts';
import { watchQuiet, watchQuietEnd, type ScheduleStart, type Watch, type WatchWork } from './watch.ts';
import { OWN_CHECKS, Schedules, type RunContext } from './schedules.ts';
import { drainNotices } from './drain-notices.ts';
import { noticeOf } from './kept-here.ts';

/** A request or a check costs nothing, so no limit stops it. With no share known a code job only waits (F-256-T11). */
const SCHEDULE_CONTEXT: RunContext = {
  mainBase: true,
  billing: 'subscription',
  subscriptionShare: null,
  apiDaySpentUsd: 0,
  apiDayUsd: 0,
};

export interface StoreWatchHost {
  readonly db: DatabaseSync;
  readonly home?: string;
  readonly watch: Watch;
  /** Whether this base is the active main base now. */
  mainBase(): boolean;
  readonly watchStarted: Date;
  addBrief(message: string, now: Date, level: NoticeLevel): { id: string; created: string; existing?: true };
  deliverApproval(approvalId: string, now?: Date): void;
}

/**
 * Proactive watch admission, outbox reconciliation, quiet hours, and completion notices
 * extracted from Store (F-095-T04).
 */
export class StoreWatch {
  private readonly host: StoreWatchHost;
  /** F-256-T03: the owner's schedules, in the same database. */
  private readonly schedules: Schedules;

  constructor(host: StoreWatchHost) {
    this.host = host;
    this.schedules = new Schedules(host.db);
  }

  private watchSettings() {
    const c = this.host.home ? readConfig(this.host.home) : undefined;
    return {
      definition: c?.watch ?? { triggers: [] },
      pilots: c?.pilots ?? [],
      timeZone: c?.timeZone ?? 'UTC',
      language: c?.language ?? 'en',
    };
  }

  /**
   * F-256-T03: what is due on the schedules starts as a read-only run beside the watches' own, one run at a time as
   * they are. A run's end, from the watch's side, frees its schedule. Code jobs start in F-256-T11. F-256-T12: a
   * check of NERV's own is written only, for the code that does it (src/keeper-watch.ts, src/researcher.ts).
   */
  private startSchedules(now: Date): void {
    const { schedules } = this;
    const { watch } = this.host;
    transaction(this.host.db, () => {
      schedules.settle();
      const starts: ScheduleStart[] = [];
      for (const d of schedules.tick(now, SCHEDULE_CONTEXT))
        if (
          d.outcome === 'started' &&
          d.job.kind !== 'code' &&
          !(d.job.kind === 'check' && OWN_CHECKS.includes(d.job.check))
        )
          starts.push({
            schedule: d.schedule,
            slot: d.slot,
            request:
              d.job.kind === 'request' ? d.job.request : `Run the check ${d.job.check} and report what it finds.`,
          });
      watch.admitScheduled(starts, now);
    });
  }

  /** Only the active main base admits watches and schedules; another base's own `config.json` watches stop. */
  syncWatch(now = new Date()) {
    const settings = this.watchSettings();
    try {
      if (this.host.mainBase()) {
        // First: a watch whose pilot is gone throws, and the owner's schedules do not depend on it.
        this.startSchedules(now);
        this.host.watch.admit(settings.definition, settings.pilots, settings.timeZone, now);
      }
    } finally {
      this.reconcileWatchOutbox(settings, now);
    }
    return settings;
  }

  private reconcileWatchOutbox(settings: ReturnType<StoreWatch['watchSettings']>, now = new Date()): void {
    const queued = this.host.db
      .prepare(
        'SELECT q.id,q.sortie_id FROM kaji_outbox q JOIN watch_runs w ON w.sortie_id=q.sortie_id WHERE q.done IS NULL AND q.id NOT IN (SELECT id FROM worker_outbox_cancels) ORDER BY q.rowid LIMIT 20',
      )
      .all() as { id: string; sortie_id: string }[];
    for (const row of queued)
      if (!this.host.watch.authorized(row.sortie_id, settings.definition, settings.pilots)) {
        this.host.db
          .prepare('INSERT OR IGNORE INTO worker_outbox_cancels VALUES(?,?,?)')
          .run(row.id, 'Proactive definition, pilot or attempt authority changed.', now.toISOString());
        forgetOutboxArgs(this.host.db, 'id=?', row.id);
      }
  }

  watchIsQuiet(now = new Date()): boolean {
    try {
      const s = this.watchSettings();
      return watchQuiet(now, s.timeZone, s.definition.quietHours);
    } catch {
      return true;
    }
  }

  /** F-249-T03: when the quiet hours running now end; null outside them, or while the config cannot be read. */
  watchQuietEnds(now: Date): Date | null {
    try {
      const s = this.watchSettings();
      return watchQuietEnd(now, s.timeZone, s.definition.quietHours);
    } catch {
      return null;
    }
  }

  watchContext(sortieId: string): WatchWork | null {
    const row = this.host.watch.get(sortieId);
    if (!row) return null;
    const settings = this.syncWatch();
    const run = this.host.watch.get(sortieId)!;
    const trigger = settings.definition.triggers.find((t) => t.id === run.trigger),
      pilot = settings.pilots.find((p) => p.id === trigger?.pilot && !p.retired);
    return { ...run, readOnly: pilot?.stage !== 'production', ...(pilot ? { model: pilot.model } : {}) };
  }

  watchClaim(): WatchWork | null {
    this.syncWatch();
    // What a base admitted before it lost the main role waits: the new main base may run it.
    if (!this.host.mainBase()) return null;
    const run = this.host.watch.claim();
    return run ? this.watchContext(run.sortieId) : null;
  }

  watchRecover(): number {
    const settings = this.syncWatch();
    const count = this.host.watch.interrupt(this.host.watchStarted);
    this.schedules.settle();
    this.reconcileWatchOutbox(settings);
    return count;
  }

  verifyWatchOutboxAuthority(sortieId: string): boolean {
    const settings = this.syncWatch();
    this.host.watch.interrupt(this.host.watchStarted);
    this.reconcileWatchOutbox(settings);
    return this.host.watch.authorized(sortieId, settings.definition, settings.pilots);
  }

  watchPlan(sortieId: string): boolean {
    this.syncWatch();
    return this.host.watch.reserveStep(sortieId);
  }

  /** Every line of a request that goes to the inbox by itself is queued here; false when it was already. */
  queueNotice(id: string, sortieId: string, message: string): boolean {
    const line = noticeOf(this.host.db, sortieId, message, this.watchSettings().language);
    const queued = this.host.db.prepare('INSERT OR IGNORE INTO watch_notices VALUES(?,?,?,NULL)');
    return Number(queued.run(id, sortieId, line).changes) > 0;
  }

  watchFinish(sortieId: string, status: 'done' | 'failed', reply: string, now = new Date()): boolean {
    if (typeof reply !== 'string' || !reply.trim() || reply.length > 4000)
      throw Error('Watch reply must contain 1–4000 characters.');
    this.syncWatch(now);
    return transaction(this.host.db, () => {
      if (!this.host.watch.finish(sortieId, status, now, reply)) return false;
      this.queueNotice('completion:' + sortieId, sortieId, reply);
      this.releaseWatch(now);
      return true;
    });
  }

  /**
   * F-159-T07: a notice a granted tool returned (Blueprints' bom_check), queued with the watch notices so the daily brief
   * never counts it (`lastBrief`) and quiet hours hold it; the same text on the same day is queued once. False when
   * it was already queued.
   */
  toolNotice(sortieId: string, message: string, now = new Date()): boolean {
    if (typeof message !== 'string' || !message.trim() || message.length > 4000)
      throw Error('A notice is 1–4000 characters.');
    const id = `tool:${now.toISOString().slice(0, 10)}:${createHash('sha256').update(message).digest('hex').slice(0, 32)}`;
    return transaction(this.host.db, () => {
      const queued = this.queueNotice(id, sortieId, message);
      this.releaseWatch(now);
      return queued;
    });
  }

  watchPoll(now = new Date()): number {
    const settings = this.syncWatch(now);
    const released = this.releaseWatch(now);
    // F-226-T02: a drain and its end reach the owner once each, outside the quiet hours.
    drainNotices(this.host.db, {
      quiet: this.watchIsQuiet(now),
      language: settings.language,
      timeZone: settings.timeZone,
      send: (message) => this.host.addBrief(message, now, 'debug').id,
    });
    return released;
  }

  private releaseWatch(now: Date): number {
    const settings = this.watchSettings();
    return transaction(this.host.db, () => {
      const fallback =
        settings.language === 'it'
          ? 'Un controllo automatico è stato interrotto. Apri NERV per verificare cosa è successo.'
          : 'An automatic check was interrupted. Open NERV to inspect what happened.';
      this.host.db
        .prepare(
          "INSERT OR IGNORE INTO watch_notices SELECT 'completion:'||w.sortie_id,w.sortie_id,?,NULL FROM watch_runs w WHERE state='interrupted' AND NOT EXISTS (SELECT 1 FROM watch_notices n WHERE n.id='completion:'||w.sortie_id) LIMIT 20",
        )
        .run(fallback);
      if (this.watchIsQuiet(now)) return 0;
      const notices = this.host.db
        .prepare('SELECT id,message FROM watch_notices WHERE delivery_id IS NULL ORDER BY rowid LIMIT 20')
        .all() as { id: string; message: string }[];
      for (const notice of notices) {
        const delivery = this.host.addBrief(notice.message, now, 'info');
        this.host.db.prepare('UPDATE watch_notices SET delivery_id=? WHERE id=?').run(delivery.id, notice.id);
      }
      const approvals = this.host.db
        .prepare(
          'SELECT a.id FROM approvals a JOIN actions x ON x.id=a.action_id JOIN watch_runs w ON w.sortie_id=x.sortie_id WHERE a.decision IS NULL AND a.expires>? AND a.id NOT IN (SELECT approval_id FROM approval_deliveries) LIMIT 20',
        )
        .all(now.toISOString()) as { id: string }[];
      for (const approval of approvals) this.host.deliverApproval(approval.id, now);
      return notices.length;
    });
  }
}
