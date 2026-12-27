import { flat } from './outside-text.ts';
import { MAX_PLATE_COPIES } from './print-job.ts';

/** The printed parts Blueprints lists, and what the owner calls them in a reply (blueprint-print.ts resolves a request). */
export interface PrintedPart {
  part: string;
  name: string;
  qty: number;
  positions: string[];
  material?: string;
  /** B-457-T01: the part's nicknames, as Blueprints lists them (blueprints:F-025). */
  aliases?: string[];
}
export interface PartFile extends PrintedPart {
  side: 'left' | 'right' | 'none';
  printProfile: string | null;
  files: { name: string; sha256: string; base64?: string }[];
}

export const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase().trim();
export const stem = (word: string) => (word.length > 3 ? word.replace(/(?:es|s|i|e|o|a)$/u, '') : word);
export const label = (part: PartFile) => `${flat(part.name, 80)}${part.side !== 'none' ? ` (${part.side})` : ''}`;
export const listed = (items: string[], and = 'and') =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}` : (items[0] ?? '');

/** The words a part goes by: its id, its name and the nicknames Blueprints lists, without their endings. */
export const partTerms = (p: PrintedPart) =>
  fold(
    `${p.part.replace(/-/g, ' ')} ${p.name} ${(Array.isArray(p.aliases) ? p.aliases.filter((a) => typeof a === 'string') : []).join(' ')}`,
  )
    .split(/[\s,]+/u)
    .map(stem);

/** B-615: a part as the owner calls it, with its name in Blueprints: "paraurti posteriore (O4 antennas, back bumper)". */
export function italianName(p: PrintedPart & { side?: string }): string {
  const words = partTerms({ ...p, aliases: [] });
  const has = (...all: string[]) => all.every((w) => words.includes(stem(w)));
  const side = p.side === 'left' || has('left') ? ' sinistro' : p.side === 'right' || has('right') ? ' destro' : '';
  const detail = [p.name, ...p.positions].join(', ');
  const name = has('foot')
    ? `piedino${side}`
    : has('fin')
      ? 'pinna'
      : has('back', 'bumper')
        ? 'paraurti posteriore'
        : has('camera', 'bumper')
          ? 'paraurti anteriore'
          : '';
  return name ? `${name} (${detail})` : detail;
}

/**
 * F-121-T06, owner 2026-12-17: parts that do not fit on one plate are offered one plate per part. Each comes with the
 * request that prints it alone, in words `prepareBlueprintPrint` reads back as that part (its id in Blueprints) and
 * that number; one at a time, because each plate is cleared before the next. None for one part, or for one that has
 * too many copies for a plate of its own.
 */
export function platePerPart(
  plate: readonly { part: PartFile; copies: number }[],
  drone: string,
  lang: 'it' | 'en',
): string | undefined {
  if (plate.length < 2 || plate.some((p) => p.copies > MAX_PLATE_COPIES)) return undefined;
  const it = lang === 'it';
  const each = plate.map(({ part, copies }) => {
    const words = `${copies} ${flat(part.part, 80).replace(/-/g, ' ')}`;
    const request = it ? `stampa ${words} per ${flat(drone, 80)}` : `print ${words} for ${flat(drone, 80)}`;
    return `${it ? italianName(part) : label(part)} x${copies}: "${request}"`;
  });
  return it
    ? `Posso fare un piatto per parte, uno alla volta: ${each.join('; ')}. Quale stampo per prima?`
    : `I can make one plate per part, one at a time: ${each.join('; ')}. Which should I print first?`;
}
