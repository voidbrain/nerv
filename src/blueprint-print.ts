import { createHash } from 'node:crypto';
import { validatePrintPath } from './fleet.ts';
import type { ToolsConfig } from './mcp.ts';
import {
  MAX_PLATE_COPIES,
  MAX_PLATE_PARTS,
  NUMBER_WORDS,
  parsePrintPartPhrase,
  type PreparedPrint,
  type PrintPartReply,
} from './print-job.ts';
import type { ProcessClient } from './process-client.ts';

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

/** One granted read: the structured answer, or the parsed text; a tool error or no answer throws. */
export type GrantedRead = (server: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;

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
      throw new Error(`${server}/${tool} sent an answer NERV cannot read.`);
    }
  };
}

interface Drone {
  name: string;
  colour?: string;
  blueprint?: { id: string; version: string };
}
interface PrintedPart {
  part: string;
  name: string;
  qty: number;
  positions: string[];
  material?: string;
}
interface PartFile extends PrintedPart {
  side: 'left' | 'right' | 'none';
  printProfile: string | null;
  files: { name: string; sha256: string; base64?: string }[];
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
 * same": the AOS 5 foot). Tried only when the words themselves match no printed part.
 */
const ALIASES: Record<string, string> = {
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
const ARM_GUARD = /\barm\s+guards?\b/gu;
/** "entrambi", "tutti e due", "both": the left and the right part. */
const BOTH = /(?:^|\s)(?:tutt[ie]\s+e\s+due|entramb[ie]|ambedue|both)(?=\s|$)/gu;
/** "sx e dx", "left and right", "un piedino sx, uno dx". */
const AND = /\s*[,;]\s*|\s+(?:e|ed|and|plus|\+)\s+/u;
const FILLER = new Set(['il', 'lo', 'la', 'i', 'gli', 'le', 'the', 'di', 'del', 'dei', 'of', 'copie', 'copies']);
/** Slicer input in order of preference; Blueprints may also keep drawings and photos beside it. */
const PRINTABLE = ['.3mf', '.stl', '.obj', '.step'];
const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase().trim();
const stem = (word: string) => (word.length > 3 ? word.replace(/(?:es|s|i|e|o|a)$/u, '') : word);
const ask = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, needsAnswer: true, reply } });
const notSliced = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, sliced: false, reply } });

type Preparation = { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer | Buffer[] };

/** F-121-T06: one part the owner asked for: its words, side ('both' for the left and the right one) and count. */
interface Wanted {
  words: string[];
  side?: 'left' | 'right' | 'both';
  count?: number;
}

/**
 * F-121-T06: "piedino sx e uno dx" → foot left 1, foot right 1. A piece with no part words takes the nearest one's
 * words, and with no count the one before it; `one`: the phrase began with "un"/"a", the first piece's count.
 */
export function wantedParts(text: string, one = false): Wanted[] {
  const pieces = fold(text)
    .replace(BOTH, ' @both ')
    .split(AND)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const wanted = pieces.map((piece): Wanted => {
    const item: Wanted = { words: [] };
    for (const word of piece.split(/\s+/u)) {
      const count = /^\d{1,3}$/u.test(word) ? Number(word) : NUMBER_WORDS[word];
      if (word === '@both') item.side = 'both';
      else if (SIDES[word]) item.side = SIDES[word];
      else if (count !== undefined && item.count === undefined && !item.words.length) item.count = count;
      else if (!FILLER.has(word)) item.words.push(word);
    }
    return item;
  });
  if (one && wanted[0] && wanted[0].count === undefined) wanted[0].count = 1;
  wanted.forEach((item, i) => {
    if (!item.words.length)
      item.words = [...wanted.slice(0, i).reverse(), ...wanted.slice(i + 1)].find((w) => w.words.length)?.words ?? [];
    if (item.count === undefined && i > 0) item.count = wanted[i - 1]!.count;
  });
  return wanted;
}

