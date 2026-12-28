import { colourName, colourOfHex } from './print-colour.ts';

/**
 * F-087-T21: a spool as an argument of printer.start and in words. The page's cards read this file, so it imports nothing
 * of the service; src/printer-spools.ts reads the printer and chooses the spool.
 */
export interface Spool {
  /** AMS spools count from 1, four to a unit: place 0 of unit 0 is spool 1. */
  slot: 'external' | number;
  /** As the printer and the sliced file write it: PLA, TPU, ASA-AERO. */
  material: string;
  /** "#00AE42", when the printer knows it. */
  colour?: string;
  /** The report did not tell that this spool's filament is the one in the print head: said on the card. */
  unsure?: true;
  /** The printer says another spool's filament is in the print head. A warning only: its word was wrong once (2026-12-28). */
  head?: 'external' | number;
}

type Language = 'it' | 'en';

// --- The argument of printer.start ------------------------------------------------------------------------------------

/** "AMS spool 1, PLA, #00AE42": what the approval is bound to; the card says it in the owner's words. */
export const spoolArg = ({ slot, material, colour, unsure, head }: Spool): string =>
  [
    slot === 'external' ? 'External spool' : `AMS spool ${slot}`,
    material,
    ...(colour ? [colour] : []),
    ...(unsure ? ['head not known'] : head ? [`head ${placeText(head, 'en')}`] : []),
  ].join(', ');
const ARG =
  /^(?:External spool|AMS spool ([1-9]|1[0-6])), ([A-Z0-9_-]{1,20})(?:, (#[0-9A-F]{6}))?(?:, head (?:(not known)|(external spool)|AMS spool ([1-9]|1[0-6])))?$/;
export function parseSpool(value: unknown): Spool | undefined {
  const m = typeof value === 'string' && !value.includes('\n') ? ARG.exec(value) : null;
  if (!m) return undefined;
  return {
    slot: m[1] ? Number(m[1]) : 'external',
    material: m[2]!,
    ...(m[3] ? { colour: m[3] } : {}),
    ...(m[4] ? { unsure: true as const } : {}),
    ...(m[5] ? { head: 'external' as const } : m[6] ? { head: Number(m[6]) } : {}),
  };
}

// --- Words --------------------------------------------------------------------------------------------------------------

export const placeText = (slot: Spool['slot'], language: Language) =>
  slot === 'external'
    ? language === 'it'
      ? 'bobina esterna'
      : 'external spool'
    : `${language === 'it' ? 'bobina AMS' : 'AMS spool'} ${slot}`;
export function filamentText({ material, colour }: Spool, language: Language): string {
  const name = colour && colourOfHex(colour);
  if (!name) return material;
  return language === 'it' ? `${material} ${colourName(name, 'it')}` : `${name} ${material}`;
}
/** "AMS spool 1, green PLA" / "bobina AMS 1, PLA verde": only beside words that say it is the printer's list. */
export const listedText = (spool: Spool, language: Language): string =>
  `${placeText(spool.slot, language)}, ${filamentText(spool, language)}`;
/** The printer knows of a spool only what it was told: one listed as green printed gold (2026-12-28). */
export const spoolText = (spool: Spool, language: Language): string =>
  `${placeText(spool.slot, language)}, ${language === 'it' ? 'la stampante segna' : 'the printer lists'} ${filamentText(spool, language)}`;

/** The lines of a printer.start card that name its spool. */
export function spoolLines(arg: unknown, language: Language): string[] {
  const spool = parseSpool(arg);
  if (!spool) return [];
  const it = language === 'it';
  return [
    it
      ? `Bobina: ${spoolText(spool, 'it')} (controllata di nuovo subito prima dell'avvio)`
      : `Spool: ${spoolText(spool, 'en')} (checked again just before the start)`,
    ...(spool.unsure
      ? [
          it
            ? 'La stampante non dice quale filamento è nella testina: guardalo prima di approvare'
            : 'The printer cannot tell which filament is in the print head: look before you approve',
        ]
      : []),
    ...(spool.head ? [headWarning(spool, spool.head, language)] : []),
  ];
}

const headWarning = ({ slot }: Spool, head: Spool['slot'], language: Language): string =>
  language === 'it'
    ? `La stampante dice che nella testina c'è il filamento della ${placeText(head, 'it')}. Vai avanti se la testina ha già quello della ${placeText(slot, 'it')}; se no, prima scaricalo dallo schermo della stampante (Filamento, Scarica)`
    : `The printer says the ${placeText(head, 'en')}'s filament is in the print head. Go on if the head already has the filament of ${slot === 'external' ? 'the ' : ''}${placeText(slot, 'en')}; if not, unload it first on the printer's screen (Filament, Unload)`;
