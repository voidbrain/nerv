import type { LookState } from '../../src/keeper-proofs.ts';

/** F-256-T19: the words of what the keepers of this machine last read, shared by their tables on the Health card. */
export interface LooksWords {
  machines: string;
  base: string;
  look: string;
  state: string;
  stateHint: string;
  last: string;
  lastHint: string;
  found: string;
  minutes: string;
  noTime: string;
  allGood: string;
  notGood: string;
  none: string;
  failed: string;
  clears: string;
  states: Record<LookState, string>;
  kinds: Record<string, string>;
}

export const LOOKS_WORDS: Record<'en' | 'it', LooksWords> = {
  en: {
    machines: 'Load, disk, backups and restores',
    base: 'Base',
    look: 'What is looked at',
    state: 'State',
    stateHint: 'Good only when it was read in its time, nothing was found and code can check the reading again',
    last: 'Last looked',
    lastHint: 'Every hour',
    found: 'What was found',
    minutes: '{n} min ago',
    noTime: 'Never',
    allGood: 'Every look was made in its time and found nothing.',
    notGood: 'Not good: {n} of {all}.',
    none: 'Nobody has looked yet: the first look comes within an hour of the start.',
    failed: 'This could not be read.',
    clears: 'Done when:',
    states: {
      ok: 'Good',
      found: 'To see',
      unread: 'Not read',
      late: 'Late',
      stuck: 'Stuck',
      off: 'Paused',
      unproven: 'Not proven',
    },
    kinds: {
      'machine-load': 'Load of the processor',
      'machine-disk': 'Free disk space',
      'machine-backups': 'Backups',
      'machine-restore': 'Restores tried',
    },
  },
  it: {
    machines: 'Carico, disco, copie e ripristini',
    base: 'Base',
    look: 'Che cosa si guarda',
    state: 'Stato',
    stateHint: 'A posto solo se è stato letto in tempo, non c’era niente da segnalare e il codice può ricontrollarlo',
    last: 'Ultima volta',
    lastHint: 'Ogni ora',
    found: 'Che cosa c’è',
    minutes: '{n} min fa',
    noTime: 'Mai',
    allGood: 'Ogni controllo è stato fatto in tempo e non ha trovato niente.',
    notGood: 'Non a posto: {n} su {all}.',
    none: 'Nessuno ha ancora guardato: il primo controllo arriva entro un’ora dall’avvio.',
    failed: 'Non è stato possibile leggerlo.',
    clears: 'Fatto quando:',
    states: {
      ok: 'A posto',
      found: 'Da vedere',
      unread: 'Non letto',
      late: 'In ritardo',
      stuck: 'Bloccato',
      off: 'In pausa',
      unproven: 'Non provato',
    },
    kinds: {
      'machine-load': 'Carico del processore',
      'machine-disk': 'Spazio libero su disco',
      'machine-backups': 'Copie di sicurezza',
      'machine-restore': 'Ripristini provati',
    },
  },
};
