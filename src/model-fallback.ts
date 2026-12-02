/**
 * F-155-T03: the measurable local-failure rule and Misato's optional fallback to cloud, written as a pure decision.
 * A local answer fails only when one of these is measured, never as a judgement of quality:
 *  - invalid-after-repair: the structured plan came back unparsable twice in a row (the loop's retry was the repair);
 *  - schema-rejected: the plan's required tool call was refused by its schema (the ledger rejected the action shape);
 *  - timeout: the call gave up before any answer (the route timed out, or the brain was unavailable);
 *  - pack-check-failed: a pack-defined check on that request type failed (for example the reminders title guard).
 * Misato is the only caller: Casper never falls back (it stays local always, it sees action arguments that may be
 * private), and no other role uses the cloud on a failure. The fallback goes only to the cloud model the owner set,
 * only when the F-156 Scrolls allow the data category and the monthly limit has room; a local-only input never
 * leaves the machine. Off by default. Pure: it decides from what the caller measured and performs no call.
 */
export type LocalFailure = 'invalid-after-repair' | 'schema-rejected' | 'timeout' | 'pack-check-failed';

/** The rule table, as code: exactly these failures are measurable, nothing else. */
export const LOCAL_FAILURES: readonly LocalFailure[] = [
  'invalid-after-repair',
  'schema-rejected',
  'timeout',
  'pack-check-failed',
];

export interface MisatoFallbackInput {
  /** models.roles.misato.fallback: absent or false means off, and off means never. */
  enabled: boolean;
  /** What the caller measured on the local answer; null when nothing measurable failed. */
  failure: LocalFailure | null;
  /** The owner's cloud model for this route; unset means there is nothing to fall back to. */
  cloudModel?: string;
  /** The F-156 Scrolls allow the data category of this input on the cloud route. */
  categoryAllowed: boolean;
  /** The monthly cloud limit still has room for one call. */
  budgetRoom: boolean;
  /** This input is local-only: it never leaves the machine, so it never falls back. */
  localOnly: boolean;
}

export type MisatoFallbackDecision = { fallback: true; model: string } | { fallback: false; reason: string };

/** One decision, in this order, each refusal with a plain stated reason. */
export function misatoCloudFallback(input: MisatoFallbackInput): MisatoFallbackDecision {
  if (!input.enabled)
    return { fallback: false, reason: 'Cloud fallback is off by default: the owner has not turned it on for Misato.' };
  if (input.failure === null || !LOCAL_FAILURES.includes(input.failure))
    return {
      fallback: false,
      reason:
        'Nothing measurable failed: a fallback needs an invalid plan after its one repair retry, a schema-rejected tool call, a timed-out call or a failed pack check, never a judgement of quality.',
    };
  if (input.localOnly)
    return {
      fallback: false,
      reason: 'This input is local-only: it never leaves the machine, so it never falls back to the cloud.',
    };
  if (!input.cloudModel)
    return { fallback: false, reason: 'The owner has set no cloud model, so there is nothing to fall back to.' };
  if (!input.categoryAllowed)
    return { fallback: false, reason: "The owner's Scrolls deny this data category for the cloud route." };
  if (!input.budgetRoom) return { fallback: false, reason: 'The monthly limit has no room for this cloud call.' };
  return { fallback: true, model: input.cloudModel };
}
