import { readPartFile } from './blueprint-part-file.ts';
import type { ToolsConfig } from './mcp.ts';
import {
  MAX_PLATE_COPIES,
  MAX_PLATE_PARTS,
  NUMBER_WORDS,
  parsePrintPartPhrase,
  phraseLanguage,
  type PreparedPrint,
  type PrintPartReply,
} from './print-job.ts';
import { answeredRequests, firstPrepared } from './print-answer.ts';
import type { ProcessClient } from './process-client.ts';
import { knownColour } from './print-colour.ts';
import {
  fold,
  italianName,
  label,
  listed,
  partTerms,
  platePerPart,
  stem,
  type PartFile,
  type PrintedPart,
} from './print-part-names.ts';

/**
 * F-121-T05: "print Smoke's left foot" through 🚁 FPVBuddy and 🏗️ Blueprints. FPVBuddy's `get_drone` names the
 * drone's blueprint (id and version) and colour; Blueprints' `blueprint_lookup` lists its printed parts and
 * `part_file` gives one part's side, profile name and files, and the chosen file's bytes (`bytesOf`, blueprints:F-002-T04).
 * The result is the same prepared slice request as a print-library part (print-job.ts), so slicing, the profile
 * allowlist, the Kaji transfer and the Bambu hand-off card stay as they are. Both servers are read only through the
 * owner's read grants; an unreachable server or an unknown part slices nothing.
 */

/** The read grants the path needs: when all exist, fleet.print reads the part from the blueprint. */
const NEEDED = [
  ['fpvbuddy', 'get_drone'],
  ['blueprints', 'blueprint_lookup'],
  ['blueprints', 'part_file'],
] as const;

export function blueprintPrintReady(tools: ToolsConfig | undefined): boolean {
  return NEEDED.every(
    ([server, tool]) =>
      tools?.mcp.some((s) => s.id === server && !s.off) &&
      tools.grants.some((g) => g.server === server && g.tool === tool && g.effect === 'read'),
  );
}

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

/** One granted read: the structured answer, or the parsed text; a tool error or no answer throws. */
export type GrantedRead = (server: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;

/** The length `resultText` cuts a tool reply's text to. */
const TEXT_CUT = 8000;

export function grantedRead(tools: ToolsConfig | undefined, toolsProcess: () => ProcessClient): GrantedRead {
  return async (server, tool, args) => {
    const g = tools?.grants.find((x) => x.server === server && x.tool === tool && x.effect === 'read');
    if (!g) throw new Error(`${server}/${tool} is not granted as a read: nerv tools grant ${server}/${tool}`);
    const out = (await toolsProcess()
      .call('tools.call', { server, tool, args, fingerprint: g.fingerprint, effect: g.effect, eva: g.eva }, 60_000)
      .catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'The tools process did not answer.' }))) as {
      text?: string;
      structured?: unknown;
      error?: string;
    };
    if (out.error !== undefined) throw new Error(out.error.slice(0, 300));
    if (out.structured !== undefined) return out.structured;
    try {
      return JSON.parse(out.text ?? '');
    } catch {
      // The text is cut at TEXT_CUT: a reply that long lost its structured answer for its size.
      if ((out.text ?? '').length >= TEXT_CUT) throw new Error(`${server}/${tool} sent an answer too large to read.`);
      throw new Error(`${server}/${tool} sent an answer NERV cannot read.`);
    }
  };
}

interface Drone {
  name: string;
  colour?: string;
  blueprint?: { id: string; version: string };
}
const SIDES: Record<string, 'left' | 'right'> = {
  left: 'left',
  sinistro: 'left',
  sinistra: 'left',
  sinistri: 'left',
  sinistre: 'left',
  sx: 'left',
  right: 'right',
  destro: 'right',
  destra: 'right',
  destri: 'right',
  destre: 'right',
  dx: 'right',
};
/**
 * F-121-T06: the owner's words for a part whose Blueprints name differs ("feet / arm / piedino / braccetto, all the
 * same": the AOS 5 foot; "pinna": the GPS buzzer fin, owner 2026-12-19; "retro", "culo", "antenne": the back bumper,
 * owner 2026-12-20). Tried only when the words and the aliases
 * Blueprints lists match no printed part. B-457-T01: it goes once Blueprints serves the aliases (blueprints:F-025-T01).
 */
