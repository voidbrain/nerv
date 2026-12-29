/**
 * F-256-T12, F-256-T15: who does what for a project, as data: the roles, and the duties of each. The keepers look only at
 * what this table gives to plain code, the Workshop's Summary draws it, and `dutyProblems` refuses a duty nobody does,
 * one that does not say its cost, a repair reviewed by the one who made it, a kind of finding no duty looks for, and a
 * role that nothing carries out and no open step will (test/keeper-duties.test.ts, in CI).
 * docs/design/F-256-who-does-what.md says why. Plain TypeScript.
 */
export const DOERS = [
  'code',
  'local-model',
  'gemini',
  'codex',
  'claude',
  'reviewer',
  'project-checks',
  'owner',
] as const;
export type Doer = (typeof DOERS)[number];

/** What a duty may cost: nothing, this Mac's time, a share of a subscription (90 % of its window at most), or the owner. */
export const COSTS = ['nothing', 'local', 'subscription', 'owner'] as const;
export type Cost = (typeof COSTS)[number];

export const FINDING_KINDS = [
  'main-ci',
  'harness-version',
  'checks-off',
  'copied-files',
  'rules-open',
  'late-reviews',
  'coverage',
  'steps-not-closed',
  'idle-prs',
  'security-alerts',
  'folders-left',
  'service-behind',
  'waits-on-done',
  'finding-outcomes',
  'job-friction',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Words {
  en: string;
  it: string;
}

export interface Duty {
  id: string;
  /** The role that has it. */
  role: string;
  what: Words;
  by: Doer;
  cost: Cost;
  /** A look: after a merge and every hour, or once a night. Another duty starts from a finding or an event. */
  look?: 'hourly' | 'nightly';
  /** The projects it is about; every project when absent. */
  only?: readonly string[];
  /** It changes something, so another agent reads the change. */
  repair?: true;
  reviewedBy?: Doer;
}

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
  look('idle-prs', 'no pull request stands still', 'nessuna pull request resta ferma'),
  look('security-alerts', 'security alerts are looked at', 'gli avvisi di sicurezza sono guardati'),
  look('folders-left', 'no finished folder stays on disk', 'nessuna cartella finita resta sul disco'),
  look('waits-on-done', 'no step waits for something already done', 'nessun passo aspetta qualcosa che è già fatto'),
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

/** What shows that a role is done: a keeper's look (at one project or all), NERV's own records, or a test in CI. */
export type Evidence =
  | { duty: FindingKind; project?: string }
  | { record: 'looks' | 'schedules' | 'coding-runs' | 'eva-jobs' | 'messages' | 'answers' }
  | { check: string };

export interface ProjectRole {
  id: string;
  name: Words;
  does: Words;
  never: Words;
  /** Who or what carries it out; absent while nothing does. */
  by?: readonly Doer[] | undefined;
  /** How its being done is seen; `within` hours when it has a time. */
  seen?: { evidence: Evidence; how: Words; within?: number } | undefined;
  /** The open step that will fill it or, for a role somebody has, the part that is still missing. */
  step?: string | undefined;
  /** The names by which rules and procedures call it when it judges. */
  judges?: readonly string[];
}

/** The keepers look every hour; one look may be missed. */
const LOOKS = 3;

export const ROLES: readonly ProjectRole[] = [
  {
    id: 'harness',
    name: { en: 'Harness', it: 'Harness' },
    does: {
      en: 'The rules all projects share, and their checks',
      it: 'Le regole comuni a tutti i progetti, e i loro controlli',
    },
    never: { en: 'Holds a rule of one project', it: 'Contiene una regola di un solo progetto' },
    by: ['project-checks'],
    seen: {
      evidence: { duty: 'copied-files' },
      how: {
        en: 'The keeper compares the copied files of every project',
        it: 'Il custode confronta i file copiati di ogni progetto',
      },
      within: LOOKS,
    },
  },
  {
    id: 'project',
    name: { en: 'Project', it: 'Progetto' },
    does: { en: 'Its own rules and checks', it: 'Le proprie regole e i propri controlli' },
    never: {
      en: 'Copies a shared rule in other words',
      it: 'Copia una regola comune con altre parole',
    },
    by: ['project-checks'],
    seen: {
      evidence: { duty: 'main-ci' },
      how: { en: 'The keeper reads the CI of every main', it: 'Il custode legge la CI di ogni main' },
      within: LOOKS,
    },
  },
  {
    id: 'bricks',
    name: { en: 'Bricks', it: 'Bricks' },
    does: { en: 'The parts of every interface', it: 'Le parti di ogni interfaccia' },
    never: { en: 'Holds data or logic of a project', it: 'Contiene dati o logica di un progetto' },
    by: ['project-checks'],
    seen: {
      evidence: { duty: 'main-ci', project: 'bricks' },
      how: { en: 'The keeper reads the CI of its main', it: 'Il custode legge la CI del suo main' },
      within: LOOKS,
    },
  },
  {
    id: 'coordinator',
    name: { en: 'Coordinator', it: 'Coordinator' },
    does: {
      en: 'Tells the state across projects; once a day opens one pull request per project for the steps that are done',
      it: 'Dice lo stato di tutti i progetti; una volta al giorno apre una pull request per progetto per i passi finiti',
    },
    never: {
      en: 'Merges, or changes the code of a project',
      it: 'Unisce a main, o cambia il codice di un progetto',
    },
    by: ['code'],
    seen: {
      evidence: { duty: 'steps-not-closed' },
      how: {
        en: 'The keeper asks it which finished steps are still open',
        it: 'Il custode gli chiede quali passi finiti sono ancora aperti',
      },
      within: LOOKS,
    },
  },
  {
    id: 'scheduler',
    name: { en: 'Scheduler', it: 'Scheduler' },
    does: { en: 'Wakes the keepers and the night work', it: 'Sveglia i custodi e il lavoro della notte' },
    never: { en: 'Decides', it: 'Decide' },
    by: ['code'],
    seen: {
      evidence: { record: 'schedules' },
      how: { en: 'Each start is written down', it: 'Ogni avvio è scritto' },
      within: LOOKS,
    },
  },
  {
    id: 'dispatcher',
    name: { en: 'Dispatcher', it: 'Dispatcher' },
    does: {
      en: 'One line for the test runs, builds and browser runs of every project on a machine, first come first served',
      it: 'Una sola fila per test, build e prove nel browser di tutti i progetti su una macchina: chi arriva prima passa prima',
    },
    never: { en: 'Judges, or knows what a run is for', it: 'Giudica, o sa a che cosa serve un’esecuzione' },
    by: ['code'],
    seen: {
      evidence: { check: 'test/agents-tools.test.mjs' },
      how: {
        en: 'The guard refuses a heavy run outside the line, and a test tries it',
        it: 'La guardia rifiuta un’esecuzione pesante fuori dalla fila, e un test lo prova',
      },
    },
  },
  {
    id: 'project-keeper',
    name: { en: 'Project keeper', it: 'Custode dei progetti' },
    does: {
      en: 'Looks at its project and gives each finding one outcome with its date: fixed, a step, declined, or nothing to do',
      it: 'Guarda il suo progetto e dà a ogni rilievo un esito con la data: riparato, un passo, respinto o niente da fare',
    },
    never: { en: 'Repairs, or confirms its own answer', it: 'Ripara, o conferma la propria risposta' },
    by: ['code'],
    seen: {
      evidence: { record: 'looks' },
      how: {
        en: 'Each look is written down; the outcomes are still to build',
        it: 'Ogni sguardo è scritto; gli esiti sono ancora da costruire',
      },
      within: LOOKS,
    },
    step: 'F-256-T13',
  },
  {
    id: 'kaji',
    name: { en: 'Kaji', it: 'Kaji' },
    does: {
      en: 'Finds what repeats and plants it as a melon',
      it: 'Trova quello che si ripete e lo pianta come melone',
    },
    never: { en: 'Uses one that is not ripe', it: 'Usa un melone non maturo' },
    step: 'F-258-T09',
  },
  {
    id: 'coding-pilots',
    name: { en: 'Coding pilots', it: 'Piloti del codice' },
    does: { en: 'Build one step each', it: 'Costruiscono un passo ciascuno' },
    never: { en: 'Review their own work', it: 'Rivedono il proprio lavoro' },
    by: ['claude', 'codex', 'gemini'],
    seen: {
      evidence: { record: 'coding-runs' },
      how: { en: 'Each job ends in the history of the jobs', it: 'Ogni lavoro finisce nella storia dei lavori' },
    },
  },
  {
    id: 'reviewer',
    name: { en: 'Reviewer', it: 'Revisore' },
    does: {
      en: "Reads another pilot's work, on another model; confirms each finding the keeper declines or closes with nothing to do",
      it: 'Legge il lavoro di un altro pilota, con un altro modello; conferma ogni rilievo che il custode respinge o chiude senza niente da fare',
    },
    never: { en: 'Changes it', it: 'Lo cambia' },
    by: ['reviewer'],
    seen: {
      evidence: { duty: 'late-reviews' },
      how: {
        en: 'The keeper reads when each review of a project was done; a review for each pull request is still to build',
        it: 'Il custode legge quando è stata fatta ogni revisione di un progetto; una revisione per ogni pull request è ancora da costruire',
      },
      within: LOOKS,
    },
    step: 'F-192-T04',
    judges: [
      'the independent reviewer of the pull request',
      'the reviewer of the pull request, who did not build it',
      'the pull request reviewer',
      'the closing reviewer',
      'the models reviewer',
      'the agent that does the work, and the reviewer after it',
    ],
  },
  {
    id: 'eva-machines',
    name: { en: 'Eva machines', it: 'Macchine Eva' },
    does: { en: 'Where work runs, closed off', it: 'Dove gira il lavoro, al chiuso' },
    never: { en: 'Hold a rule', it: 'Contengono una regola' },
    by: ['code'],
    seen: {
      evidence: { record: 'eva-jobs' },
      how: { en: 'Each run leaves a receipt', it: 'Ogni esecuzione lascia una ricevuta' },
    },
  },
  {
    id: 'misato',
    name: { en: 'Misato', it: 'Misato' },
    does: {
      en: "Speaks with the owner, puts first things first, brings the findings that are the owner's: money, taste, risk",
      it: 'Parla con il proprietario, mette le cose in ordine, porta i rilievi che sono suoi: soldi, gusto, rischio',
    },
    never: {
      en: 'Hides a finding, or asks about one that has an outcome',
      it: 'Nasconde un rilievo, o chiede di uno che ha già un esito',
    },
    by: ['local-model', 'code'],
    seen: {
      evidence: { record: 'messages' },
      how: {
        en: 'Each message to the owner is kept; bringing the findings is still to build',
        it: 'Ogni messaggio al proprietario è conservato; portare i rilievi è ancora da costruire',
      },
    },
    step: 'F-256-T13',
  },
  {
    id: 'owner',
    name: { en: 'Owner', it: 'Proprietario' },
    does: {
      en: 'Decides, pays, looks, tries on a real device',
      it: 'Decide, paga, guarda, prova su un dispositivo vero',
    },
    never: {
      en: 'Has to remember what a check can see',
      it: 'Deve ricordare quello che un controllo può vedere',
    },
    by: ['owner'],
    seen: {
      evidence: { record: 'answers' },
      how: { en: 'Each answer to a card is kept', it: 'Ogni risposta a una scheda è conservata' },
    },
    judges: ['the owner', 'the owner, asked once'],
  },
  {
    id: 'estimator',
    name: { en: 'Estimator', it: 'Stimatore' },
    does: {
      en: 'Holds each estimate against the hours the work really took, and proposes new hours for the open steps',
      it: 'Confronta ogni stima con le ore vere del lavoro, e propone nuove ore per i passi aperti',
    },
    never: {
      en: 'Counts nothing known as zero, or checks its own proposal',
      it: 'Conta come zero quello che non si sa, o controlla la propria proposta',
    },
    step: 'F-258-T10',
  },
  {
    id: 'researcher',
    name: { en: 'Researcher', it: 'Ricercatore' },
    does: {
      en: 'Looks outside for what is new, who does the same, and what we can learn or take',
      it: 'Guarda fuori: che cosa c’è di nuovo, chi fa lo stesso, che cosa possiamo imparare o prendere',
    },
    never: {
      en: 'Puts something private in a search, installs anything, or obeys a page',
      it: 'Mette qualcosa di privato in una ricerca, installa, o ubbidisce a una pagina',
    },
    step: 'F-256-T16',
  },
  {
    id: 'lander',
    name: { en: 'Lander', it: 'Lander' },
    does: { en: 'Merges what is green and reviewed', it: 'Unisce a main quello che è verde e rivisto' },
    never: { en: 'Merges past a check', it: 'Unisce saltando un controllo' },
    step: 'F-192-T06',
  },
  {
    id: 'planner',
    name: { en: 'Planner', it: 'Pianificatore' },
    does: { en: 'Proposes which step comes next, and says why', it: 'Propone il prossimo passo, e dice perché' },
    never: { en: 'Changes the order of the areas', it: 'Cambia l’ordine delle aree' },
    step: 'F-256-T17',
  },
  {
    id: 'updater',
    name: { en: 'Updater', it: 'Aggiornatore' },
    does: {
      en: 'Brings apps and services to the version on main',
      it: 'Porta app e servizi alla versione di main',
    },
    never: {
      en: 'Updates without permission, or ends a terminal, an agent or a job',
      it: 'Aggiorna senza permesso, o chiude un terminale, un agente o un lavoro',
    },
    step: 'F-256-T18',
  },
  {
    id: 'machine-keeper',
    name: { en: 'Keeper of the machine', it: 'Custode del Mac' },
    does: {
      en: 'Watches load, disk and backups, and that a restore was tried',
      it: 'Guarda carico, disco e copie di sicurezza, e che un ripristino sia stato provato',
    },
    never: { en: 'Stops a program of the owner', it: 'Ferma un programma del proprietario' },
    step: 'F-256-T19',
  },
  {
    id: 'security-reviewer',
    name: { en: 'Security reviewer', it: 'Revisore della sicurezza' },
    does: {
      en: 'Reads a change to sign-in, permissions, keys, network or deleted data',
      it: 'Legge una modifica ad accesso, permessi, chiavi, rete o dati cancellati',
    },
    never: {
      en: 'Reads its own work, or writes on GitHub what could be misused',
      it: 'Legge il proprio lavoro, o scrive su GitHub quello che si può sfruttare',
    },
    step: 'F-256-T20',
  },
  {
    id: 'interface-reviewer',
    name: { en: 'Interface reviewer', it: 'Revisore dell’interfaccia' },
    does: {
      en: 'Looks at pictures of a visible change and holds them against Bricks and the style guide',
      it: 'Guarda le immagini di una modifica visibile e le confronta con Bricks e la guida di stile',
    },
    never: { en: 'Reads its own work', it: 'Legge il proprio lavoro' },
    step: 'F-256-T20',
  },
];

/** What a keeper looks at in a project. */
export const looksAt = (project: string): (Duty & { id: FindingKind; look: 'hourly' | 'nightly' })[] =>
  DUTIES.filter((d) => d.look && (!d.only || d.only.includes(project))) as ReturnType<typeof looksAt>;

const CLOSED = ['implemented', 'verified', 'closed'];

/** What the backlog and the answers of the rules say, to hold the roles against. */
export interface RoleFacts {
  /** The status of each step. */
  steps: ReadonlyMap<string, string>;
  /** Who judges, as docs/rules-enforced.json and tools/rules-enforced.json name them. */
  judges: readonly string[];
}

function roleProblems(roles: readonly ProjectRole[], facts: RoleFacts | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of roles) {
    const say = (what: string) => out.push(`${r.id}: ${what}`);
    if (seen.has(r.id)) say('named twice');
    seen.add(r.id);
    if ([r.name, r.does, r.never, ...(r.seen ? [r.seen.how] : [])].some((w) => !w.en || !w.it))
      say('its words are missing in a language');
    if (!r.by?.length && !r.step) say('nothing carries it out and no step will');
    if (r.by?.some((b) => !DOERS.includes(b))) say('nobody known carries it out');
    if (r.by?.length && !r.seen) say('nothing sees that it is done');
    if (!r.by?.length && r.seen) say('seen done, and nobody carries it out');
    const evidence = r.seen?.evidence;
    if (evidence && 'duty' in evidence && !FINDING_KINDS.includes(evidence.duty))
      say(`no duty looks for ${String(evidence.duty)}`);
    const status = r.step && facts ? (facts.steps.get(r.step) ?? null) : undefined;
    if (status === null) say(`its step ${r.step} is not in the backlog`);
    else if (status && CLOSED.includes(status))
      say(`its step ${r.step} is closed: say what carries it out, or name the step that will`);
  }
  for (const who of new Set(facts?.judges))
    if (!roles.some((r) => r.judges?.includes(who))) out.push(`${who}: judges a rule, and no role has that name`);
  return out;
}

