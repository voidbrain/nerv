import type { PrintChoices } from './model-view.ts';
import type { PrinterReading } from './printer-status.ts';
import { filamentType } from './printer-spools.ts';
import { listedText } from './spool-words.ts';
import { readSlicerProfiles } from './slicer.ts';

/** The words a print phrase takes for a material, in the order they are offered. */
const MATERIALS = ['TPU', 'PLA', 'ASA', 'ABS', 'PETG'];

/**
 * F-121-T13: what the Print window offers: the spools the printer reports now that a profile of this base can print,
 * and the materials of its profiles. Only a read: the print itself is asked in the chat, which reads the spools again.
 */
export async function readPrintChoices(
  home: string | undefined,
  read: () => Promise<PrinterReading>,
): Promise<PrintChoices> {
  if (!home) return { printer: 'none', materials: [], spools: [] };
  const names = readSlicerProfiles(home).map((profile) => profile.name.toUpperCase().split(/[^A-Z0-9]+/));
  const materials = MATERIALS.filter((material) => names.some((words) => words.includes(material)));
  const reading = await read().catch(() => undefined);
  if (!reading?.spools) return { printer: reading?.state === 'NONE' ? 'none' : 'unread', materials, spools: [] };
  return {
    printer: 'read',
    materials,
    spools: reading.spools
      // TPU jams in the AMS (src/printer-spools.ts refuses it there too).
      .filter((s) => filamentType(s.material) && (s.material !== 'TPU' || s.slot === 'external'))
      .filter((s) => materials.includes(s.material))
      .map((s) => ({ slot: s.slot, material: s.material, text: { it: listedText(s, 'it'), en: listedText(s, 'en') } })),
  };
}