const ALIASES: Record<string, string> = {
  pinna: 'fin',
  pinne: 'fin',
  // B-497: the owner's words for the O4 antennas back bumper (owner 2026-12-20); it holds no GPS, the fin does.
  retro: 'back',
  culo: 'back',
  antenne: 'back',
  posteriore: 'back',
  posteriori: 'back',
  rear: 'back',
  feet: 'foot',
  piede: 'foot',
  piedi: 'foot',
  piedino: 'foot',
  piedini: 'foot',
  braccetto: 'foot',
  braccetti: 'foot',
  arm: 'foot',
  arms: 'foot',
};
/** B-615: the drone has two bumpers, so the word alone asks which, also when Blueprints lists it for one of them. */
const BUMPER = /\bparaurti\b/gu;
/** The bumper in front holds the camera; a foot "anteriore" is not that. */
const FRONT_BUMPER = /\b(?:bumper\s+anterior[ei]|front\s+bumpers?)\b/gu;
/**
 * B-615: the only words NERV ignores, besides a colour: the drone's blueprint version is the newest one, so "la pinna
 * nuova" and "the latest version" say nothing more. Any other word no part has is asked back: it may leave a part out,
 * name another drone or an older part, or make it another object ("everything except the fin", "fin cover").
 */
const NEW = new Set(['nuovo', 'nuova', 'nuovi', 'nuove', 'new', 'newest', 'latest']);
const NEW_VERSION = /(?<=\s)(?:(?:ultima|nuova)\s+versione|versione\s+nuova|(?:latest|newest|new)\s+version)(?=\s)/gu;
/** The owner's words for the fin (2026-12-24): only the part that holds the GPS has this bed. */
const GPS_BED =
  /(?:^|\s)(?:con\s+il\s+letto\s+per\s+il\s+gps|with\s+the\s+(?:bed\s+for\s+the\s+gps|gps\s+bed))(?=\s|$)/gu;
const ARM_GUARD = /\barm\s+guards?\b/gu;
/**
 * "entrambi", "tutti e due", "both": one left and one right part (B-481-T02, owner 2026-12-24). This and ALL are read
 * only in the forms of SIMPLE, beside parts of BESIDE; with anything else in the request NERV asks how many.
 */
const BOTH = /(?:^|\s)(?:tutt[ie]\s+e\s+(?:due|2)|entramb[ie]|ambedue|both)(?=[\s,;]|$)/gu;
/** B-481-T02: "tutti i", "tutti e quattro", "all the", "all four": as many as the parts list has. */
const ALL =
  /(?:^|\s)(?:tutt[ie]\s+(?:i|gli|le|e\s+(tre|quattro|cinque|sei|otto|\d{1,3}))|all(?:\s+of)?\s+(?:the\s+)?(two|three|four|five|six|eight|\d{1,3})|all(?:\s+of)?\s+the)(?=[\s,;]|$)/gu;
/**
 * F-121-T06: "una coppia di", "due coppie di", "un paio di", "due paia di", "a pair of": one left and one right part
 * each. B-481-T01: only these words mean a pair; a count on a plural word ("due piedini") counts single parts.
 */
const PAIR = /(?:^|\s)(?:coppia|coppie|paio|paia|pair|pairs)\s+(?:di|of)(?=\s|$)/gu;
/**
 * B-481-T02: the kinds of a piece's words: b "both", a "tutti i", q "tutti e quattro", p "coppia di", n a number, c
 * "copie", s a side, t "the", i a plural article, o a singular one, d "di", w any other word.
 * "Entrambi i (due) piedini", "i due piedini entrambi", "tutti i (quattro) piedini", "all four (of the) feet",
 * "i piedini tutti e quattro".
 */
