import type { DatabaseSync } from 'node:sqlite';
import { localClock } from './brief.ts';
import { digestLine, type CodingJobNotice } from './coding-job-notice.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-249 (owner 2026-12-22): how much a notice NERV sends unasked matters (docs/design/telegram-notice-levels.md lists
 * each one). At or above the owner's setting it goes to the phone and Telegram at once, as before; below it, to neither:
 * info waits for the daily digest, debug stays in the inbox. The level is written with the inbox item, so push and
 * Telegram read one decision. An item with no level (an approval card, a reminder, a sender that names none) is sent at
 * once: a missing level never hides a notice.
 */
export type NoticeLevel = 'important' | 'info' | 'debug';
/** `notices.telegramLevel` in config.json: the lowest level sent at once. */
export const NOTICE_SETTINGS = ['important', 'info', 'all'] as const;
export type NoticeSetting = (typeof NOTICE_SETTINGS)[number];
export const DEFAULT_NOTICE_SETTING: NoticeSetting = 'important';

export function validateNotices(value: unknown): { telegramLevel: NoticeSetting } {
  const v = value as { telegramLevel?: unknown } | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => k !== 'telegramLevel') ||
    !NOTICE_SETTINGS.includes(v.telegramLevel as NoticeSetting)
  )
    throw new Error(`Invalid notices: {"telegramLevel": "${NOTICE_SETTINGS.join('" | "')}"}.`);
  return { telegramLevel: v.telegramLevel as NoticeSetting };
}

const isHeld = (level: NoticeLevel, setting: NoticeSetting): boolean =>
  level === 'debug' ? setting !== 'all' : level === 'info' && setting === 'important';

/**
 * A coding job's notice by what it came to. A failed job of a queue or a lane is info: the queue retries it, and a stuck
 * queue or a stopped lane is said on its own. One the owner started has nothing behind it. A job that waits needs the
 * owner; where a card already asks, the sender says debug.
 */
export function codingNoticeLevel(n: CodingJobNotice): NoticeLevel {
  if (n.outcome === 'waiting') return 'important';
  if (n.outcome === 'started') return 'debug';
  const automatic = (n.queue !== undefined || n.lane !== undefined) && !n.byOwner;
  return n.outcome === 'failed' && !automatic ? 'important' : 'info';
}

/**
 * Both tables move with the coordinator (src/coordinator-snapshot.ts), so a base that takes over repeats no digest.
 * `level`: the notice's, or `digest` on a digest itself. `held`: below the setting when written. `digest`: the inbox item of the digest that told it.
 */
export const NOTICE_LEVELS_SCHEMA = `CREATE TABLE IF NOT EXISTS delivery_levels(
  delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), level TEXT NOT NULL, held INTEGER NOT NULL, digest TEXT);
CREATE INDEX IF NOT EXISTS delivery_levels_waiting ON delivery_levels(delivery_id) WHERE held=1 AND digest IS NULL AND level='info';
CREATE TABLE IF NOT EXISTS notice_digests(day TEXT PRIMARY KEY, at TEXT NOT NULL);`;

const DIGEST_MAX = 3500;
const WORDS = {
  en: { title: 'Notices since the last digest' },
  it: { title: "Notifiche dall'ultimo riepilogo" },
};

export class NoticeLevels {
  private readonly db: DatabaseSync;
  private readonly setting: () => NoticeSetting;

  constructor(db: DatabaseSync, setting: () => NoticeSetting) {
    this.db = db;
    this.setting = setting;
    db.exec(NOTICE_LEVELS_SCHEMA);
  }

  /** Writes an inbox item's level, in the transaction that writes the item; true when it is held (sent to no channel). */
  mark(deliveryId: string, level: NoticeLevel | undefined): boolean {
    if (!level) return false;
    let held = false;
    try {
      held = isHeld(level, this.setting());
    } catch (e) {
      console.error(`Notice level: sent at once, config not read (${e instanceof Error ? e.message : 'failed'}).`);
    }
    this.db
      .prepare('INSERT INTO delivery_levels(delivery_id, level, held) VALUES(?, ?, ?)')
      .run(deliveryId, level, held ? 1 : 0);
    return held;
  }

  /**
   * The daily digest: at the first tick at or after `at` of a local day, every held info notice no digest told yet, once,
   * in as many messages as it takes. The day, the messages and the marks are one transaction, so a stop never repeats or
   * loses one, and a day missed while NERV was down is told at the next tick. False before `at`: nothing was tried.
   */
  digest(
    o: { at: string; timeZone: string; language: 'it' | 'en'; send: (message: string) => string },
    now: Date,
  ): boolean {
    const { date, minutes } = localClock(now, o.timeZone);
    const [h, m] = o.at.split(':').map(Number);
    if (minutes < h! * 60 + m!) return false;
    if (this.db.prepare('SELECT 1 FROM notice_digests WHERE day=?').get(date)) return true;
    transaction(this.db, () => {
      this.db.prepare('INSERT INTO notice_digests(day, at) VALUES(?, ?)').run(date, now.toISOString());
      const waiting = this.db
        .prepare(
          `SELECT d.id, d.message, c.notice FROM delivery_levels l JOIN deliveries d ON d.id=l.delivery_id
           LEFT JOIN delivery_coding_jobs c ON c.delivery_id=d.id
           WHERE l.held=1 AND l.digest IS NULL AND l.level='info' ORDER BY d.rowid`,
        )
        .all() as { id: string; message: string; notice: string | null }[];
      const parts: { ids: string[]; lines: string[]; length: number }[] = [];
      for (const w of waiting) {
        const line = `• ${digestLine(w.message, w.notice, o.language)}`;
        let part = parts.at(-1);
        if (!part || part.length + line.length + 1 > DIGEST_MAX) parts.push((part = { ids: [], lines: [], length: 0 }));
        part.ids.push(w.id);
        part.lines.push(line);
        part.length += line.length + 1;
      }
      const tell = this.db.prepare('UPDATE delivery_levels SET digest=? WHERE delivery_id=?');
      parts.forEach((part, i) => {
        const of = parts.length > 1 ? `, ${i + 1}/${parts.length}` : '';
        const id = o.send(`${WORDS[o.language].title} (${waiting.length}${of}):\n${part.lines.join('\n')}`);
        this.db.prepare("INSERT INTO delivery_levels(delivery_id, level, held) VALUES(?, 'digest', 0)").run(id);
        for (const told of part.ids) tell.run(id, told);
      });
    });
    return true;
  }
}