export async function prepareBlueprintPrint(phrase: string, read: GrantedRead): Promise<Preparation> {
  const parsed = parsePrintPartPhrase(phrase);
  if (!parsed) {
    return {
      reply: {
        handled: false,
        reply:
          'Not a print request for a printed part. Say "stampa il piede sinistro di <drone>" or "print <drone>\'s left foot".',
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
    let drone: Drone;
    try {
      drone = ((await read('fpvbuddy', 'get_drone', { drone: attempt.target })) as { drone: Drone }).drone;
    } catch (e) {
      if (/not found/i.test((e as Error).message)) continue;
      return notSliced(`FPVBuddy could not be read: ${(e as Error).message} Nothing was sliced.`);
    }
    return preparePlate(drone, attempt.part, parsed.count, Boolean(parsed.one), read);
  }
  return ask(`FPVBuddy has no drone named in "${parsed.target ?? parsed.words}". Which drone should I print for?`);
}

const label = (part: PartFile) => `${part.name}${part.side !== 'none' ? ` (${part.side})` : ''}`;
const listed = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '');

async function preparePlate(
  drone: Drone,
  partWords: string,
  count: number | undefined,
  one: boolean,
  read: GrantedRead,
): Promise<Preparation> {
  if (!drone.blueprint) return notSliced(`${drone.name} names no blueprint in FPVBuddy, so it has no part files yet.`);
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
    const plate: { part: PartFile; copies: number }[] = [];
    for (const item of wantedParts(partWords, one)) {
      const said = item.words.join(' ');
      const picked = await pickParts(printed, item, detail);
      if (typeof picked === 'string') {
        const names = printed.map((p) => p.name).join(', ');
        return ask(
          picked === 'none'
            ? `${who} has no printed part "${said}" in Blueprints. Its printed parts: ${names || 'none'}. Which one?`
            : `"${said}" matches several printed parts of ${who}: ${picked}. Which one?`,
        );
      }
      for (const part of picked) {
        const copies = item.count === undefined && count === undefined ? part.qty : (item.count ?? 1) * (count ?? 1);
        const same = plate.find((p) => p.part.part === part.part);
        if (same) same.copies += copies;
        else plate.push({ part, copies });
      }
    }
    const total = plate.reduce((sum, p) => sum + p.copies, 0);
    if (!plate.length || total < 1) return ask(`Which printed part of ${who} should I print?`);
    if (total > MAX_PLATE_COPIES || plate.length > MAX_PLATE_PARTS)
      return notSliced(
        `${total} pieces of ${plate.length} parts are too many for one plate of the A1 (at most ${MAX_PLATE_COPIES} pieces of ${MAX_PLATE_PARTS} parts); ask for fewer copies.`,
      );
    const what = listed(plate.map((p) => `${label(p.part)} x${p.copies}`));
    // F-121-T06: one plate, one profile and one material: else the owner picks.
    const profiles = new Set(plate.map((p) => `${p.part.printProfile ?? ''}\u0000${p.part.material ?? ''}`));
    if (profiles.size > 1)
      return ask(
        `${what} for ${who} need different print profiles or materials (${plate
          .map(
            (p) => `${label(p.part)}: ${p.part.printProfile ?? 'no profile'}, ${p.part.material ?? 'material not set'}`,
          )
          .join('; ')}), so they cannot share one plate. Which should I print first?`,
      );
    const files: { path: string; sha256: string; content: Buffer; name: string }[] = [];
    for (const { part } of plate) {
      const file = await readPartFile(part, target, who, read);
      if ('reply' in file) return file;
      files.push(file);
    }
    const first = plate[0]!.part;
    const material = first.material ?? 'material not set';
    const colour = drone.colour ? `, ${drone.colour}` : '';
    // F-121-T07: only PLA goes through the AMS; TPU and the rest print from the external spool.
    const externalSpool = !/^\s*pla\b/i.test(material);
    const settings = `profile ${first.printProfile} (${material}${colour}, ${externalSpool ? 'external spool' : 'AMS'}, temperatures from the profile)`;
    const single = plate.length === 1 && plate[0]!.copies === 1;
    const identity = (f: (typeof files)[number]) => ({ file: f.path, sha256: f.sha256, bytes: f.content.length });
    return {
      prepared: {
        plan: single
          ? `${first.name} for ${who}: file ${files[0]!.name}, 1 print, ${settings}`
          : `${what} for ${who}: one plate (${files.map((f) => f.name).join(', ')}), ${settings}`,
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
        material: `${material}${colour}`,
        externalSpool,
      },
      content: plate.length > 1 ? files.map((f) => f.content) : files[0]!.content,
    };
  } catch (e) {
    return notSliced(`Blueprints could not be read: ${(e as Error).message} Nothing was sliced.`);
  }
}