const SIMPLE = /^(?:b(?:d?[ti])?n?w+|[ti]?n?w+b|an?w+|q(?:d?[ti])?w+|[ti]?w+q)$/u;
/** A part beside it: "due pinne", "the two fins", or a plain singular ("la pinna", "the fin"). */
const BESIDE = /^[tio]?nw+$/u;
const BESIDE_ONE = /^[to]?w+$/u;
/** Such a word after the drone's name is no drone. */
const SET_WORD = /(?:^|\s)(?:tutt[ie]|entramb[ie]|ambedue|both|all)(?=[\s,;]|$)/iu;
/** B-481-T01: an article stops the count of the piece before it: a singular one means 1, the others leave it unset. */
const ARTICLES: Record<string, 'one' | 'unset'> = {
  il: 'one',
  lo: 'one',
  la: 'one',
  i: 'unset',
  gli: 'unset',
  le: 'unset',
  the: 'unset',
};
const ELIDED = /(^|\s)l['’]\s*/gu;
/** B-455-T01: a plural part word ("piedini", "braccetti", "feet"): with no side, the left and right pair. */
const plural = (word: string) => word === 'feet' || (word.length > 3 && /[is]$/u.test(word));
/**
 * B-481-T02: a word that may be a plural beside "both" or "all": -i, -s, "feet", and -e ("pinne", but "posteriore" too),
 * which only "the" or "a" makes a singular ("the frame"). A word with no vowel ("gps") is none.
 */
const maybePlural = (word: string, the: boolean) =>
  word === 'feet' ||
  (/[aeiou]/u.test(word) && (/[is]$/u.test(word) || (word.endsWith('e') && !(the && !ALIASES[word]))));
/** "sx e dx", "left and right", "un piedino sx, uno dx". */
const AND = /\s*[,;]\s*|\s+(?:e|ed|and|plus|\+)\s+/u;
const FILLER = new Set('il lo la i gli le the di del dei della dello delle degli of copie copies'.split(' '));
const OF = new Set('di del dei della dello delle degli of per for'.split(' '));
const ask = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, needsAnswer: true, reply } });
const notSliced = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, sliced: false, reply } });

type Preparation = { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer | Buffer[] };

/** F-121-T06: one part the owner asked for: its words, side ('both' for the left and the right one) and count. */
interface Wanted {
  words: string[];
  side?: 'left' | 'right' | 'both';
  count?: number;
  /** B-455-T01: a pair was asked ("i piedini", "una coppia di"): one of each side unless a count says more. */
  pair?: boolean;
  /** B-481-T02: "entrambi" ('both') or "tutti" ('all': the parts list's number; `count` is the one said with it). */
  set?: 'both' | 'all';
  /** B-481-T02: the request has a "both" or an "all" in a form NERV does not count: it asks. */
  doubt?: boolean;
  /** B-481-T02: the number before "copie". */
  copies?: number;
  /** B-481-T02: "due copie della pinna e delle antenne": the count may belong to this part or to all. */
  unclear?: number;
  /** B-481-T01: the piece began with an article ("la pinna", "i piedini"): it does not take the count before it. */
  article?: 'one' | 'unset';
  /** B-615: the words right after "di", "for" and the like: a colour there may be a drone's name. */
  of?: string[];
}

/**
 * F-121-T06: "piedino sx e uno dx" → foot left 1, foot right 1. A piece with no part words takes the nearest one's
 * words, and with no count and no article the count before it; a piece with its own part words does not (B-615), so "due
 * piedini e pinna" is one fin. `one`: the phrase began with "un"/"a", the first piece's count.
 */
