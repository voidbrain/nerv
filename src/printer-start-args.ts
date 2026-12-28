import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseSpool, type Spool } from './printer-spools.ts';

export { recordStartedPrint } from './printer-record.ts';

/**
 * The arguments printer.start takes. Beyond the file and the material, they name what the file holds for Casper and the
 * owner's card (B-497-T01) and never decide what is printed; `fileSha256` (B-497-T04) is the SHA-256 of the sliced
 * file itself, which is checked against the file before anything is sent; `spool` (F-087-T21) is the spool to print
 * from, checked against the printer's report before anything is sent (none: the external spool).
 */
export const PRINTER_START_ARGS = [
  'gcode3mfPath',
  'material',
  'spool',
  'colour',
  'plate',
  'warning',
  'estimate',
  'parts',
  'drone',
  'sha256',
  'fileSha256',
];

const LABELS = PRINTER_START_ARGS.filter((key) => !['gcode3mfPath', 'material', 'spool', 'fileSha256'].includes(key));

/** Checks the label, spool and hash arguments of a printer.start; returns `spool` and `fileSha256` when given. */
export function printerStartChecks(args: Record<string, unknown>): { fileSha256?: string; spool?: Spool } {
  for (const key of LABELS)
    if (args[key] !== undefined && (typeof args[key] !== 'string' || (args[key] as string).length > 1000))
      throw new Error(`Argument ${key} must be a string of up to 1000 characters.`);
  const hash = args.fileSha256;
  const spool = parseSpool(args.spool);
  if (args.spool !== undefined && !spool)
    throw new Error('Argument spool must be a spool as the lanPrint of fleet.print names it.');
  const from = spool ? { spool } : {};
  if (hash === undefined) return from;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
    throw new Error('Argument fileSha256 must be 64 lowercase hex characters.');
  return { ...from, fileSha256: hash };
}

/** B-497-T04: a file that is not the one the slicing base hashed was changed after the slice. */
export function refuseChangedFile(content: Buffer, fileSha256: string | undefined): void {
  if (fileSha256 !== undefined && createHash('sha256').update(content).digest('hex') !== fileSha256)
    throw new Error('The sliced file changed since it was sliced: nothing was sent. Slice it again.');
}

/** B-497-T04: the SHA-256 of a file that was just sliced; none when it cannot be read. */
export function fileHash(path: string): { fileSha256?: string } {
  try {
    return { fileSha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
  } catch {
    return {};
  }
}
