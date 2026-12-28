/**
 * F-130-T41: what the plan of one sortie tells beside its actions, from its events and the requests it left for another
 * base: who advised, where it was sent and answered, and the whole reply. GET /api/sorties/:id carries it as `story`.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface SortieStory {
  /** The last consult before Misato planned; no name: the generic pilot. */
  advisor?: { name?: string; model?: string };
  /** The base this request went to, and its sortie there once that base answered. */
  forwarded?: { base: { id: string; name: string }; sortieId?: string };
  reply?: string;
  /** Requests for another base still without an answer: how many wait, and how many are being cancelled. */
  far?: { waiting: number; cancelling: number };
  /** F-257-T02: it ended on a failed action that POST /api/sorties/:id/retry can send again. */
  again?: true;
}

type Payload = {
  text?: string;
  model?: string;
  pilot?: { name?: string };
  base?: { id: string; name: string };
  sortieId?: string;
};

export function sortieStory(db: DatabaseSync, id: string): SortieStory {
  const events = db
    .prepare(
      "SELECT kind,payload FROM events WHERE sortie_id=? AND kind IN ('misato.consult','misato.step','misato.reply','ballot','kaji.forwarded','kaji.answered') ORDER BY sequence",
    )
    .all(id) as { kind: string; payload: string }[];
  const story: SortieStory = {};
  for (const e of events) {
    // The other base dropped out and this one went on in the same sortie: it is not told as sent away.
    if (e.kind === 'misato.consult' || e.kind === 'misato.step' || e.kind === 'ballot') delete story.forwarded;
    if (e.kind === 'misato.step' || e.kind === 'ballot') continue;
    const p = JSON.parse(e.payload) as Payload;
    if (e.kind === 'misato.consult')
      story.advisor = { ...(p.pilot?.name ? { name: p.pilot.name } : {}), ...(p.model ? { model: p.model } : {}) };
    else if (e.kind === 'misato.reply') story.reply = p.text ?? '';
    else if (p.base) story.forwarded = { base: p.base, ...(p.sortieId ? { sortieId: p.sortieId } : {}) };
  }
  const far = db
    .prepare(
      'SELECT count(*) AS n,count(c.id) AS cancelling FROM kaji_outbox q LEFT JOIN worker_outbox_cancels c ON c.id=q.id WHERE q.sortie_id=? AND q.done IS NULL',
    )
    .get(id) as { n: number; cancelling: number };
  if (far.n) story.far = { waiting: far.n - far.cancelling, cancelling: far.cancelling };
  return story;
}