export function wantedParts(text: string, one = false): Wanted[] {
  const pieces = fold(text)
    .replace(ELIDED, '$1la ')
    .replace(GPS_BED, ' gps ')
    .replace(PAIR, ' @pair ')
    .replace(BOTH, ' @both ')
    .replace(ALL, (_, it?: string, en?: string) => ` @all${it ?? en ?? ''} `)
    .split(AND)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const read = pieces.map((piece): { item: Wanted; kinds: string } => {
    const item: Wanted = { words: [] };
    let before = '';
    let kinds = '';
    let number: number | undefined;
    for (const word of piece.split(/\s+/u)) {
      if (OF.has(before)) (item.of ??= []).push(word);
      before = word;
      const count = /^\d{1,3}$/u.test(word) ? Number(word) : NUMBER_WORDS[word];
      const said = /^@all(.+)$/u.exec(word)?.[1];
      if (word === 'copie' || word === 'copies') {
        if (kinds.endsWith('n')) item.copies = number;
        kinds += 'c';
      } else if (word === '@both') kinds += 'b';
      else if (word === '@pair') kinds += 'p';
      else if (said) {
        kinds += 'q';
        item.count = NUMBER_WORDS[said] ?? Number(said);
      } else if (word === '@all') kinds += 'a';
      else if (SIDES[word]) {
        kinds += 's';
        item.side = SIDES[word];
      } else if (count !== undefined && item.count === undefined && !item.words.length) {
        kinds += 'n';
        number = item.count = count;
      } else if (ARTICLES[word] && !item.words.length) {
        kinds += ARTICLES[word] === 'one' ? 'o' : word === 'the' ? 't' : 'i';
        item.article = ARTICLES[word];
      } else if (FILLER.has(word)) kinds += 'd';
      else {
        kinds += 'w';
        item.words.push(word);
      }
    }
    if (/[aq]/u.test(kinds)) item.set = 'all';
    else if (kinds.includes('b')) item.set = 'both';
    if ((item.copies ?? 1) > 1) item.unclear = item.copies;
    return { item, kinds };
  });
  const wanted = read.map(({ item }) => item);
  const sets = read.filter(({ item }) => item.set);
  // One "both" or "all" in a simple form, beside parts with their own plain count: else the numbers are in doubt.
  const plain = ({ item, kinds }: (typeof read)[number]) =>
    item.set
      ? SIMPLE.test(kinds) &&
        item.words.some(plural) &&
        (item.set === 'all' || item.count === undefined || item.count === 2)
      : (item.count ?? 1) > 1
        ? BESIDE.test(kinds)
        : // "una pinna", "la pinna": one, unless its word may be a plural ("una pinne").
          BESIDE_ONE.test(kinds.replace('n', '')) &&
          !item.words.some((word) => maybePlural(word, kinds.startsWith('t') || kinds.startsWith('n')));
  if (sets.length && (sets.length > 1 || !read.every(plain) || (one && wanted[0]!.set))) sets[0]!.item.doubt = true;
  read.forEach(({ item, kinds }, i) => {
    const next = wanted[i + 1];
    if (item.unclear && !(next?.words.length && next.count === undefined)) delete item.unclear;
    if (sets.length) {
      if (item.set === 'both') delete item.count;
      else if (!item.set) item.count ??= 1;
    }
    if (!kinds.includes('p') || sets.length) return;
    if (!item.side) Object.assign(item, { side: 'both', pair: true });
    // "una coppia di piedini sx e dx" is one of each; "una coppia di piedini sinistri" two left ones.
    else if (!wanted.some((other) => other !== item && other.side)) item.count = 2 * (item.count ?? 1);
    else if (next?.side && next.side !== item.side && !next.words.length && next.count === undefined && !next.article)
      next.count = item.count ??= 1;
    else item.doubt = true;
  });
  if (one && wanted[0] && wanted[0].count === undefined) wanted[0].count = 1;
  wanted.forEach((item, i) => {
    const own = item.words.length > 0;
    if (!own)
      item.words = [...wanted.slice(0, i).reverse(), ...wanted.slice(i + 1)].find((w) => w.words.length)?.words ?? [];
    if (item.count === undefined && i > 0) {
      const before = wanted[i - 1]!.count;
      if (!own && !item.article) item.count = before;
      else if (before !== undefined && (item.article ? item.article === 'one' : !item.words.some(plural)))
        item.count = 1;
    }
  });
  return wanted;
}

/** The plural article parsePrintPartPhrase leaves out: "le pinne ed entrambi i piedini" (B-481-T02). */
const LEADING_PLURAL = /^\s*(?:per\s+favore\s+)?stampa(?:mi|re)?\s+(i|gli|le)\s+/iu;
const LEADING_DIGIT = /^(\s*(?:per\s+favore\s+|please\s+)?(?:stampa(?:mi|re)?|print)\s+)(\d{1,3})\s+/iu;

