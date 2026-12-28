import type { DatabaseSync } from 'node:sqlite';
import { validateSurface, validateSurfaceAnswer, type Surface, type SurfaceAnswer } from '@voidbrain/bricks/contract';
import { localDay } from './chronicle.ts';

/**
 * F-004-T11: an inbox item may carry one of bricks' five input surfaces; the owner's first answer is kept as validated
 * data. Additive table: existing deliveries, their rowids (channel cursors) and their ids stay as they are.
 */
export const INBOX_SURFACES_SCHEMA =
  'CREATE TABLE IF NOT EXISTS inbox_surfaces(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), surface TEXT NOT NULL, answer TEXT, answered TEXT)';

const INPUT_COMPONENTS: ReadonlySet<string> = new Set([
  'nerv-choice-card',
  'nerv-order-card',
  'nerv-proposal-card',
  'nerv-owner-check-card',
  'nerv-form-card',
]);

/** The answer route's body bound (server.ts `body`, 8 KB): the same bound holds on every path to the store. */
const MAX_ANSWER_BYTES = 8192;

export type InboxAnswerResult =
  | { ok: true; answer: SurfaceAnswer; answered: string }
  | { ok: false; error: 'not-found' | 'answered' | 'invalid'; reason: string };

/** Checks a surface for an inbox question: bricks' schema, and one of the five input components. */
export function inputSurface(value: unknown): Surface {
  const surface = validateSurface(value);
  if (!INPUT_COMPONENTS.has(surface.component)) throw new Error('An inbox question takes an input surface.');
  return surface;
}

export class InboxSurfaces {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  attach(deliveryId: string, surface: Surface): void {
    this.db
      .prepare('INSERT INTO inbox_surfaces(delivery_id, surface) VALUES(?, ?)')
      .run(deliveryId, JSON.stringify(surface));
  }

  /**
   * The owner's answer, checked against the item's surface with bricks' rules. Only stored: an action it leads to goes
   * through the approval cards, never from here (src/plan-cards.ts takes the answers about a plan).
   */
  answer(deliveryId: string, value: unknown, now: Date): InboxAnswerResult {
    const row = this.db.prepare('SELECT surface, answer FROM inbox_surfaces WHERE delivery_id=?').get(deliveryId) as
      { surface: string; answer: string | null } | undefined;
    if (!row) return { ok: false, error: 'not-found', reason: 'Not found.' };
    if (row.answer !== null) return { ok: false, error: 'answered', reason: 'Already answered.' };
    if (Buffer.byteLength(JSON.stringify(value ?? null), 'utf8') > MAX_ANSWER_BYTES)
      return { ok: false, error: 'invalid', reason: 'The answer is too large.' };
    const today = localDay(now.toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone);
    const checked = validateSurfaceAnswer(JSON.parse(row.surface) as Surface, value, { today });
    if (!checked.ok) return { ok: false, error: 'invalid', reason: checked.reason };
    const answered = now.toISOString();
    const changed = this.db
      .prepare('UPDATE inbox_surfaces SET answer=?, answered=? WHERE delivery_id=? AND answer IS NULL')
      .run(JSON.stringify(checked.answer), answered, deliveryId).changes;
    if (Number(changed) !== 1) return { ok: false, error: 'answered', reason: 'Already answered.' };
    return { ok: true, answer: checked.answer, answered };
  }
}

/** Adds the stored surface and answer (null until answered) to an inbox row read with the LEFT JOIN columns. */
export function withSurface<T extends { surfaceJson?: string | null; answerJson?: string | null }>(
  row: T,
): Omit<T, 'surfaceJson' | 'answerJson'> & { surface?: Surface; answer?: SurfaceAnswer | null } {
  const { surfaceJson, answerJson, ...rest } = row;
  return surfaceJson
    ? {
        ...rest,
        surface: JSON.parse(surfaceJson) as Surface,
        answer: answerJson ? (JSON.parse(answerJson) as SurfaceAnswer) : null,
      }
    : rest;
}
