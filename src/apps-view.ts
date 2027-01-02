import type { Lang } from './lang.ts';
import type { AppChange, AppRow, AppsAnswer, AppState, PanelLink, UpdateFailure } from './app-row.ts';
import { formatDate } from './dates.ts';

/**
 * F-265-T05: the words and the buttons of the Apps page (web/src/apps-page.ts) and of the page that waits for an app
 * (web/src/app-opening.ts), in Italian and English. Plain TypeScript, no Node or Angular imports.
 */
export type AppTone = 'ok' | 'info' | 'warn' | 'danger' | 'neutral';

const TONE: Record<AppState, AppTone> = {
  online: 'ok',
  running: 'ok',
  starting: 'info',
  updating: 'info',
  unfinished: 'warn',
  changed: 'warn',
  'port-used': 'warn',
  'not-answering': 'danger',
  'not-installed': 'neutral',
  off: 'neutral',
};

const en = {
  title: 'Apps',
  states: {
    online: 'Online',
    running: 'Running',
    starting: 'Starting',
    updating: 'Updating',
    unfinished: 'Update unfinished',
    changed: 'Changed',
    'port-used': 'Port in use',
    'not-answering': 'Not answering',
    'not-installed': 'Not installed',
    off: 'Off',
  } satisfies Record<AppState, string>,
  needsUpdate: 'Needs an update',
  open: 'Open',
  opening: 'Opening…',
  stop: 'Stop',
  stopping: 'Stopping…',
  onMac: 'Open starts an app that is off. Apps open on this Mac only, unless the card says phone.',
  away: 'Apps open on the Mac, unless the card says it opens here too. On the Mac, use NERV at {address}: only there does each app show Open.',
  noMac: 'Apps on this machine need a Mac.',
  none: 'No app yet. In a terminal on the Mac, "nerv apps add" registers one.',
  loading: 'Loading the apps…',
  failed: 'The apps could not be read.',
  site: 'Public website · opens on the phone',
  panel: '{host}.local · its own page, on the same Wi-Fi',
  always: 'Always on',
  idle: 'Stops after {n} min unused',
  updateBy: 'reinstall it in a terminal',
  noIdle: 'Stays on until you stop it',
  notInstalled: 'Not on this Mac yet',
  changedNote: 'Register it again, at the Mac',
  register: 'Register again…',
  registering: 'Confirm at the Mac…',
  registerHeading: 'Register {name} again?',
  registerText: 'It changed since you registered it. From your yes on, NERV may start it as it is now:',
  registerSame: 'Its launchd file and app.json are as you registered them, but for the version.',
  registerOther: 'More than the version changed. Say yes only if you changed it, or had it changed.',
  registerName: 'Name',
  registerLong: 'How long',
  registerAlways: 'always on: macOS starts it at every login',
  registerDemand: 'started from NERV, stopped when not used',
  registerData: 'Data',
  registerElsewhere: 'in a folder of its own choice, never set aside before an update',
  registerAgent: 'launchd file',
  registerUpdate: 'Update',
  registerUpdates: 'at your tap, runs {runs} and new code from the main branch of {from}',
  registerNoUpdate: 'not from NERV',
  registerVersion: 'Version',
  registerFolder: 'Folder',
  registerRuns: 'Runs',
  registerAddress: 'Address',
  registerNames: 'Variables',
  registerNone: 'none',
  registerUnread: 'Not checked',
  registerCode:
    "Confirm in the window of macOS, with Touch ID or the Mac's password. It must show the code {code}: if it shows another, cancel.",
  registerYes: 'Register at the Mac',
  registered: '{name} is registered again.',
  registerFailed: '{name} was not registered: {why}',
  portUsed: 'Port {port} is used by {who}',
  anotherProgram: 'another program',
  noAnswer: 'It runs but does not answer',
  didNotStart: 'Did not start',
  log: 'log: {log}',
  unfinishedNote: 'Put back brings version {version}',
  update: 'Update',
  updating: 'Asking…',
  putBack: 'Put back',
  updateHeading: 'Update {name}?',
  updateText: 'Installed: {installed}. Newest known: {newest}{seen}. {name} is off for a moment.',
  backHeading: 'Put {name} back?',
  backText: 'Back to version {version}. What was saved since {since} is put aside in {folder}.',
  backNoData: 'Back to version {version}. Its data stays as it is.',
  updateBegun: '{name} is being updated. This can take some minutes.',
  backBegun: '{name} is being put back.',
  updateDone: '{name} now has version {version}.',
  updateRefused: '{name}: {why}',
  notUpdated: 'Not updated: {why}',
  failures: {
    busy: 'it had something unsaved',
    state: 'it was neither off nor running',
    build: 'the new version could not be built',
    different: 'the new version runs in another way: install and register it in a terminal',
    exists: 'something is in its place',
    list: 'NERV cannot read its list of old versions',
    stop: 'it did not stop',
    copy: 'its data could not be copied',
    changed: 'its launchd file was changed',
    try: 'the new version did not answer',
    missing: 'something of the old version is missing',
    interrupted: 'it was interrupted',
    other: 'something went wrong',
  } satisfies Record<UpdateFailure, string>,
  updatingNote: 'It opens when the update is done',
  stopHeading: 'Stop {name}?',
  unsaved: '{name} has something unsaved. Stop anyway?',
  cannotTell: 'NERV cannot tell whether {name} has something unsaved. Stop anyway?',
  stopAnyway: 'Stop anyway',
  cancel: 'Cancel',
  stopped: '{name} is off.',
  stoppedAlways: '{name} is off. It comes back at the next login.',
  keepTab:
    'If its page is still open with something unsaved, keep that tab: open the app again from here and save there.',
  stopFailed: '{name} did not stop: {why}',
  startFailed: '{name} did not start: {why}',
  refused: 'NERV refused, look at its card.',
  offline: 'NERV does not answer.',
  waitTitle: 'Opening {name}',
  waiting: '{name} is starting. This page goes on to it by itself.',
  alone: 'This page opens an app that you started from the Apps page. Go back there and tap Open.',
  back: 'Apps',
};
type Words = typeof en;

