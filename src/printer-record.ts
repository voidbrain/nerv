import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readZipText } from './printability.ts';

/**
 * F-087-T07: what the print-end watch keeps in this base's home between looks and restarts: the print NERV started
 * (its grams, from the sliced file) and the print the watch has seen running. A record that cannot be read is none.
 */
export interface WatchedPrint {
  /** Epoch ms the print began, or the first look at it. */
  at: number;
  percent: number;
  /** Minutes the printer estimated at the start; only for a print seen from its start. */
  estimateMin?: number;
  /** Grams the slice said, for a print NERV started. */
  grams?: number;
}

export interface PrintRecord {
  started?: { at: number; grams?: number };
  seen?: WatchedPrint;
}

const FILE = 'print-watch.json';

export function readPrintRecord(home: string): PrintRecord {
  try {
    const parsed = JSON.parse(readFileSync(join(home, FILE), 'utf8')) as PrintRecord | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Replaces the named parts of the record; a part given as undefined is dropped. */
export function writePrintRecord(home: string, change: PrintRecord): void {
  const path = join(home, FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify({ ...readPrintRecord(home), ...change }), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** Keeps that a print was just sent, with the grams its plate says; a record that fails never fails the print. */
export function recordStartedPrint(home: string, plate: Buffer): void {
  try {
    const grams = slicedPlateGrams(readZipText(plate, /^Metadata\/slice_info\.config$/));
    writePrintRecord(home, { started: { at: Date.now(), ...(grams === undefined ? {} : { grams }) } });
  } catch {
    // The record only serves the notice.
  }
}

/** The grams a sliced plate says it uses (Metadata/slice_info.config, `used_g` of each filament); none when it says none. */
export function slicedPlateGrams(info: string | undefined): number | undefined {
  if (info === undefined) return undefined;
  const used = [...info.matchAll(/<filament\b[^>]*\bused_g="([0-9.]+)"/g)].map((m) => Number(m[1]));
  if (!used.length || used.some((g) => !Number.isFinite(g))) return undefined;
  return Math.round(used.reduce((a, b) => a + b, 0) * 100) / 100;
}
