/**
 * F-169-T02: the owner's notes on steps, in NERV's SQLite. Operational state, never a source of truth (workshop-v2.md,
 * "Where state lives"): a note is saved at once and shown on the step's card. Carrying it into the step's record and
 * into a coding job's prompt is planned separately. F-169-T04: the evidence line and the notes PR request.
 */
import type { DatabaseSync } from 'node:sqlite';

/** Harness 18.6.0: check:pr-record asks this of each pull request that changes more than records. */
export const NO_REPAIR = 'No repair: a change of the plan that the owner approved in NERV.';

export interface StepNote {
  ref: string;
  text: string;
  updated: string;
}

/** A step reference, `<repo>:<ID>-T<nn>` (records have no notes). */
export const STEP_REF = /^[a-z0-9][a-z0-9-]{0,63}:[A-Z]-\d{3,4}-T\d{2,3}$/;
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

/** F-169-T04: a note sent into its step's record, with the text and date the owner's card shows. */
export interface NotesPrRequest {
  notes: { ref: string; text: string; updated: string }[];
}

const NOTES_PR_MAX = 50;

/** F-169-T04: a notes PR request checked: 1–50 distinct step notes, each with its text and an ISO date. */
export function parseNotesPrRequest(value: unknown): NotesPrRequest {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'notes'))
    throw new Error('A notes PR takes notes.');
  if (!Array.isArray(v.notes) || !v.notes.length || v.notes.length > NOTES_PR_MAX)
    throw new Error(`A notes PR takes 1 to ${NOTES_PR_MAX} notes.`);
  const notes = v.notes.map((n: unknown) => {
    const x = n as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || Object.keys(x).some((k) => !['ref', 'text', 'updated'].includes(k)))
      throw new Error('A note takes ref, text and updated.');
    const { ref, text } = parseStepNote({ ref: x.ref, text: x.text });
    if (typeof x.updated !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(x.updated) || Number.isNaN(Date.parse(x.updated)))
      throw new Error('updated must be the date the note was saved.');
    return { ref, text, updated: x.updated };
  });
  if (new Set(notes.map((n) => n.ref)).size !== notes.length) throw new Error('A step has one note.');
  return { notes };
}

/**
 * F-169-T04: a step's task file with the owner's note added to its acceptance as dated owner evidence; unchanged when
 * the same words are already there. The file is rewritten as the work tools write it (two spaces, a final newline).
 */
export function noteEvidence(taskJson: string, note: { text: string; updated: string }): string {
  const step = JSON.parse(taskJson) as Record<string, unknown> | null;
  if (
    !step ||
    typeof step !== 'object' ||
    Array.isArray(step) ||
    typeof step.id !== 'string' ||
    (step.acceptance !== undefined && !Array.isArray(step.acceptance))
  )
    throw new Error('not a step file');
  const line = `Owner ${note.updated.slice(0, 10)}, note in the NERV Workshop: "${note.text}"`;
  const acceptance = (step.acceptance as unknown[] | undefined) ?? [];
  if (acceptance.includes(line)) return taskJson;
  return JSON.stringify({ ...step, acceptance: [...acceptance, line] }, null, 2) + '\n';
}
