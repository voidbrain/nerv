import type { UpdateRun } from '../../src/updater-role.ts';

/** F-256-T18: the words of the versions that run, on the Health card. */
export interface VersionsWords {
  title: string;
  name: string;
  running: string;
  newest: string;
  newestHint: string;
  behind: string;
  current: string;
  update: string;
  allowed: string;
  allowedHint: string;
  yes: string;
  no: string;
  act: string;
  allow: string;
  forbid: string;
  start: string;
  waits: string;
  notProven: string;
  none: string;
  runs: Record<UpdateRun['state'], string>;
}

export const VERSIONS_WORDS: Record<'en' | 'it', VersionsWords> = {
  en: {
    title: 'Versions that run',
    name: 'App or service',
    running: 'Runs',
    newest: 'On main',
    newestHint: 'The newest version on main with every check passed',
    behind: 'Behind since',
    current: 'Not behind',
    update: 'Update',
    allowed: 'By itself',
    allowedHint: 'Whether NERV may update it by itself, at night and when nothing would end',
    yes: 'Allowed',
    no: 'Not allowed',
    act: 'Permission',
    allow: 'Allow',
    forbid: 'Do not allow',
    start: 'Update now',
    waits: 'It waits:',
    notProven: 'It was updated to {to}, but that is not what runs now.',
    none: 'Nobody has looked yet: the first look comes within an hour of the start.',
    runs: {
      updating: 'It is being updated to {to}.',
      looking: 'Updated to {to}: NERV looks whether all still works.',
      back: 'It goes back from {to} to the version before.',
      done: 'Updated to {to}, and all worked afterwards.',
      undone: 'It went back from {to} to the version before.',
      failed: 'The update to {to} did not work.',
    },
  },
  it: {
    title: 'Versioni in uso',
    name: 'App o servizio',
    running: 'In uso',
    newest: 'Su main',
    newestHint: 'La versione più nuova su main con tutti i controlli passati',
    behind: 'Indietro dal',
    current: 'Non è indietro',
    update: 'Aggiornamento',
    allowed: 'Da sola',
    allowedHint: 'Se NERV può aggiornarla da solo, di notte e quando non si interrompe niente',
    yes: 'Permesso',
    no: 'Non permesso',
    act: 'Permesso',
    allow: 'Permetti',
    forbid: 'Non permettere',
    start: 'Aggiorna ora',
    waits: 'Aspetta:',
    notProven: 'È stata aggiornata a {to}, ma ora non è quella in uso.',
    none: 'Nessuno ha ancora guardato: il primo controllo arriva entro un’ora dall’avvio.',
    runs: {
      updating: 'Si sta aggiornando a {to}.',
      looking: 'Aggiornata a {to}: NERV guarda se funziona ancora tutto.',
      back: 'Torna da {to} alla versione di prima.',
      done: 'Aggiornata a {to}, e dopo funzionava tutto.',
      undone: 'È tornata da {to} alla versione di prima.',
      failed: 'L’aggiornamento a {to} non ha funzionato.',
    },
  },
};
