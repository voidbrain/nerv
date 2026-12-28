import { NEEDED } from './blueprint-print.ts';
import { parsePrintPartPhrase, phraseLanguage } from './print-job.ts';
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

/** B-483-T03: a courtesy or a question before the verb, a thanks after the sentence. */
const COURTESY_HEAD =
  /^\s*(?:(?:ok(?:ay)?|ciao|hey|ehi|senti|allora|dai|scusa|mi\s+puoi|puoi|potresti|riesci\s+a|can\s+you|could\s+you|would\s+you|will\s+you)(?=[\s,.!:-]|$)[\s,.!:-]*)+/iu;
const COURTESY_TAIL =
  /[\s,;.!?]*(?:grazie(?:\s+mille)?|thanks?(?:\s+you)?|thank\s+you|per\s+favore|per\s+piacere|please|ok(?:ay)?)[\s.!?]*$/iu;
/** B-483-T03: wishes NERV does not follow: the colour and the revision of a part come from the fleet and the library. */
const WISHES: readonly RegExp[] = [
  /[,;]?\s+(?:in|di\s+colore|colou?r)\s+(?:nero|bianco|rosso|blu|verde|giallo|arancione|grigio|rosa|viola|black|white|red|blue|green|yellow|orange|gr[ae]y|pink|purple)$/iu,
  /[,;]?\s+(?:con|with)\s+(?:le\s+|the\s+)?(?:ultim[ae]|latest|last|newest|nuov[ae])\s+(?:revision[ei]|versione|versioni|revisions?|versions?)$/iu,
];

/** The print sentence without its courtesy, and the wishes NERV does not follow, in the owner's words. */
function unwrap(request: string): { phrase: string; wishes: string[] } {
  let phrase = request.trim().replace(COURTESY_HEAD, '');
  const wishes: string[] = [];
  for (let again = true; again;) {
    again = false;
    phrase = phrase.replace(/[\s.!?]+$/u, '');
    const bare = phrase.replace(COURTESY_TAIL, '');
    if (bare !== phrase && bare) [phrase, again] = [bare, true];
    for (const wish of WISHES) {
      const found = wish.exec(phrase);
      if (!found) continue;
      wishes.unshift(found[0].replace(/^[,;]?\s+/u, ''));
      [phrase, again] = [phrase.slice(0, found.index), true];
    }
  }
  return { phrase, wishes };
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
): { tool: string; args: Record<string, unknown>; told?: string } | undefined {
  if (request.length > 500) return;
  const { phrase, wishes } = unwrap(request);
  const changed =
    tool === 'fleet.print' && planned?.first && (wishes.length > 0 || changedPhrase(phrase, planned.args));
  if (!(PRINT_READS.has(tool) || changed)) return;
  const parsed = parsePrintPartPhrase(phrase);
  if (!parsed || LISTING.test(parsed.part ?? parsed.words ?? '')) return;
  if (!ready()) return;
  const told = wishNote(phrase, wishes);
  return { tool: 'fleet.print', args: { phrase }, ...(told ? { told } : {}) };
}

/** The line that tells the owner which wishes NERV does not follow, in the language of the sentence. */
function wishNote(phrase: string, wishes: string[]): string | undefined {
  if (!wishes.length) return;
  const it = phraseLanguage(phrase) === 'it';
  const quoted = wishes.map((w) => (it ? `«${w}»` : `"${w}"`)).join(', ');
  return it
    ? `Non posso seguire ${quoted}: stampo la parte com'è in NERV.`
    : `I cannot follow ${quoted}: the part prints as NERV has it.`;
}

/**
 * B-483-T03: the reply of a request that ran fleet.print starts with what NERV does not follow, never silent. `above`
 * is a line the service writes above the reply already; it stays the first line.
 */
export function withNotes(
  request: string,
  reply: string,
  steps: readonly { tool?: string }[],
  above?: string | false,
): string {
  const { phrase, wishes } = unwrap(request);
  const told =
    steps.some((s) => s.tool === 'fleet.print') && parsePrintPartPhrase(phrase) ? wishNote(phrase, wishes) : undefined;
  return [above, told && !reply.includes(told) ? told : undefined, reply].filter(Boolean).join('\n\n');
}
