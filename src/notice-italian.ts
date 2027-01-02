/**
 * F-256-T18: the notices of the lander, the reviews and the updater in Italian, with their reasons. Those parts keep
 * their reasons in English, in the database too, and join them into sentences; this turns the whole into Italian where
 * it is said: each phrase with its gaps, and what stands in a gap the same way. A name, a path or the words of another
 * program stay as they are. test/notice-italian.test.ts refuses a phrase of those parts that is not here. No Node here:
 * the page reads it too.
 */
import { KEEPERS } from './keeper-italian.ts';
import { exitWords } from './lander-exit.ts';

type Pair = readonly [en: string, it: string];

const REVIEWS: readonly Pair[] = [
  ['reviews are switched off (config autoReview)', 'le revisioni sono spente (config autoReview)'],
  ['another base is the active one', 'è attiva un’altra base'],
  ["GitHub's hourly limit is nearly used up", 'il limite orario di GitHub è quasi finito'],
  ['whether NERV may review now is not known ({0})', 'non si sa se NERV può rivedere adesso ({0})'],
  ['these projects were not read: {0}', 'questi progetti non sono stati letti: {0}'],
  ['these pull requests were not read: {0}', 'queste pull request non sono state lette: {0}'],
  ['these verdicts were not written: {0}', 'questi giudizi non sono stati scritti: {0}'],
  ['NERV waits for an update', 'NERV aspetta un aggiornamento'],
  ["the Claude subscription's limit is nearly used up", 'il limite dell’abbonamento Claude è quasi finito'],
  [
    'no model of the needed strength is left that did not build it ({0})',
    'non resta un modello abbastanza forte che non l’abbia costruita ({0})',
  ],
  ['other reviews run now', 'altre revisioni sono in corso'],
  ['its project is not on this computer', 'il suo progetto non è su questo computer'],
  ['the last review broke off; NERV waits a little', 'l’ultima revisione si è interrotta; NERV aspetta un poco'],
  [
    "the Claude subscription's use cannot be read; NERV waits a little",
    "l'uso dell'abbonamento Claude non si può leggere; NERV aspetta un poco",
  ],
  [
    "the Claude subscription's use cannot be read; NERV goes on slowly",
    "l'uso dell'abbonamento Claude non si può leggere; NERV va avanti piano",
  ],
  ['NERV stopped while it was read', 'NERV si è fermato durante la lettura'],
  ['NERV stopped it', 'NERV l’ha fermata'],
  ['a command did not answer', 'un comando non ha risposto'],
  ['its commits could not be fetched: {0}', 'i suoi commit non si sono potuti scaricare: {0}'],
  ['its diff is too large for one reader', 'le modifiche sono troppe per un solo lettore'],
  ['it changes nothing', 'non cambia niente'],
  ['no reader can open {0}', 'nessun lettore può aprire {0}'],
  ['GitHub named no common commit', 'GitHub non ha indicato un commit comune'],
  ['the claude program is not on this computer', 'il programma claude non è su questo computer'],
  ['the reader did not end at its limit', 'il lettore non ha finito entro il suo limite'],
  ['the reader was not done in {0} minutes', 'il lettore non ha finito in {0} minuti'],
  ['the reader wrote too much', 'il lettore ha scritto troppo'],
  ['the reader did not start ({0})', 'il lettore non è partito ({0})'],
  ['the reader ended with code {0}', 'il lettore è finito con il codice {0}'],
  ['the reader gave no answer', 'il lettore non ha risposto'],
  ['the reader stopped: {0}', 'il lettore si è fermato: {0}'],
  ['the reader gave no verdict for this commit', 'il lettore non ha dato un giudizio su questo commit'],
  ['it said yes and did not open {0}', 'ha detto sì senza aprire {0}'],
  [
    'it needs more than the {0} million tokens of one review',
    'le servono più dei {0} milioni di token di una revisione',
  ],
  [
    'it needs more than the {0} million tokens of one review in all',
    'le servono più dei {0} milioni di token di una revisione intera',
  ],
];

