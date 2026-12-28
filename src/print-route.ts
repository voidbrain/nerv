import { NEEDED } from './blueprint-print.ts';
import { parsePrintPartPhrase } from './print-job.ts';
import { fold } from './print-part-names.ts';

export { blueprintPrintReady } from './blueprint-print.ts';

/** B-483: the outside reads fleet.print makes itself (F-121-T05), the planner's to skip for a print request. */
const PRINT_READS = new Set(NEEDED.map(([server, tool]) => `${server}.${tool}`).concat('fpvbuddy.list_drones'));
/** B-483 review: "stampa la lista dei droni", "print the parts list": the display sense of the verb, not a part. */
const LISTING = /(?:^|\s)(?:list[ae]?|lists|elenc[oh]i?|inventari[oa]|inventory|droni|drones?)(?=\s|$)/iu;

/** B-483-T02: words that say what is meant only with the conversation, which the planner knows. */
const REFERS =
  /(?:^|\s)(?:anche|altr[oaie]|un['’]altr[oa]|quell[oaie]|quest[oaie]|stess[oaie]|tutto|it|them|that|those|this|these|same|another|other|too|also|ones?)(?=\s|$)/iu;
/** A second drone or model inside the parts: "la pinna di Smoke e due piedini" (di Butter). */
const SECOND = /\s(?:di|per|for|of)\s+[^\s,]+(?:,|\s+(?:e|ed|and)\s)|['’]s\s/iu;
/**
 * B-483-T02 (owner 2026-12-28): the planner's own fleet.print gave "la pinna di Smoke" for "la pinna e le antenne di
 * Smoke". True when the request, read alone, asks for parts of the same drone in other words than the planner's.
 */
function changedPhrase(request: string, { phrase, ...more }: Record<string, unknown>): boolean {
  if (typeof phrase !== 'string' || Object.keys(more).length || phrase === request) return false;
  const [asked, given] = [parsePrintPartPhrase(request), parsePrintPartPhrase(phrase)];
  const parts = asked?.part ?? asked?.words;
  if (!parts || !given || REFERS.test(parts) || SECOND.test(` ${parts} `) || REFERS.test(asked?.target ?? ''))
    return false;
  if (!given.target) return true;
  const drone = fold(given.target);
  return asked?.target ? fold(asked.target) === drone : ` ${fold(parts)}`.endsWith(` ${drone}`);
}

/**
 * B-483: the planner proposing one of the print path's outside reads for an owner request that reads as a print phrase
 * gets fleet.print with the request's own words instead: the first read's result would taint the sortie and refuse the
 * second. Every time, so the raw read never reaches the gate in a print request (a repeat is the already-ran fleet.print).
 * Nothing here takes text from a tool result or from the planner, and fleet.print still passes the gate.
 */
export function printRequestRoute(
  request: string,
  tool: string,
  ready: () => boolean,
  planned?: { args: Record<string, unknown>; first: boolean },
): { tool: string; args: Record<string, unknown> } | undefined {
  const changed = tool === 'fleet.print' && planned?.first && changedPhrase(request, planned.args);
  if (!(PRINT_READS.has(tool) || changed) || request.length > 500) return;
  const parsed = parsePrintPartPhrase(request);
  if (!parsed || LISTING.test(parsed.part ?? parsed.words ?? '')) return;
  return ready() ? { tool: 'fleet.print', args: { phrase: request } } : undefined;
}
