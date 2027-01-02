import type { CodingJobResult } from './coding-job.ts';
import type { RunFailureCause } from './queue-health.ts';

/** B-493-T07: why a run failed, where NERV itself knows it; the message, which may hold an agent's words, is not read. */
export type KnownCause = Extract<
  RunFailureCause,
  'sandbox-check' | 'check-unfinished' | 'check-not-made' | 'signed-out' | 'install-failed' | 'timeout' | 'crash'
>;

/** B-383: a runner failure that still knows what the run spent (an API-credit job counts it at the proxy). */
export class CodingAgentError extends Error {
  readonly spend: CodingJobResult['spend'];
  /** B-493-T06: what the agent of a finished run answered: kept apart, since NERV reads the cause from the message. */
  readonly answer: string | undefined;
  /** B-591-T02: the spend was read before a stop and may be incomplete. */
  readonly incomplete: boolean;
  readonly knownCause: KnownCause | undefined;
  constructor(
    message: string,
    spend: CodingJobResult['spend'],
    answer?: string,
    incomplete = false,
    knownCause?: KnownCause,
  ) {
    super(message);
    this.spend = spend;
    this.answer = answer;
    this.incomplete = incomplete;
    this.knownCause = knownCause;
  }
}

/** `error` with another message, keeping what else it knows of the run. */
export function withMessage(error: unknown, message: string, known?: KnownCause): Error {
  return error instanceof CodingAgentError
    ? new CodingAgentError(message, error.spend, error.answer, error.incomplete, known ?? error.knownCause)
    : new Error(message);
}