/** B-497-T02: `answer` is the owner's reply to a question asked back about `phrase`: one plate holds every part. */
export async function prepareBlueprintPrint(phrase: string, read: GrantedRead, answer?: string): Promise<Preparation> {
  if (answer?.trim()) {
    const out = await firstPrepared(answeredRequests(phrase, answer), (request) =>
      prepareBlueprintPrint(request, read),
    );
    if (out) return out;
  }
  // B-615: "2 piedini e la pinna": the digit counts the feet, as "due" does, not the whole plate.
  const digit = LEADING_DIGIT.exec(phrase);
  const parsed = parsePrintPartPhrase(digit ? phrase.replace(LEADING_DIGIT, '$1') : phrase);
  if (!parsed) {
    return {
      reply: {
        handled: false,
        reply:
          phraseLanguage(phrase) === 'it'
            ? 'Non è una richiesta di stampa di un pezzo stampato. Scrivi "stampa il piede sinistro di <drone>" oppure "print <drone>\'s left foot".'
            : 'Not a print request for a printed part. Say "stampa il piede sinistro di <drone>" or "print <drone>\'s left foot".',
      },
    };
  }
  const attempts: { target: string; part: string }[] = [];
  if (parsed.target && parsed.part) attempts.push({ target: parsed.target, part: parsed.part });
  else if (parsed.words) {
    const words = parsed.words.split(/\s+/u);
    for (let split = words.length - 1; split >= 1; split -= 1)
      attempts.push({ target: words.slice(0, split).join(' '), part: words.slice(split).join(' ') });
  }
  for (const attempt of attempts) {
    if (SET_WORD.test(attempt.target)) continue;
    let drone: Drone;
    try {
      drone = ((await read('fpvbuddy', 'get_drone', { drone: attempt.target })) as { drone: Drone }).drone;
    } catch (e) {
      if (/not found/i.test((e as Error).message)) continue;
      return notSliced(
        phraseLanguage(phrase) === 'it'
          ? `FPVBuddy non si può leggere: ${(e as Error).message} Non ho affettato niente.`
          : `FPVBuddy could not be read: ${(e as Error).message} Nothing was sliced.`,
      );
    }
    if (parsed.face)
      return ask(
        phraseLanguage(phrase) === 'it'
          ? `I pezzi di ${drone.name} vengono da Blueprints e li gira Bambu Studio: il verso non lo posso scegliere. Chiedimelo senza il verso, oppure affettali tu in Bambu Studio.`
          : `${drone.name}'s parts come from Blueprints and Bambu Studio turns them: I cannot choose the way up. Ask without it, or slice them yourself in Bambu Studio.`,
      );
    const lead = digit?.[2] ?? (parsed.part && LEADING_PLURAL.exec(phrase)?.[1]);
    const part = lead ? `${lead} ${attempt.part}` : attempt.part;
    return preparePlate(drone, part, parsed.count, Boolean(parsed.one), read, phraseLanguage(phrase));
  }
  const named = parsed.target ?? parsed.words;
  return ask(
    phraseLanguage(phrase) === 'it'
      ? `FPVBuddy non ha un drone in "${named}". Per quale drone stampo?`
      : `FPVBuddy has no drone named in "${named}". Which drone should I print for?`,
  );
}

