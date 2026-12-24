import { startColourText } from './print-colour.ts';

/**
 * B-613: the build plates Bambu Studio knows (curr_bed_type), each with the filament profile's key for its bed
 * temperature. With none named the slicer takes "Cool Plate" and says nothing.
 */
const BED_KEYS: Record<string, string> = {
  'Textured PEI Plate': 'textured_plate_temp',
  'High Temp Plate': 'hot_plate_temp',
  'Engineering Plate': 'eng_plate_temp',
  'Cool Plate': 'cool_plate_temp',
  'Supertack Plate': 'supertack_plate_temp',
};
export const PLATE_TYPES: readonly string[] = Object.keys(BED_KEYS);

/** The plate a slice was made for, and its bed temperature in °C when the filament profile gives one. */
export interface SlicePlate {
  type: string;
  bed?: number;
}

/** B-613-T02: what the slicer warned of, as NERV's own word: its text can hold names from the part file. */
export type SliceWarning = 'floating' | 'other';
const WARNINGS: readonly SliceWarning[] = ['floating', 'other'];
export const parseWarnings = (value: unknown): SliceWarning[] =>
  Array.isArray(value) ? WARNINGS.filter((known) => value.includes(known)) : [];

const WARNING_TEXT: Record<'en' | 'it', { head: string; part: string } & Record<SliceWarning, string>> = {
  en: {
    head: 'Slicer warning',
    part: 'the part',
    floating:
      'part of it would be printed in the air, with nothing under it. Turn the part or add supports, or look at it before you approve.',
    other: 'NERV does not know this warning. Open the sliced file in Bambu Studio before you approve.',
  },
  it: {
    head: 'Avviso dello slicer',
    part: 'il pezzo',
    floating:
      'una zona verrebbe stampata nel vuoto, senza nulla sotto. Ruota il pezzo o aggiungi i supporti, oppure guardalo prima di approvare.',
    other: 'NERV non conosce questo avviso. Apri il file preparato in Bambu Studio prima di approvare.',
  },
};

/** The slicer's warnings in plain words, with the parts on the plate ("foot x1 and fin x2" → "foot and fin"). */
export function warningLines(warnings: readonly SliceWarning[], parts: unknown, language: 'en' | 'it'): string[] {
  const words = WARNING_TEXT[language];
  const names = typeof parts === 'string' ? parts.replace(/ x\d+(?= and |, |$)/g, '') : words.part;
  return warnings.map((warning) => `${words.head} (${names}): ${words[warning]}`);
}

const isBed = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 150;

export function platePlan(type: string, filament: Record<string, unknown>): SlicePlate {
  const raw = filament[BED_KEYS[type]!];
  const first: unknown = Array.isArray(raw) ? raw[0] : raw;
  const bed = typeof first === 'string' && /^\d+$/.test(first) ? Number(first) : first;
  return { type, ...(isBed(bed) ? { bed } : {}) };
}

/** A plate another base answered with; anything but a known plate and a plain temperature is no plate. */
export function parsePlate(value: unknown): SlicePlate | undefined {
  const { type, bed } = (value ?? {}) as { type?: unknown; bed?: unknown };
  if (typeof type !== 'string' || !PLATE_TYPES.includes(type) || (bed !== undefined && !isBed(bed))) return undefined;
  return { type, ...(bed !== undefined ? { bed } : {}) };
}

export const plateLabel = ({ type, bed }: SlicePlate): string =>
  `${type}, ${bed === undefined ? 'bed temperature unknown' : `${bed} °C`}`;

/** The lines under a printer.start card, here or through kaji.run: the plate, the slicer's warnings, the colour; null when none. */
export function startPrintText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  const start = tool === 'kaji.run' && args.tool === 'printer.start' ? args.args : tool === 'printer.start' ? args : {};
  const { plate, warning, parts } = (start ?? {}) as { plate?: unknown; warning?: unknown; parts?: unknown };
  const known = typeof plate === 'string' && PLATE_TYPES.some((type) => plate.startsWith(`${type}, `));
  const lines = [
    !known
      ? null
      : language === 'it'
        ? `Piatto: ${plate.replace('bed temperature unknown', 'temperatura non indicata')} (preparata per questo, non controllato sulla stampante)`
        : `Plate: ${plate} (sliced for it, not checked on the printer)`,
    ...warningLines(parseWarnings(typeof warning === 'string' ? warning.split(', ') : []), parts, language),
    startColourText(tool, args, language),
  ].filter((line) => line !== null);
  return lines.length ? lines.join('\n') : null;
}
