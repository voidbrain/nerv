import type { LookWhy, NextWhy } from '../../src/planner.ts';

/** F-256-T17: the words of the Order tab's proposals (planner-panel.ts). Each reason is one line. */
export interface PlannerWords {
  title: string;
  what: string;
  loading: string;
  failed: string;
  none: string;
  late: string;
  made: string;
  nothingNext: string;
  nothingLook: string;
  next: string;
  look: string;
  item: string;
  why: string;
  hours: string;
  step: string;
  open: string;
  more: string;
  room: string;
  left: string;
  full: string;
  until: string;
  unmeasured: string;
  unread: string;
  usage: string;
  findings: string;
  findingsOf: string;
  unlisted: string;
  reasons: Record<NextWhy | LookWhy, string>;
}

export const PLANNER_WORDS: Record<'en' | 'it', PlannerWords> = {
  en: {
    title: 'What comes next',
    what: 'Proposals from today’s facts. The order of the areas stays yours.',
    loading: 'Reading the proposals…',
    failed: 'The proposals could not be read.',
    none: 'No proposals yet: NERV makes them once an hour.',
    late: 'These proposals are old: the last round did not come through.',
    made: 'Made {when}',
    nothingNext: 'Nothing is free to start now.',
    nothingLook: 'Nothing stands still.',
    next: 'Next steps',
    look: 'Needs a look',
    item: 'What',
    why: 'Why',
    hours: 'Hours left',
    step: 'Step',
    open: 'Open the step',
    more: '{n} more like this',
    room: 'Room on the subscriptions:',
    left: '{name} {n}% left',
    full: '{name} full',
    until: 'until {when}',
    unmeasured: '{name} not measured',
    unread: 'Made without what could not be read: {names}.',
    usage: 'the use of the subscriptions',
    findings: 'what is found in the projects',
    findingsOf: 'what is found in {name}',
    unlisted: 'A step without a title in the live index',
    reasons: {
      repair: 'Broken: a repair is waiting for a queue since {since}',
      bug: 'Repairs something that is broken',
      begun: 'Begun and not finished, last touched {since}',
      record: 'Half done: {n} of {of} steps are finished',
      new: 'New work, next in the area {area}',
      stopped: 'The repair failed twice and stopped on {since}',
      'wait-over': 'What it waited for is done',
      still: 'Begun, and nobody touched it since {since}',
      'waits-for-owner': '{n} waiting for it, and it is yours to do',
      'waits-for-nobody': '{n} waiting for it, and nobody works on it',
      approval: 'You said yes, and no step carries it out',
      repository: 'A repository on no project list',
    },
  },
  it: {
    title: 'Cosa viene dopo',
    what: 'Proposte dai fatti di oggi. L’ordine delle aree resta tuo.',
    loading: 'Lettura delle proposte…',
    failed: 'Le proposte non si possono leggere.',
    none: 'Ancora nessuna proposta: NERV le fa una volta all’ora.',
    late: 'Queste proposte sono vecchie: l’ultimo giro non è riuscito.',
    made: 'Fatte {when}',
    nothingNext: 'Niente è libero per partire adesso.',
    nothingLook: 'Niente è fermo.',
    next: 'Prossimi passi',
    look: 'Da guardare',
    item: 'Cosa',
    why: 'Perché',
    hours: 'Ore rimaste',
    step: 'Passo',
    open: 'Apri il passo',
    more: 'altri {n} come questo',
    room: 'Spazio negli abbonamenti:',
    left: '{name} {n}% rimasto',
    full: '{name} pieno',
    until: 'fino al {when}',
    unmeasured: '{name} non misurato',
    unread: 'Fatte senza quello che non si è potuto leggere: {names}.',
    usage: 'l’uso degli abbonamenti',
    findings: 'quanto trovato nei progetti',
    findingsOf: 'quanto trovato in {name}',
    unlisted: 'Un passo senza titolo nel live index',
    reasons: {
      repair: 'Rotto: una riparazione aspetta una coda dal {since}',
      bug: 'Ripara qualcosa di rotto',
      begun: 'Iniziato e non finito, toccato l’ultima volta il {since}',
      record: 'A metà: {n} passi su {of} sono finiti',
      new: 'Lavoro nuovo, il prossimo dell’area {area}',
      stopped: 'La riparazione è fallita due volte e si è fermata il {since}',
      'wait-over': 'Quello che aspettava è fatto',
      still: 'Iniziato, e nessuno lo tocca dal {since}',
      'waits-for-owner': '{n} in attesa di questo, e tocca a te',
      'waits-for-nobody': '{n} in attesa di questo, e nessuno ci lavora',
      approval: 'Hai detto sì, e nessun passo lo realizza',
      repository: 'Un repository in nessun elenco di progetti',
    },
  },
};