async function preparePlate(
  drone: Drone,
  partWords: string,
  count: number | undefined,
  one: boolean,
  read: GrantedRead,
  lang: 'it' | 'en',
): Promise<Preparation> {
  const it = lang === 'it';
  if (!drone.blueprint)
    return notSliced(
      it
        ? `${drone.name} non ha un blueprint in FPVBuddy, quindi non ha ancora i file dei pezzi.`
        : `${drone.name} names no blueprint in FPVBuddy, so it has no part files yet.`,
    );
  const { id: blueprint, version } = drone.blueprint;
  const who = `${drone.name} (${blueprint} ${version})`;
  const target = { blueprint, version };
  try {
    const { printed } = (await read('blueprints', 'blueprint_lookup', target)) as { printed: PrintedPart[] };
    const details = new Map<string, PartFile>();
    const detail = async (part: string) => {
      if (!details.has(part))
        details.set(part, (await read('blueprints', 'part_file', { ...target, part })) as PartFile);
      return details.get(part)!;
    };
    // The plate: each part once, in the order asked, with its copies.
    const plate: { part: PartFile; copies: number; said: string }[] = [];
    let unclear: { count: number; parts: PartFile[] } | undefined;
    const items = wantedParts(partWords, one);
    // B-481-T02: "both" or "all" with copies, sides or a second part to share: the owner says how many.
    let doubt = items.some((item) => item.doubt || (item.set && count !== undefined));
    const named: PartFile[] = [];
    for (const item of items) {
      if (doubt) item.count = undefined;
      const said = item.words.join(' ');
      const picked = await pickParts(printed, item, detail, lang);
      if (typeof picked === 'string') {
        const names = printed.map((p) => (it ? italianName(p) : p.name)).join(', ');
        return ask(
          picked === 'none'
            ? it
              ? `${who} non ha la parte stampata "${said}" in Blueprints. Le sue parti stampate: ${names || 'nessuna'}. Quale?`
              : `${who} has no printed part "${said}" in Blueprints. Its printed parts: ${names || 'none'}. Which one?`
            : it
              ? `"${said}" corrisponde a più parti stampate di ${who}: ${picked}. Quale?`
              : `"${said}" matches several printed parts of ${who}: ${picked}. Which one?`,
        );
      }
      if (!Array.isArray(picked)) {
        const { unknown, could } = picked;
        const names = could.map((p) => (it ? italianName(p) : p.name)).join(it ? ' o ' : ' or ');
        const words = `"${unknown.join('", "')}"`;
        return ask(
          it
            ? `Intendi ${names} di ${who}? Non conosco ${words}. Non ho preparato niente.`
            : `Do you mean ${names} of ${who}? I do not know ${words}. Nothing was prepared.`,
        );
      }
      named.push(...picked.filter((part) => !named.includes(part)));
      // "entrambe le pinne": one part with no sides.
      if (item.set === 'both' && !item.pair) doubt = true;
      if (doubt) continue;
      const listedQty = picked.reduce((sum, part) => sum + part.qty, 0);
      if (item.set === 'all' && item.count !== undefined && item.count !== listedQty)
        return ask(
          it
            ? `Di "${said}" per ${who} nella lista delle parti ce ne sono ${listedQty}, non ${item.count}. Quanti ne stampo?`
            : `The parts list of ${who} has ${listedQty} of "${said}", not ${item.count}. How many should I print?`,
        );
      if (item.unclear) unclear ??= { count: item.unclear, parts: picked };
      for (const part of picked) {
        const copies =
          item.set === 'all'
            ? part.qty
            : item.count === undefined && count === undefined
              ? item.pair
                ? 1
                : part.qty
              : (item.count ?? 1) * (count ?? 1);
        // B-615: "la pinna con il letto per il gps e il buzzer" is one fin, "la pinna nuova, due copie" two: NERV asks.
        if (plate.some((p) => p.part.part === part.part))
          return ask(
            it
              ? `${italianName(part)} di ${who} è nella richiesta più di una volta. Quanti pezzi ne stampo?`
              : `${label(part)} of ${who} is in the request more than once. How many should I print?`,
          );
        plate.push({ part, copies, said });
      }
    }
    if (doubt) {
      const said = [...items.map((item) => item.copies), count].filter((n) => n !== undefined);
      const times = said.length === 1 ? said[0]! : 1;
      const each = (qty: (part: PartFile) => number) =>
        listed(
          named.map((part) => `${it ? italianName(part) : label(part)} x${qty(part) * times}`),
          it ? 'e' : 'and',
        );
      const copies = times > 1 ? (it ? `${times} copie di ` : `${times} copies of `) : '';
      return ask(
        it
          ? `Quanti pezzi stampo per ${who}? ${copies}uno per parte: ${each(() => 1)}; ${copies}tutti quelli nella lista delle parti: ${each((p) => p.qty)}. Dimmi il numero di ogni parte. Non ho preparato niente.`
          : `How many should I print for ${who}? ${copies}one of each: ${each(() => 1)}; ${copies}all in the parts list: ${each((p) => p.qty)}. Tell me the number of each part. Nothing was prepared.`,
      );
    }
    if (unclear)
      return ask(
        it
          ? `${unclear.count} copie solo di ${listed(unclear.parts.map(italianName), 'e')} o di tutte le parti chieste per ${who}? Non ho preparato niente.`
          : `${unclear.count} copies of ${listed(unclear.parts.map(label))} only, or of every part asked for ${who}? Nothing was prepared.`,
      );
    const total = plate.reduce((sum, p) => sum + p.copies, 0);
    if (!plate.length || total < 1)
      return ask(it ? `Quale parte stampata di ${who} stampo?` : `Which printed part of ${who} should I print?`);
    const perPart = platePerPart(plate, drone.name, lang);
    if (total > MAX_PLATE_COPIES || plate.length > MAX_PLATE_PARTS) {
      const limit = it
        ? `${total} pezzi di ${plate.length} parti sono troppi per un piatto dell'A1 (al massimo ${MAX_PLATE_COPIES} pezzi di ${MAX_PLATE_PARTS} parti)`
        : `${total} pieces of ${plate.length} parts are too many for one plate of the A1 (at most ${MAX_PLATE_COPIES} pieces of ${MAX_PLATE_PARTS} parts)`;
      if (perPart) return ask(`${limit}. ${perPart}`);
      return notSliced(`${limit}; ${it ? 'chiedi meno copie' : 'ask for fewer copies'}.`);
    }
    const what = listed(plate.map((p) => `${label(p.part)} x${p.copies}`));
    // F-121-T06: one plate, one profile and one material: else the owner picks.
    const profiles = new Set(plate.map((p) => `${p.part.printProfile ?? ''}\u0000${p.part.material ?? ''}`));
    if (profiles.size > 1) {
      const each = plate
        .map(
          (p) =>
            `${label(p.part)}: ${p.part.printProfile ?? (it ? 'nessun profilo' : 'no profile')}, ${p.part.material ?? (it ? 'materiale non indicato' : 'material not set')}`,
        )
        .join('; ');
      return ask(
        it
          ? `${listed(
              plate.map((p) => `${label(p.part)} x${p.copies}`),
              'e',
            )} per ${who} richiedono profili di stampa o materiali diversi (${each}), quindi non stanno su un solo piatto. Quale stampo per prima?`
          : `${what} for ${who} need different print profiles or materials (${each}), so they cannot share one plate. Which should I print first?`,
      );
    }
    const files: { path: string; sha256: string; content: Buffer; name: string }[] = [];
    for (const { part } of plate) {
      const file = await readPartFile(part, target, who, read, lang);
      if ('reply' in file) return file;
      files.push(file);
    }
    const first = plate[0]!.part;
    const material = first.material ?? (it ? 'materiale non indicato' : 'material not set');
    // B-497-T05: outside data: a colour that is no text is no colour.
    const wanted = typeof drone.colour === 'string' ? drone.colour : '';
    const colour = wanted ? `, ${wanted}` : '';
    // F-121-T07: only PLA goes through the AMS; TPU and the rest print from the external spool.
    const externalSpool = !/^\s*pla\b/i.test(material);
    const spool = externalSpool ? (it ? 'bobina esterna' : 'external spool') : 'AMS';
    const settings = it
      ? `profilo ${first.printProfile} (${material}${colour}, ${spool}, temperature dal profilo)`
      : `profile ${first.printProfile} (${material}${colour}, ${spool}, temperatures from the profile)`;
    const single = plate.length === 1 && plate[0]!.copies === 1;
    const identity = (f: (typeof files)[number]) => ({ file: f.path, sha256: f.sha256, bytes: f.content.length });
    return {
      prepared: {
        plan: single
          ? it
            ? `${italianName(first)} per ${who}: file ${files[0]!.name}, 1 stampa, ${settings}`
            : `${first.name} for ${who}: file ${files[0]!.name}, 1 print, ${settings}`
          : it
            ? `${listed(
                plate.map((p) => `${italianName(p.part)} x${p.copies}`),
                'e',
              )} per ${who}: un piatto (${files.map((f) => f.name).join(', ')}), ${settings}`
            : `${what} for ${who}: one plate (${files.map((f) => f.name).join(', ')}), ${settings}`,
        lang,
        request: {
          version: 1,
          part: identity(files[0]!),
          profileName: first.printProfile!,
          prints: 1,
          ...(plate[0]!.copies > 1 ? { copies: plate[0]!.copies } : {}),
          ...(plate.length > 1
            ? { others: plate.slice(1).map((p, i) => ({ ...identity(files[i + 1]!), copies: p.copies })) }
            : {}),
        },
        material,
        ...(wanted ? { colour: wanted } : {}),
        externalSpool,
        label: { parts: what, drone: who },
        named: plate.map((p) => ({ name: label(p.part), said: p.said })),
        ...(perPart
          ? {
              perPart: it
                ? `${listed(
                    plate.map((p) => `${italianName(p.part)} x${p.copies}`),
                    'e',
                  )} per ${who} non stanno su un solo piatto dell'A1 (256 x 256 mm). ${perPart}`
                : `${what} for ${who} do not fit on one plate of the A1 (256 x 256 mm). ${perPart}`,
            }
          : {}),
      },
      content: plate.length > 1 ? files.map((f) => f.content) : files[0]!.content,
    };
  } catch (e) {
    return notSliced(
      it
        ? `Blueprints non si può leggere: ${(e as Error).message} Non ho affettato niente.`
        : `Blueprints could not be read: ${(e as Error).message} Nothing was sliced.`,
    );
  }
}

