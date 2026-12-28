import { parseActor } from './actor.ts';
import { readCodingJobNotice } from './coding-job-notice.ts';
import { redactOutput } from './coding-job-output.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withSurface } from './inbox-surfaces.ts';
import { checkHistory, historyPage, type HistoryPage } from './history.ts';
import type { Ledger } from './ledger.ts';
import type { NoticeLevel, NoticeLevels } from './notice-levels.ts';
import type { ReminderKind } from './reminder-time.ts';
import { transaction } from './sqlite-transaction.ts';
import type { InboxCheckpoint, InboxEntry, InboxPage, Reminder } from './store.ts';
import type { Watch } from './watch.ts';

/**
 * F-133 review: a notice written just before NERV stops (an update starting) skips push first and goes to Telegram at
 * once, as before F-133: the push would leave after the commit and the service may be gone by then.
 */
export interface BriefOptions {
  beforeStop?: boolean;
  /** B-454-T03: kept in the inbox only (kind `brief_inbox`): never pushed, never sent to Telegram. */
  inboxOnly?: boolean;
  /** F-249-T02: the daily digest: Telegram once, never pushed (owner 2026-12-22). */
  telegramOnly?: boolean;
  /** F-249-T02: how much it matters; absent: sent at once. A brief written for a day keeps its own time, never held. */
  level?: NoticeLevel;
}

/** A question NERV asks the owner: its text, and the choices as a Bricks input surface. */
export interface OpenQuestion {
  id: string;
  message: string;
  created: string;
  surface: unknown;
}

export interface StoreInboxHost {
  readonly db: DatabaseSync;
  readonly ledger: Ledger;
  readonly watch: Watch;
  readonly noticeLevels: NoticeLevels;
  normalizeRow<T extends { kind?: unknown; end?: string | null | undefined }>(
    row: T,
  ): T & { kind: ReminderKind; end: string | null };
  watchIsQuiet(now?: Date): boolean;
  /** F-133: with a subscribed device the new brief goes to the phone first (same write as the inbox item). */
  queuePushFirst?(deliveryId: string, now: Date): void;
}

/**
 * Deliveries/inbox paging, daily briefs, dashboard history, and pending approval/question queries
 * extracted from Store (F-095-T04).
 */
export class StoreInbox {
  private readonly host: StoreInboxHost;

  constructor(host: StoreInboxHost) {
    this.host = host;
  }

  inbox() {
    const rows = this.host.db.prepare('SELECT * FROM deliveries ORDER BY created DESC').all() as {
      id: string;
      reminder_id: string | null;
      kind: string;
      message: string;
      created: string;
      read_at: string | null;
    }[];
    return rows.map((row) => ({ ...row, message: redactOutput(row.message) }));
  }

  /**
   * B-149: the owner saw this inbox item in the app (dashboard or workspace). The first read is kept; the Telegram
   * fallback skips a read item (`claimFallback`). False when no such item exists.
   */
  markRead(id: string, now = new Date()): boolean {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return false;
    return (
      Number(
        this.host.db.prepare('UPDATE deliveries SET read_at=COALESCE(read_at, ?) WHERE id=?').run(now.toISOString(), id)
          .changes,
      ) > 0
    );
  }

  inboxHistory(before = 0, limit = 20): HistoryPage<InboxEntry> {
    checkHistory(before, limit);
    // F-173-T04: a coding job's line carries who acted; F-004-T11: a question carries its surface and answer.
    const rows = this.host.db
      .prepare(
        'SELECT d.rowid AS sequence,d.*,a.actor AS actor,s.surface AS surfaceJson,s.answer AS answerJson,p.id AS approvalId,p.expires,p.decision,x.tool FROM deliveries d LEFT JOIN delivery_actors a ON a.delivery_id=d.id LEFT JOIN inbox_surfaces s ON s.delivery_id=d.id LEFT JOIN approval_deliveries n ON n.delivery_id=d.id LEFT JOIN approvals p ON p.id=n.approval_id LEFT JOIN actions x ON x.id=p.action_id WHERE d.rowid<? ORDER BY d.rowid DESC LIMIT ?',
      )
      .all(before || Number.MAX_SAFE_INTEGER, limit + 1) as unknown as (Omit<
      InboxEntry,
      'actor' | 'surface' | 'answer'
    > & {
      actor: string | null;
      surfaceJson: string | null;
      answerJson: string | null;
      approvalId: string | null;
      expires: string | null;
      decision: string | null;
      tool: string | null;
    })[];
    const now = new Date().toISOString();
    return historyPage(
      rows.map(({ actor, approvalId, expires, decision, tool, ...row }) => {
        const entry = withSurface({ ...row, message: redactOutput(row.message) }) as InboxEntry;
        if (approvalId && expires && tool)
          entry.approval = { id: approvalId, expires, pending: decision === null && expires > now, tool };
        const parsed = parseActor(actor);
        return parsed ? { ...entry, actor: parsed } : entry;
      }),
      limit,
    );
  }