const it: Words = {
  title: 'App',
  states: {
    online: 'Online',
    running: 'In funzione',
    starting: 'In avvio',
    updating: 'In aggiornamento',
    unfinished: 'Aggiornamento interrotto',
    changed: 'Cambiata',
    'port-used': 'Porta occupata',
    'not-answering': 'Non risponde',
    'not-installed': 'Non installata',
    off: 'Spenta',
  },
  needsUpdate: 'Da aggiornare',
  open: 'Apri',
  opening: 'Apro…',
  stop: 'Ferma',
  stopping: 'Fermo…',
  onMac: 'Apri avvia un’app spenta. Le app si aprono solo su questo Mac, salvo dove la scheda dice telefono.',
  away: 'Le app si aprono sul Mac, salvo dove la scheda dice che si aprono anche qui. Sul Mac usa NERV all’indirizzo {address}: solo lì ogni app ha Apri.',
  noMac: 'Le app su questa macchina richiedono un Mac.',
  none: 'Ancora nessuna app. In un terminale sul Mac, "nerv apps add" ne registra una.',
  loading: 'Carico le app…',
  failed: 'Non riesco a leggere le app.',
  site: 'Sito pubblico · si apre sul telefono',
  panel: '{host}.local · la sua pagina, sullo stesso Wi-Fi',
  always: 'Sempre accesa',
  idle: 'Si ferma dopo {n} min senza uso',
  updateBy: 'reinstallala dal terminale',
  noIdle: 'Resta accesa finché non la fermi',
  notInstalled: 'Non ancora su questo Mac',
  changedNote: 'Registrala di nuovo, dal Mac',
  register: 'Registra di nuovo…',
  registering: 'Conferma sul Mac…',
  registerHeading: 'Registrare di nuovo {name}?',
  registerText: 'È cambiata da quando l’hai registrata. Dal tuo sì in poi NERV la può avviare com’è ora:',
  registerSame: 'Il file di launchd e app.json sono come li avevi registrati, a parte la versione.',
  registerOther: 'Non è cambiata solo la versione. Di’ sì solo se l’hai cambiata tu, o l’hai fatta cambiare.',
  registerName: 'Nome',
  registerLong: 'Per quanto',
  registerAlways: 'sempre attiva: macOS la avvia a ogni accesso',
  registerDemand: 'avviata da NERV, fermata quando non si usa',
  registerData: 'Dati',
  registerElsewhere: 'in una cartella scelta da lei, mai messa da parte prima di un aggiornamento',
  registerAgent: 'File di launchd',
  registerUpdate: 'Aggiornamento',
  registerUpdates: 'al tuo tocco, esegue {runs} e codice nuovo dal ramo main di {from}',
  registerNoUpdate: 'non da NERV',
  registerVersion: 'Versione',
  registerFolder: 'Cartella',
  registerRuns: 'Avvia',
  registerAddress: 'Indirizzo',
  registerNames: 'Variabili',
  registerNone: 'nessuna',
  registerUnread: 'Non controllato',
  registerCode:
    'Conferma nella finestra di macOS, con Touch ID o la password del Mac. Deve mostrare il codice {code}: se è un altro, annulla.',
  registerYes: 'Registra dal Mac',
  registered: '{name} è registrata di nuovo.',
  registerFailed: '{name} non è stata registrata: {why}',
  portUsed: 'La porta {port} è usata da {who}',
  anotherProgram: 'un altro programma',
  noAnswer: 'È in funzione ma non risponde',
  didNotStart: 'Non è partita',
  log: 'registro: {log}',
  unfinishedNote: 'Ripristina riporta la versione {version}',
  update: 'Aggiorna',
  updating: 'Chiedo…',
  putBack: 'Ripristina',
  updateHeading: 'Aggiornare {name}?',
  updateText: 'Installata: {installed}. Ultima nota: {newest}{seen}. {name} si spegne per un momento.',
  backHeading: 'Ripristinare {name}?',
  backText: 'Torna alla versione {version}. Quello che è stato salvato dal {since} viene messo da parte in {folder}.',
  backNoData: 'Torna alla versione {version}. I suoi dati restano come sono.',
  updateBegun: '{name} si sta aggiornando. Può volerci qualche minuto.',
  backBegun: '{name} torna alla versione di prima.',
  updateDone: '{name} ora ha la versione {version}.',
  updateRefused: '{name}: {why}',
  notUpdated: 'Non aggiornata: {why}',
  failures: {
    busy: 'aveva qualcosa di non salvato',
    state: 'non era né spenta né in funzione',
    build: 'la nuova versione non si è potuta preparare',
    different: 'la nuova versione funziona in un altro modo: installala e registrala dal terminale',
    exists: 'c’è già qualcosa al suo posto',
    list: 'NERV non riesce a leggere l’elenco delle versioni vecchie',
    stop: 'non si è fermata',
    copy: 'i suoi dati non si sono potuti copiare',
    changed: 'il suo file di avvio è stato cambiato',
    try: 'la nuova versione non ha risposto',
    missing: 'manca qualcosa della versione vecchia',
    interrupted: 'è stato interrotto',
    other: 'qualcosa è andato storto',
  },
  updatingNote: 'Si apre quando l’aggiornamento è finito',
  stopHeading: 'Fermare {name}?',
  unsaved: '{name} ha qualcosa di non salvato. Fermarla lo stesso?',
  cannotTell: 'NERV non può sapere se {name} ha qualcosa di non salvato. Fermarla lo stesso?',
  stopAnyway: 'Ferma lo stesso',
  cancel: 'Annulla',
  stopped: '{name} è spenta.',
  stoppedAlways: '{name} è spenta. Riparte al prossimo accesso.',
  keepTab:
    'Se la sua pagina è ancora aperta con qualcosa di non salvato, tieni quella scheda: riapri l’app da qui e salva lì.',
  stopFailed: '{name} non si è fermata: {why}',
  startFailed: '{name} non è partita: {why}',
  refused: 'NERV ha rifiutato, guarda la sua scheda.',
  offline: 'NERV non risponde.',
  waitTitle: 'Apro {name}',
  waiting: '{name} si sta avviando. Questa pagina la apre da sola.',
  alone: 'Questa pagina apre un’app che hai avviato dalla pagina App. Torna lì e premi Apri.',
  back: 'App',
};