const described = (parts: PartFile[], lang: 'it' | 'en') =>
  parts
    .map((m) =>
      lang === 'it'
        ? italianName(m)
        : `${m.name} (${[m.side !== 'none' ? m.side : '', m.positions.join(' ')].filter(Boolean).join(', ') || m.part})`,
    )
    .join(', ');

/** B-615: words no part has, beside words that name a part: what the owner may mean. */
interface NotKnown {
  unknown: string[];
  could: PrintedPart[];
}

/**
 * The printed parts one wanted item names: its words, else their aliases; 'none', the several it could be, or the words
 * NERV does not know.
 */
async function pickParts(
  printed: PrintedPart[],
  item: Wanted,
  detail: (part: string) => Promise<PartFile>,
  lang: 'it' | 'en',
): Promise<PartFile[] | NotKnown | 'none' | string> {
  const position = item.words.find((w) => /^m[1-4]$/.test(w));
  const matching = (named: string[]) =>
    printed.filter((p) => {
      const have = partTerms(p);
      return named.every((w) => have.includes(stem(w))) && (!position || p.positions.includes(position));
    });
  const bumper = printed.some((p) => partTerms(p).includes('bumper')) ? 'bumper' : 'paraurti';
  const partWordsOf = (said: string[]) =>
    said.join(' ').replace(BUMPER, bumper).replace(FRONT_BUMPER, 'camera bumper').split(' ').filter(Boolean);
  const aliased = (named: string[]) =>
    named
      .join(' ')
      .replace(ARM_GUARD, 'foot')
      .split(' ')
      .filter(Boolean)
      .map((w) => (matching([w]).length ? w : (ALIASES[w] ?? w)));
  const said = item.words.filter((w) => w !== position);
  let words = partWordsOf(said);
  let candidates = matching(words);
  if (!candidates.length) candidates = matching(aliased(words));
  if (!candidates.length) {
    words = partWordsOf(
      ` ${said.join(' ')} `
        .replace(NEW_VERSION, ' ')
        .split(' ')
        .filter((w) => w && !NEW.has(w) && (knownColour(w) === undefined || item.of?.includes(w))),
    );
    // "la nuova di Smoke" names no part.
    if (!words.length) return 'none';
    candidates = matching(words);
    if (!candidates.length) candidates = matching(aliased(words));
  }
  if (!candidates.length) {
    const named = aliased(words);
    const unknown = named.filter((w) => !matching([w]).length);
    const known = named.filter((w) => !unknown.includes(w));
    const could = unknown.length && known.length ? matching(known) : [];
    return could.length ? { unknown, could } : 'none';
  }
  const details: PartFile[] = [];
  for (const c of candidates.slice(0, 8)) details.push(await detail(c.part));
  // B-455-T01: "i piedini" with no side, for a part kept as a left and a right one: the pair.
  if (
    !item.side &&
    words.some(plural) &&
    details.some((d) => d.side === 'left') &&
    details.some((d) => d.side === 'right')
  ) {
    // B-481-T01: "due piedini" counts single parts, split left and right; an odd count asks which side.
    if (item.count !== undefined && item.set !== 'all') {
      if (item.count % 2) return described(details, lang);
      item.count /= 2;
    }
    Object.assign(item, { side: 'both', pair: true });
  }
  const sides = item.side === 'both' ? (['left', 'right'] as const) : [item.side];
  const picked: PartFile[] = [];
  for (const side of sides) {
    const matches = details.filter((d) => !side || d.side === side);
    if (!matches.length) return 'none';
    if (matches.length > 1) return described(matches, lang);
    picked.push(matches[0]!);
  }
  return picked;
}