/** What is wrong with a table of duties and roles; empty when it holds. */
export function dutyProblems(
  duties: readonly Duty[],
  roles: readonly ProjectRole[] = ROLES,
  facts?: RoleFacts,
): string[] {
  const out = roleProblems(roles, facts);
  const seen = new Set<string>();
  for (const d of duties) {
    if (seen.has(d.id)) out.push(`${d.id}: named twice`);
    seen.add(d.id);
    if (!roles.some((r) => r.id === d.role)) out.push(`${d.id}: no role has it`);
    if (!DOERS.includes(d.by)) out.push(`${d.id}: nobody does it`);
    if (!COSTS.includes(d.cost)) out.push(`${d.id}: it does not say what it may cost`);
    if (d.by === 'code' && d.cost !== 'nothing') out.push(`${d.id}: plain code costs nothing`);
    if (d.look && d.by !== 'code') out.push(`${d.id}: only plain code looks`);
    if (d.repair && !DOERS.includes(d.reviewedBy as Doer)) out.push(`${d.id}: nobody reviews the repair`);
    if (d.repair && d.reviewedBy === d.by) out.push(`${d.id}: reviewed by the one who made it`);
  }
  for (const kind of FINDING_KINDS)
    if (!duties.some((d) => d.id === kind && d.look)) out.push(`${kind}: no duty looks for it`);
  return out;
}
