/**
 * F-256-T12, F-256-T15: who does what for a project, as data: the duties, and the roles that have them
 * (src/keeper-roles.ts). The keepers look only at what this table gives to plain code, the Workshop's Summary draws it,
 * and `dutyProblems` (src/duty-problems.ts) refuses what is missing in it (test/keeper-duties.test.ts, in CI).
 * docs/design/F-256-who-does-what.md says why. Plain TypeScript.
 */
import type { Duty, FindingKind } from './duty-types.ts';

export * from './duty-types.ts';
export * from './keeper-roles.ts';

const look = (id: FindingKind, en: string, it: string): Duty => ({
  id,
  role: 'project-keeper',
  what: { en, it },
  by: 'code',
  cost: 'nothing',
  look: 'hourly',
});

export const DUTIES: readonly Duty[] = [
  look('main-ci', "main's CI is green", 'la CI di main è verde'),
  look('harness-version', 'the project is on the newest harness', 'il progetto ha l’ultima versione dell’harness'),
  look(
    'checks-off',
    'the checks a project can switch on are on',
    'i controlli che un progetto può accendere sono accesi',
  ),
  look(
    'copied-files',
    "the files copied from the harness are the harness's",
    'i file copiati dall’harness sono uguali',
  ),
  look(
    'rules-open',
    'every rule has a check or a person who judges',
    'ogni regola ha un controllo o una persona che decide',
  ),
  look('late-reviews', 'audits and reviews are done in time', 'verifiche e revisioni sono fatte in tempo'),
  look('coverage', 'test coverage is measured', 'la copertura dei test è misurata'),
  look('steps-not-closed', 'finished steps are closed', 'i passi finiti sono chiusi'),
  look(
    'real-hours',
    'closed steps have their real hours, or say why not',
    'i passi chiusi hanno le ore vere, o dicono perché no',
  ),
  look(
    'idle-prs',
    'no pull request stands still, stays red or waits for changes',
    'nessuna pull request resta ferma, resta rossa o aspetta modifiche',
  ),
  look('landing', 'the lander goes on, and what may land lands', 'il lander va avanti, e quello che può entrare entra'),
  {
    ...look(
      'queues-stopped',
      'no coding queue stands still with work that nothing will start',
      'nessuna coda di codice resta ferma con del lavoro che niente farà partire',
    ),
    only: ['nerv'],
  },
  look(
    'limits-near',
    'no limit of open pull requests is reached without a word before',
    'nessun limite di pull request aperte è raggiunto senza un avviso prima',
  ),
  look('security-alerts', 'security alerts are looked at', 'gli avvisi di sicurezza sono guardati'),
  look('folders-left', 'no finished folder stays on disk', 'nessuna cartella finita resta sul disco'),
  look(
    'branches-left',
    'no finished work of an open step stays on a side branch',
    'nessun lavoro finito di un passo aperto resta su un ramo laterale',
  ),
  look('waits-on-done', 'no step waits for something already done', 'nessun passo aspetta qualcosa che è già fatto'),
  look(
    'late-looks',
    'a built step has seven days for its look',
    'un passo costruito ha sette giorni per essere guardato',
  ),
  look(
    'too-big',
    'a step too big for one job is split the same day',
    'un passo troppo grande per un solo lavoro è diviso in giornata',
  ),
  look('finding-outcomes', 'every review finding has its outcome', 'ogni rilievo di una revisione ha il suo esito'),
  {
    ...look(
      'service-behind',
      'the service on this Mac runs the code of main',
      'il servizio su questo Mac usa il codice di main',
    ),
    only: ['coordinator', 'nerv'],
  },
  {
    ...look('job-friction', 'coding jobs have what they need', 'i lavori di codice hanno quello che serve'),
    look: 'nightly',
    only: ['nerv'],
  },
  {
    ...look(
      'approvals-open',
      'every yes of the owner has a step that carries it out',
      'ogni sì del proprietario ha un passo che lo realizza',
    ),
    role: 'researcher',
  },
  {
    ...look(
      'stray-documents',
      'no document or picture about our projects stands outside NERV and the repositories',
      'nessun documento o immagine sui nostri progetti sta fuori da NERV e dai repository',
    ),
    look: 'nightly',
    only: ['nerv'],
  },
  {
    id: 'solution-look',
    role: 'project-keeper',
    what: {
      en: 'every repository is a project, archived or left out with a reason, and somebody looks at each setting of no project',
      it: 'ogni repository è un progetto, archiviato o lasciato fuori con un motivo, e qualcuno guarda ogni impostazione di nessun progetto',
    },
    by: 'code',
    cost: 'nothing',
    look: 'daily',
  },
  {
    id: 'look-outside',
    role: 'researcher',
    what: {
      en: 'asks GitHub for similar projects and new versions, with words written beforehand, and leaves out what a backlog knows',
      it: 'chiede a GitHub progetti simili e nuove versioni, con parole scritte prima, e toglie quello che un backlog conosce già',
    },
    by: 'code',
    cost: 'nothing',
  },
  {
    id: 'judge-outside',
    role: 'researcher',
    what: {
      en: 'says of each find: worth a step, watch, or no',
      it: 'dice di ogni cosa trovata: vale un passo, da tenere d’occhio, o no',
    },
    by: 'claude',
    cost: 'subscription',
  },
  {
    id: 'keep-rules',
    role: 'project',
    what: { en: 'refuses a change that breaks a rule', it: 'rifiuta una modifica che viola una regola' },
    by: 'project-checks',
    cost: 'nothing',
  },
  {
    id: 'sort-text',
    role: 'misato',
    what: {
      en: 'reads and sorts short texts it has passed for',
      it: 'legge e ordina testi brevi, dei tipi per cui ha superato la prova',
    },
    by: 'local-model',
    cost: 'local',
  },
  {
    id: 'repair',
    role: 'coding-pilots',
    what: { en: 'repairs a finding', it: 'ripara un rilievo' },
    by: 'claude',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'reviewer',
  },
  {
    id: 'small-repair',
    role: 'coding-pilots',
    what: { en: 'does a small job', it: 'fa un lavoro piccolo' },
    by: 'codex',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'claude',
  },
  {
    id: 'second-pilot',
    role: 'coding-pilots',
    what: { en: 'does a job', it: 'fa un lavoro' },
    by: 'gemini',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'claude',
  },
  {
    id: 'finding-outcome',
    role: 'project-keeper',
    what: {
      en: 'gives a review finding its outcome: fixed, a step, declined or nothing; money, taste and risk go to the owner',
      it: 'dà a un rilievo il suo esito: riparato, un passo, respinto o niente; soldi, gusto e rischio vanno al proprietario',
    },
    by: 'claude',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'reviewer',
  },
  {
    id: 'review',
    role: 'reviewer',
    what: {
      en: "reads another agent's change, on another model",
      it: 'legge la modifica di un altro agente, con un altro modello',
    },
    by: 'reviewer',
    cost: 'subscription',
  },
  {
    id: 'decide',
    role: 'owner',
    what: {
      en: 'decides, pays, looks, tries on a real device',
      it: 'decide, paga, guarda, prova su un dispositivo vero',
    },
    by: 'owner',
    cost: 'owner',
  },
];

/** What a keeper looks at in a project. */
export const looksAt = (project: string): (Duty & { id: FindingKind; look: 'hourly' | 'nightly' })[] =>
  DUTIES.filter((d) => d.look && d.look !== 'daily' && (!d.only || d.only.includes(project))) as ReturnType<
    typeof looksAt
  >;