/** F-121-T05: set only between the fleet.print executor and the coordinator, which reads the two servers. */
export interface PendingBlueprintPrint {
  /** The base that slices: this one, or `prints.slicer`. */
  base: string;
  phrase: string;
  /** B-497-T02: the owner's answer to the question fleet.print asked back about `phrase`. */
  answer?: string;
}

/** The coordinator's read of a pending print: its phrase and the owner's answer to the question asked about it. */
export const preparePending = (
  pending: PendingBlueprintPrint,
  tools: ToolsConfig | undefined,
  client: () => ProcessClient,
) => prepareBlueprintPrint(pending.phrase, grantedRead(tools, client), pending.answer);

/** B-497-T02: the owner's answer, when the model gave a text one, comes along within the phrase's own limit. */
export const pendingBlueprint = (base: string, phrase: string, answer: unknown): PendingBlueprintPrint => ({
  base,
  phrase,
  ...(typeof answer === 'string' && answer.trim() ? { answer: answer.slice(0, 500) } : {}),
});

export function isPendingBlueprintPrint(
  value: unknown,
): value is PrintPartReply & { blueprint: PendingBlueprintPrint } {
  const pending = (value as { blueprint?: Partial<PendingBlueprintPrint> } | null)?.blueprint;
  return typeof pending?.base === 'string' && typeof pending.phrase === 'string';
}
