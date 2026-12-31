import type { Behind, ProcedureCounts, RuleProblem } from '../../src/rules-view.ts';

/** F-256-T14: the words of the Summary's rules map (rules-map.ts). */
export interface RulesWords {
  title: string;
  loading: string;
  failed: string;
  none: string;
  allGreen: string;
  notGreen: string;
  notCounted: string;
  green: string;
  problems: Record<RuleProblem, string>;
  /** The columns: each head and what it counts. */
  project: string;
  state: string;
  rules: string;
  counts: Record<'open' | 'check' | 'judgement' | 'text', { label: string; hint: string }>;
  procedures: string;
  procedureCounts: string;
  /** Follows the counts when a check of the harness has no tool in the project. */
  procedureAway: string;
  proceduresNone: string;
  ci: string;
  ciHint: string;
  ciGreen: string;
  ciRed: string;
  ciUnknown: string;
  read: string;
  readHint: string;
  minutes: string;
  noTime: string;
  /** The panel of a project. */
  readAt: string;
  notRead: string;
  rule: string;
  kind: string;
  behind: string;
  page: string;
  kinds: Record<Behind, string>;
  /** The keeper's findings in a project's panel. */
  finding: string;
  since: string;
  /** Before the looks the keeper did not make. */
  keeperUnread: string;
  keeperNone: string;
}

export const RULES_WORDS: Record<'en' | 'it', RulesWords> = {
  en: {
    title: 'Rules',
    loading: 'Reading the rules of every project…',
    failed: 'The rules could not be read.',
    none: 'The live index names no project.',
    allGreen: 'All green: every rule of every project has a check or a person who decides.',
    notGreen: 'Projects not green: {n} of {all}.',
    notCounted: 'Projects whose procedure pages are not counted yet: {n}.',
    green: 'Green',
    problems: {
      unread: 'Not read',
      open: 'Open: {n}',
      uncounted: 'Procedures not counted',
      'ci-red': 'CI red',
      'ci-unknown': 'CI not known',
      old: 'Old reading',
      found: 'Keeper found: {n}',
      'keeper-unread': 'Keeper has not read all',
    },
    project: 'Project',
    state: 'State',
    rules: 'Rules',
    counts: {
      open: { label: 'Open', hint: 'Rules that wait for a step, or that nothing stands behind' },
      check: { label: 'Checked', hint: 'Rules a check refuses to break' },
      judgement: { label: 'Judged', hint: 'Rules no machine can decide: a person does' },
      text: { label: 'No rule', hint: 'Lines that say a fact, so there is nothing to break' },
    },
    procedures: 'Procedures',
    procedureCounts: '{check} checked, {judgement} judged, {open} open',
    procedureAway: ', {away} with a tool this project does not have',
    proceduresNone: 'Not counted yet',
    ci: 'CI of main',
    ciHint: 'The last run on main, which runs the checks',
    ciGreen: 'Green',
    ciRed: 'Red',
    ciUnknown: 'Not known',
    read: 'Read',
    readHint: 'When the live index last read the project',
    minutes: '{n} min ago',
    noTime: 'Not known',
    readAt: 'Main at commit {commit}, read {time}. The CI of the project proves its checks.',
    notRead: 'Not read:',
    rule: 'Rule',
    kind: 'Kind',
    behind: 'What stands behind it',
    page: 'Page',
    kinds: {
      open: 'Open step',
      none: 'Nothing',
      check: 'Check',
      judgement: 'A person decides',
      text: 'No rule',
    },
    finding: 'What the keeper found',
    since: 'Since',
    keeperUnread: 'The keeper has not read whether:',
    keeperNone: 'The keeper has not looked at this project.',
  },
  it: {
    title: 'Regole',
    loading: 'Leggo le regole di ogni progetto…',
    failed: 'Non è stato possibile leggere le regole.',
    none: 'Il live index non nomina nessun progetto.',
    allGreen: 'Tutto verde: ogni regola di ogni progetto ha un controllo o una persona che decide.',
    notGreen: 'Progetti non verdi: {n} su {all}.',
    notCounted: 'Progetti con le pagine di procedura non ancora contate: {n}.',
    green: 'Verde',
    problems: {
      unread: 'Non letto',
      open: 'Aperte: {n}',
      uncounted: 'Procedure non contate',
      'ci-red': 'CI rossa',
      'ci-unknown': 'CI non nota',
      old: 'Lettura vecchia',
      found: 'Il custode ha trovato: {n}',
      'keeper-unread': 'Il custode non ha letto tutto',
    },
    project: 'Progetto',
    state: 'Stato',
    rules: 'Regole',
    counts: {
      open: { label: 'Aperte', hint: 'Regole che aspettano un passo, o con niente dietro' },
      check: { label: 'Controllate', hint: 'Regole che un controllo non lascia violare' },
      judgement: { label: 'Giudicate', hint: 'Regole che nessuna macchina può decidere: decide una persona' },
      text: { label: 'Non regole', hint: 'Righe che dicono un fatto: non c’è niente da violare' },
    },
    procedures: 'Procedure',
    procedureCounts: '{check} controllate, {judgement} giudicate, {open} aperte',
    procedureAway: ', {away} con uno strumento che questo progetto non ha',
    proceduresNone: 'Non ancora contate',
    ci: 'CI di main',
    ciHint: 'L’ultima esecuzione su main, che esegue i controlli',
    ciGreen: 'Verde',
    ciRed: 'Rossa',
    ciUnknown: 'Non nota',
    read: 'Letto',
    readHint: 'Quando il live index ha letto il progetto l’ultima volta',
    minutes: '{n} min fa',
    noTime: 'Non noto',
    readAt: 'Main al commit {commit}, letto {time}. La CI del progetto prova i suoi controlli.',
    notRead: 'Non letto:',
    rule: 'Regola',
    kind: 'Tipo',
    behind: 'Che cosa c’è dietro',
    page: 'Pagina',
    kinds: {
      open: 'Passo aperto',
      none: 'Niente',
      check: 'Controllo',
      judgement: 'Decide una persona',
      text: 'Non è una regola',
    },
    finding: 'Che cosa ha trovato il custode',
    since: 'Da',
    keeperUnread: 'Il custode non ha letto se:',
    keeperNone: 'Il custode non ha guardato questo progetto.',
  },
};

/** How many instructions of a project have what behind them, in words. */
export const proceduresText = (w: RulesWords, c: ProcedureCounts): string =>
  (w.procedureCounts + (c.away ? w.procedureAway : ''))
    .replace('{check}', String(c.check))
    .replace('{judgement}', String(c.judgement))
    .replace('{open}', String(c.open + c.none))
    .replace('{away}', String(c.away));

export const rulesTitle = (language: 'en' | 'it'): string => RULES_WORDS[language].title;
