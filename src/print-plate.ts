import { flat } from './outside-text.ts';
import { startColourText } from './print-colour.ts';
import { spoolLines } from './printer-spools.ts';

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
/** A word this version does not know, from a newer base, is a warning all the same: "other". */
export const parseWarnings = (value: unknown): SliceWarning[] => {
  const words: unknown[] = Array.isArray(value) ? value : [];
  const unknown = words.some((word) => !(WARNINGS as readonly unknown[]).includes(word));
  return WARNINGS.filter((known) => words.includes(known) || (known === 'other' && unknown));
};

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
  const names = typeof parts === 'string' ? flat(parts.replace(/ x\d+(?= and |, |$)/g, ''), 200) : words.part;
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

const LABEL = new RegExp(`^(?:${PLATE_TYPES.join('|')}), (?:\\d{1,3} °C|bed temperature unknown)$`);

export const startsPrint = (tool: string, args: Record<string, unknown>): boolean =>
  tool === 'printer.start' || (tool === 'kaji.run' && args.tool === 'printer.start');

const SLICED = {
  en: ['Will be sliced', 'answer', 'The printer does not start: that has a card of its own.'],
  it: ['Verrà preparato', 'risposta', 'La stampante non parte: per quello arriva un’altra card.'],
} as const;

/** What a print card says in plain words: what will be sliced (B-585-T08), or the lines of a printer.start. */
export function printCardText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  if (tool !== 'fleet.print' || typeof args.phrase !== 'string') return startPrintText(tool, args, language);
  const [head, answer, note] = SLICED[language];
  const more = typeof args.answer === 'string' ? ` (${answer}: ${flat(args.answer, 500)})` : '';
  return `${head}: ${flat(args.phrase, 500)}${more}\n${note}`;
}

/** The lines under a printer.start card, here or through kaji.run: estimate, plate, the slicer's warnings, colour; null for any other tool. */
export function startPrintText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  if (!startsPrint(tool, args)) return null;
  const start = (tool === 'kaji.run' ? args.args : args) as Record<string, unknown> | null | undefined;
  const { plate, warning, parts, estimate, spool } = start ?? {};
  const it = language === 'it';
  return [
    typeof estimate !== 'string'
      ? null
      : it
        ? `Stima: ${flat(estimate, 100).replace(' and ', ' e ')} (dallo slicer)`
        : `Estimate: ${flat(estimate, 100)} (from the slicer)`,
    // A file sliced before NERV named the plate, or by a base that does not: "Cool Plate" was what the slicer took then.
    typeof plate !== 'string' || !LABEL.test(plate)
      ? it
        ? 'Piatto: non noto, controllalo prima di approvare'
        : 'Plate: not known, check it before you approve'
      : it
        ? `Piatto: ${plate.replace('bed temperature unknown', 'temperatura non indicata')} (preparata per questo, non controllato sulla stampante)`
        : `Plate: ${plate} (sliced for it, not checked on the printer)`,
    ...warningLines(parseWarnings(typeof warning === 'string' ? warning.split(', ') : []), parts, language),
    startColourText(tool, args, language),
    ...spoolLines(spool, language),
  ]
    .filter((line) => line !== null)
    .join('\n');
}