  /** Bounded dashboard facts; counts are SQL aggregates, never a downloaded full inbox. */
  dashboardHistory(since: string) {
    if (typeof since !== 'string' || !Number.isFinite(Date.parse(since))) throw new Error('Invalid dashboard time.');
    const delivered = (
      this.host.db
        .prepare("SELECT count(*) AS count FROM deliveries WHERE kind='reminder' AND created>?")
        .get(new Date(since).toISOString()) as { count: number }
    ).count;
    // B-401-T02: the latest daily brief; owner notices (Runtime.notice, watch, session-limit) are briefs with no day.
    const briefRow = this.host.db
      .prepare(
        'SELECT d.id,d.message,d.created,d.read_at FROM deliveries d JOIN daily_briefs b ON b.delivery_id=d.id ORDER BY d.rowid DESC LIMIT 1',
      )
      .get() as { id: string; message: string; created: string; read_at: string | null } | undefined;
    const brief = briefRow ? { ...briefRow, message: redactOutput(briefRow.message) } : null;
    const pending = (
      this.host.db
        .prepare('SELECT count(*) AS count FROM reminders WHERE delivered IS NULL AND cancelled IS NULL')
        .get() as { count: number }
    ).count;
    const reminders = (
      this.host.db
        .prepare(
          'SELECT r.*, COALESCE(rt.kind, \'at\') AS kind, rt."end" AS "end" FROM reminders r LEFT JOIN reminder_times rt ON rt.reminder_id=r.id WHERE r.delivered IS NULL AND r.cancelled IS NULL ORDER BY r.due LIMIT 10',
        )
        .all() as Reminder[]
    ).map((r) => this.host.normalizeRow(r));
    // B-170: reminders delivered in the last 24 hours and not marked done, newest first; Coming up offers Done on each.
    const recent = this.host.db
      .prepare(
        'SELECT r.id, r.title, r.due, r.delivered FROM reminders r WHERE r.delivered>? AND r.cancelled IS NULL AND r.id NOT IN (SELECT reminder_id FROM reminder_done) ORDER BY r.delivered DESC LIMIT 10',
      )
      .all(new Date(Date.now() - 86_400_000).toISOString()) as {
      id: string;
      title: string;
      due: string;
      delivered: string;
    }[];
    // F-130-T33: the newest item of any kind, so a page that shows the inbox hears of it on the live feed.
    const newest =
      (
        this.host.db.prepare('SELECT id FROM deliveries ORDER BY rowid DESC LIMIT 1').get() as
          { id: string } | undefined
      )?.id ?? null;
    return { delivered, brief, pending, reminders, recent, newest, questions: this.openQuestions() };
  }

  /** F-193-T06: the questions that still wait for the owner, oldest first; one about a plan goes when the plan moves on. */
  private openQuestions(): OpenQuestion[] {
    const rows = this.host.db
      .prepare(
        `SELECT d.id,d.message,d.created,s.surface FROM inbox_surfaces s JOIN deliveries d ON d.id=s.delivery_id
         LEFT JOIN orchestration_owner_cards c ON c.delivery_id=d.id
         WHERE s.answer IS NULL AND c.settled IS NULL ORDER BY d.rowid LIMIT 10`,
      )
      .all() as unknown as (Omit<OpenQuestion, 'surface'> & { surface: string })[];
    return rows.map((r) => ({ ...r, message: redactOutput(r.message), surface: JSON.parse(r.surface) as unknown }));
  }

