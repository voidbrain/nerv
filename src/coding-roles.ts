/** F-256-T15: who writes, reads and tries out the code, a part of the table in src/keeper-roles.ts. Plain TypeScript. */
import type { ProjectRole } from './duty-types.ts';

export const CODING_ROLES: readonly ProjectRole[] = [
  {
    id: 'coding-pilots',
    name: { en: 'Coding pilots', it: 'Piloti del codice' },
    reach: 'change',
    when: {
      rhythm: 'event',
      say: { en: 'When a step is ready and a queue has room', it: 'Quando un passo è pronto e una coda ha posto' },
    },
    held: { told: 'stall', test: 'test/stall-notices.test.ts' },
    outside: {
      en: 'It cannot happen: a job starts in one repository',
      it: 'Non può succedere: un lavoro parte in un repository',
    },
    does: { en: 'Build one step each', it: 'Costruiscono un passo ciascuno' },
    never: { en: 'Review their own work', it: 'Rivedono il proprio lavoro' },
    by: ['claude', 'codex', 'gemini'],
    seen: {
      evidence: { record: 'coding-runs' },
      how: {
        en: 'NERV finds the commit each job left, and the files it changes; ready work with no pilot is told to the owner after an hour',
        it: 'NERV trova il commit lasciato da ogni lavoro, e i file che cambia; se c’è lavoro pronto e nessun pilota, il proprietario è avvisato dopo un’ora',
      },
      noLimit: {
        en: 'They work only when a step is ready: ready work that nobody takes is told after an hour',
        it: 'Lavorano solo quando un passo è pronto: il lavoro pronto che nessuno prende è detto dopo un’ora',
      },
    },
  },
  {
    id: 'reviewer',
    name: { en: 'Reviewer', it: 'Revisore' },
    reach: 'change',
    when: {
      rhythm: 'event',
      say: {
        en: 'When a pull request opens, and at the date of each review of a project',
        it: 'Quando si apre una pull request, e alla data di ogni revisione di un progetto',
      },
    },
    outside: {
      en: 'It cannot happen: a change is in one repository',
      it: 'Non può succedere: una modifica è in un repository',
    },
    does: {
      en: "Reads another pilot's work, on another model; confirms each finding the keeper declines or closes with nothing to do",
      it: 'Legge il lavoro di un altro pilota, con un altro modello; conferma ogni rilievo che il custode respinge o chiude senza niente da fare',
    },
    never: { en: 'Changes it', it: 'Lo cambia' },
    by: ['reviewer'],
    held: { refusedBy: 'src/review-gate.ts', test: 'test/review-gate.test.ts' },
    seen: {
      evidence: { record: 'pr-reviews' },
      how: {
        en: 'Every five minutes it looks at each project. NERV records who read which commit, on which model, and the verdict; without it nothing but records of the backlog lands. The keeper reads when each review of a project was done',
        it: 'Ogni cinque minuti guarda ogni progetto. NERV registra chi ha letto quale commit, con quale modello, e il giudizio; senza, entrano solo le schede del backlog. Il custode legge quando è stata fatta ogni revisione di un progetto',
      },
      within: 1,
    },
    judges: [
      'the independent reviewer of the pull request',
      'the independent reviewer of the pull request, reading its eight lines (tools/repair-lines.mjs names a missing one)',
      'the reviewer of the pull request, who did not build it',
      'the pull request reviewer',
      'the closing reviewer',
      'the models reviewer',
      'the agent that does the work, and the reviewer after it',
      'the agent that writes the tool, and the reviewer after it',
      'the independent reviewer of the pull request that adds the setting or the weekly finding',
    ],
  },
  {
    id: 'eva-machines',
    name: { en: 'Eva machines', it: 'Macchine Eva' },
    reach: 'machine',
    when: {
      rhythm: 'event',
      say: { en: 'At every run of a tool or a job', it: 'A ogni esecuzione di uno strumento o di un lavoro' },
    },
    held: { refusedBy: 'sandbox', test: 'test/eva-runner.test.ts' },
    outside: {
      en: 'A run without a project is closed off like the others',
      it: 'Un’esecuzione senza progetto gira al chiuso come le altre',
    },
    does: { en: 'Where work runs, closed off', it: 'Dove gira il lavoro, al chiuso' },
    never: { en: 'Hold a rule', it: 'Contengono una regola' },
    by: ['code'],
    seen: {
      evidence: { record: 'eva-jobs' },
      how: {
        en: 'NERV writes a receipt with the result of each run',
        it: 'NERV scrive una ricevuta con il risultato di ogni esecuzione',
      },
      noLimit: {
        en: 'They run only what is asked: one with no end after an hour is told as stuck',
        it: 'Eseguono solo quello che è chiesto: chi non finisce dopo un’ora è detto bloccato',
      },
    },
  },
];