/** The printed parts one wanted item names: its words, else their aliases; 'none', or the several it could be. */
async function pickParts(
  printed: PrintedPart[],
  item: Wanted,
  detail: (part: string) => Promise<PartFile>,
): Promise<PartFile[] | 'none' | string> {
  const position = item.words.find((w) => /^m[1-4]$/.test(w));
  const words = item.words.filter((w) => w !== position);
  const matching = (named: string[]) =>
    printed.filter((p) => {
      const have = fold(`${p.part.replace(/-/g, ' ')} ${p.name}`)
        .split(/\s+/u)
        .map(stem);
      return named.every((w) => have.includes(w)) && (!position || p.positions.includes(position));
    });
  let candidates = matching(words.map(stem));
  if (!candidates.length) {
    const aliased = words.join(' ').replace(ARM_GUARD, 'foot').split(/\s+/u).filter(Boolean);
    candidates = matching([...new Set(aliased.map((w) => ALIASES[w] ?? w))].map(stem));
  }
  const details: PartFile[] = [];
  for (const c of candidates.slice(0, 8)) details.push(await detail(c.part));
  const sides = item.side === 'both' ? (['left', 'right'] as const) : [item.side];
  const picked: PartFile[] = [];
  for (const side of sides) {
    const matches = details.filter((d) => !side || d.side === side);
    if (!matches.length) return 'none';
    if (matches.length > 1)
      return matches
        .map(
          (m) =>
            `${m.name} (${[m.side !== 'none' ? m.side : '', m.positions.join(' ')].filter(Boolean).join(', ') || m.part})`,
        )
        .join(', ');
    picked.push(matches[0]!);
  }
  return picked;
}

/** One part's printable file from Blueprints, its bytes checked against the SHA-256 Blueprints lists. */
async function readPartFile(
  part: PartFile,
  target: { blueprint: string; version: string },
  who: string,
  read: GrantedRead,
): Promise<{ reply: PrintPartReply } | { path: string; sha256: string; content: Buffer; name: string }> {
  const file = PRINTABLE.map((ext) => part.files.find((f) => f.name.toLowerCase().endsWith(ext))).find(Boolean);
  if (!file)
    return notSliced(`${part.name} for ${who} has no printable file (.3mf, .stl, .obj or .step) in Blueprints.`);
  if (!part.printProfile)
    return notSliced(`${part.name} for ${who} has no print profile in Blueprints; name one there.`);
  let path: string;
  try {
    path = validatePrintPath(`blueprints/${target.blueprint}/${file.name}`);
  } catch (e) {
    return notSliced(`${part.name} for ${who}: ${(e as Error).message}`);
  }
  let withBytes: PartFile;
  try {
    withBytes = (await read('blueprints', 'part_file', { ...target, part: part.part, bytesOf: file.name })) as PartFile;
  } catch (e) {
    // A file past the tools reply bound (4 MB as base64) arrives as a bound error, or with its structured answer
    // dropped, so its text cannot be read: either way the owner reads the size, not the IPC wording.
    if (/IPC bound|cannot read/.test((e as Error).message))
      return notSliced(`${file.name} is too large to read through Blueprints (limit about 3 MB); nothing was sliced.`);
    throw e;
  }
  const base64 = withBytes.files.find((f) => f.name === file.name)?.base64;
  if (!base64) return notSliced(`Blueprints sent no bytes for ${file.name}; nothing was sliced.`);
  const content = Buffer.from(base64, 'base64');
  const sha256 = createHash('sha256').update(content).digest('hex');
  if (`sha256:${sha256}` !== file.sha256)
    return notSliced(`${file.name} from Blueprints does not match its SHA-256; nothing was sliced.`);
  return { path, sha256, content, name: file.name };
}

/** F-121-T05: set only between the fleet.print executor and the coordinator, which reads the two servers. */
export interface PendingBlueprintPrint {
  /** The base that slices: this one, or `prints.slicer`. */
  base: string;
  phrase: string;
}

export function isPendingBlueprintPrint(
  value: unknown,
): value is PrintPartReply & { blueprint: PendingBlueprintPrint } {
  const pending = (value as { blueprint?: Partial<PendingBlueprintPrint> } | null)?.blueprint;
  return typeof pending?.base === 'string' && typeof pending.phrase === 'string';
}