const LANDING: readonly Pair[] = [
  ['Automatic landing is off (config autoLand).', 'L’integrazione automatica è spenta (config autoLand).'],
  [
    'NERV has no copy of this project to land from (config codingRepos).',
    'NERV non ha una copia di questo progetto da cui integrare (config codingRepos).',
  ],
  ['Its pull requests were not read: {0}.', 'Le sue pull request non sono state lette: {0}.'],
  ['The reviews of {0} could not be read.', 'Le revisioni di {0} non si sono potute leggere.'],
  ['The main branch could not be asked about {0}.', 'Al ramo principale non si è potuto chiedere di {0}.'],
  ['The round did not finish: {0}.', 'Il giro non è finito: {0}.'],
  ['NERV stopped during its round; it looks again now.', 'NERV si è fermato durante il giro; ora guarda di nuovo.'],
  ['No round since {0}.', 'Nessun giro da {0}.'],
  ['The round that began at {0} did not end.', 'Il giro iniziato alle {0} non è finito.'],
  [
    'The lander for {0} began at {1} and did not end by {2}.',
    'Il lander per {0} è partito alle {1} e non è finito entro le {2}.',
  ],
  ['gh timed out', 'gh non ha risposto in tempo'],
  ['gh is not signed in', 'gh non è collegato a un account'],
  ['no network', 'nessuna rete'],
  ['other error', 'altro errore'],
  ['{0} does not land and is on your list: {1}.', '{0} non viene integrata ed è nella tua lista: {1}.'],
  [
    '{0} pull requests do not land and are on your list:',
    '{0} pull request non vengono integrate e sono nella tua lista:',
  ],
  ['whoever opened it has a day to repair it', 'chi l’ha aperta ha un giorno per ripararla'],
  ['it is on the owner’s list', 'è nella lista del proprietario'],
  ['a check known to be unsteady runs once more', 'un controllo noto per essere instabile gira ancora una volta'],
  ['a lander lands it now', 'un lander la sta integrando'],
  ['given to the lander', 'affidata al lander'],
  ['another lander (process {0}) works on this project', 'un altro lander (processo {0}) lavora su questo progetto'],
  ['the lander works on others of this project first', 'il lander si occupa prima di altre di questo progetto'],
  ['it is asked for in the next round', 'viene chiesta al prossimo giro'],
  ['Landing {0} ({1}) did not land: {2}.', '{0} ({1}) non è stata integrata: {2}.'],
  ['coding job {0}', 'job di codice {0}'],
  ['no coding job owns it', 'di nessun job di codice'],
  ['A repair starts by itself.', 'Una riparazione parte da sola.'],
  ['Lander for {0} ended with nothing landed ({1}).', 'Il lander per {0} è finito senza integrare niente ({1}).'],
  [
    'Lander for {0} landed {1}; not landed: {2} ({3}).',
    'Il lander per {0} ha integrato {1}; non integrate: {2} ({3}).',
  ],
  ['Lander for {0} landed {1} ({2}).', 'Il lander per {0} ha integrato {1} ({2}).'],
  ['exit {0}: {1}', 'uscita {0}: {1}'],
  ['{0}. Not landed: {1}.', '{0}. Non integrate: {1}.'],
  ['{0} PRs', '{0} PR'],
  [
    'The GitHub CLI (gh) is not installed or not found on this Mac, so the lander for {0} did not start',
    'Il programma di GitHub (gh) non è installato o non si trova su questo Mac, quindi il lander per {0} non è partito',
  ],
  [
    'Lander for {0} ran over its time limit ({1} min) and was stopped',
    'Il lander per {0} ha superato il suo tempo massimo ({1} min) ed è stato fermato',
  ],
  ['Lander for {0} could not start in {1}: {2}', 'Il lander per {0} non è potuto partire in {1}: {2}'],
  [
    'Lander for {0} is waiting: {1}. NERV tries again later. Waiting: {2}.',
    'Il lander per {0} aspetta: {1}. NERV riprova più tardi. In attesa: {2}.',
  ],
  [
    'Lander for {0} stopped before anything was pushed (exit 9: {1}): {2}. Delete that branch, then land {3} again.',
    'Il lander per {0} si è fermato prima di inviare qualcosa (uscita 9: {1}): {2}. Cancella quel ramo, poi integra di nuovo {3}.',
  ],
  ['landed', 'integrata'],
  ['closed without merging', 'chiusa senza essere integrata'],
  ['a new head ({0}) since the card', 'un nuovo commit ({0}) dopo la carta'],
  ['conflicts with its base', 'è in conflitto con il suo ramo di base'],
  ['it conflicts with {0}', 'è in conflitto con {0}'],
  ['check failed: {0}', 'controllo fallito: {0}'],
  ['a check is red: {0}', 'un controllo è rosso: {0}'],
  ['still not landed with its own checks green', 'non ancora integrata, con i suoi controlli verdi'],
  ['still not landed with its own checks green: {0}', 'non ancora integrata, con i suoi controlli verdi: {0}'],
  ['still not landed', 'non ancora integrata'],
  ['still not landed: {0}', 'non ancora integrata: {0}'],
  ['changes requested', 'sono chieste modifiche'],
  ['no review verdict', 'nessun giudizio di una revisione'],
  ['the review verdict could not be read', 'il giudizio della revisione non si è potuto leggere'],
  ['the approval names another head', 'l’approvazione è di un altro commit'],
  ['the approval names no head', 'l’approvazione non dice di quale commit è'],
  [
    'whether it may still land by itself could not be read',
    'non si è potuto leggere se può ancora essere integrata da sola',
  ],
  ['automatic landing is off', 'l’integrazione automatica è spenta'],
  ['automatic landing cannot be checked', 'l’integrazione automatica non si può controllare'],
  ['its approval no longer holds', 'la sua approvazione non vale più'],
  ['GitHub could not be read after the lander ({0})', 'GitHub non si è potuto leggere dopo il lander ({0})'],
  ['did not land in {0} tries: {1}', 'non integrata in {0} tentativi: {1}'],
  [
    'did not land: {0}; NERV does not try it again until its head changes',
    'non integrata: {0}; NERV non riprova finché non ha un nuovo commit',
  ],
  ['it is no longer open', 'non è più aperta'],
  [
    'it comes from another copy of the project: NERV reviews and lands only our own branches',
    'viene da un’altra copia del progetto: NERV rivede e integra solo i nostri rami',
  ],
  ['not ours: it comes from another copy of the project', 'non è nostra: viene da un’altra copia del progetto'],
  ['not ours: {0} opened it', 'non è nostra: l’ha aperta {0}'],
  [
    '{0} opened it: NERV has it not read, only the owner approves it',
    'l’ha aperta {0}: NERV non la fa leggere, la approva solo il proprietario',
  ],
  ['somebody else', 'qualcun altro'],
  ["waits for the owner's answer: {0}", 'aspetta la risposta del proprietario: {0}'],
  ['its own text says so', 'lo dice il suo testo'],
  ['its approval is of another commit ({0})', 'la sua approvazione è di un altro commit ({0})'],
  [
    'its newest commit has no review yet: NERV has it read once its checks are green',
    'il suo ultimo commit non ha ancora una revisione: NERV la fa leggere quando i controlli sono verdi',
  ],
  ['its review has not begun', 'la sua revisione non è iniziata'],
  ['its review has not begun: {0}', 'la sua revisione non è iniziata: {0}'],
  ['its review is late, asked {0}', 'la sua revisione è in ritardo, chiesta {0}'],
  ['its review is late, asked {0} UTC: {1}', 'la sua revisione è in ritardo, chiesta {0} UTC: {1}'],
  ['its review is running since {0}', 'la sua revisione è in corso da {0}'],
  ['its review is stuck since {0}', 'la sua revisione è bloccata da {0}'],
  ['its review failed', 'la sua revisione non è riuscita'],
  ['its review failed: {0}', 'la sua revisione non è riuscita: {0}'],
  ['its review failed {0} times', 'la sua revisione non è riuscita {0} volte'],
  ['its review failed {0} times: {1}', 'la sua revisione non è riuscita {0} volte: {1}'],
  [
    'it was read as a {0} change and is more than that',
    'è stata letta come una modifica di tipo {0} ed è più di questo',
  ],
  ['its review could not be read', 'la sua revisione non si è potuta leggere'],
  ['it has no approval', 'non ha un’approvazione'],
  ['it has a new commit', 'ha un nuovo commit'],
  ['it has a new commit ({0})', 'ha un nuovo commit ({0})'],
  ['it is a draft', 'è una bozza'],
  ['it is a draft: {0}', 'è una bozza: {0}'],
  ['the record of its step does not fit', 'la scheda del suo passo non corrisponde'],
  ['it waits for another job that names its files', 'aspetta un altro job che nomina i suoi file'],
  ['it is approved, and NERV makes it ready next', 'è approvata, e NERV la segna pronta tra poco'],
  ['it goes to {0}, not to {1}', 'va in {0}, non in {1}'],
  ['an unknown branch', 'un ramo sconosciuto'],
  ['it is a train that a lander is landing', 'è un treno che un lander sta integrando'],
  ['not all the files it changes could be read', 'non si sono potuti leggere tutti i file che cambia'],
  ['it changes {0}, which is not the backlog', 'cambia {0}, che non è il backlog'],
  ['no check has run on it yet', 'nessun controllo è ancora girato'],
  ['it waits for GitHub’s runners', 'aspetta le macchine di GitHub'],
  ['its checks still run', 'i suoi controlli sono in corso'],
  ['it is not a closing of the backlog', 'non è una chiusura del backlog'],
];

