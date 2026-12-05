/**
 * F-169-T02: the owner's notes on steps, in NERV's SQLite. Operational state, never a source of truth (workshop-v2.md,
 * "Where state lives"): a note is saved at once and shown on the step's card. Carrying it into the step's record and
 * into a coding job's prompt is planned separately.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface StepNote {
  ref: string;
  text: string;
  updated: string;
}

/** A step reference, `<repo>:<ID>-T<nn>` (records have no notes). */
const STEP_REF = /^[a-z0-9][a-z0-9-]{0,63}:[A-Z]-\d{3,4}-T\d{2,3}$/;
const NOTE_MAX = 2000;

/** A note body checked: a step reference and 1–2000 characters of text, trimmed. */
export function parseStepNote(value: unknown): { ref: string; text: string } {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'ref' && k !== 'text'))
    throw new Error('A note takes ref and text.');
  if (typeof v.ref !== 'string' || !STEP_REF.test(v.ref))
    throw new Error('ref must name a step: the repository, a colon and the step ID.');
  const text = typeof v.text === 'string' ? v.text.trim() : '';
  if (!text || text.length > NOTE_MAX) throw new Error(`A note has 1 to ${NOTE_MAX} characters.`);
  return { ref: v.ref, text };
}

export class StepNoteStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS workshop_step_notes(ref TEXT PRIMARY KEY, text TEXT NOT NULL, updated TEXT NOT NULL)',
    );
  }

  list(): StepNote[] {
    return this.db
      .prepare('SELECT ref, text, updated FROM workshop_step_notes ORDER BY ref')
      .all() as unknown as StepNote[];
  }

  save(input: unknown, now = new Date()): StepNote {
    const { ref, text } = parseStepNote(input);
    const updated = now.toISOString();
    this.db
      .prepare(
        'INSERT INTO workshop_step_notes(ref, text, updated) VALUES(?, ?, ?) ' +
          'ON CONFLICT(ref) DO UPDATE SET text = excluded.text, updated = excluded.updated',
      )
      .run(ref, text, updated);
    return { ref, text, updated };
  }

  drop(ref: unknown): void {
    if (typeof ref !== 'string' || !STEP_REF.test(ref))
      throw new Error('ref must name a step: the repository, a colon and the step ID.');
    this.db.prepare('DELETE FROM workshop_step_notes WHERE ref = ?').run(ref);
  }
}
