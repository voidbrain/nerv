import type { ModelViewerLabels } from '@voidbrain/bricks/model-viewer';
import type { ModelRefusal } from '../../src/model-view.ts';

interface PrintWords {
  title: string;
  intro: string;
  prompt: string;
  choose: string;
  hint: string;
  wrongType: string;
  tooLarge: string;
  onlyOne: string;
  reading: string;
  failed: string;
  view: string;
  /** The model view's own words; Bricks has the English ones. */
  viewer: Partial<ModelViewerLabels>;
  saved: string;
  bed: string;
  material: string;
  /** The file's filament is not offered: `{material}`. */
  other: string;
  pick: string;
  listed: string;
  looking: string;
  unread: string;
  nothing: string;
  count: string;
  countProblem: string;
  print: string;
  asked: string;
  refused: Record<ModelRefusal, string>;
}

/** F-121-T13: the words of the Print window. */
export const PRINT_WORDS: Record<'it' | 'en', PrintWords> = {
  it: {
    title: 'Stampa',
    intro: 'Trascina un modello, scegli il filamento e chiedi la stampa. Parte solo dopo il tuo sì sulla scheda.',
    prompt: 'Trascina qui un STL o un 3MF',
    choose: 'Scegli il file',
    hint: 'Fino a 32 MB',
    wrongType: 'qui vanno solo STL e 3MF',
    tooLarge: 'è più grande di 32 MB',
    onlyOne: 'uno alla volta',
    reading: 'Leggo il file…',
    failed: 'NERV non ha preso il file. Riprova.',
    view: 'Anteprima di {name}',
    viewer: {
      hint: 'Trascina o usa i tasti freccia per ruotare, la rotella o + e − per lo zoom, 0 per tornare alla vista iniziale.',
      reset: 'Vista iniziale',
      wrongKind: 'non è un file STL, 3MF o GLB',
      unreadable: 'non si legge come',
      noWebGl: 'letto, ma questo browser non può disegnare in 3D (manca WebGL)',
      noGeometry: 'nessuna forma',
      tooManyEntries: 'troppi file al suo interno',
      tooLarge: 'troppo grande da estrarre',
      outsideFile: 'richiama un file esterno, non letto',
    },
    saved: 'Salvato come {name}.',
    bed: 'Sta sul piatto della A1 (256 x 256 mm).',
    material: 'Filamento',
    other: '{material}, il filamento del file, non è tra quelli che NERV può usare ora: scegline uno tu.',
    pick: 'Scegli il filamento.',
    listed: 'Come lo segna la stampante: il colore è quello che le è stato detto.',
    looking: 'Chiedo alla stampante che bobine ha…',
    unread: 'Non riesco a leggere le bobine: la stampante è spenta o non risponde. Scegli il materiale.',
    nothing: 'Questa base non ha profili di stampa: aggiungili in slicer-profiles.json.',
    count: 'Copie',
    countProblem: 'Copie: da 1 a 50.',
    print: 'Stampa',
    asked: 'Chiesto a Misato: la risposta è nella chat, la scheda da approvare in Serve a te.',
    refused: {
      'kind': 'Qui vanno solo modelli STL e 3MF.',
      'sliced': 'Questo file è già affettato: trascina il modello.',
      'empty': 'Nel file non c’è nessuna forma.',
      'damaged': 'Il file non si legge.',
      'too-much': 'Il file contiene più di quanto NERV legge.',
      'too-large': 'Non sta su un piatto della A1 (256 x 256 mm, 256 mm di altezza).',
      'cuts': 'Ha una parte che ne taglia un’altra: esportalo prima come un solido solo.',
      'folder': 'NERV non può scrivere nella cartella misc.',
      'late': 'Leggere il file ha richiesto troppo tempo.',
    },
  },
  en: {
    title: 'Print',
    intro: 'Drop a model, choose the filament and ask for the print. It starts only after your yes on the card.',
    prompt: 'Drop an STL or a 3MF here',
    choose: 'Choose the file',
    hint: 'Up to 32 MB',
    wrongType: 'only STL and 3MF go here',
    tooLarge: 'is larger than 32 MB',
    onlyOne: 'one at a time',
    reading: 'Reading the file…',
    failed: 'NERV did not take the file. Try again.',
    view: 'Preview of {name}',
    viewer: {},
    saved: 'Saved as {name}.',
    bed: 'It fits the plate of the A1 (256 x 256 mm).',
    material: 'Filament',
    other: "{material}, the file's filament, is not among those NERV can use now: choose one yourself.",
    pick: 'Choose the filament.',
    listed: 'As the printer lists it: the colour is what it was told.',
    looking: 'Asking the printer which spools it has…',
    unread: 'I cannot read the spools: the printer is off or does not answer. Choose the material.',
    nothing: 'This base has no print profiles: add them in slicer-profiles.json.',
    count: 'Copies',
    countProblem: 'Copies: 1 to 50.',
    print: 'Print',
    asked: 'Asked Misato: the answer is in the chat, the card to approve in Needs you.',
    refused: {
      'kind': 'Only STL and 3MF models go here.',
      'sliced': 'This file is already sliced: drop the model.',
      'empty': 'The file has no shape in it.',
      'damaged': 'The file cannot be read.',
      'too-much': 'The file holds more than NERV reads.',
      'too-large': 'It does not fit on one plate of the A1 (256 x 256 mm, 256 mm high).',
      'cuts': 'It has a part that cuts another one: export it as one solid first.',
      'folder': 'NERV cannot write in the misc folder.',
      'late': 'Reading the file took too long.',
    },
  },
};
