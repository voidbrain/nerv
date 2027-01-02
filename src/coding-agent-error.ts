import type { CodingJobResult } from './coding-job.ts';
import type { RunFailureCause } from './queue-health.ts';

/** B-493-T07: why NERV let no agent start, as NERV itself found it; never read from a text. */
export type NotStarted = Extract<
  RunFailureCause,
  'sandbox-check' | 'check-unfinished' | 'signed-out' | 'install-failed'
>;

/** B-383: a runner failure that still knows what the run spent (an API-credit job counts it at the proxy). */
export class CodingAgentError extends Error {
  readonly spend: CodingJobResult['spend'];
  /** B-493-T06: what the agent of a finished run answered: kept apart, since NERV reads the cause from the message. */
  readonly answer: string | undefined;
  /** B-591-T02: the spend was read before a stop and may be incomplete. */
  readonly incomplete: boolean;
  readonly notStarted: NotStarted | undefined;
  constructor(
    message: string,
    spend: CodingJobResult['spend'],
    answer?: string,
    incomplete = false,
    notStarted?: NotStarted,
  ) {
    super(message);
    this.spend = spend;
    this.answer = answer;
    this.incomplete = incomplete;
    this.notStarted = notStarted;
  }
}

/** `error` with another message, keeping what else it knows of the run. */
export function withMessage(error: unknown, message: string): Error {
  return error instanceof CodingAgentError
    ? new CodingAgentError(message, error.spend, error.answer, error.incomplete, error.notStarted)
    : new Error(message);
}
