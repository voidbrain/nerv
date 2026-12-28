import { NUMBER_WORDS, parsePrintPartPhrase, phraseLanguage } from './print-job.ts';
import { fold } from './print-part-names.ts';

/**
 * B-497-T02: the owner's answer to a question fleet.print asked back ("Quale?") joins the original request, so the next
 * fleet.print slices every part of it on one plate. Nothing here reads a tool result: the words are the owner's own.
 */
const PIECES = /\s*[,;]\s*|\s+(?:e|ed|and|plus|\+)\s+/u;
/** Words that only frame an answer ("quello posteriore", "the rear one"), or an article: they name no part. */
const NOISE = new Set(
  'il lo la i gli le l un uno una the a an di del della dei delle of quello quella quelli quelle intendo intendevo voglio solo only one ones i mean sì si yes ok'.split(
    ' ',
  ),
);

const STANDS_FOR = /^(.+?)\s+(?:per|for)\s+(.+)$/iu;

/**
 * B-497-T02: a second fleet.print after a plate was sliced would slice the rest of the request apart: the model proposes
 * printer.start for the plate's lanPrint instead. The refusal's words, or none.
 */
export function slicedPlateRefusal(
  tool: string,
  steps: readonly { tool?: string; outcome?: string; error?: string; result?: unknown }[],
): string | undefined {
  const sliced = steps.some((step) => {
    const result = step.result as { sliced?: boolean; lanPrint?: unknown } | undefined;
    return step.tool === 'fleet.print' && step.outcome === 'grant' && !step.error && result?.sliced && result.lanPrint;
  });
  return tool === 'fleet.print' && sliced
    ? 'The plate is already sliced: propose printer.start for its lanPrint, exactly as the result gives it. Do not run fleet.print again.'
    : undefined;
}

/** The first request that prepares a plate wins; none does, the first one's answer (a question) is the result. */
export async function firstPrepared<T>(
  requests: string[],
  prepare: (request: string) => Promise<T>,
): Promise<T | undefined> {
  let first: T | undefined;
  for (const request of requests) {
    const out = await prepare(request);
    if (typeof out === 'object' && out !== null && 'prepared' in out) return out;
    first ??= out;
  }
  return first;
}

const keys = (piece: string) =>
  fold(piece)
    .split(/\s+/u)
    .filter((word) => word && !NOISE.has(word) && NUMBER_WORDS[word] === undefined && !/^\d+$/u.test(word));
const cleaned = (piece: string) =>
  piece
    .split(/\s+/u)
    .filter((word) => !NOISE.has(fold(word)))
    .join(' ');

/**
 * The requests to try, in order: the original with each answered piece put in the place of the piece it completes (every
 * word of that piece is in the answer's: "paraurti" → "paraurti posteriore", never both), or, for an answer that is only a
 * modifier ("posteriore"), the original with it added to one piece, the last first. Empty: the phrase is not a request
 * with parts and a drone, so the answer stands alone.
 */
export function answeredRequests(phrase: string, answer: string): string[] {
  const parsed = parsePrintPartPhrase(phrase);
  if (!parsed?.part || !parsed.target) return [];
  const pieces = parsed.part.split(PIECES).filter((piece) => piece.trim());
  const given = answer
    .split(PIECES)
    .map((piece) => {
      // "il GPS buzzer fin per la pinna": the words after "per" name the piece of the request it stands for.
      const [, part, stands] = STANDS_FOR.exec(piece) ?? [];
      return stands ? { piece: cleaned(part!), stands: keys(stands) } : { piece: cleaned(piece), stands: undefined };
    })
    .filter(({ piece }) => keys(piece).length);
  if (!given.length) return [];
  const italian = phraseLanguage(phrase) === 'it';
  const build = (parts: string[]) =>
    `${italian ? 'stampa' : 'print'}${parsed.count ? ` ${parsed.count}` : ''} ${parts.join(italian ? ' e ' : ' and ')} ${italian ? 'di' : 'for'} ${parsed.target}`;
  const replaced = [...pieces];
  const extra: string[] = [];
  for (const { piece, stands } of given) {
    const placeOf = (words: string[]) =>
      replaced.findIndex((own) => {
        const ownKeys = keys(own);
        return ownKeys.length > 0 && ownKeys.every((word) => words.includes(word));
      });
    const named = stands ? placeOf(stands) : -1;
    const at = named >= 0 ? named : placeOf(keys(piece));
    if (at >= 0) replaced[at] = piece;
    else extra.push(piece);
  }
  if (!extra.length) return [build(replaced)];
  // A modifier alone: which piece it completes is for the parts list to tell, so each is tried.
  const modifier = extra.join(' ');
  return replaced
    .map((_, i) => i)
    .reverse()
    .map((i) => build(replaced.map((own, j) => (j === i ? `${own} ${modifier}` : own))));
}
