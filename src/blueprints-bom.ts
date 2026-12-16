/**
 * F-159-T07: 🏗️ Blueprints' `bom_check` (blueprints:F-002-T02) is a read tool that answers
 * `{blueprint, version, missing, inbox}`; `inbox` is the text of the one inbox item that says what a build still
 * lacks, or null. Blueprints sends nothing itself: NERV delivers that text after a granted call. Only the server
 * registered as `blueprints` (F-159-T06) and only `bom_check` deliver, so no other read tool can write to the inbox; a
 * call made for another base delivers nothing here.
 */
export const BLUEPRINTS_SERVER = 'blueprints';
/**
 * F-159-T06: Blueprints' read tools (blueprints:F-002). Its server does not annotate its tools, so NERV grants only
 * these as reads: a write tool it may offer later (upload, unlink) is granted as a change or not at all.
 */
export const BLUEPRINTS_READS: readonly string[] = ['blueprint_lookup', 'bom_check', 'part_file'];
/** The inbox bound (`inbox.brief`'s `message`). */
const INBOX_MAX = 4000;

/** The text to deliver for a granted call's structured answer, or undefined when there is none to deliver. */
export function bomCheckInbox(granted: { server: string; tool: string }, structured: unknown): string | undefined {
  if (granted.server !== BLUEPRINTS_SERVER || granted.tool !== 'bom_check') return undefined;
  if (typeof structured !== 'object' || structured === null || Array.isArray(structured)) return undefined;
  const inbox = (structured as { inbox?: unknown }).inbox;
  if (typeof inbox !== 'string' || inbox.trim() === '') return undefined;
  // The text is the server's (tainted): the item names where it comes from.
  const text = `Blueprints: ${inbox}`;
  return text.length > INBOX_MAX ? `${text.slice(0, INBOX_MAX - 1)}…` : text;
}
