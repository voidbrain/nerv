import type { Doer, Enforcement, Reach, Rhythm } from '../../src/keeper-duties.ts';
import type { RoleState, RunResult } from '../../src/role-times.ts';

/** F-256-T15: the words of the Summary's Roles section (roles-map.ts); what a role does is in src/keeper-duties.ts. */
export interface RolesWords {
  title: string;
  loading: string;
  failed: string;
  allFilled: string;
  role: string;
  does: string;
  reach: string;
  reachHint: string;
  reaches: Record<Reach, string>;
  outside: string;
  when: string;
  whenHint: string;
  rhythms: Record<Rhythm, string>;
  enforced: string;
  enforcedHint: string;
  enforcements: Record<Enforcement, string>;
  /** What holds it; {by} is the check. */
  heldBy: string;
  who: string;
  nobody: string;
  state: string;
  stateHint: string;
  states: Record<RoleState, string>;
  last: string;
  lastHint: string;
  /** What the last run brought; {n} is how many it found. */
  results: Record<RunResult, string>;
  since: string;
  places: string;
  /** The repairs of the last 24 hours; `dayFull` when the rest waits, with when the next may start. */
  day: string;
  /** How many of them are late looks at built steps, and where none starts. */
  looks: string;
  looksDrafts: string;
  dayFull: string;
  dayNext: string;
  read: string;
  next: string;
  nextHint: string;
  atEvent: string;
  minutes: string;
  noTime: string;
  step: string;
  stepHint: string;
  openStep: string;
  never: string;
  seen: string;
  /** Its time limit; {n} is the hours. */
  limit: string;
  limitOne: string;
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
    role: 'Role',
    does: 'What it does:',
    reach: 'Reach',
    reachHint: 'One for everything, or one for each project, machine or change',
    reaches: { solution: 'All projects', project: 'Each project', machine: 'Each machine', change: 'Each change' },
    outside: 'With what belongs to no project:',
    when: 'When',
    whenHint: 'What starts it, or how often it acts',
    rhythms: {
      event: 'At an event',
      continuous: 'All the time',
      hourly: 'Every hour',
      nightly: 'Every night',
      daily: 'Every day',
      weekly: 'Every week',
      monthly: 'Every month',
    },
    enforced: 'Enforced',
    enforcedHint: 'Whether work stops without it, or a miss becomes a finding with its date',
    enforcements: { open: 'Not built', refused: 'Refused without it', late: 'Late is a finding', no: 'Not yet' },
    heldBy: 'What refuses:',
    who: 'Who does it',
    nobody: 'Nobody yet',
    state: 'State',
    stateHint: 'Filled only when somebody does it, nothing of it is missing, and what it did was seen in its time',
    states: {
      open: 'Open',
      part: 'Part open',
      failed: 'Failed',
      stuck: 'Stuck',
      partly: 'Partly',
      unproven: 'Not proven',
      off: 'Switched off',
      unknown: 'Not known',
      late: 'Late',
      filled: 'Filled',
    },
    last: 'Last run',
    lastHint: 'The last sign of it. It counts by what it left, not by its own start or end',
    results: {
      done: 'done',
      found: 'found {n}',
      failed: 'failed',
      stuck: 'stuck',
      partly: 'partly',
      late: 'late',
      unproven: 'not proven',
      off: 'switched off',
    },
    since: 'since {when}',
    day: 'Repairs in the last 24 hours, in every project: {ran} of at most {limit}, {tokens} of at most {tokenLimit} million tokens.',
    looks: 'Late looks at built steps among them: {ran} of at most {limit}.',
    looksDrafts: 'None starts in a project with {drafts} open drafts or more.',
    dayFull: 'The rest waits for the next day.',
    dayNext: 'The next may start on {when}.',
    places:
      'At work now: {taken} of {limit} places. Coding jobs {jobs}, of which repairs {repairs} (at most {repairLimit}); reviews {reviews} (at most {reviewLimit}).',
    read: '{n} of {all} projects',
    next: 'Next run',
    nextHint: 'Its next start, for what has a time',
    atEvent: 'At an event',
    minutes: '{n} min ago',
    noTime: 'Not known',
    step: 'Step',
    stepHint: 'The step that will fill the role, or the part of it that is missing',
    openStep: 'Open the step',
    never: 'Never:',
    seen: 'How it is seen:',
    limit: 'Late after {n} hours without it.',
    limitOne: 'Late after one hour without it.',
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
    role: 'Ruolo',
    does: 'Che cosa fa:',
    reach: 'Raggio',
    reachHint: 'Uno per tutto, o uno per ogni progetto, macchina o modifica',
    reaches: {
      solution: 'Tutti i progetti',
      project: 'Ogni progetto',
      machine: 'Ogni macchina',
      change: 'Ogni modifica',
    },
    outside: 'Con quello che non è di nessun progetto:',
    when: 'Quando',
    whenHint: 'Che cosa lo fa partire, o ogni quanto agisce',
    rhythms: {
      event: 'A un evento',
      continuous: 'Sempre',
      hourly: 'Ogni ora',
      nightly: 'Ogni notte',
      daily: 'Ogni giorno',
      weekly: 'Ogni settimana',
      monthly: 'Ogni mese',
    },
    enforced: 'Obbligato',
    enforcedHint: 'Se senza il lavoro si ferma, o se un ritardo diventa un rilievo con la sua data',
    enforcements: {
      open: 'Da costruire',
      refused: 'Ferma il lavoro',
      late: 'Avvisa se tarda',
      no: 'Non ancora',
    },
    heldBy: 'Che cosa rifiuta:',
    who: 'Chi lo fa',
    nobody: 'Ancora nessuno',
    state: 'Stato',
    stateHint: 'Coperto solo se qualcuno lo fa, non ne manca una parte ed è stato visto svolto in tempo',
    states: {
      open: 'Aperto',
      part: 'Aperto in parte',
      failed: 'Non riuscito',
      stuck: 'Bloccato',
      partly: 'In parte',
      unproven: 'Non provato',
      off: 'Spento',
      unknown: 'Non noto',
      late: 'In ritardo',
      filled: 'Coperto',
    },
    last: 'Ultima volta',
    lastHint: 'L’ultimo segno. Vale quello che ha lasciato, non il suo avvio o la sua fine',
    results: {
      done: 'fatto',
      found: 'trovati {n}',
      failed: 'non riuscito',
      stuck: 'bloccato',
      partly: 'in parte',
      late: 'in ritardo',
      unproven: 'non provato',
      off: 'spento',
    },
    since: 'dal giorno {when}',
    day: 'Riparazioni nelle ultime 24 ore, in ogni progetto: {ran} su al massimo {limit}, {tokens} milioni di token su al massimo {tokenLimit}.',
    looks: 'Di queste, controlli in ritardo di passi costruiti: {ran} su al massimo {limit}.',
    looksDrafts: 'Nessuno parte in un progetto con {drafts} bozze aperte o più.',
    dayFull: 'Il resto aspetta il giorno dopo.',
    dayNext: 'La prossima può partire il {when}.',
    places:
      'Al lavoro ora: {taken} posti su {limit}. Job di codice {jobs}, di cui riparazioni {repairs} (al massimo {repairLimit}); revisioni {reviews} (al massimo {reviewLimit}).',
    read: 'letti {n} su {all}',
    next: 'Prossima',
    nextHint: 'Il prossimo avvio, per quello che ha un’ora',
    atEvent: 'A un evento',
    minutes: '{n} min fa',
    noTime: 'Non noto',
    step: 'Passo',
    stepHint: 'Il passo che coprirà il ruolo, o la parte che manca',
    openStep: 'Apri il passo',
    never: 'Mai:',
    seen: 'Come si vede:',
    limit: 'In ritardo dopo {n} ore senza.',
    limitOne: 'In ritardo dopo un’ora senza.',
    notSeen: 'Ancora niente lo vede: nessuno lo fa.',
    duties: 'Compiti',
    duty: 'Compito',
    noDuties: 'Per questo ruolo non ci sono singoli compiti in elenco.',
    noRecord: 'Non registrato',
    doers: {
      code: 'Solo codice',
      'local-model': 'Modello sul Mac',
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
