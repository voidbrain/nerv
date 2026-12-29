import type { Doer } from '../../src/keeper-duties.ts';
import type { RoleState } from '../../src/role-times.ts';

/** F-256-T15: the words of the Summary's Roles section (roles-map.ts); what a role does is in src/keeper-duties.ts. */
export interface RolesWords {
  title: string;
  loading: string;
  failed: string;
  allFilled: string;
  notFilled: string;
  role: string;
  does: string;
  who: string;
  nobody: string;
  state: string;
  stateHint: string;
  states: Record<RoleState, string>;
  since: string;
  last: string;
  lastHint: string;
  minutes: string;
  noTime: string;
  byTest: string;
  notRead: string;
  step: string;
  stepHint: string;
  openStep: string;
  never: string;
  seen: string;
  notSeen: string;
  duties: string;
  duty: string;
  noDuties: string;
  noRecord: string;
  doers: Record<Doer, string>;
}

export const ROLES_WORDS: Record<'en' | 'it', RolesWords> = {
  en: {
    title: 'Roles',
    loading: 'Reading when each role was last done…',
    failed: 'When each role was last done could not be read.',
    allFilled: 'Every role is filled, and was seen done in its time.',
    notFilled: 'Roles not filled: {n} of {all}.',
    role: 'Role',
    does: 'What it does',
    who: 'Who does it',
    nobody: 'Nobody yet',
    state: 'State',
    stateHint: 'Filled only when somebody does it, nothing of it is missing, and it was seen done in its time',
    states: {
      open: 'Open',
      failed: 'Failed',
      off: 'Switched off',
      part: 'Part open',
      unknown: 'Not known',
      late: 'Late',
      filled: 'Filled',
    },
    since: '{state} since {when}',
    last: 'Last done',
    lastHint: 'When NERV last saw it done',
    minutes: '{n} min ago',
    noTime: 'Not known',
    byTest: 'Tested at every change',
    notRead: 'projects not read: {n}',
    step: 'Next',
    stepHint: 'The step that will fill the role, or the part of it that is missing',
    openStep: 'Open the step',
    never: 'Never:',
    seen: 'How it is seen:',
    notSeen: 'Nothing sees it yet: nobody does it.',
    duties: 'Duties',
    duty: 'Duty',
    noDuties: 'No single duties are listed for this role.',
    noRecord: 'Not recorded',
    doers: {
      code: 'Plain code',
      'local-model': 'A model on this Mac',
      gemini: 'Gemini',
      codex: 'Codex',
      claude: 'Claude',
      reviewer: 'Another agent',
      'project-checks': "The project's checks",
      owner: 'The owner',
    },
  },
  it: {
    title: 'Ruoli',
    loading: 'Leggo quando ogni ruolo è stato svolto l’ultima volta…',
    failed: 'Non è stato possibile leggere quando ogni ruolo è stato svolto.',
    allFilled: 'Ogni ruolo è coperto, ed è stato visto svolto in tempo.',
    notFilled: 'Ruoli non coperti: {n} su {all}.',
    role: 'Ruolo',
    does: 'Che cosa fa',
    who: 'Chi lo fa',
    nobody: 'Ancora nessuno',
    state: 'Stato',
    stateHint: 'Coperto solo se qualcuno lo fa, non ne manca una parte ed è stato visto svolto in tempo',
    states: {
      open: 'Aperto',
      failed: 'Non riuscito',
      off: 'Spento',
      part: 'Aperto in parte',
      unknown: 'Non noto',
      late: 'In ritardo',
      filled: 'Coperto',
    },
    since: '{state} dal giorno {when}',
    last: 'Ultima volta',
    lastHint: 'Quando NERV l’ha visto svolto l’ultima volta',
    minutes: '{n} min fa',
    noTime: 'Non noto',
    byTest: 'Provato a ogni modifica',
    notRead: 'progetti non letti: {n}',
    step: 'Prossimo',
    stepHint: 'Il passo che coprirà il ruolo, o la parte che manca',
    openStep: 'Apri il passo',
    never: 'Mai:',
    seen: 'Come si vede:',
    notSeen: 'Ancora niente lo vede: nessuno lo fa.',
    duties: 'Compiti',
    duty: 'Compito',
    noDuties: 'Per questo ruolo non ci sono singoli compiti in elenco.',
    noRecord: 'Non registrato',
    doers: {
      code: 'Codice, senza modello',
      'local-model': 'Un modello su questo Mac',
      gemini: 'Gemini',
      codex: 'Codex',
      claude: 'Claude',
      reviewer: 'Un altro agente',
      'project-checks': 'I controlli del progetto',
      owner: 'Il proprietario',
    },
  },
};

export const rolesTitle = (language: 'en' | 'it'): string => ROLES_WORDS[language].title;
