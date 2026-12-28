import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { validatePrintPath, type FleetStore, type ModelPrintedPart } from './fleet.ts';
import { printLibraryRoot, resolvePrintFile } from './print-library.ts';
import { parseMiscPhrase, prepareLoosePrint } from './print-misc.ts';
import {
  duration,
  readSlicerProfiles,
  resolveAllowedSlicerProfile,
  sliceModelWithProfile,
  sliceModelWithProfileAsync,
  type SliceResult,
  type SlicerExecAsyncFn,
  type SlicerExecFn,
  type SliceRotation,
  type SlicerProfile,
} from './slicer.ts';
import { readConfig } from './config.ts';
import { knownColour } from './print-colour.ts';
import { flat } from './outside-text.ts';
import { plateLabel, warningLines, type SlicePlate, type SliceWarning } from './print-plate.ts';
import { checkPrintability, type Orientation } from './printability.ts';
import { fileHash } from './printer-start-args.ts';
import { filamentType, mappingText, spoolArg, withSpool, type Spool, type SpoolsNow } from './printer-spools.ts';
import { approvalCard, slicedLine } from './print-reply-text.ts';

/**
 * F-121-T02: "stampa i piedini di Smoke" / "print the Kite feet". The phrase resolves a drone or a model, then
 * one of its printed parts (F-121-T01), the print count and the part's profile; the library file is resolved
 * again and read once at the point of use, and the slice request carries its identity (relative path and
 * SHA-256) with the content, so the base that slices checks the hash and its own profile allowlist before the slicer
 * runs. With `prints.slicer` naming another base (NERV-02), the coordinator sends it there over the Kaji line
 * (F-121-T04, print-transfer.ts). The Bambu Connect hand-off is `bambu.handoff`, always the owner's card.
 */

/** Largest part file read for slicing; the Kaji transfer (F-121-T04) refuses a larger one on both sides. */
export const MAX_PART_FILE_BYTES = 64 * 1024 * 1024;

export interface PrintPartPhrase {
  part?: string;
  target?: string;
  /** No "di/of/for" and no possessive: the target and the part are split against the fleet's names. */
  words?: string;
  /** Pieces the owner named; the part's own count is used otherwise. */
  count?: number;
  /** F-121-T06: the part began with "un", "uno", "una", "a" or "an": one piece of it. */
  one?: true;
  /** F-087: the way up the owner asked for; absent: NERV chooses. */
  face?: Orientation['id'];
}

/** What the slicing base receives: the part identity and the job, never a path outside its own cache. */
export interface PartSliceRequest {
  version: 1;
  part: { file: string; sha256: string; bytes: number };
  profileName: string;
  /** Times the sliced plate is printed. */
  prints: number;
  /** F-087-T05: the orientation the printability check chose, as a slicer rotation; none keeps it as modelled. */
  orientation?: SliceRotation;
  /** F-121-T06: copies of `part` on the plate; one when absent. */
  copies?: number;
  /** F-121-T06: further parts on the same plate, each with its copies; the slicer orients and arranges them all. */
  others?: PlatePart[];
}

/** F-121-T06: one more part on a plate. */
export interface PlatePart {
  file: string;
  sha256: string;
  bytes: number;
  copies: number;
}

/** F-121-T06: the most models on one plate (the A1's bed is 256 x 256 mm) and the most different parts. */
export const MAX_PLATE_COPIES = 50;
export const MAX_PLATE_PARTS = 8;

/** The part file's bytes, or for a plate every part's bytes in the request's order (`part`, then `others`). */
export type PartContent = Buffer | readonly Buffer[];

/** F-121-T06: the request's parts with their bytes, in order; a count that does not match throws. */
export function plateParts(
  request: PartSliceRequest,
  content: PartContent,
): { part: PartSliceRequest['part']; copies: number; content: Buffer }[] {
  const contents = Buffer.isBuffer(content) ? [content] : content;
  const parts = [{ ...request.part, copies: request.copies ?? 1 }, ...(request.others ?? [])];
  if (contents.length !== parts.length) throw new Error('The plate has a different number of parts and files.');
  return parts.map(({ copies, ...part }, i) => ({ part, copies, content: contents[i]! }));
}

/** F-121-T06: the request slices more than one model. */
export const isPlate = (request: PartSliceRequest) => Boolean(request.others?.length) || (request.copies ?? 1) > 1;

