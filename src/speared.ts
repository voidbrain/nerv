/** What stopping a sortie did (POST /api/sorties/:id/spear). */
export interface Speared {
  /** It had already ended, with this status: only what it had left over was withdrawn, and no pilot's trust changes. */
  ended?: string;
  revoked: number;
  stoodDown: number;
  /** Actions whose grant was used, in order, each with the tool that undoes it. */
  happened: { actionId: string; tool: string; inverse: string | null }[];
  /** Requests for another base still without an answer: their cancellation is asked for. */
  remotePending?: number;
}
