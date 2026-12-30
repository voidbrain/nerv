import type { DatabaseSync } from 'node:sqlite';

/**
 * F-256-T54: what the owner was asked stays open until he answered, across a restart too, so he is asked a thing once.
 * Additive table; the oldest open question is the one to show first.
 */
const OWNER_ASKED_SCHEMA =
  'CREATE TABLE IF NOT EXISTS owner_asked(id TEXT PRIMARY KEY, question TEXT NOT NULL, asked TEXT NOT NULL, answered TEXT)';

const MAX_QUESTION = 4000;

interface AskedQuestion {
  id: string;
  question: string;
  asked: string;
}

export class OwnerAsked {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(OWNER_ASKED_SCHEMA);
  }

  /** Records a question once: asking the same id again changes nothing, and never reopens an answered one. */
  ask(id: string, question: string, now: Date): void {
    if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION)
      throw new Error(`An owner question is 1–${MAX_QUESTION} characters.`);
    this.db
      .prepare('INSERT OR IGNORE INTO owner_asked(id, question, asked) VALUES(?, ?, ?)')
      .run(id, question, now.toISOString());
  }

  /** Closes a question; false when it is unknown or was answered already. */
  answer(id: string, now: Date): boolean {
    const changed = this.db
      .prepare('UPDATE owner_asked SET answered=? WHERE id=? AND answered IS NULL')
      .run(now.toISOString(), id).changes;
    return Number(changed) === 1;
  }

  /** The questions with no answer, oldest first. */
  open(): AskedQuestion[] {
    return this.db
      .prepare('SELECT id, question, asked FROM owner_asked WHERE answered IS NULL ORDER BY asked, rowid')
      .all() as unknown as AskedQuestion[];
  }

  oldest(): AskedQuestion | null {
    return this.open()[0] ?? null;
  }
}
