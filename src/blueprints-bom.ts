/**
 * F-159-T07: 🏗️ Blueprints' `bom_check` (blueprints:F-002-T02) is a read tool that answers
 * `{blueprint, version, missing, inbox}`; `inbox` is the text of the one inbox item that says what a build still
 * lacks, or null. Blueprints sends nothing itself: NERV delivers that text after a granted call. Only the server
 * registered as `blueprints` (F-159-T06) and only `bom_check` deliver, so no other read tool can write to the inbox.
 */
export const BLUEPRINTS_SERVER = 'blueprints';
/** The inbox bound (`inbox.brief`'s `message`). */
const INBOX_MAX = 4000;

/** The text to deliver for a granted call's structured answer, or undefined when there is none to deliver. */
export function bomCheckInbox(granted: { server: string; tool: string }, structured: unknown): string | undefined {
  if (granted.server !== BLUEPRINTS_SERVER || granted.tool !== 'bom_check') return undefined;
  if (typeof structured !== 'object' || structured === null || Array.isArray(structured)) return undefined;
  const inbox = (structured as { inbox?: unknown }).inbox;
  if (typeof inbox !== 'string' || inbox.trim() === '') return undefined;
  return inbox.length > INBOX_MAX ? `${inbox.slice(0, INBOX_MAX - 1)}…` : inbox;
}
