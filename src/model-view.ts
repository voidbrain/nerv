/** F-121-T12: what the page and the base say to each other about a dropped model. No Node here: the page reads it too. */

/** The largest STL or 3MF taken from the page. */
export const MAX_MODEL_BYTES = 32 * 1024 * 1024;

/** The designer's settings NERV keeps from a 3MF, each in a set range; nothing else of a file reaches the slicer. */
export interface KeptSettings {
  /** Wall loops, 1 to 20. */
  walls?: number;
  /** Percent, 0 to 100. */
  infill?: number;
  /** Whether any are made; the kind only for automatic ones the slicer knows by name. */
  supports?: boolean;
  supportType?: 'normal(auto)' | 'tree(auto)';
  /** Bambu Studio's own words, from src/slice-settings.ts's lists. */
  pattern?: string;
  brim?: string;
  wallGenerator?: string;
  /** Millimetres. */
  brimWidth?: number;
  firstLayer?: number;
  elephantFoot?: number;
  /** Millimetres a second; used only where the profile is faster. */
  outerWallSpeed?: number;
  firstLayerSpeed?: number;
  firstLayerInfillSpeed?: number;
  /** It is printed the way it lies in the file (a 3MF); without it NERV chooses the way up. */
  asLaid?: true;
}

/** What NERV read in a dropped file. */
export interface ModelAbout {
  /** Millimetres on the plate: width, depth, height. */
  size: [number, number, number];
  parts: number;
  triangles: number;
  /** A 3MF's settings were read: what is not kept is worth saying. */
  project: boolean;
  /** The printer it was made for, when it is not the A1. */
  madeFor?: string;
  /** The filament its parts are set to, as the file writes it: "PLA". */
  material?: string;
  settings: KeptSettings;
  /** The parts did not lie on one plate: NERV moved them together. */
  moved?: true;
  /** Modifier volumes were left out. */
  modifiers?: true;
  /** Supports painted or set on single parts, which do not survive in one STL. */
  handSupports?: true;
}

/** A dropped file as it was kept: its name in the misc folder. */
export interface DroppedModel extends ModelAbout {
  file: string;
}

/** What NERV measured before any slicing: overhangs, thin walls, how it stands. */
export interface ModelCheck {
  ok: boolean;
  text: Record<'it' | 'en', string>;
}

export const MODEL_REFUSALS = {
  'kind': 'Only STL and 3MF models can be dropped.',
  'sliced': 'This file is already sliced: drop the model.',
  'empty': 'The file has no shape in it.',
  'damaged': 'The file cannot be read.',
  'too-much': 'The file holds more than NERV reads.',
  'too-large': 'It does not fit on one plate of the A1 (256 x 256 mm, 256 mm high).',
  'cuts': 'It has a part that cuts another one: export it as one solid first.',
  'folder': 'The misc folder is not a plain folder of the print library.',
  'late': 'Reading the file took too long.',
} as const;
export type ModelRefusal = keyof typeof MODEL_REFUSALS;