export const appsWords = (lang: Lang): Words => (lang === 'it' ? it : en);
export const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (mark, key: string) => values[key] ?? mark);

/** NERV is open at its own machine's address, so an app's loopback address is this machine too. */
export const isLoopbackHost = (host: string): boolean => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
/** The only addresses the page opens: an app's on this machine, or a website's. */
export const isAppAddress = (address: string): boolean =>
  /^(?:http:\/\/127\.0\.0\.1:\d{2,5}$|https:\/\/)/.test(address);

/** F-011-T10: a paired panel's own page, the only plain http address outside this machine that the page opens. */
export const isPanelAddress = (address: string): boolean => /^http:\/\/[A-Za-z0-9-]{1,40}\.local\/nerv$/.test(address);

export interface AppCard {
  id: string;
  heading: string;
  tone: AppTone;
  state: string;
  what: string;
  note: string;
  open: boolean;
  stop: boolean;
  update: boolean;
  back: boolean;
  register: boolean;
}

/** Why the last update or way back did not end well, with the path to look at. */
function failure({ failed }: AppRow, w: Words): string {
  if (!failed) return '';
  return (
    fill(w.notUpdated, { why: w.failures[failed.why] }) + (failed.detail?.startsWith('/') ? ` · ${failed.detail}` : '')
  );
}

