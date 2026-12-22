/**
 * F-193-T04 (docs/decisions/specialist-orchestration.md §1, §4): a piece's executor. The piece's domain pilot is the
 * coder; a separate invocation with a fresh context is the reviewer. The reviewer is handed only data (the coder's
 * output and the piece's goal as its acceptance), no move or mutation handle, and returns approve, request_changes or
 * escalate. request_changes sends the findings to a fresh coder turn until `maxReviewRounds`, then the piece is blocked
 * (review_budget_exhausted); escalate blocks it for the owner. The coder never approves itself: only the reviewer's
 * verdict reaches `approved`. Calls no model itself: `coder` and `reviewer` are the injected turns.
 */
import type { PieceExecutor, PieceTurn } from './orchestration-runner.ts';
import type { Verdict } from './orchestration-store.ts';

export interface CoderInput {
  chunkId: string;
  goal: string;
  /** The piece's domain: its pilot codes. */
  domain: string;
  /** The coder's scope. */
  itemKeys: string[];
  upstream: PieceTurn['upstream'];
  /** Review rounds used so far (0 on the first turn). */
  round: number;
  /** The reviewer's findings from the last round: a fresh coder turn gets them. */
  findings?: string;
  signal: AbortSignal;
  mutationStarted(): void;
  notePartial(text: string): void;
}
export interface CoderOutput {
  summary: string;
  artifactRefs?: string[];
}
export interface ReviewerInput {
  chunkId: string;
  /** The piece's goal is its acceptance. */
  goal: string;
  domain: string;
  itemKeys: string[];
  coderSummary: string;
  artifactRefs: string[];
  round: number;
  signal: AbortSignal;
}
export interface ReviewerOutput {
  verdict: Verdict;
  summary: string;
  artifactRefs?: string[];
}
export type CoderTurn = (input: CoderInput) => Promise<CoderOutput>;
export type ReviewerTurn = (input: ReviewerInput) => Promise<ReviewerOutput>;

const VERDICTS: Verdict[] = ['approve', 'request_changes', 'escalate'];

export function reviewedPiece(turns: { coder: CoderTurn; reviewer: ReviewerTurn }): PieceExecutor {
  return async (turn) => {
    let round = turn.round;
    let findings: string | undefined;
    for (;;) {
      const out = await turns.coder({
        chunkId: turn.chunkId,
        goal: turn.goal,
        domain: turn.domain,
        itemKeys: turn.itemKeys,
        upstream: turn.upstream,
        round,
        ...(findings === undefined ? {} : { findings }),
        signal: turn.signal,
        mutationStarted: () => turn.mutationStarted(),
        notePartial: (t) => turn.notePartial(t),
      });
      const artifactRefs = out.artifactRefs ?? [];
      turn.move('reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: out.summary, artifactRefs } });
      const review = await turns.reviewer({
        chunkId: turn.chunkId,
        goal: turn.goal,
        domain: turn.domain,
        itemKeys: turn.itemKeys,
        coderSummary: out.summary,
        artifactRefs,
        round,
        signal: turn.signal,
      });
      if (!VERDICTS.includes(review.verdict)) throw new Error(`the reviewer returned an unknown verdict.`);
      const handoff = { from: 'reviewer', verdict: review.verdict, summary: review.summary } as const;
      const refs = review.artifactRefs ?? [];
      if (review.verdict === 'approve') {
        turn.move('approved', { handoff: { ...handoff, to: 'coder', artifactRefs: refs } });
        return;
      }
      if (review.verdict === 'escalate') {
        turn.move('blocked', {
          reason: 'owner_decision_required',
          handoff: { ...handoff, to: 'owner', artifactRefs: refs },
        });
        return;
      }
      if (round >= turn.maxReviewRounds) {
        turn.move('blocked', {
          reason: 'review_budget_exhausted',
          handoff: { ...handoff, to: 'owner', artifactRefs: refs },
        });
        return;
      }
      turn.move('refining', { handoff: { ...handoff, to: 'coder', artifactRefs: refs } });
      findings = review.summary;
      round += 1;
    }
  };
}