const UPDATES: readonly Pair[] = [
  [
    '{0} was updated to {1}, and something beside it is not well: {2}',
    '{0} è stato aggiornato a {1}, e qualcosa accanto non va bene: {2}',
  ],
  ['{0} is back at {1}: with {2}, {3}', '{0} è tornato a {1}: con {2}, {3}'],
  ['The update of {0} to {1} did not work: {2}', 'L’aggiornamento di {0} a {1} non è riuscito: {2}'],
  ['The update of {0} to {1} did not start: {2}', 'L’aggiornamento di {0} a {1} non è partito: {2}'],
  ['{0} at {1}: {2} It goes back once it can: {3}', '{0} a {1}: {2} Torna indietro appena può: {3}'],
  ['{0} runs {1}; {2} is on main and passed every check.', '{0} usa {1}; {2} è su main e ha superato ogni controllo.'],
  ['Update it, or allow its updates, in Health.', 'Aggiornalo, o permetti i suoi aggiornamenti, in Salute.'],
  ["NERV's own pages were not read: {0}", 'Le pagine di NERV non sono state lette: {0}'],
  ['Update them, or allow their updates, in Health.', 'Aggiornali, o permetti i loro aggiornamenti, in Salute.'],
  ['it is not registered any more.', 'non è più registrata.'],
  ['It is not registered any more.', 'Non è più registrata.'],
  ['It still does not run {0}.', 'Non usa ancora {0}.'],
  ['The version before does not work either: {0}', 'Non funziona nemmeno la versione di prima: {0}'],
  ['It could not go back to {0}: {1}', 'Non è potuto tornare a {0}: {1}'],
  [
    'Its own update stopped ({0}) and the version before stays.',
    'Il suo aggiornamento si è fermato ({0}) e resta la versione di prima.',
  ],
  ['It is {0}.', 'È {0}.'],
  ['The page does not answer: {0}.', 'La pagina non risponde: {0}.'],
  ['The Summary cannot be read: {0}.', 'Il Riepilogo non si può leggere: {0}.'],
  ['The Rules page does not answer: {0}.', 'La pagina delle Regole non risponde: {0}.'],
  ['the live index does not answer', 'l’indice live non risponde'],
  ['{0} is missing in the Summary.', '{0} manca nel Riepilogo.'],
  ['{0} has no steps in the Summary.', '{0} non ha passi nel Riepilogo.'],
  ['No queue starts anything any more.', 'Nessuna coda avvia più niente.'],
  ['The Rules page has nothing to show.', 'La pagina delle Regole non ha niente da mostrare.'],
  [
    'After the update no queue starts anything: their agents are signed out.',
    'Dopo l’aggiornamento nessuna coda avvia niente: i loro agenti non hanno un accesso attivo.',
  ],
  [
    'Sign in with the command that each queue shows in the River, then press Pause, then Resume, on it.',
    'Accedi con il comando che ogni coda mostra nel River, poi premi Metti in pausa e poi Riprendi sulla coda.',
  ],
  [
    'After the update no queue starts anything: the agent or the project of their steps is not set up.',
    'Dopo l’aggiornamento nessuna coda avvia niente: l’agente o il progetto dei loro passi non è configurato.',
  ],
  [
    'Add what each queue names in the River to config.json; they then go on by themselves.',
    'Aggiungi a config.json quello che ogni coda indica nel River; poi ripartono da sole.',
  ],
  [
    'After the update no queue starts anything: NERV cannot read GitHub.',
    'Dopo l’aggiornamento nessuna coda avvia niente: NERV non riesce a leggere GitHub.',
  ],
  [
    'Run “gh auth status” in Terminal and sign in with “gh auth login” if it asks for it; they go on by themselves once GitHub answers.',
    'Esegui “gh auth status” nel Terminale e accedi con “gh auth login” se lo chiede; ripartono da sole quando GitHub risponde.',
  ],
  ['{0} did not come back after the update.', '{0} non è tornata dopo l’aggiornamento.'],
  ['{0} works worse since the update: {1}.', '{0} funziona peggio dopo l’aggiornamento: {1}.'],
  ['The other bases cannot be read: {0}.', 'Le altre basi non si possono leggere: {0}.'],
  [
    'The other bases were not read before the update: {0}.',
    'Le altre basi non sono state lette prima dell’aggiornamento: {0}.',
  ],
  [
    'What was open was not read before the update: {0}.',
    'Quello che era aperto non è stato letto prima dell’aggiornamento: {0}.',
  ],
  ['What is open cannot be read: {0}.', 'Quello che è aperto non si può leggere: {0}.'],
  ['Open before and gone now: {0}.', 'Prima aperti e ora spariti: {0}.'],
  ['{0} reminders', '{0} promemoria'],
  ['{0} waiting cards', '{0} carte in attesa'],
  ['{0} queue batches', '{0} lotti delle code'],
  ['{0} queue permissions', '{0} permessi delle code'],
  ['{0} paused queues', '{0} code in pausa'],
  ['{0} schedules', '{0} programmazioni'],
  ['{0} plans', '{0} piani'],
  ['{0} paused sessions', '{0} sessioni in pausa'],
  ['{0} terminals', '{0} terminali'],
  ['{0} reminder', '{0} promemoria'],
  ['{0} waiting card', '{0} carta in attesa'],
  ['{0} queue batch', '{0} lotto delle code'],
  ['{0} queue permission', '{0} permesso delle code'],
  ['{0} paused queue', '{0} coda in pausa'],
  ['{0} schedule', '{0} programmazione'],
  ['{0} plan', '{0} piano'],
  ['{0} paused session', '{0} sessione in pausa'],
  ['{0} terminal', '{0} terminale'],
  ['Its folder is not on main.', 'La sua cartella non è su main.'],
  ['Its folder has changes nobody committed.', 'La sua cartella ha modifiche che nessuno ha registrato.'],
  ['Its packages changed: they must be installed by hand.', 'I suoi pacchetti sono cambiati: vanno installati a mano.'],
  ['Its Open button would stay away: {0}', 'Il suo pulsante Apri non tornerebbe: {0}'],
  ['its files changed.', 'i suoi file sono cambiati.'],
  ['It has something unsaved.', 'Ha qualcosa di non salvato.'],
  ['It runs and does not say whether something is unsaved.', 'È aperta e non dice se c’è qualcosa di non salvato.'],
  ['Its registration does not say how to build it.', 'La sua registrazione non dice come costruirla.'],
  ['Its page offers no update now.', 'La sua pagina non offre un aggiornamento adesso.'],
  [
    'The folder it is built from does not have that version yet.',
    'La cartella da cui è costruita non ha ancora quella versione.',
  ],
  ['It did not start.', 'Non è partito.'],
  ['Something it is doing would end.', 'Finirebbe qualcosa che sta facendo.'],
  ['A card waits for your answer.', 'Una carta aspetta la tua risposta.'],
  ['the commit of this copy is not known', 'il commit di questa copia non è noto'],
  [
    '{0} was tried and did not work: a newer one is waited for.',
    '{0} è stato provato e non ha funzionato: se ne aspetta uno più nuovo.',
  ],
  [
    'Still at work after the longest wait: {0}. An update never stops running work, so it gives up.',
    'Ancora al lavoro dopo l’attesa più lunga: {0}. Un aggiornamento non ferma mai il lavoro in corso, quindi rinuncia.',
  ],
  [
    'Coding jobs still marked running past their time limit: {0}. A drain never stops agent work, so it gives up; NERV starts coding jobs again.',
    'Job di codice ancora segnati in corso oltre il loro limite: {0}. Un aggiornamento non ferma mai il lavoro degli agenti, quindi rinuncia; NERV fa ripartire i job di codice.',
  ],
  ['the lander of {0}', 'il lander di {0}'],
  ['the review of {0}', 'la revisione di {0}'],
];