/** The short muted line: how long it runs, or what is wrong and what to do. */
function note(row: AppRow, w: Words): string {
  if (row.kind === 'site') return w.site;
  const life =
    row.runs === 'always'
      ? w.always
      : row.idleMinutes === null || row.idleMinutes === undefined
        ? w.noIdle
        : fill(w.idle, { n: String(row.idleMinutes) });
  const log = row.log ? ` · ${fill(w.log, { log: row.log })}` : '';
  if (row.didNotStart) return w.didNotStart + log;
  switch (row.state) {
    case 'not-installed':
      return w.notInstalled;
    case 'changed':
      return w.changedNote;
    case 'port-used':
      return fill(w.portUsed, { port: new URL(row.address).port, who: row.usedBy ?? w.anotherProgram });
    case 'not-answering':
      return w.noAnswer + log;
    case 'unfinished':
      return [fill(w.unfinishedNote, { version: row.back?.version ?? '' }), failure(row, w)]
        .filter(Boolean)
        .join(' · ');
    case 'updating':
      return w.updatingNote;
  }
  if (!row.update) return life;
  // The update mark takes the badge: this line says whether the app runs, and what an update brings or the way out.
  const how = row.buttons.includes('update')
    ? failure(row, w) || `${row.update.installed.slice(0, 7)} → ${row.update.newest.slice(0, 7)}`
    : w.updateBy;
  return `${w.states[row.state]} · ${how}`;
}

/** One card. `onMac`: NERV is open at this machine's own address; elsewhere an app's address leads nowhere. */
export function appCard(row: AppRow, lang: Lang, onMac: boolean): AppCard {
  const w = appsWords(lang);
  const behind = Boolean(row.update) && (row.state === 'off' || row.state === 'running');
  return {
    id: row.id,
    heading: row.icon ? `${row.icon} ${row.name}` : row.name,
    tone: behind ? 'warn' : TONE[row.state],
    state: behind ? w.needsUpdate : w.states[row.state],
    what: row.what?.[lang] ?? '',
    note: note(row, w),
    open: row.buttons.includes('open') && (row.kind === 'site' || onMac),
    stop: row.buttons.includes('stop'),
    update: row.buttons.includes('update'),
    back: row.buttons.includes('back'),
    // The yes is given at the Mac itself (B-665-T01).
    register: row.buttons.includes('register') && onMac,
  };
}

export function appsIntro(answer: AppsAnswer, lang: Lang, onMac: boolean): string {
  const w = appsWords(lang);
  if (!answer.mac) return w.noMac;
  return onMac ? w.onMac : fill(w.away, { address: answer.local ?? 'http://127.0.0.1:4317' });
}

/** The question before a Stop that could lose something, or '' when the app says nothing is unsaved. */
export function stopQuestion(row: AppRow, lang: Lang): string {
  const w = appsWords(lang);
  if (row.busy === true) return fill(w.unsaved, { name: row.name });
  return row.busy === null && row.state !== 'starting' ? fill(w.cannotTell, { name: row.name }) : '';
}

