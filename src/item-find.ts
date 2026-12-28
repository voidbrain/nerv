import { readConfig } from './config.ts';
import { isHttpServer } from './mcp.ts';
import type { ProcessClient } from './process-client.ts';

/**
 * F-143-T03: the item the owner means when they say "la ricetta del ragù non ha foto" or "recupera il posto Rocca
 * Calascio": a recipe saved in NERV or a place in Hobo, read through Hobo's read-only `list_places` (hobo:F-011-T05
 * answers `imageCount`). One match says whether it has an image, several are asked back, none is said: never guessed.
 */
export interface ItemRequest {
  kind: 'recipe' | 'place';
  query: string;
  it: boolean;
}

export interface ItemMatch {
  id: string;
  name: string;
  imageCount: number;
}

type PlacesRead = ItemMatch[] | { notSetUp: { server: boolean; grant: boolean } };

export type ItemLookup =
  | { state: 'found'; item: ItemMatch }
  | { state: 'several'; names: string[] }
  | { state: 'none' }
  | { state: 'not-set-up'; server: boolean; grant: boolean }
  | { state: 'unavailable'; reason: string };

const OF = String.raw`(?:(?:del|della|dello|delle|dei|degli|di)\s+|dell['’]|d['’])?`;
const IT_NO_IMAGE = String.raw`(?:non\s+ha\s+(?:foto|immagin[ei])|(?:è\s+)?senza\s+(?:foto|immagin[ei]))`;
const EN_NO_IMAGE = String.raw`(?:has\s+no\s+(?:photo|image|picture)s?|is\s+without\s+(?:an?\s+)?(?:photo|image|picture))`;
const PLACE = String.raw`(?:posto|luogo)`;
const PATTERNS: { re: RegExp; it: boolean; kind?: ItemRequest['kind'] }[] = [
  { re: new RegExp(String.raw`^(?:la\s+)?ricetta\s+${OF}(.+?)\s+${IT_NO_IMAGE}\b`, 'i'), it: true, kind: 'recipe' },
  {
    re: new RegExp(String.raw`^(?:recupera|trova|cerca)\s+(?:la\s+)?ricetta\s+${OF}(.+)$`, 'i'),
    it: true,
    kind: 'recipe',
  },
  { re: new RegExp(String.raw`^(?:il\s+)?${PLACE}\s+${OF}(.+?)\s+${IT_NO_IMAGE}`, 'i'), it: true, kind: 'place' },
  {
    re: new RegExp(String.raw`^(?:recupera|trova|cerca)\s+(?:il\s+)?${PLACE}\s+${OF}(.+)$`, 'i'),
    it: true,
    kind: 'place',
  },
  { re: new RegExp(String.raw`^(?:the\s+)?(recipe|place)\s+(?:for\s+)?(.+?)\s+${EN_NO_IMAGE}`, 'i'), it: false },
  { re: new RegExp(String.raw`^(?:the\s+)?(.+?)\s+(recipe|place)\s+${EN_NO_IMAGE}`, 'i'), it: false },
  { re: /^(?:find|recover|get)\s+(?:the\s+)?(recipe|place)\s+(?:for\s+)?(.+)$/i, it: false },
];

