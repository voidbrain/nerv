/**
 * F-256-T15: the roles, one table: what each does and never does, how far it reaches, when it acts, what enforces it, who
 * carries it out and how that is seen, or the open step that will. src/duty-problems.ts refuses a role that leaves one
 * out. Plain TypeScript.
 */
import { CODING_ROLES } from './coding-roles.ts';
import type { ProjectRole } from './duty-types.ts';
import { ESTIMATE_WITHIN_HOURS } from './estimate-state.ts';
import { RESEARCH_WITHIN_HOURS } from './research-state.ts';

/** The keepers look every hour; one look may be missed. */
const LOOKS = 3;

export const ROLES: readonly ProjectRole[] = [
  {
    id: 'harness',
    name: { en: 'Harness', it: 'Harness' },
    reach: 'solution',
    when: {
      rhythm: 'event',
      say: {
        en: 'When a new version comes out; its checks run at every change',
        it: 'Quando esce una nuova versione; i suoi controlli girano a ogni modifica',
      },
    },
    held: { refusedBy: 'check:rules', test: 'test/roles-enforced.test.mjs' },
    outside: {
      en: 'What no project has yet is still a rule here; a new project takes it with the harness',
      it: 'Quello che non è di un progetto resta qui come regola; un progetto nuovo lo prende con l’harness',
    },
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
    reach: 'project',
    when: {
      rhythm: 'event',
      say: {
        en: 'At every pull request, before it can land',
        it: 'A ogni pull request, prima che possa entrare in main',
      },
    },
    held: { refusedBy: 'CI', test: 'test/rules-boundaries.test.mjs' },
    outside: {
      en: 'It cannot happen: these are the rules of one project',
      it: 'Non può succedere: sono le regole di un progetto',
    },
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
    reach: 'solution',
    when: {
      rhythm: 'event',
      say: {
        en: 'When a new version comes out, and at every change of an interface',
        it: 'Quando esce una nuova versione, e a ogni modifica di un’interfaccia',
      },
    },
    held: { refusedBy: 'check:conventions', test: 'test/roles-enforced.test.mjs' },
    outside: {
      en: 'A part no project uses yet waits here',
      it: 'Una parte che nessun progetto usa ancora aspetta qui',
    },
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
    reach: 'solution',
    when: {
      rhythm: 'daily',
      say: {
        en: 'It answers at any time; the finished steps are closed once a day',
        it: 'Risponde sempre; i passi finiti sono chiusi una volta al giorno',
      },
    },
    outside: {
      en: 'It keeps ideas without a project; a repository out of its list is not read',
      it: 'Tiene le idee senza progetto; un repository fuori dal suo elenco non è letto',
    },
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
    reach: 'solution',
    when: {
      rhythm: 'continuous',
      say: { en: 'It looks every few minutes at what is due', it: 'Guarda ogni pochi minuti che cosa deve partire' },
    },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    outside: {
      en: 'A job without a project runs at its time like the others',
      it: 'Un lavoro senza progetto parte alla sua ora come gli altri',
    },
    does: { en: 'Wakes the keepers and the night work', it: 'Sveglia i custodi e il lavoro della notte' },
    never: { en: 'Decides', it: 'Decide' },
    by: ['code'],
    seen: {
      evidence: { record: 'schedules' },
      how: {
        en: 'Each start is written down, and the stall watch tells the owner when the starts stop',
        it: 'Ogni avvio è scritto, e il controllo dei blocchi avvisa il proprietario se gli avvii si fermano',
      },
      within: LOOKS,
    },
    // Still missing until the look from outside has run once: NERV itself down stops the stall watch too.
    step: 'F-256-T30',
  },
  {
    id: 'silent-look',
    name: { en: 'Look from outside', it: 'Sguardo da fuori' },
    reach: 'solution',
    when: {
      rhythm: 'hourly',
      say: {
        en: 'Every hour, from a timer of the Mac or of Windows, not from NERV',
        it: 'Ogni ora, da un timer del Mac o di Windows, non da NERV',
      },
    },
    held: { told: 'stall', test: 'test/silent-look.test.ts' },
    outside: {
      en: 'It reads the base of NERV and asks NERV if it answers, so no project is outside it',
      it: 'Legge la base di NERV e chiede a NERV se risponde, quindi nessun progetto resta fuori',
    },
    does: {
      en: 'Says when NERV did no round for an hour, with a message on that machine, so a stopped NERV never looks like a quiet day',
      it: 'Dice quando NERV non ha fatto nessun giro per un’ora, con un messaggio su quella macchina, così un NERV fermo non sembra un giorno tranquillo',
    },
    never: { en: 'Starts or repairs anything', it: 'Avvia o ripara qualcosa' },
    by: ['code'],
    seen: {
      evidence: { record: 'silent-look' },
      how: {
        en: 'Each run keeps its time beside the base, and the stall watch tells the owner when the runs stop',
        it: 'Ogni esecuzione conserva l’ora accanto alla base, e il controllo dei blocchi avvisa il proprietario se si fermano',
      },
      within: LOOKS,
    },
  },
  {
    id: 'dispatcher',
    name: { en: 'Dispatcher', it: 'Dispatcher' },
    reach: 'machine',
    when: { rhythm: 'event', say: { en: 'At every heavy run', it: 'A ogni esecuzione pesante' } },
    held: { refusedBy: 'tools/guard.mjs', test: 'test/roles-enforced.test.mjs' },
    outside: {
      en: 'It asks nobody for a project: every run waits in the line',
      it: 'Non chiede il progetto a nessuno: ogni esecuzione aspetta in fila',
    },
    does: {
      en: 'One line for the test runs, builds and browser runs of every project on a machine, first come first served',
      it: 'Una sola fila per test, build e prove nel browser di tutti i progetti su una macchina: chi arriva prima passa prima',
    },
    never: { en: 'Judges, or knows what a run is for', it: 'Giudica, o sa a che cosa serve un’esecuzione' },
    by: ['code'],
    seen: {
      evidence: { check: 'test/roles-enforced.test.mjs' },
      how: {
        en: 'The guard refuses a heavy run outside the line, and a test tries it',
        it: 'La guardia rifiuta un’esecuzione pesante fuori dalla fila, e un test lo prova',
      },
      within: LOOKS,
    },
  },
  {
    id: 'project-keeper',
    name: { en: 'Project keeper', it: 'Custode dei progetti' },
    reach: 'project',
    when: {
      rhythm: 'hourly',
      say: {
        en: 'Every hour and after each merge; the count of the jobs at night',
        it: 'Ogni ora e dopo ogni merge; il conto dei lavori di notte',
      },
    },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    outside: {
      en: 'Once a day it names the repositories and settings of no project, and Misato asks about them once',
      it: 'Una volta al giorno nomina i repository e le impostazioni di nessun progetto, e Misato ne chiede una volta',
    },
    does: {
      en: 'Looks at its project and gives each finding one outcome with its date: fixed, a step, declined, or nothing to do',
      it: 'Guarda il suo progetto e dà a ogni rilievo un esito con la data: riparato, un passo, respinto o niente da fare',
    },
    never: { en: 'Repairs, or confirms its own answer', it: 'Ripara, o conferma la propria risposta' },
    by: ['code'],
    seen: {
      evidence: { record: 'looks' },
      how: {
        en: 'Each look is written down with the commit it read, and each finding has an outcome with its proof',
        it: 'Ogni sguardo è scritto con il commit che ha letto, e ogni rilievo ha un esito con la prova',
      },
      within: LOOKS,
    },
    // Still missing until the look from outside has run once: NERV itself down is seen from outside it.
    step: 'F-256-T30',
  },
  {
    id: 'kaji',
    name: { en: 'Kaji', it: 'Kaji' },
    reach: 'solution',
    when: {
      rhythm: 'weekly',
      say: {
        en: 'Once a week, after the count of what jobs repeat',
        it: 'Una volta a settimana, dopo il conto di quello che i lavori ripetono',
      },
    },
    outside: {
      en: 'To build: what repeats outside a project becomes a melon for all',
      it: 'Da costruire: quello che si ripete fuori da un progetto diventa un melone per tutti',
    },
    does: {
      en: 'Finds what repeats and plants it as a melon',
      it: 'Trova quello che si ripete e lo pianta come melone',
    },
    never: { en: 'Uses one that is not ripe', it: 'Usa un melone non maturo' },
    step: 'F-258-T09',
  },
  ...CODING_ROLES,
  {
    id: 'misato',
    name: { en: 'Misato', it: 'Misato' },
    reach: 'solution',
    when: {
      rhythm: 'event',
      say: {
        en: 'When the owner writes, at the time of a brief, and once a day with the findings',
        it: 'Quando il proprietario scrive, all’ora di un riassunto, e una volta al giorno con i rilievi',
      },
    },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    outside: {
      en: 'She answers the owner about anything, with or without a project',
      it: 'Risponde al proprietario su tutto, con o senza un progetto',
    },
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
        en: 'Each message to the owner is kept; a question of a finding not brought within a day is late',
        it: 'Ogni messaggio al proprietario è conservato; la domanda di un rilievo non portata entro un giorno è in ritardo',
      },
      noLimit: {
        en: 'She speaks when the owner writes; an answer that does not come he sees himself',
        it: 'Parla quando il proprietario scrive; una risposta che non arriva la vede lui',
      },
    },
    // Still missing: what the owner answers becomes the finding's outcome.
    step: 'F-256-T27',
  },
  {
    id: 'owner',
    name: { en: 'Owner', it: 'Proprietario' },
    reach: 'solution',
    when: {
      rhythm: 'event',
      say: { en: 'When a card or a finding asks him', it: 'Quando una scheda o un rilievo lo chiede' },
    },
    held: { refusedBy: 'approval', test: 'test/ledger.test.ts' },
    outside: { en: 'He decides whether an idea becomes a project', it: 'Decide se un’idea diventa un progetto' },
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
      noLimit: {
        en: 'He answers when he likes: what waits for him stays in his inbox',
        it: 'Risponde quando vuole: quello che lo aspetta resta nella sua posta',
      },
    },
    judges: ['the owner', 'the owner, asked once'],
  },
  {
    id: 'estimator',
    name: { en: 'Estimator', it: 'Stimatore' },
    reach: 'solution',
    when: {
      rhythm: 'weekly',
      say: {
        en: 'Once a week, on Monday before the day starts',
        it: 'Una volta a settimana, il lunedì prima che inizi la giornata',
      },
    },
    outside: {
      en: 'To build: an idea has no samples, so it uses similar steps of all projects and says so',
      it: 'Da costruire: un’idea non ha esempi, quindi usa passi simili di tutti i progetti e lo dice',
    },
    does: {
      en: 'Holds each estimate against the hours the work really took, and proposes new hours for the open steps',
      it: 'Confronta ogni stima con le ore vere del lavoro, e propone nuove ore per i passi aperti',
    },
    never: {
      en: 'Counts nothing known as zero, checks its own proposal, or writes the first new hours of a project',
      it: 'Conta come zero quello che non si sa, controlla la propria proposta, o scrive le prime ore nuove di un progetto',
    },
    held: { told: 'stall', test: 'test/estimator.test.ts' },
    by: ['code'],
    seen: {
      evidence: { record: 'new-hours' },
      how: {
        en: 'Each week leaves a dated proposal made from commits that exist; code can make it again and compare',
        it: 'Ogni settimana lascia una proposta con la data, fatta da commit che esistono; il codice può rifarla e confrontare',
      },
      within: ESTIMATE_WITHIN_HOURS,
    },
    step: 'F-258-T10',
  },
  {
    id: 'researcher',
    name: { en: 'Researcher', it: 'Ricercatore' },
    reach: 'solution',
    when: {
      rhythm: 'monthly',
      say: {
        en: 'Once a month for each project, one project a day at most, when the owner has switched it on',
        it: 'Una volta al mese per ogni progetto, al massimo un progetto al giorno, se il proprietario lo ha acceso',
      },
    },
    held: { told: 'stall', test: 'test/researcher.test.ts' },
    outside: {
      en: 'To build: a find that fits no project goes to the ideas of the solution',
      it: 'Da costruire: una scoperta senza progetto va tra le idee della soluzione',
    },
    does: {
      en: 'Looks outside for what is new, who does the same, and what we can learn or take',
      it: 'Guarda fuori: che cosa c’è di nuovo, chi fa lo stesso, che cosa possiamo imparare o prendere',
    },
    never: {
      en: 'Puts something private in a search, installs anything, or obeys a page',
      it: 'Mette qualcosa di privato in una ricerca, installa, o ubbidisce a una pagina',
    },
    by: ['code', 'claude'],
    seen: {
      evidence: { record: 'research' },
      how: {
        en: 'Each round leaves a dated note with what GitHub showed; bringing the finds into their project is still to build',
        it: 'Ogni giro lascia una nota con la data e quello che GitHub ha mostrato; portare le novità nel loro progetto è ancora da costruire',
      },
      within: RESEARCH_WITHIN_HOURS,
    },
    step: 'F-256-T21',
  },
  {
    id: 'lander',
    name: { en: 'Lander', it: 'Lander' },
    reach: 'project',
    when: {
      rhythm: 'event',
      say: { en: 'When a pull request is green and reviewed', it: 'Quando una pull request è verde e rivista' },
    },
    outside: {
      en: 'It cannot happen: a pull request is in one repository',
      it: 'Non può succedere: una pull request è in un repository',
    },
    does: { en: 'Merges what is green and reviewed', it: 'Unisce a main quello che è verde e rivisto' },
    never: { en: 'Merges past a check', it: 'Unisce saltando un controllo' },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    by: ['code'],
    seen: {
      evidence: { record: 'landings' },
      how: {
        en: 'Every five minutes it looks at each project; a landing counts once the main branch holds its commit',
        it: 'Ogni cinque minuti guarda ogni progetto; un’unione conta quando main contiene il suo commit',
      },
      within: 1,
    },
  },
  {
    id: 'planner',
    name: { en: 'Planner', it: 'Pianificatore' },
    reach: 'solution',
    when: {
      rhythm: 'hourly',
      say: { en: 'Every hour', it: 'Ogni ora' },
    },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    outside: {
      en: 'Names a yes without a step and a repository of no project; ideas without a project are still to come',
      it: 'Nomina un sì senza un passo e un repository di nessun progetto; le idee senza progetto devono ancora arrivare',
    },
    does: { en: 'Proposes which step comes next, and says why', it: 'Propone il prossimo passo, e dice perché' },
    never: { en: 'Changes the order of the areas', it: 'Cambia l’ordine delle aree' },
    by: ['code'],
    seen: {
      evidence: { record: 'plans' },
      how: {
        en: 'The newest proposals are kept with their time and their steps',
        it: 'Le proposte più recenti sono conservate con l’ora e i passi',
      },
      within: LOOKS,
    },
    // Still missing: ideas without a project.
    step: 'F-256-T33',
  },
  {
    id: 'updater',
    name: { en: 'Updater', it: 'Aggiornatore' },
    reach: 'machine',
    when: {
      rhythm: 'hourly',
      say: {
        en: 'It looks every hour and updates only in a quiet moment',
        it: 'Guarda ogni ora e aggiorna solo in un momento tranquillo',
      },
    },
    outside: {
      en: 'What runs there and no project builds is not updated',
      it: 'Quello che gira lì e nessun progetto costruisce non è aggiornato',
    },
    does: {
      en: 'Brings apps and services to the version on main',
      it: 'Porta app e servizi alla versione di main',
    },
    never: {
      en: 'Updates without permission, or ends a terminal, an agent or a job',
      it: 'Aggiorna senza permesso, o chiude un terminale, un agente o un lavoro',
    },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    by: ['code'],
    seen: {
      evidence: { record: 'versions' },
      how: {
        en: 'Each look keeps the commit that runs and the one on main; after an update it reads the pages again',
        it: 'Ogni controllo conserva il commit in uso e quello su main; dopo un aggiornamento rilegge le pagine',
      },
      within: LOOKS,
    },
  },
  {
    id: 'machine-keeper',
    name: { en: 'Keeper of the machine', it: 'Custode del Mac' },
    reach: 'machine',
    when: {
      rhythm: 'hourly',
      say: {
        en: 'Every hour; once a month whether a restore was tried',
        it: 'Ogni ora; una volta al mese se un ripristino è stato provato',
      },
    },
    outside: {
      en: 'It looks at the whole machine, whatever project fills it',
      it: 'Guarda tutta la macchina, qualunque progetto la occupi',
    },
    does: {
      en: 'Watches load, disk and backups, and that a restore was tried',
      it: 'Guarda carico, disco e copie di sicurezza, e che un ripristino sia stato provato',
    },
    never: { en: 'Stops a program of the owner', it: 'Ferma un programma del proprietario' },
    held: { told: 'stall', test: 'test/role-times.test.ts' },
    by: ['code'],
    seen: {
      evidence: { record: 'machines' },
      how: {
        en: 'Each reading keeps what it read, and code looks again whether that is still there',
        it: 'Ogni lettura conserva quello che ha letto, e il codice ricontrolla che ci sia ancora',
      },
      within: LOOKS,
    },
    // Another base does not tell its backups yet.
    step: 'F-256-T31',
  },
  {
    id: 'security-reviewer',
    name: { en: 'Security reviewer', it: 'Revisore della sicurezza' },
    reach: 'change',
    when: {
      rhythm: 'event',
      say: {
        en: 'When a change of that kind opens; once a month for what is outside a change',
        it: 'Quando si apre una modifica di quel tipo; una volta al mese per quello che è fuori da una modifica',
      },
    },
    outside: {
      en: 'To build: keys, sign-ins and GitHub settings outside a change get a look from time to time',
      it: 'Da costruire: chiavi, accessi e impostazioni di GitHub fuori da una modifica sono guardati ogni tanto',
    },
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
    reach: 'change',
    when: {
      rhythm: 'event',
      say: {
        en: 'When a visible change opens; once a month across the projects',
        it: 'Quando si apre una modifica visibile; una volta al mese tra i progetti',
      },
    },
    outside: {
      en: 'To build: whether the projects still look alike gets a look from time to time',
      it: 'Da costruire: se i progetti si somigliano ancora è guardato ogni tanto',
    },
    does: {
      en: 'Looks at pictures of a visible change and holds them against Bricks and the style guide',
      it: 'Guarda le immagini di una modifica visibile e le confronta con Bricks e la guida di stile',
    },
    never: { en: 'Reads its own work', it: 'Legge il proprio lavoro' },
    step: 'F-256-T20',
  },
];