export type PartSlicer = (request: PartSliceRequest, content: Buffer) => SliceResult;

export interface PrintPartReply {
  handled: boolean;
  reply: string;
  needsAnswer?: true;
  sliced?: boolean;
  request?: PartSliceRequest;
  estimate?: SliceResult['estimate'];
  /** The `bambu.handoff` arguments to propose next (Blue: the owner's approval card). */
  handoff?: Record<string, string | number>;
  /**
   * F-087-T08: the `printer.start` arguments, when the slicing base has a LAN printer (Blue too); proposed instead.
   * B-497-T01: they name the parts on the file, the drone and each part file's SHA-256, for Casper and the owner's card.
   */
  lanPrint?: {
    gcode3mfPath: string;
    material: string;
    /** F-087-T21: the spool it prints from; without it, the external one. */
    spool?: string;
    colour?: string;
    parts?: string;
    drone?: string;
    sha256?: string;
    /** B-497-T04: the hash of the sliced file itself, which printer.start checks. */
    fileSha256?: string;
    /** B-613: "Textured PEI Plate, 45 °C": the plate it was sliced for and its bed temperature. */
    plate?: string;
    /** B-613-T02: what the slicer warned of, as `SliceWarning` words joined with ", "; the card says it in plain words. */
    warning?: string;
    /** B-613: "1h 24m 10s and 12.35 g", as the slicer gave them. */
    estimate?: string;
  };
  /** B-497-T08: the parts on that plate, one by one, for the judges; never an argument of a tool. */
  plate?: NamedPart[];
  /** F-121-T04: the base that sliced it, and where `bambu.handoff` must run (through `kaji.run`). */
  slicedOn?: string;
  handoffBase?: string;
  /** F-121-T04: set only between the fleet.print executor and the coordinator that sends the part. */
  remote?: PendingRemotePrint;
}

const VERB = /^(?:per\s+favore\s+|please\s+)?(?:stampa(?:mi|re)?|print)\s+(.+?)[\s.!?]*$/iu;
const LEADING_COUNT = /^(\d{1,3})\s+(.+)$/u;
/** F-121-T06: "Smoke, anche 2 copie", "Smoke due copie", "Smoke x2". */
const TRAILING_COUNT =
  /^(.+?)[,;]?\s+(?:(?:e|and|anche|also)\s+)*(?:x\s*(\d{1,3})|(\d{1,3})\s*x|(\d{1,3}|[a-z]+)\s+(?:pezzi|copie|pieces|copies))$/iu;