const list = (words: string[]) => words.join(', ');
/** What was read and what is kept of its designer, in one or two sentences: the same on the page and in the chat. */
export function aboutModel(about: ModelAbout, language: 'it' | 'en', sliced?: KeptSettings): string {
  const used = sliced ?? about.settings;
  const it = language === 'it';
  const size = `${about.size.join(' x ')} mm`;
  const parts = about.parts === 1 ? '' : it ? `, ${about.parts} pezzi` : `, ${about.parts} parts`;
  const out = [it ? `Misura ${size}${parts}.` : `It is ${size}${parts}.`];
  if (about.madeFor)
    out.push(
      it
        ? `È fatto per la ${about.madeFor}: è affettato di nuovo per la A1.`
        : `It was made for the ${about.madeFor}: it is sliced anew for the A1.`,
    );
  // In the chat the plan names the filament.
  if (about.material && !sliced)
    out.push(it ? `Il filamento del file è ${about.material}.` : `The file's filament is ${about.material}.`);
  if (about.moved)
    out.push(
      it
        ? 'I suoi pezzi erano su più piatti: li ho messi su uno.'
        : 'Its parts lay on several plates: they are put on one.',
    );
  if (about.modifiers)
    out.push(it ? 'I suoi volumi di modifica sono lasciati fuori.' : 'Its modifier volumes are left out.');
  if (about.handSupports)
    out.push(
      it
        ? `I supporti messi a mano dal suo autore (dipinti o su singoli pezzi) si perdono: ${used.supports ? 'si fanno solo quelli automatici' : used.supports === false ? 'si stampa senza' : 'decide il profilo'}.`
        : `The supports set by hand by its designer (painted or on single parts) are lost: ${used.supports ? 'only the automatic ones are made' : used.supports === false ? 'it prints without them' : 'the profile decides'}.`,
    );
  const kind =
    used.supportType &&
    {
      'normal(auto)': it ? 'supporti normali automatici' : 'automatic normal supports',
      'tree(auto)': it ? 'supporti ad albero automatici' : 'automatic tree supports',
    }[used.supportType];
  const pattern = used.pattern ? ` ${used.pattern}` : '';
  const speeds: [string, number | undefined][] = [
    [it ? 'parete esterna' : 'outer wall', used.outerWallSpeed],
    [it ? 'primo strato' : 'first layer', used.firstLayerSpeed],
    [it ? 'riempimento del primo strato' : 'first layer infill', used.firstLayerInfillSpeed],
  ];
  const slow = speeds.flatMap(([what, speed]) => (speed === undefined ? [] : [`${what} ${speed} mm/s`]));
  const kept = [
    ...(used.walls !== undefined ? [it ? `${used.walls} pareti` : `${used.walls} walls`] : []),
    ...(used.infill !== undefined
      ? [it ? `riempimento ${used.infill}%${pattern}` : `${used.infill}%${pattern} infill`]
      : []),
    ...(used.supports !== undefined
      ? [used.supports ? (kind ?? (it ? 'supporti' : 'supports')) : it ? 'niente supporti' : 'no supports']
      : []),
    ...(used.asLaid ? [it ? 'verso sul piatto' : 'the way it lies'] : []),
    ...(used.infill === undefined && pattern ? [it ? `riempimento${pattern}` : `${used.pattern} infill`] : []),
    ...(used.wallGenerator ? [it ? `pareti ${used.wallGenerator}` : `${used.wallGenerator} walls`] : []),
    ...(used.brim === 'no_brim'
      ? [it ? 'senza brim' : 'no brim']
      : used.brim || used.brimWidth !== undefined
        ? [used.brim !== 'auto_brim' ? 'brim' : it ? 'brim automatico' : 'automatic brim']
        : []),
    ...(used.firstLayer !== undefined
      ? [it ? `primo strato ${used.firstLayer} mm` : `first layer ${used.firstLayer} mm`]
      : []),
    ...(used.elephantFoot !== undefined
      ? [it ? `piede d’elefante ${used.elephantFoot} mm` : `elephant foot ${used.elephantFoot} mm`]
      : []),
    // Before the slice the profile's speeds are not known here.
    ...(sliced || !slow.length
      ? slow
      : [it ? 'velocità mai oltre quelle del profilo' : "speeds never faster than the profile's"]),
  ];
  if (kept.length)
    out.push(
      it
        ? `Dal suo autore tengo: ${list(kept)}. Il resto viene dal profilo, come altezza dello strato e colori.`
        : `Kept from its designer: ${list(kept)}. The rest comes from the profile, such as layer height and colours.`,
    );
  return out.join(' ');
}

/** One spool the Print window offers. */
export interface SpoolChoice {
  slot: 'external' | number;
  material: string;
  text: Record<'it' | 'en', string>;
}
/** F-121-T13: what the Print window offers. */
export interface PrintChoices {
  /** Its spools were read, it did not say them (off, or its base is), or this base prints on none. */
  printer: 'read' | 'unread' | 'none';
  /** The materials of the profile list. */
  materials: string[];
  spools: SpoolChoice[];
}
/** As `MAX_PLATE_COPIES` (src/print-job.ts), which the page cannot load. */
export const MAX_COPIES = 50;

/** The words the Print window sends to the chat, which reads them as the owner's own. */
export function printPhrase(
  file: string,
  count: number,
  from: { material: string; slot?: SpoolChoice['slot'] },
  language: 'it' | 'en',
): string {
  const it = language === 'it';
  const copies = count === 1 ? '' : it ? `, ${count} copie` : `, ${count} copies`;
  const spool =
    from.slot === undefined
      ? ''
      : from.slot === 'external'
        ? it
          ? ' dalla bobina esterna'
          : ' from the external spool'
        : it
          ? ` dalla bobina AMS ${from.slot}`
          : ` from AMS spool ${from.slot}`;
  return `${it ? 'stampa' : 'print'} ${file} ${it ? 'da' : 'from'} misc${copies} in ${from.material}${spool}`;
}
