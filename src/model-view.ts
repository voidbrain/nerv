/** F-121-T12: what the page and the base say to each other about a dropped model. No Node here: the page reads it too. */

/** The largest STL or 3MF taken from the page. */
export const MAX_MODEL_BYTES = 32 * 1024 * 1024;

/** The designer's settings NERV keeps from a 3MF, each in a set range; nothing else of a file reaches the slicer. */
export interface KeptSettings {
  /** Wall loops, 1 to 20. */
  walls?: number;
  /** Percent, 0 to 100. */
  infill?: number;
  supports?: boolean;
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
  settings: KeptSettings;
  /** The parts did not lie on one plate: NERV moved them together. */
  moved?: true;
  /** Modifier volumes were left out. */
  modifiers?: true;
}

/** A dropped file as it was kept: its name in the misc folder. */
export interface DroppedModel extends ModelAbout {
  file: string;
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
export function aboutModel(about: ModelAbout, language: 'it' | 'en', used: KeptSettings = about.settings): string {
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
  if (about.moved)
    out.push(
      it
        ? 'I suoi pezzi erano su più piatti: li ho messi su uno.'
        : 'Its parts lay on several plates: they are put on one.',
    );
  if (about.modifiers)
    out.push(it ? 'I suoi volumi di modifica sono lasciati fuori.' : 'Its modifier volumes are left out.');
  const kept = [
    ...(used.walls !== undefined ? [it ? `${used.walls} pareti` : `${used.walls} walls`] : []),
    ...(used.infill !== undefined ? [it ? `riempimento ${used.infill}%` : `${used.infill}% infill`] : []),
    ...(used.supports !== undefined
      ? [used.supports ? (it ? 'supporti' : 'supports') : it ? 'niente supporti' : 'no supports']
      : []),
    ...(used.asLaid ? [it ? 'verso sul piatto' : 'the way it lies'] : []),
  ];
  if (kept.length)
    out.push(
      it
        ? `Dal suo autore tengo: ${list(kept)}. Il resto viene dal profilo, come altezza dello strato e colori.`
        : `Kept from its designer: ${list(kept)}. The rest comes from the profile, such as layer height and colours.`,
    );
  return out.join(' ');
}
