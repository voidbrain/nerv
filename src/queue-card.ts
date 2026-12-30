/**
 * F-185-T48: what goes on a queue's start card, and the cards of a queue that the ledger holds. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { jobBrief } from './batch-brief.ts';
import type { CardStep } from './queue-grants.ts';
import { QUEUE_PROMPT, type StartBatchCard } from './queue-start.ts';
import type { QueueBatch } from './queue-store.ts';

/** Below the ledger's 8192-byte cap on an action's arguments. */
const CARD_MAX_BYTES = 8000;

/** The owner's note on a step, or how a repair stands on the card: its line, and what binds it to its job's text. */
export type Note = (ref: string) => string | { note: string; told: string } | undefined;

/** The steps for the card after the one of `round`, the one to start first. */
export interface Rest {
  round: number;
  steps: readonly string[];
  /** F-185-T49: the card is new because what a repair's job is told changed, not because the steps did not fit. */
  changed?: boolean;
}

/**
 * The card with the steps of `order` that fit. No text is ever cut, so the others wait for a card after it, and `long`
 * are those that no card can hold.
 */
export function fitCard(
  b: QueueBatch,
  order: readonly string[],
  runsOn: (step: string) => Pick<CardStep, 'runner' | 'model' | 'tier'>,
  noteOf: Note,
): { card: StartBatchCard; long: string[] } {
  const { queue, batch, frozen } = b;
  const card: StartBatchCard = { queue, batch, frozen, template: QUEUE_PROMPT, brief: jobBrief(b), steps: [] };
  const fits = (steps: CardStep[]) => Buffer.byteLength(JSON.stringify({ ...card, steps })) <= CARD_MAX_BYTES;
  const long: string[] = [];
  let full = false;
  for (const step of order) {
    const note = noteOf(step);
    const words = typeof note === 'object' ? note : note ? { note } : {};
    const entry = { step, repo: step.slice(0, step.indexOf(':')), ...runsOn(step), ...words };
    if (!fits([entry])) long.push(step);
    else if (!full && fits([...card.steps, entry])) card.steps.push(entry);
    else full = true;
  }
  return { card, long };
}

/**
 * Claims the card after the one of `round` for a batch whose steps did not fit on that: a new round, whose jobs count
 * with those of the rounds before it. False when the grant is no longer the approved one of `round`.
 */
export const proposeRest = (db: DatabaseSync, b: QueueBatch, round: number, steps: CardStep[], now: Date): boolean =>
  db
    .prepare(
      "UPDATE queue_grants SET state = 'proposed', approval = NULL, cover = NULL, steps = ?, reason = NULL, created = ?, " +
        'decided = NULL, first_round = COALESCE(first_round, round), round = round + 1 ' +
        "WHERE queue = ? AND batch = ? AND round = ? AND state = 'approved'",
    )
    .run(JSON.stringify(steps), now.toISOString(), b.queue, b.batch, round).changes > 0;

/** F-185-T49: what a card says when it is new because the text of a repair's job changed. */
export const changedCardNote = (language: 'en' | 'it'): string =>
  language === 'it'
    ? 'Il testo che riceve il lavoro di una riparazione è cambiato dopo l’ultima carta: questa carta copre il nuovo testo.'
    : 'The text that a repair’s job is told changed after the last card: this card covers the new text.';

/** The repairs among `open` whose job would be told something else than the card covers. */
export function changedRepairs(card: readonly CardStep[], open: readonly string[], noteOf: Note): Set<string> {
  const told = (step: string) => {
    const note = noteOf(step);
    return typeof note === 'object' ? note.told : undefined;
  };
  return new Set(card.flatMap((e) => (e.told && open.includes(e.step) && told(e.step) !== e.told ? [e.step] : [])));
}

/** A receipt of one of the queue's jobs is uncertain: the owner reconciles it before a new card. */
export const uncertainJob = (db: DatabaseSync, queue: number): boolean =>
  !!db
    .prepare(
      "SELECT 1 FROM queue_jobs j JOIN eva_jobs e ON (e.id = 'coding-' || j.job_id OR e.id LIKE 'coding-' || j.job_id || '-l%') WHERE j.queue = ? AND e.state = 'uncertain' LIMIT 1",
    )
    .get(queue);

/** B-581: a waiting queue.start_batch card with exactly this card's arguments; null when none. */
export function lateCard(db: DatabaseSync, card: StartBatchCard, now: Date): string | null {
  const rows = db
    .prepare(
      "SELECT a.id, x.args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'queue.start_batch' AND a.decision IS NULL AND a.expires > ?",
    )
    .all(now.toISOString()) as { id: string; args: string }[];
  return rows.find((r) => isDeepStrictEqual(JSON.parse(r.args), JSON.parse(JSON.stringify(card))))?.id ?? null;
}

/** The waiting queue and night cards from before the owner's Save was the approval (F-268-T04). */
export const oldQueueCards = (db: DatabaseSync, now: Date): string[] =>
  (
    db
      .prepare(
        "SELECT a.id AS id FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.decision IS NULL AND a.expires > ? AND x.tool IN ('queue.allow', 'queue.allow_night')",
      )
      .all(now.toISOString()) as { id: string }[]
  ).map((r) => r.id);

/** B-490-T02, F-268: NERV refused this batch itself, on a call that timed out or that a full process queue never sent. */
export const timedOut = (reason: string | null): boolean =>
  /^(no card|nessuna carta): (nervous \S+ timed out after \d+ ms; outcome may be unknown\.|Process queue is full\.)$/.test(
    reason ?? '',
  );
