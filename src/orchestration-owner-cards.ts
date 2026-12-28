/**
 * F-193-T06 (docs/decisions/specialist-orchestration.md §4): a blocked piece reaches the owner once as a card with the
 * piece, why it stopped, its last output and the reviewer's notes. The owner resumes the piece, cancels it or cancels
 * the run. Plain TypeScript; Italian and English; it calls no model and decides nothing on its own.
 */
import type { DateLanguage } from './dates.ts';
import type { OrchestrationStore, StopReason } from './orchestration-store.ts';

export type OwnerDecision = 'resume' | 'cancel_piece' | 'cancel_run';

export interface OwnerCard {
  /** Stable for one stop of one piece: a later stop of the same piece is a new card. */
  key: string;
  runId: string;
  chunkId: string;
  reason: StopReason;
  title: string;
  /** The piece's stop this card is about (OrchestrationStore.blockedPieces). */
  stop: number;
  piece: string;
  why: string;
  lastOutput: string;
  reviewerNotes: string;
  /** An approval card stopped it, not the reviewer: both have the reason `owner_decision_required`. */
  card: boolean;
  body: string;
  actions: OwnerDecision[];
}

/** Every reason that leaves a piece `blocked`: only the owner can move it on, so each has its words. */
type OwnerReason = Exclude<StopReason, 'upstream_failed' | 'step_failed' | 'step_timeout'>;

const WORDS = {
  en: {
    title: 'A part of the plan needs your decision',
    reasons: {
      owner_decision_required: 'the reviewer asks for your decision',
      review_budget_exhausted: 'the review rounds are used up',
      uncertain_effect: 'a change may or may not have happened',
      interrupted_during_mutation: 'the service stopped while it was changing something',
      call_limit_reached: 'this part has used all its model answers',
      action_limit_reached: 'this part has used all its actions',
      plan_call_limit_reached: 'the plan has used all its model answers',
      cloud_limit_reached: 'the limit for cloud models is reached',
    } satisfies Record<OwnerReason, string>,
    card: 'one of its actions waits for your approval',
    piece: 'Part',
    why: 'It stopped because',
    output: 'Last result',
    notes: "Reviewer's notes",
    none: 'none',
  },
  it: {
    title: 'Una parte del piano aspetta una tua decisione',
    reasons: {
      owner_decision_required: 'il revisore chiede una tua decisione',
      review_budget_exhausted: 'i giri di revisione sono finiti',
      uncertain_effect: 'una modifica potrebbe essere stata fatta o no',
      interrupted_during_mutation: 'il servizio si è fermato mentre cambiava qualcosa',
      call_limit_reached: 'questa parte ha usato tutte le sue risposte del modello',
      action_limit_reached: 'questa parte ha usato tutte le sue azioni',
      plan_call_limit_reached: 'il piano ha usato tutte le sue risposte del modello',
      cloud_limit_reached: 'il limite dei modelli nel cloud è raggiunto',
    } satisfies Record<OwnerReason, string>,
    card: 'una sua azione aspetta la tua approvazione',
    piece: 'Parte',
    why: 'Si è fermata perché',
    output: 'Ultimo risultato',
    notes: 'Note del revisore',
    none: 'niente',
  },
} satisfies Record<DateLanguage, unknown>;

/** Stable for one stop of one piece. */
export const cardKey = (c: { runId: string; chunkId: string; stop: number }): string =>
  `${c.runId}/${c.chunkId}/${c.stop}`;

/** The owner's words for a stopped piece: the title, why it stopped, and the whole text. */
export function ownerCardText(
  c: Pick<OwnerCard, 'reason' | 'piece' | 'lastOutput' | 'reviewerNotes' | 'card'>,
  language: DateLanguage,
): Pick<OwnerCard, 'title' | 'why' | 'body'> {
  const w = WORDS[language];
  const why = c.card ? w.card : (w.reasons[c.reason as OwnerReason] ?? c.reason);
  const body = [
    `${w.piece}: ${c.piece}`,
    `${w.why}: ${why}`,
    `${w.output}: ${c.lastOutput || w.none}`,
    `${w.notes}: ${c.reviewerNotes || w.none}`,
  ].join('\n');
  return { title: w.title, why, body };
}

/** The cards not announced yet; each one is added to `announced`, so a piece reaches the owner once per stop. */
export function newOwnerCards(store: OrchestrationStore, language: DateLanguage, announced: Set<string>): OwnerCard[] {
  const cards: OwnerCard[] = [];
  for (const { runId, chunkId, reason, stop } of store.blockedPieces()) {
    const key = cardKey({ runId, chunkId, stop });
    if (announced.has(key)) continue;
    announced.add(key);
    const handoffs = store.handoffs(runId, chunkId);
    const piece = store.plan(runId).pieces.find((p) => p.id === chunkId)?.goal ?? chunkId;
    const lastOutput = handoffs.findLast((h) => h.from === 'coder')?.summary ?? '';
    const reviewerNotes = handoffs.findLast((h) => h.from === 'reviewer')?.summary ?? '';
    // The reviewer asks with its verdict; a stop for a card is the coordinator's own handoff.
    const card = reason === 'owner_decision_required' && handoffs.at(-1)?.verdict !== 'escalate';
    const said = { reason, piece, lastOutput, reviewerNotes, card };
    cards.push({
      key,
      runId,
      chunkId,
      stop,
      ...said,
      ...ownerCardText(said, language),
      actions: ['resume', 'cancel_piece', 'cancel_run'],
    });
  }
  return cards;
}

/** What the owner's answer changes in the store. `OrchestrationRunner.decide` calls it and carries the run on. */
export function decideBlockedPiece(
  store: OrchestrationStore,
  input: { runId: string; chunkId: string; decision: OwnerDecision },
): void {
  const { runId, chunkId, decision } = input;
  if (decision === 'resume') store.resumePiece(runId, chunkId);
  else if (decision === 'cancel_piece') store.cancelPiece(runId, chunkId);
  else {
    const run = store.run(runId);
    if (!run?.chunks.some((c) => c.chunkId === chunkId)) throw new Error(`No piece ${chunkId} in run ${runId}.`);
    store.setRunStatus(runId, 'cancelled');
  }
}