/** F-087: how the part lies, said last: "face down", "capovolto", "as modelled". */
const FACES: readonly (readonly [Orientation['id'], RegExp])[] = [
  ['top-down', /[,;]?\s+(?:face[\s-]down|upside[\s-]down|capovolt[oaie]|a\s+faccia\s+in\s+giù)$/iu],
  ['as-modelled', /[,;]?\s+(?:as\s+modell?ed|com['’]è\s+modellat[oa]|come\s+sono\s+modellat[ie])$/iu],
];
/** F-121-T06: count words in Italian and English. */
export const NUMBER_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  a: 1,
  an: 1,
  one: 1,
  due: 2,
  two: 2,
  tre: 3,
  three: 3,
  quattro: 4,
  four: 4,
  cinque: 5,
  five: 5,
  sei: 6,
  six: 6,
  otto: 8,
  eight: 8,
};
const countOf = (text: string) => (/^\d+$/.test(text) ? Number(text) : NUMBER_WORDS[text.toLowerCase()]);
const ONE = /^(?:un|uno|una|a|an)\s+/iu;
const CONNECTOR =
  /^(.+)\s+(?:di|del|della|dello|dei|degli|delle|per|for|of)\s+(?:(?:il|lo|la|the)\s+)?(?:(?:drone|modello|model)\s+)?(.+)$/iu;
const POSSESSIVE = /^(.+?)['’]s\s+(.+)$/u;
const ARTICLE = /^(?:(?:il|lo|la|i|gli|le|un|una|uno|the|a|an)\s+|l['’]\s*)/iu;

const stripArticle = (text: string) => text.trim().replace(ARTICLE, '').trim();

/** The language of a print phrase: "stampa …" is Italian (B-455-T02, F-087-T05). */
export const phraseLanguage = (phrase: string): 'it' | 'en' =>
  /^\s*(?:per\s+favore\s+)?stampa/iu.test(phrase) ? 'it' : 'en';

/** Parse a print request; undefined when the phrase is not one. */
export function parsePrintPartPhrase(phrase: string): PrintPartPhrase | undefined {
  const verb = VERB.exec(phrase.trim());
  if (!verb || parseMiscPhrase(phrase)) return undefined;
  let rest = verb[1]!.trim();
  const face = FACES.find(([, words]) => words.test(rest));
  if (face) rest = rest.replace(face[1], '');
  let count: number | undefined;
  const leading = LEADING_COUNT.exec(rest);
  if (leading) {
    count = Number(leading[1]);
    rest = leading[2]!;
  }
  const trailing = TRAILING_COUNT.exec(rest);
  const trailingCount = trailing ? countOf(trailing[2] ?? trailing[3] ?? trailing[4]!) : undefined;
  if (trailing && trailingCount) {
    count = trailingCount;
    rest = trailing[1]!;
  }
  const withCount = { ...(count ? { count } : {}), ...(face ? { face: face[0] } : {}) };
  const connected = CONNECTOR.exec(rest);
  if (connected)
    return {
      part: stripArticle(connected[1]!),
      target: stripArticle(connected[2]!),
      ...withCount,
      ...(ONE.test(connected[1]!.trim()) ? { one: true as const } : {}),
    };
  const possessive = POSSESSIVE.exec(stripArticle(rest));
  if (possessive) return { part: stripArticle(possessive[2]!), target: possessive[1]!.trim(), ...withCount };
  const words = stripArticle(rest);
  // A single word names neither a target nor a part with it: not a print request for a part.
  if (!/\s/.test(words)) return undefined;
  return { words, ...withCount };
}

type TargetResolution =
  { status: 'ok'; model: string; drone?: string } | { status: 'ask'; question: string } | { status: 'none' };

const key = (text: string) => text.normalize('NFC').toLocaleLowerCase().trim();

function resolveTarget(fleet: FleetStore, name: string): TargetResolution {
  const drone = fleet.getDroneByName(name);
  if (drone) {
    const model = fleet.droneModel(drone.name);
    if (!model) {
      return {
        status: 'ask',
        question: `${drone.name} has no drone model, so it has no printed parts. Which model is it? Say "il drone ${drone.name} è un <model>".`,
      };
    }
    return { status: 'ok', model: model.name, drone: drone.name };
  }
  const exact = fleet.getDroneModel(name);
  if (exact) return { status: 'ok', model: exact.name };
  const wanted = key(name);
  const prefixed = fleet.listDroneModels().filter((model) => key(model.name).startsWith(`${wanted} `));
  if (prefixed.length === 1) return { status: 'ok', model: prefixed[0]!.name };
  if (prefixed.length > 1) {
    return {
      status: 'ask',
      question: `"${name}" matches several drone models: ${prefixed.map((model) => model.name).join(', ')}. Which one?`,
    };
  }
  return { status: 'none' };
}

/** Italian and English plurals: "piedini"/"piedino", "bands"/"band". */
const stem = (word: string) => (word.length > 3 ? word.replace(/(?:es|s|i|e|o|a)$/u, '') : word);
const stems = (text: string) => key(text).split(/\s+/u).map(stem);

function matchParts(parts: readonly ModelPrintedPart[], name: string): ModelPrintedPart[] {
  const wanted = key(name);
  const names = (part: ModelPrintedPart) => [part.name, ...part.aliases];
  const exact = parts.filter((part) => names(part).some((candidate) => key(candidate) === wanted));
  if (exact.length) return exact;
  const wantedStems = stems(name);
  const same = parts.filter((part) =>
    names(part).some((candidate) => stems(candidate).join(' ') === wantedStems.join(' ')),
  );
  if (same.length) return same;
  return parts.filter((part) =>
    names(part).some((candidate) => {
      const have = stems(candidate);
      return wantedStems.every((word) => have.includes(word));
    }),
  );
}

type PartResolution =
  { status: 'ok'; part: ModelPrintedPart; model: string; drone?: string } | { status: 'ask'; question: string };

function resolvePart(fleet: FleetStore, request: PrintPartPhrase): PartResolution {
  const attempts: Array<{ target: string; part: string }> = [];
  if (request.target && request.part) attempts.push({ target: request.target, part: request.part });
  else if (request.words) {
    const words = request.words.split(/\s+/u);
    for (let split = words.length - 1; split >= 1; split -= 1) {
      attempts.push({ target: words.slice(0, split).join(' '), part: words.slice(split).join(' ') });
    }
  }
  let firstQuestion: string | undefined;
  for (const attempt of attempts) {
    const target = resolveTarget(fleet, attempt.target);
    if (target.status === 'none') continue;
    if (target.status === 'ask') {
      firstQuestion ??= target.question;
      continue;
    }
    const parts = fleet.printedPartsForModel(target.model);
    const who = target.drone ? `${target.drone} (${target.model})` : target.model;
    if (!parts.length) {
      return {
        status: 'ask',
        question: `${who} has no printed parts yet. Add one with "parte stampata per ${target.model}: …".`,
      };
    }
    const matches = matchParts(parts, attempt.part);
    if (matches.length === 1) {
      return { status: 'ok', part: matches[0]!, model: target.model, ...(target.drone ? { drone: target.drone } : {}) };
    }
    const listed = (matches.length ? matches : parts).map((part) => part.name).join(', ');
    return {
      status: 'ask',
      question: matches.length
        ? `"${attempt.part}" matches several printed parts of ${who}: ${listed}. Which one?`
        : `${who} has no printed part "${attempt.part}". Its printed parts: ${listed}. Which one?`,
    };
  }
  if (firstQuestion) return { status: 'ask', question: firstQuestion };
  const known = [
    ...fleet.listDrones().map((drone) => drone.name),
    ...fleet.listDroneModels().map((model) => model.name),
  ];
  const named = request.target ?? request.words ?? '';
  return {
    status: 'ask',
    question: `I don't know a drone or drone model in "${named}"${known.length ? ` (known: ${known.join(', ')})` : ''}. Which one should I print for?`,
  };
}

export type LibraryRead =
  { status: 'ok'; content: Buffer; sha256: string } | { status: 'missing' | 'refused'; reason: string };

/**
 * Resolve the part file again at the point of use and read it once: no link is followed on the last step,
 * the open file must be the one the library path names after the read, and the hash is of the bytes read.
 */
export function readLibraryPart(home: string, file: string): LibraryRead {
  const root = printLibraryRoot(home);
  const resolved = resolvePrintFile(root, file);
  if (resolved.status !== 'ok') {
    return { status: resolved.status, reason: resolved.reason.replace(` (print library ${root})`, '') };
  }
  const relative = `prints/${validatePrintPath(file)}`;
  let fd: number;
  try {
    fd = openSync(resolved.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    return {
      status: 'refused',
      reason: `Part file ${relative} could not be opened: ${(error as NodeJS.ErrnoException).code ?? 'error'}.`,
    };
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return { status: 'refused', reason: `Part file ${relative} is not a file.` };
    if (opened.size > MAX_PART_FILE_BYTES) {
      return {
        status: 'refused',
        reason: `Part file ${relative} is larger than ${MAX_PART_FILE_BYTES / 1024 / 1024} MB.`,
      };
    }
    const content = readFileSync(fd);
    const again = resolvePrintFile(root, file);
    const still = again.status === 'ok' ? statSync(again.path) : undefined;
    if (!still || still.ino !== opened.ino || still.dev !== opened.dev) {
      return { status: 'refused', reason: `Part file ${relative} changed while it was read; nothing was sliced.` };
    }
    return { status: 'ok', content, sha256: createHash('sha256').update(content).digest('hex') };
  } finally {
    closeSync(fd);
  }
}

const profileSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'profile';

/**
 * The slicing base's side: check the content against the request hash and this base's own profile allowlist,
 * keep the content in its cache under the hash (never the sender's path), and slice the cached copy.
 * It runs on the slicing base: NERV-02 after the Kaji transfer (F-121-T04), or the library's own base without `prints.slicer`.
 */
export function sliceLibraryPart(
  home: string,
  request: PartSliceRequest,
  content: PartContent,
  exec?: SlicerExecFn,
): SliceResult {
  const staged = stageLibraryPart(home, request, content);
  return sliceModelWithProfile(staged.slice, staged.allowlist, exec);
}

/** F-121-T04: `sliceLibraryPart` with the slicer run asynchronously, as the slicing base serving other bases does. */
export async function sliceLibraryPartAsync(
  home: string,
  request: PartSliceRequest,
  content: PartContent,
  exec?: SlicerExecAsyncFn,
): Promise<SliceResult> {
  const staged = stageLibraryPart(home, request, content);
  return sliceModelWithProfileAsync(staged.slice, staged.allowlist, exec);
}

/** Check hash and allowlist, put the content in the cache under its hash, and clear a stale output. */
function stageLibraryPart(
  home: string,
  request: PartSliceRequest,
  content: PartContent,
): {
  allowlist: SlicerProfile[];
  slice: {
    inputPath: string;
    outputPath: string;
    profileName: string;
    rotation?: SliceRotation;
    plate?: string[];
    slicerBin?: string;
  };
} {
  const parts = plateParts(request, content);
  for (const { part, content: bytes } of parts) {
    const file = validatePrintPath(part.file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!/^[0-9a-f]{64}$/.test(part.sha256) || digest !== part.sha256 || bytes.length !== part.bytes) {
      throw new Error(`Part file prints/${file} does not match its SHA-256; nothing was sliced.`);
    }
  }
  const allowlist = readSlicerProfiles(home);
  const profile = resolveAllowedSlicerProfile(request.profileName, allowlist);
  const cache = join(home, 'prints-cache');
  const out = join(home, 'prints-out');
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const inputs = parts.map(({ part, content: bytes }) => {
    const file = validatePrintPath(part.file);
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    const input = join(cache, `${part.sha256}${ext}`);
    if (cachedHash(input) !== part.sha256) {
      // A unique temporary name, then a rename: two writers of one hash write the same bytes, and a reader never sees
      // a half-written file. On Windows a rename onto a file another process holds open can fail; the copy already
      // there is then used when it has the right hash.
      const temp = `${input}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, bytes, { mode: 0o600 });
        renameSync(temp, input);
      } catch (error) {
        if (existsSync(temp)) unlinkSync(temp);
        if (cachedHash(input) !== part.sha256) throw error;
      }
    }
    return input;
  });
  // One file per slice: a later slice never replaces the file an earlier hand-off card points at, and a file that
  // already exists can never pass for a slice that did not run.
  const slicerBin = readConfig(home).prints?.slicerBin;
  const digest = request.part.sha256;
  const output = join(out, `${digest.slice(0, 16)}-${profileSlug(profile.name)}-${randomUUID().slice(0, 8)}.gcode.3mf`);
  // F-121-T06: every copy of every part is loaded once; the slicer orients and arranges the plate.
  const plate = isPlate(request) ? parts.flatMap(({ copies }, i) => Array<string>(copies).fill(inputs[i]!)) : undefined;
  return {
    allowlist,
    slice: {
      inputPath: inputs[0]!,
      outputPath: output,
      profileName: profile.name,
      ...(request.orientation && !plate ? { rotation: request.orientation } : {}),
      ...(plate ? { plate } : {}),
      ...(slicerBin ? { slicerBin } : {}),
    },
  };
}

const cachedHash = (path: string) =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : undefined;

/** "1h 24m 10s" → seconds; undefined when the slicer's time text has another shape. */
function seconds(text: string): number | undefined {
  const parts = [...text.matchAll(/(\d+)\s*([dhms])/gi)];
  if (!parts.length || text.replace(/(\d+)\s*([dhms])/gi, '').trim()) return undefined;
  const unit: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  return parts.reduce((sum, [, value, u]) => sum + Number(value) * unit[u!.toLowerCase()]!, 0);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * B-497-T08: one part of a sliced plate as NERV resolved it: a list, because a name can hold a comma ("O4 antennas,
 * back bumper"). `said`: the words of the print phrase that named it.
 */
export interface NamedPart {
  name: string;
  file: string;
  count: number;
  said: string;
}

/** A resolved, read and hashed print request, before any slicer runs. */
export interface PreparedPrint {
  /** "motor foot for Wisp (Kite 5.1): file …, 4 prints, profile … (TPU, external spool, …)". */
  plan: string;
  /** B-455-T02: the language of the request; the reply once it is sliced follows it (English when unset). */
  lang?: 'it' | 'en';
  request: PartSliceRequest;
  material: string;
  /** The drone's colour as Blueprints' owner wrote it: free text, so a card shows only `knownColour` of it. */
  colour?: string;
  externalSpool: boolean;
  /** F-087-T21: what the owner said of the spool, and the one the printer's report gave (`withSpool`). */
  want?: SpoolsNow['want'];
  spool?: Spool;
  /** F-087-T05: what the printability check found, in the owner's language. */
  check?: string;
  /** B-497-T01: the parts on the plate ("AOS 5 foot (left) x1 and …") and the drone, as printer.start names them. */
  label?: { parts: string; drone: string };
  /** B-497-T08: the same parts one by one, in the request's order (`part`, then `others`). */
  named?: Pick<NamedPart, 'name' | 'said'>[];
  /** F-121-T06: the reply when they do not fit on one plate, a question that offers one plate per part. */
  perPart?: string;
}

/** What a slicer reports back, wherever it ran. */
export interface SlicedPlate {
  outputPath: string;
  profileName: string;
  estimate: SliceResult['estimate'];
  /** B-613: a base that names it also takes it as a printer.start label; an older one does neither. */
  plate?: SlicePlate;
  /** B-613-T02: comes with `plate`, from the same version on. */
  warnings?: SliceWarning[];
  /** F-087-T08: the base that sliced it starts prints on its LAN printer (printer.start). */
  lanPrinter?: true;
  /** B-497-T04: the SHA-256 of the .gcode.3mf it wrote; printer.start refuses another file. An older base sends none. */
  fileSha256?: string;
}

/** What this base's own slicer wrote, as the answer of a base that slices for others says it. */
export const slicedHere = (result: SliceResult, lanPrinter: boolean): SlicedPlate => ({
  outputPath: result.outputPath,
  profileName: result.profile.name,
  estimate: result.estimate,
  ...{ plate: result.plate, warnings: result.warnings, ...fileHash(result.outputPath) },
  ...(lanPrinter ? { lanPrinter: true as const } : {}),
});

/** F-121-T04: a slice waiting to be sent to the slicing base; the coordinator sends it over the Kaji line. */
export interface PendingRemotePrint {
  base: string;
  prepared: PreparedPrint;
}

export function isPendingRemotePrint(value: unknown): value is PrintPartReply & { remote: PendingRemotePrint } {
  if (!value || typeof value !== 'object') return false;
  const remote = (value as { remote?: unknown }).remote;
  return Boolean(remote && typeof remote === 'object' && typeof (remote as PendingRemotePrint).base === 'string');
}

type Preparation = { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer };

/** F-087: whether the phrase names a part of a library model that is no drone's, which no blueprint can have. */
export function libraryOnlyPart(fleet: FleetStore, phrase: string): boolean {
  const parsed = parsePrintPartPhrase(phrase);
  if (!parsed) return Boolean(parseMiscPhrase(phrase));
  const resolved = resolvePart(fleet, parsed);
  return (
    resolved.status === 'ok' &&
    !resolved.drone &&
    !fleet.listDrones().some((d) => fleet.droneModel(d.name)?.name === resolved.model)
  );
}

/** Resolve a print phrase and read the part once: either a reply already (ask, missing file) or the prepared request. */
export function preparePrintPart(fleet: FleetStore, home: string | undefined, phrase: string): Preparation {
  if (!phrase.trim() || phrase.trim().length > 500) throw new Error('Print phrase must contain 1–500 characters.');
  const parsed = parsePrintPartPhrase(phrase);
  if (!parsed) return prepareLoosePrint(home, phrase, { read: readLibraryPart, maxCopies: MAX_PLATE_COPIES });
  const resolved = resolvePart(fleet, parsed);
  if (resolved.status === 'ask') return { reply: { handled: true, needsAnswer: true, reply: resolved.question } };
  const { part } = resolved;
  const per = part.objectsPerPrint;
  const prints = parsed.count ? Math.ceil(parsed.count / per) : part.count;
  const pieces = prints * per;
  const who = resolved.drone ? `${resolved.drone} (${resolved.model})` : resolved.model;
  const spool = part.externalSpool ? 'external spool' : 'AMS';
  const plan =
    `${part.name} for ${who}: file ${part.file}, ${plural(prints, 'print')}` +
    (per > 1 ? ` of ${per} objects (${pieces} pieces)` : '') +
    (parsed.count && parsed.count !== pieces ? `, ${parsed.count} asked` : '') +
    `, profile ${part.slicerProfile} (${part.material}, ${spool}, temperatures from the profile)`;
  if (!home) {
    return { reply: { handled: true, sliced: false, reply: `${plan}. Printing is not available here: no NERV home.` } };
  }
  const read = readLibraryPart(home, part.file);
  if (read.status !== 'ok')
    return { reply: { handled: true, sliced: false, reply: `${plan}. Not sliced: ${read.reason}` } };
  // F-087-T05: measured for the A1 before any slicer runs; a part that will fail stops here.
  const check = checkPrintability(
    read.content,
    part.file.slice(part.file.lastIndexOf('.')),
    phraseLanguage(phrase),
    parsed.face,
  );
  if (!check.ok) return { reply: { handled: true, sliced: false, reply: `${plan}. ${check.text}` } };
  const rotation = check.best?.orientation;
  const orientation =
    rotation?.rotateX !== undefined
      ? { rotateX: rotation.rotateX }
      : rotation?.rotateY !== undefined
        ? { rotateY: rotation.rotateY }
        : undefined;
  return {
    prepared: {
      plan,
      request: {
        version: 1,
        part: { file: part.file, sha256: read.sha256, bytes: read.content.length },
        profileName: part.slicerProfile,
        prints,
        ...(orientation ? { orientation } : {}),
      },
      material: part.material,
      externalSpool: part.externalSpool,
      check: check.text,
      label: { parts: `${part.name} x${per}`, drone: who },
    },
    content: read.content,
  };
}

/** The reply for a prepared print once its slicer answered (`slicedOn`: the base that sliced, when not this one). */
export function finishPrintPart(
  prepared: PreparedPrint,
  outcome: SlicedPlate | Error,
  slicedOn?: string,
  /** B-497-T01: false when the slicing base's printer.start predates the labels (an older base refuses them). */
  labels = true,
  /** B-497-T05: false when the slicing base's printer.start predates the colour. */
  colours = true,
): PrintPartReply {
  const { request } = prepared;
  const it = prepared.lang === 'it';
  // B-613: names from FPVBuddy, Blueprints or a file: one line each, so none writes a line of its own on a card.
  const plan = flat(prepared.plan, 2000);
  const label = prepared.label && { parts: flat(prepared.label.parts, 900), drone: flat(prepared.label.drone, 120) };
  const filament = flat(`${prepared.material}${prepared.colour ? `, ${prepared.colour}` : ''}`, 100);
  if (outcome instanceof Error) {
    // F-121-T06: Bambu Studio cannot arrange the models on the bed (-21), or leaves some partly outside the plate.
    const full =
      isPlate(request) && /arrang|return -21\b|partly inside|outside the plate|boundary/i.test(outcome.message);
    if (full && prepared.perPart)
      return { handled: true, needsAnswer: true, sliced: false, request, reply: flat(prepared.perPart, 3000) };
    const why = full
      ? it
        ? "i pezzi non stanno su un solo piatto dell'A1 (256 x 256 mm); chiedi di nuovo con meno copie."
        : 'the parts do not fit on one plate of the A1 (256 x 256 mm); ask again with fewer copies.'
      : outcome.message;
    return { handled: true, sliced: false, request, reply: `${plan}. ${it ? 'Non affettato' : 'Not sliced'}: ${why}` };
  }
  const { estimate } = outcome;
  const { prints } = request;
  const perPrint = [
    estimate.printTimeText,
    estimate.filamentGrams !== undefined ? `${estimate.filamentGrams} g` : undefined,
  ]
    .filter(Boolean)
    .join(' and ');
  const time = seconds(estimate.printTimeText);
  const totalGrams =
    estimate.filamentGrams !== undefined ? Math.round(estimate.filamentGrams * prints * 10) / 10 : undefined;
  const total =
    prints > 1
      ? `, ${[
          time !== undefined ? duration(time * prints) : undefined,
          totalGrams !== undefined ? `${totalGrams} g` : undefined,
        ]
          .filter(Boolean)
          .join(it ? ' e ' : ' and ')} ${it ? 'per tutte e' : 'for all'} ${prints}`
      : '';
  const plate = outcome.plate && plateLabel(outcome.plate);
  const warnings = outcome.warnings ?? [];
  const handoff: Record<string, string | number> = {
    gcode3mfPath: outcome.outputPath,
    profileName: outcome.profileName,
    printTimeText: estimate.printTimeText,
    ...(estimate.filamentGrams !== undefined ? { filamentGrams: estimate.filamentGrams } : {}),
    amsMapping: mappingText(prepared, filament),
    sourceFile: [request.part.file, ...(request.others ?? []).map((other) => other.file)].join(', '),
    repeats: prints,
    ...(plate ? { plateType: plate } : {}),
  };
  // F-087-T08: one print per approval; without a reading of the spools (F-087-T21), from the external spool only.
  const material = filamentType(prepared.material);
  const colour = colours ? knownColour(prepared.colour) : undefined;
  const lanPrint =
    outcome.lanPrinter && (prepared.spool || prepared.externalSpool) && material
      ? {
          gcode3mfPath: outcome.outputPath,
          material,
          ...(prepared.spool ? { spool: spoolArg(prepared.spool) } : {}),
          ...(colour ? { colour } : {}),
          ...(labels && plate ? { plate } : {}),
          ...(labels && plate && warnings.length ? { warning: warnings.join(', ') } : {}),
          ...(labels && plate && time !== undefined ? { estimate: perPrint } : {}),
          ...(labels
            ? {
                ...label,
                sha256: [request.part, ...(request.others ?? [])].map((part) => part.sha256).join(', '),
                ...(outcome.fileSha256 ? { fileSha256: outcome.fileSha256 } : {}),
              }
            : {}),
        }
      : undefined;
  const files = [{ ...request.part, copies: request.copies ?? 1 }, ...(request.others ?? [])];
  const named =
    prepared.named?.length === files.length
      ? prepared.named.map((part, i) => ({
          ...part,
          name: flat(part.name, 200),
          file: files[i]!.file,
          count: files[i]!.copies,
        }))
      : [];
  const wholePlate = isPlate(request) && prints === 1;
  const body = slicedLine(it, { slicedOn, plan, perPrint, wholePlate, total, plate });
  return {
    handled: true,
    sliced: true,
    request,
    estimate,
    handoff,
    ...(lanPrint ? { lanPrint } : {}),
    ...(lanPrint && named.length ? { plate: named } : {}),
    ...(slicedOn ? { slicedOn, handoffBase: slicedOn } : {}),
    reply: `${body}${prepared.check ? ` ${prepared.check}` : ''}${warningLines(warnings, label?.parts, it ? 'it' : 'en')
      .map((line) => ` ${line}`)
      .join('')} ${approvalCard(it, Boolean(lanPrint), slicedOn, filament, prepared.spool)}`,
  };
}

/** Resolve a print phrase, read the part once, slice it (`slice`, normally the local base) and propose the hand-off. */
export function printPartByChat(
  fleet: FleetStore,
  home: string | undefined,
  phrase: string,
  slice: PartSlicer,
  /** F-087-T08: this base starts prints on its LAN printer. */
  lanPrinter = false,
  spools: SpoolsNow = {},
): PrintPartReply {
  const found = preparePrintPart(fleet, home, phrase);
  if ('reply' in found) return found.reply;
  const chosen = withSpool({ ...found.prepared, want: spools.want }, spools.reading);
  if ('reply' in chosen) return chosen.reply;
  let result: SliceResult;
  try {
    result = slice(chosen.prepared.request, found.content);
  } catch (error) {
    return finishPrintPart(chosen.prepared, error as Error);
  }
  return finishPrintPart(chosen.prepared, slicedHere(result, lanPrinter));
}

/**
 * F-121-T04: the part is sliced on another base (`prints.slicer`). The library file is read and hashed here; the
 * coordinator reads it again, checks the hash and sends it over the Kaji line (`completeRemotePrint`).
 */
export function preparePrintPartFor(
  fleet: FleetStore,
  home: string | undefined,
  phrase: string,
  base: string,
  want?: SpoolsNow['want'],
): PrintPartReply {
  const ready = preparePrintPart(fleet, home, phrase);
  if ('reply' in ready) return ready.reply;
  return {
    handled: true,
    sliced: false,
    request: ready.prepared.request,
    remote: { base, prepared: { ...ready.prepared, ...(want ? { want } : {}) } },
    reply: `${ready.prepared.plan}.${ready.prepared.check ? ` ${ready.prepared.check}` : ''} Sending it to ${base} to slice.`,
  };
}
