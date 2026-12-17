import { createHash } from 'node:crypto';
import { validatePrintPath } from './fleet.ts';
import type { ToolsConfig } from './mcp.ts';
import { parsePrintPartPhrase, type PreparedPrint, type PrintPartReply } from './print-job.ts';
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
/** Slicer input in order of preference; Blueprints may also keep drawings and photos beside it. */
const PRINTABLE = ['.3mf', '.stl', '.obj', '.step'];
const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase().trim();
const stem = (word: string) => (word.length > 3 ? word.replace(/(?:es|s|i|e|o|a)$/u, '') : word);
const ask = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, needsAnswer: true, reply } });
const notSliced = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, sliced: false, reply } });

type Preparation = { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer };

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
    return preparePart(drone, attempt.part, parsed.count, read);
  }
  return ask(`FPVBuddy has no drone named in "${parsed.target ?? parsed.words}". Which drone should I print for?`);
}

async function preparePart(
  drone: Drone,
  partWords: string,
  count: number | undefined,
  read: GrantedRead,
): Promise<Preparation> {
  if (!drone.blueprint) return notSliced(`${drone.name} names no blueprint in FPVBuddy, so it has no part files yet.`);
  const { id: blueprint, version } = drone.blueprint;
  const who = `${drone.name} (${blueprint} ${version})`;
  const target = { blueprint, version };
  try {
    const { printed } = (await read('blueprints', 'blueprint_lookup', target)) as { printed: PrintedPart[] };
    const words = fold(partWords).split(/\s+/u);
    const side = words.map((w) => SIDES[w]).find(Boolean);
    const position = words.find((w) => /^m[1-4]$/.test(w));
    const named = words.filter((w) => !SIDES[w] && w !== position).map(stem);
    const candidates = printed.filter((p) => {
      const have = fold(`${p.part.replace(/-/g, ' ')} ${p.name}`)
        .split(/\s+/u)
        .map(stem);
      return named.every((w) => have.includes(w)) && (!position || p.positions.includes(position));
    });
    const details: PartFile[] = [];
    for (const c of candidates.slice(0, 8))
      details.push((await read('blueprints', 'part_file', { ...target, part: c.part })) as PartFile);
    const matches = details.filter((d) => !side || d.side === side);
    const listed = printed.map((p) => p.name).join(', ');
    if (!matches.length)
      return ask(
        `${who} has no printed part "${partWords}" in Blueprints. Its printed parts: ${listed || 'none'}. Which one?`,
      );
    if (matches.length > 1) {
      const which = matches
        .map(
          (m) =>
            `${m.name} (${[m.side !== 'none' ? m.side : '', m.positions.join(' ')].filter(Boolean).join(', ') || m.part})`,
        )
        .join(', ');
      return ask(`"${partWords}" matches several printed parts of ${who}: ${which}. Which one?`);
    }
    const part = matches[0]!;
    const file = PRINTABLE.map((ext) => part.files.find((f) => f.name.toLowerCase().endsWith(ext))).find(Boolean);
    if (!file)
      return notSliced(`${part.name} for ${who} has no printable file (.3mf, .stl, .obj or .step) in Blueprints.`);
    if (!part.printProfile)
      return notSliced(`${part.name} for ${who} has no print profile in Blueprints; name one there.`);
    let path: string;
    try {
      path = validatePrintPath(`blueprints/${blueprint}/${file.name}`);
    } catch (e) {
      return notSliced(`${part.name} for ${who}: ${(e as Error).message}`);
    }
    let withBytes: PartFile;
    try {
      withBytes = (await read('blueprints', 'part_file', {
        ...target,
        part: part.part,
        bytesOf: file.name,
      })) as PartFile;
    } catch (e) {
      // A file past the tools reply bound (4 MB as base64) arrives as a bound error, or with its structured answer
      // dropped, so its text cannot be read: either way the owner reads the size, not the IPC wording.
      if (/IPC bound|cannot read/.test((e as Error).message))
        return notSliced(
          `${file.name} is too large to read through Blueprints (limit about 3 MB); nothing was sliced.`,
        );
      throw e;
    }
    const base64 = withBytes.files.find((f) => f.name === file.name)?.base64;
    if (!base64) return notSliced(`Blueprints sent no bytes for ${file.name}; nothing was sliced.`);
    const content = Buffer.from(base64, 'base64');
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (`sha256:${sha256}` !== file.sha256)
      return notSliced(`${file.name} from Blueprints does not match its SHA-256; nothing was sliced.`);
    const prints = count ?? part.qty;
    const material = part.material ?? 'material not set';
    const colour = drone.colour ? `, ${drone.colour}` : '';
    // F-121-T07: only PLA goes through the AMS; TPU and the rest print from the external spool.
    const externalSpool = !/^\s*pla\b/i.test(material);
    return {
      prepared: {
        plan:
          `${part.name} for ${who}: file ${file.name}, ${prints} print${prints === 1 ? '' : 's'}` +
          `, profile ${part.printProfile} (${material}${colour}, ${externalSpool ? 'external spool' : 'AMS'}, temperatures from the profile)`,
        request: {
          version: 1,
          part: { file: path, sha256, bytes: content.length },
          profileName: part.printProfile,
          prints,
        },
        material: `${material}${colour}`,
        externalSpool,
      },
      content,
    };
  } catch (e) {
    return notSliced(`Blueprints could not be read: ${(e as Error).message} Nothing was sliced.`);
  }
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