const ROLES: readonly Pair[] = [
  ['the live index could not be read', 'il live index non si è potuto leggere'],
  ['the jobs at work could not be read', 'i job in corso non si sono potuti leggere'],
  [
    'what NERV keeps of the queues and the findings could not be read',
    'quello che NERV conserva delle code e dei rilievi non si è potuto leggere',
  ],
  ['NERV did no round for an hour', 'NERV non ha fatto nessun giro per un’ora'],
  ['made without {0}', 'fatte senza {0}'],
  ['the use of the subscriptions', 'l’uso degli abbonamenti'],
  ['the findings of the projects', 'quanto trovato nei progetti'],
  ['the findings of {0}', 'quanto trovato in {0}'],
  ['the live index does not name the projects', 'il live index non dice quali sono i progetti'],
  ["the live index's clone of this project cannot be read", 'il clone di questo progetto nel live index non si legge'],
  ['the package.json of this project cannot be read', 'il package.json di questo progetto non si legge'],
  [
    'the backlog of {0} cannot be read, so what is known is not',
    'il backlog di {0} non si legge, quindi non si sa che cosa è già noto',
  ],
  ['no page could be read: {0}', 'nessuna pagina si è potuta leggere: {0}'],
  ['{0} of the pages it found could not be read', '{0} delle pagine trovate non si sono potute leggere'],
  ['no model is set up', 'nessun modello è configurato'],
  ['the model did not say what it used', 'il modello non ha detto quanto ha usato'],
  ['the model did not answer with JSON', 'il modello non ha risposto in JSON'],
  ['the model gave no list of finds', 'il modello non ha dato un elenco di scoperte'],
  ['the round used {0} tokens of {1}', 'il giro ha usato {0} token su {1}'],
];

