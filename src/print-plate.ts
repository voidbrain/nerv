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

/** The lines under a printer.start card, here or through kaji.run: the plate, then the colour; null when it has neither. */
export function startPrintText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  const start = tool === 'kaji.run' && args.tool === 'printer.start' ? args.args : tool === 'printer.start' ? args : {};
  const plate = (start as { plate?: unknown } | undefined)?.plate;
  const known = typeof plate === 'string' && PLATE_TYPES.some((type) => plate.startsWith(`${type}, `));
  const lines = [
    !known
      ? null
      : language === 'it'
        ? `Piatto: ${plate.replace('bed temperature unknown', 'temperatura non indicata')} (preparata per questo, non controllato sulla stampante)`
        : `Plate: ${plate} (sliced for it, not checked on the printer)`,
    startColourText(tool, args, language),
  ].filter((line) => line !== null);
  return lines.length ? lines.join('\n') : null;
}