  /**
   * Hyuga's brief into the inbox (F-028): every channel delivers it from here, once. F-133: with a subscribed device it
   * is queued for the phone first in the same transaction; the caller pushes it once the write is committed.
   */
  addBrief(
    message: string,
    now = new Date(),
    day?: string,
    options: BriefOptions = {},
  ): { id: string; created: string; existing?: true } {
    if (typeof message !== 'string' || !message.trim() || message.length > 4000)
      throw new Error('A brief is 1–4000 characters.');
    if (
      day !== undefined &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(Date.parse(day + 'T00:00:00Z')) ||
        new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) !== day)
    )
      throw new Error('Invalid daily brief date.');
    const insert = () => {
      const id = randomUUID(),
        created = now.toISOString();
      this.host.db
        .prepare('INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,?,?,?,NULL)')
        .run(id, options.inboxOnly ? 'brief_inbox' : 'brief', message, created);
      const held = day === undefined && this.host.noticeLevels.mark(id, options.level);
      if (!held && !options.beforeStop && !options.inboxOnly && !options.telegramOnly)
        this.host.queuePushFirst?.(id, now);
      return { id, created };
    };
    if (day === undefined) return transaction(this.host.db, insert);
    return transaction(this.host.db, () => {
      const previous = this.host.db.prepare('SELECT delivery_id AS id FROM daily_briefs WHERE day=?').get(day) as
        { id: string } | undefined;
      if (previous) {
        const delivery = this.host.db.prepare('SELECT id,created FROM deliveries WHERE id=?').get(previous.id) as
          { id: string; created: string } | undefined;
        if (!delivery) throw new Error('Daily brief checkpoint has no delivery.');
        return { ...delivery, existing: true };
      }
      const delivery = insert();
      this.host.db.prepare('INSERT INTO daily_briefs(day,delivery_id) VALUES(?,?)').run(day, delivery.id);
      return delivery;
    });
  }

  /**
   * When the latest daily brief was written, if any: the next brief covers what happened since. B-401: only a brief
   * written for a day counts; owner notices (Runtime.notice, watch, session-limit) are briefs with no day.
   */
  lastBrief(): string | null {
    return (
      (
        this.host.db
          .prepare(
            'SELECT d.created FROM deliveries d JOIN daily_briefs b ON b.delivery_id=d.id ORDER BY d.rowid DESC LIMIT 1',
          )
          .get() as { created: string } | undefined
      )?.created ?? null
    );
  }

  inboxPage(after = 0, limit = 5, afterId?: string): InboxPage {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 20 ||
      (after > 0 && (typeof afterId !== 'string' || !afterId || afterId.length > 100))
    )
      throw new Error('Invalid inbox checkpoint or limit.');
    return transaction(this.host.db, () => {
      const head = (this.host.db
        .prepare('SELECT rowid AS sequence,id FROM deliveries ORDER BY rowid DESC LIMIT 1')
        .get() as unknown as InboxCheckpoint | undefined) ?? { sequence: 0 };
      const previous = after
        ? (this.host.db.prepare('SELECT id FROM deliveries WHERE rowid=?').get(after) as { id: string } | undefined)
        : undefined;
      if (after > 0 && previous?.id !== afterId) {
        return { items: [], head, next: head, reset: true };
      }
      const rows = this.host.db
        .prepare(
          `SELECT d.rowid AS sequence,d.id,d.message,d.created,d.kind,a.id AS approvalId,a.expires,a.decision,
        s.surface AS surfaceJson,s.answer AS answerJson,c.notice AS noticeJson,l.held,l.level
        FROM deliveries d LEFT JOIN approval_deliveries n ON n.delivery_id=d.id LEFT JOIN approvals a ON a.id=n.approval_id
        LEFT JOIN inbox_surfaces s ON s.delivery_id=d.id LEFT JOIN delivery_coding_jobs c ON c.delivery_id=d.id
        LEFT JOIN delivery_levels l ON l.delivery_id=d.id
        WHERE d.rowid>? ORDER BY d.rowid LIMIT ?`,
        )
        .all(after, limit) as {
        sequence: number;
        id: string;
        message: string;
        created: string;
        kind: InboxEntry['kind'];
        approvalId: string | null;
        expires: string | null;
        decision: string | null;
        surfaceJson: string | null;
        answerJson: string | null;
        noticeJson: string | null;
        held: number | null;
        level: string | null;
      }[];
      const now = new Date().toISOString();
      const items: InboxEntry[] = rows.map(({ approvalId, expires, decision, noticeJson, held, level, ...item }) => {
        const notice = readCodingJobNotice(noticeJson);
        return {
          ...withSurface({ ...item, message: redactOutput(item.message) }),
          ...(notice ? { notice } : {}),
          ...(held ? { held: true } : {}),
          ...(level === 'digest' ? { digest: true } : {}),
          ...(level === 'urgent' ? { urgent: true } : {}),
          ...(approvalId && expires
            ? { approval: { id: approvalId, expires, pending: decision === null && expires > now } }
            : {}),
        };
      });
      const last = items.at(-1);
      const next = last
        ? { sequence: last.sequence, id: last.id }
        : after
          ? { sequence: after, id: afterId }
          : { sequence: 0 };
      return { items, head, next, reset: false };
    });
  }

  approvals(limit = 5, offset = 0) {
    let quiet: boolean | undefined;
    const request = this.host.db.prepare(
      "SELECT json_extract(payload,'$.conversation') AS conversation, created AS at FROM events WHERE sortie_id=? AND kind='misato.request' ORDER BY sequence DESC LIMIT 1",
    );
    const asked = (sortieId: string) => {
      const r = request.get(sortieId) as { conversation: string | null; at: string } | undefined;
      return r?.conversation ? { asked: { conversation: r.conversation, at: r.at } } : {};
    };
    return this.host.ledger.pendingApprovals(new Date(), limit, offset).map((a) => ({
      ...a,
      ...asked(a.card.sortieId),
      ...(this.host.watch.get(a.card.sortieId) && (quiet ??= this.host.watchIsQuiet())
        ? { notify: false as const }
        : {}),
    }));
  }

  waitingQuestions(now = new Date()) {
    return this.host.ledger.waitingQuestions(now);
  }
}