const EXITS: readonly Pair[] = [null, ...Array.from({ length: 150 }, (_, code) => code)].flatMap((code) => {
  const [en, it] = [exitWords(code), exitWords(code, 'it')];
  return / with exit \d+$/.test(en) ? [] : [[en, it] as const];
});

/** F-258-T10: what the estimator's weekly run did not read (src/week-run.ts). */
const ESTIMATES: readonly Pair[] = [
  [
    'It waits for the restart of the live index: the running one does not send the hours before yet.',
    'Aspetta il riavvio dell’indice: quello in funzione non manda ancora le ore di prima.',
  ],
  ['Not finished in {0}: {1}', 'Non finito in {0}: {1}'],
  ['its clone in the live index was not read', 'la sua copia nell’indice non è stata letta'],
  ['It was cut off; not done: {0}', 'È stato interrotto; non fatti: {0}'],
  ['The copy of {0} in the live index is {1} h old', 'La copia di {0} nell’indice ha {1} h'],
  [
    'Nobody knows how old the copy of {0} in the live index is',
    'Non si sa quanto sia vecchia la copia di {0} nell’indice',
  ],
  ['NERV stopped while it worked', 'NERV si è fermato mentre lavorava'],
  ['new hours are switched off (config autoEstimate)', 'le ore nuove sono spente (config autoEstimate)'],
];

