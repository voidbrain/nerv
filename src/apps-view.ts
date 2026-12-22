import type { AppRow, AppsAnswer, AppState } from './app-row.ts';

/**
 * F-265-T05: the words and the buttons of the Apps page (web/src/apps-page.ts) and of the page that waits for an app
 * (web/src/app-opening.ts), in Italian and English. Plain TypeScript, no Node or Angular imports.
 */
type Lang = 'it' | 'en';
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
  always: 'Always on',
  idle: 'Stops after {n} min unused',
  updateBy: 'reinstall it in a terminal',
  noIdle: 'Stays on until you stop it',
  notInstalled: 'Not on this Mac yet',
  changedNote: 'Register it again in a terminal',
  portUsed: 'Port {port} is used by {who}',
  anotherProgram: 'another program',
  noAnswer: 'It runs but does not answer',
  didNotStart: 'Did not start',
  log: 'log: {log}',
  unfinishedNote: 'Reinstall it in a terminal',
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
  always: 'Sempre accesa',
  idle: 'Si ferma dopo {n} min senza uso',
  updateBy: 'reinstallala dal terminale',
  noIdle: 'Resta accesa finché non la fermi',
  notInstalled: 'Non ancora su questo Mac',
  changedNote: 'Registrala di nuovo in un terminale',
  portUsed: 'La porta {port} è usata da {who}',
  anotherProgram: 'un altro programma',
  noAnswer: 'È in funzione ma non risponde',
  didNotStart: 'Non è partita',
  log: 'registro: {log}',
  unfinishedNote: 'Reinstallala dal terminale',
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

export interface AppCard {
  id: string;
  heading: string;
  tone: AppTone;
  state: string;
  what: string;
  note: string;
  open: boolean;
  stop: boolean;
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
      return w.unfinishedNote;
    case 'updating':
      return w.updatingNote;
  }
  // The update mark takes the badge: this line says whether the app runs, and the way out.
  return row.update ? `${w.states[row.state]} · ${w.updateBy}` : life;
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