export function readItemRequest(message: string): ItemRequest | undefined {
  const text = message.trim().replace(/[.!?]+$/, '');
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (!m) continue;
    let kind = p.kind;
    let name = m[1]!;
    if (!kind) {
      const word = /^(recipe|place)$/i.test(m[1]!) ? m[1]! : m[2]!;
      kind = word.toLowerCase() === 'recipe' ? 'recipe' : 'place';
      name = word === m[1] ? m[2]! : m[1]!;
    }
    const query = name
      .split(',')[0]!
      .replace(/^[«"'“]+|[»"'”]+$/g, '')
      .trim();
    if (query && query.length <= 100) return { kind, query, it: p.it };
  }
  return undefined;
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export async function findItem(
  request: ItemRequest,
  deps: { recipes(query: string): Promise<ItemMatch[]>; places(query: string): Promise<PlacesRead> },
): Promise<ItemLookup> {
  let matches: PlacesRead;
  try {
    matches = await (request.kind === 'recipe' ? deps.recipes(request.query) : deps.places(request.query));
  } catch (e) {
    return { state: 'unavailable', reason: (e instanceof Error ? e.message : 'no answer').slice(0, 300) };
  }
  if (!Array.isArray(matches)) return { state: 'not-set-up', ...matches.notSetUp };
  const exact = matches.filter((m) => fold(m.name) === fold(request.query));
  const pick = exact.length === 1 ? exact : matches;
  if (!pick.length) return { state: 'none' };
  if (pick.length === 1) return { state: 'found', item: pick[0]! };
  return { state: 'several', names: pick.slice(0, 5).map((m) => m.name.slice(0, 80)) };
}

export function itemLookupReply(request: ItemRequest, lookup: ItemLookup): string {
  const { it, query } = request;
  const recipe = request.kind === 'recipe';
  const quoted = (s: string) => `«${s}»`;
  switch (lookup.state) {
    case 'found': {
      const n = lookup.item.imageCount;
      const name = quoted(lookup.item.name.slice(0, 80));
      if (it)
        return recipe
          ? `Ho trovato la ricetta ${name}: ${n ? `ha ${n} foto` : 'non ha foto'}.`
          : `Ho trovato il posto ${name} in Hobo: ${n ? `ha ${n} ${n === 1 ? 'immagine' : 'immagini'}` : 'non ha immagini'}.`;
      const noun = recipe ? 'photo' : 'image';
      return `Found the ${recipe ? 'recipe' : 'place'} ${name}${recipe ? '' : ' in Hobo'}: ${n ? `it has ${n} ${noun}${n === 1 ? '' : 's'}` : `it has no ${noun}`}.`;
    }
    case 'several': {
      const names = lookup.names.map(quoted).join(', ');
      return it
        ? `Più ${recipe ? 'ricette' : 'posti'} corrispondono a ${quoted(query)}: ${names}. Quale intendi?`
        : `Several ${recipe ? 'recipes' : 'places'} match ${quoted(query)}: ${names}. Which one do you mean?`;
    }
    case 'none':
      if (it)
        return recipe
          ? `Non trovo nessuna ricetta ${quoted(query)}.`
          : `Non trovo nessun posto ${quoted(query)} in Hobo.`;
      return recipe ? `No recipe ${quoted(query)}.` : `No place ${quoted(query)} in Hobo.`;
    case 'not-set-up': {
      const commands = [
        ...(lookup.server ? [`nerv tools add hobo <${it ? 'indirizzo' : 'address'}>/mcp`] : []),
        ...(lookup.grant ? ['nerv tools grant hobo/list_places'] : []),
      ];
      return it
        ? `Hobo non è collegato: ${commands.join(', poi ')}.`
        : `Hobo is not set up: ${commands.join(', then ')}.`;
    }
    case 'unavailable':
      if (it) return `Non riesco a leggere ${recipe ? 'le ricette' : 'i posti di Hobo'}: ${lookup.reason}`;
      return `Cannot read ${recipe ? 'the recipes' : "Hobo's places"}: ${lookup.reason}`;
  }
}

/**
 * F-143-T05: "trovane qualcuna" / "find some" asks for web images of the item found just before (or named in the same
 * message: "la ricetta del ragù non ha foto, trovane qualcuna"). The words end the message; they never open a lookup alone.
 */
const FIND_SOME =
  /(?:^|[,;]\s*|\be\s+|\band\s+)(?:trovane\s+(?:qualcuna|alcune)|cercane\s+(?:qualcuna|alcune)|find\s+some(?:\s+(?:images?|photos?|pictures?))?(?:\s+(?:on\s+the\s+web|online))?)$/i;

export function asksForWebImages(message: string): boolean {
  return FIND_SOME.test(message.trim().replace(/[.!?]+$/, ''));
}

/** What Openverse answered, as the chat sees it: candidates, a busy signal with its wait, or an error. */
export type WebImageSearch = { candidates: readonly unknown[] } | { busy: number } | { error: string };

/**
 * The owner's words about a web image search. Only counts and the item's own name are written here: a candidate's
 * title, creator, attribution and URLs are outside data (sortie-taint rule) and travel only in the reply's
 * `imageCandidates`, which no model reads in this path.
 */
export function webImagesReply(request: Pick<ItemRequest, 'it'>, name: string, result: WebImageSearch): string {
  const { it } = request;
  const quoted = `«${name.slice(0, 80)}»`;
  if ('busy' in result)
    return it
      ? `Openverse è occupato: riprova tra ${result.busy} s.`
      : `Openverse is busy: try again in ${result.busy} s.`;
  if ('error' in result)
    return it ? `Non riesco a cercare su Openverse: ${result.error}` : `Cannot search Openverse: ${result.error}`;
  const n = result.candidates.length;
  if (!n)
    return it
      ? `Openverse non ha immagini con licenza libera per ${quoted}.`
      : `Openverse has no openly licensed images for ${quoted}.`;
  return it
    ? `Ho trovato ${n} ${n === 1 ? 'immagine' : 'immagini'} su Openverse per ${quoted}. Non salvo niente finché non ne accetti una.`
    : `Found ${n} image${n === 1 ? '' : 's'} on Openverse for ${quoted}. Nothing is saved until you accept one.`;
}

const HOBO = 'hobo';

/** Hobo's places whose name contains `query`, through the owner's read grant on `hobo/list_places`. */
export async function readHoboPlaces(
  options: { home?: string; toolsProcess: () => ProcessClient },
  query: string,
): Promise<PlacesRead> {
  const tools = options.home ? readConfig(options.home).tools : undefined;
  const server = tools?.mcp.find((s) => s.id === HOBO);
  const grant = tools?.grants.find((g) => g.server === HOBO && g.tool === 'list_places');
  if (!server || !grant) return { notSetUp: { server: !server, grant: !grant } };
  if (server.off) throw new Error('hobo is turned off in nerv tools.');
  if (!isHttpServer(server)) throw new Error('hobo is not registered by its URL.');
  if (grant.effect !== 'read') throw new Error(`list_places is granted as ${grant.effect}, not as a read.`);
  const out = (await options
    .toolsProcess()
    .call(
      'tools.call',
      {
        server: HOBO,
        tool: 'list_places',
        args: { query },
        fingerprint: grant.fingerprint,
        effect: grant.effect,
        eva: grant.eva,
      },
      20_000,
    )
    .catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'The tools process did not answer.' }))) as {
    text?: string;
    structured?: unknown;
    error?: string;
  };
  if (out.error) throw new Error(out.error);
  let rows: unknown = out.structured;
  if (rows === undefined) {
    try {
      rows = JSON.parse(out.text ?? '');
    } catch {
      rows = undefined;
    }
  }
  const valid = (p: unknown): p is ItemMatch => {
    const r = p as Partial<ItemMatch> | null;
    return typeof r?.id === 'string' && typeof r.name === 'string' && typeof r.imageCount === 'number';
  };
  if (!Array.isArray(rows) || !rows.every(valid)) throw new Error('Hobo sent an answer NERV cannot read.');
  return rows.map(({ id, name, imageCount }) => ({ id, name, imageCount }));
}