export const PHRASES: readonly Pair[] = [
  ...ESTIMATES,
  ...REVIEWS,
  ...LANDING,
  ...UPDATES,
  ...ROLES,
  ...KEEPERS,
  ...EXITS,
];

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The most words of its own first, so a phrase is not taken for a wider one. */
const rules = PHRASES.map(([en, it]) => ({
  whole: /[.!?] /.test(en),
  weight: en.replace(/\{\d\}/g, '').length,
  match: new RegExp(
    `^${en
      .split(/\{\d\}/)
      .map(escaped)
      .join('(.+?)')}$`,
    's',
  ),
  it,
})).sort((a, b) => b.weight - a.weight);

function phrase(text: string, may: (gaps: string[], whole: boolean) => boolean): string | null {
  for (const { match, it, whole } of rules) {
    const gaps = match.exec(text)?.slice(1);
    if (gaps && may(gaps, whole)) return it.replace(/\{(\d)\}/g, (_, n: string) => inItalian(gaps[Number(n)] ?? ''));
  }
  return null;
}

/** The text in Italian; what no phrase is stays as it is. */
export function inItalian(text: string): string {
  if (text.includes('\n')) return text.split('\n').map(inItalian).join('\n');
  const many = /[.!?] /;
  // First a phrase whose gaps hold no second sentence, so the first one does not swallow the others.
  const said =
    phrase(text, (gaps) => !gaps.some((g) => many.test(g))) ?? phrase(text, (_, whole) => whole || !many.test(text));
  if (said !== null) return said;
  // Several sentences or several names, one after the other.
  for (const [at, between] of [
    [/(?<=[.!?]) /, ' '],
    [/ · /, ' · '],
    [/; /, '; '],
    [/, /, ', '],
  ] as const) {
    const parts = text.split(at);
    if (parts.length > 1) return parts.map(inItalian).join(between);
  }
  return text;
}

export const inLanguage = (text: string, language: 'en' | 'it'): string => (language === 'it' ? inItalian(text) : text);
