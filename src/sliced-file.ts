import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLATE_TYPES, platePlan, type SlicePlate } from './print-plate.ts';
import type { SlicedPlate } from './print-job.ts';
import { duration } from './print-reply-text.ts';
import { readZipText } from './printability.ts';
import { slicedPlateMaterial } from './printer-lan.ts';
import { slicedPlateGrams } from './printer-record.ts';
import { fileHash } from './printer-start-args.ts';
import type { SliceEstimate, SliceResult } from './slicer.ts';

/**
 * F-121-T11: a file in the misc folder that is already sliced (.gcode.3mf) prints as it is. What NERV reports of it
 * (filament, time, grams, plate) is read from the file itself; printer.start checks the file again before anything is
 * sent, so nothing here decides what is printed.
 */
export interface SlicedFile {
  material: string;
  estimate: SliceEstimate;
  plate?: SlicePlate;
}

/** Reads a sliced file; throws when it is not a plate sliced for the A1, one plate and one filament. */
export function readSlicedFile(content: Buffer): SlicedFile {
  const material = slicedPlateMaterial(content);
  const info = readZipText(content, /^Metadata\/slice_info\.config$/);
  const seconds = Number(/<metadata\s+key="prediction"\s+value="(\d+)"/.exec(info ?? '')?.[1]);
  const grams = slicedPlateGrams(info);
  let plate: SlicePlate | undefined;
  try {
    const settings = JSON.parse(readZipText(content, /^Metadata\/project_settings\.config$/) ?? '{}') as Record<
      string,
      unknown
    >;
    const type = PLATE_TYPES.find((known) => known.toLowerCase() === String(settings.curr_bed_type).toLowerCase());
    plate = type ? platePlan(type, settings) : undefined;
  } catch {
    // No readable settings: the card says the plate is not known.
  }
  return {
    material,
    estimate: {
      printTimeText: seconds > 0 ? duration(seconds) : 'unknown',
      ...(grams !== undefined ? { filamentGrams: grams } : {}),
    },
    ...(plate ? { plate } : {}),
  };
}

/** What this base's own slicer wrote, as the answer of a base that slices for others says it. */
export const slicedHere = (result: SliceResult, lanPrinter: boolean): SlicedPlate => ({
  outputPath: result.outputPath,
  profileName: result.profile.name,
  estimate: result.estimate,
  ...{
    plate: result.plate,
    warnings: result.warnings,
    ...(result.settings && { settings: result.settings }),
    ...fileHash(result.outputPath),
  },
  ...(lanPrinter ? { lanPrinter: true as const } : {}),
});

/**
 * Keeps the file in this base's `prints-out`, the only folder printer.start takes a plate from, under its hash and a
 * name of its own, and answers as a slicer would; the hash is of the bytes kept.
 */
export function keepSlicedFile(home: string, content: Buffer, lanPrinter: boolean): SlicedPlate {
  const file = readSlicedFile(content);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const out = join(home, 'prints-out');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const outputPath = join(out, `${sha256.slice(0, 16)}-sliced-${randomUUID().slice(0, 8)}.gcode.3mf`);
  writeFileSync(outputPath, content, { mode: 0o600 });
  return {
    outputPath,
    profileName: 'sliced file',
    estimate: file.estimate,
    ...(file.plate ? { plate: file.plate } : {}),
    ...(lanPrinter ? { lanPrinter: true as const } : {}),
    fileSha256: sha256,
  };
}