const when = (iso: string, lang: Lang): string => {
  const { short, time } = formatDate(iso, lang);
  return `${short} ${time}`;
};
export interface AppQuestion {
  heading: string;
  text: string;
  yes: string;
}
/** What stands before the tap on Update counts. */
export function updateQuestion(row: AppRow, lang: Lang): AppQuestion {
  const w = appsWords(lang);
  const { installed = '', newest = '', seenAt } = row.update ?? {};
  const seen = seenAt ? `, ${when(seenAt, lang)}` : '';
  const text = fill(w.updateText, {
    name: row.name,
    installed: installed.slice(0, 7),
    newest: newest.slice(0, 7),
    seen,
  });
  return { heading: fill(w.updateHeading, { name: row.name }), text: `${text} ${w.keepTab}`, yes: w.update };
}
/** What Put back means: the version it brings and where what was saved since goes. */
export function backQuestion(row: AppRow, lang: Lang): AppQuestion {
  const w = appsWords(lang);
  const { version = '', since = '', folder = '' } = row.back ?? {};
  const text = fill(folder ? w.backText : w.backNoData, { version, folder, since: when(since, lang) });
  return { heading: fill(w.backHeading, { name: row.name }), text, yes: w.putBack };
}
/** What a changed app would run, line by line, before the owner registers it again. */
export function changeLines(change: AppChange, lang: Lang): { label: string; value: string }[] {
  const w = appsWords(lang);
  const { update } = change;
  return [
    { label: w.registerName, value: `${change.name}: ${change.what[lang]}` },
    { label: w.registerVersion, value: `${change.before} → ${change.version} (${change.commit})` },
    { label: w.registerFolder, value: change.folder },
    { label: w.registerRuns, value: change.runs },
    { label: w.registerAddress, value: change.address },
    { label: w.registerLong, value: change.always ? w.registerAlways : w.registerDemand },
    { label: w.registerData, value: change.data ?? w.registerElsewhere },
    { label: w.registerAgent, value: change.agent },
    { label: w.registerUpdate, value: update ? fill(w.registerUpdates, update) : w.registerNoUpdate },
    { label: w.registerNames, value: change.variables.join(', ') || w.registerNone },
    ...(change.unread ?? []).map((value) => ({ label: w.registerUnread, value })),
  ];
}
/** One sentence once an update or a way back has ended; '' while it still runs. */
export function updateResult(row: AppRow, lang: Lang): string {
  const w = appsWords(lang);
  if (row.state === 'updating') return '';
  if (row.state === 'unfinished' || row.failed) return fill(w.updateRefused, { name: row.name, why: note(row, w) });
  return fill(w.updateDone, { name: row.name, version: row.version ?? '' });
}

/** Why an app that was asked to start will not open now; '' while it may still. */
export function openProblem(row: AppRow | undefined, lang: Lang): string {
  const w = appsWords(lang);
  if (!row) return w.refused;
  if (row.didNotStart) return note(row, w);
  if (row.state === 'running' || row.state === 'starting' || row.state === 'not-answering') return '';
  if (row.state === 'off') return fill(w.stopped, { name: row.name });
  return `${w.states[row.state]}. ${note(row, w)}`;
}

/**
 * What the Apps page tells the tab that waits for an app, on a channel that only NERV's own pages can hear. `ask` and
 * `tap` are the random id of one tap on Open: another Apps page, or an earlier tap, never answers for it.
 */
export const APPS_CHANNEL = 'nerv-apps';
export type OpeningAnswer = { tap: string; name: string } & (
  { state: 'waiting' } | { state: 'go'; address: string } | { state: 'failed'; why: string }
);
export type OpeningMessage = { ask: string } | OpeningAnswer;

export function isOpeningMessage(value: unknown): value is OpeningMessage {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  if (typeof m.ask === 'string') return true;
  if (typeof m.tap !== 'string' || typeof m.name !== 'string') return false;
  return (
    m.state === 'waiting' ||
    (m.state === 'go' && typeof m.address === 'string' && isAppAddress(m.address)) ||
    (m.state === 'failed' && typeof m.why === 'string')
  );
}

/** F-011-T10: NERV does not know whether a paired panel is on, so its card shows no state. */
export function panelCard({ id, name, host, address }: PanelLink, lang: Lang): AppCard {
  return {
    id: `panel-${id}`,
    heading: `📟 ${name}`,
    tone: 'neutral',
    state: '',
    what: '',
    note: fill(appsWords(lang).panel, { host }),
    open: isPanelAddress(address),
    stop: false,
    update: false,
    back: false,
    register: false,
  };
}
