import type { CodingJobResult } from './coding-job.ts';

/** B-383: a runner failure that still knows what the run spent (an API-credit job counts it at the proxy). */
export class CodingAgentError extends Error {
  readonly spend: CodingJobResult['spend'];
  /** B-493-T06: what the agent of a finished run answered: kept apart, since NERV reads the cause from the message. */
  readonly answer: string | undefined;
  /** B-591-T02: the spend was read before a stop and may be incomplete. */
  readonly incomplete: boolean;
  /** B-493-T07: NERV's check of agy's sandbox refused the job before agy ran it. */
  readonly sandboxRefused: boolean;
  constructor(
    message: string,
    spend: CodingJobResult['spend'],
    answer?: string,
    incomplete = false,
    sandboxRefused = false,
  ) {
    super(message);
    this.spend = spend;
    this.answer = answer;
    this.incomplete = incomplete;
    this.sandboxRefused = sandboxRefused;
  }
}

/** `error` with another message, keeping what else it knows of the run. */
export function withMessage(error: unknown, message: string): Error {
  return error instanceof CodingAgentError
    ? new CodingAgentError(message, error.spend, error.answer, error.incomplete, error.sandboxRefused)
    : new Error(message);
}
