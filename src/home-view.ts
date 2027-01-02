/**
 * F-130-T33: the words of Home, the page NERV opens on: the state in one line, what an approval asks in plain words,
 * and when a reminder or a message is. Plain TypeScript, no framework; Italian and English.
 */
import { dayNumber, formatDate, type DateLanguage } from './dates.ts';
import type { ApprovalRow, HealthGlance, SortieRow } from './dashboard-view.ts';
import { githubCardText } from './needs-view.ts';
import { flat } from './outside-text.ts';
import { printCardText, startsPrint } from './print-plate.ts';

const WORDS = {
  en: {
    state: {
      ok: ['✓', 'All well', 'Nothing is broken or stuck.'],
      degraded: ['!', 'Needs a look', ''],
      issue: ['✗', 'Something is down', 'A process of NERV is not running.'],
      unknown: ['·', 'Checking', 'Reading the state.'],
    },
    yesterday: 'Yesterday',
    today: 'Today',
    tomorrow: 'Tomorrow',
    allDay: 'all day',
    from: 'from',
    until: 'until',
    says: 'says no:',
    seats: { melchior: 'Rules', balthasar: 'Protection', casper: 'Intent' } as Record<string, string>,
    asked: (words: string) => `The request: “${words}”.`,
    undo: 'This cannot be undone.',
    waits: 'waits for your yes',
    waited: 'asked for your yes',
    nothing: 'Nothing happens until you decide.',
    expires: (n: number) => (n < 1 ? 'Expires in less than a minute.' : `Expires in ${n} min.`),
    expired: 'Expired: it can no longer be approved.',
  },
  it: {
    state: {
      ok: ['✓', 'Tutto bene', 'Niente di rotto o bloccato.'],
      degraded: ['!', 'Da guardare', ''],
      issue: ['✗', 'Qualcosa è fermo', 'Un processo di NERV non è in funzione.'],
      unknown: ['·', 'Controllo', 'Leggo lo stato.'],
    },
    yesterday: 'Ieri',
    today: 'Oggi',
    tomorrow: 'Domani',
    allDay: 'tutto il giorno',
    from: 'dalle',
    until: 'entro le',
    says: 'dice no:',
    seats: { melchior: 'Regole', balthasar: 'Protezione', casper: 'Intento' } as Record<string, string>,
    asked: (words: string) => `La richiesta: “${words}”.`,
    undo: 'Non si può annullare.',
    waits: 'aspetta il tuo sì',
    waited: 'ha chiesto il tuo sì',
    nothing: 'Non succede niente finché non decidi.',
    expires: (n: number) => (n < 1 ? 'Scade fra meno di un minuto.' : `Scade fra ${n} min.`),
    expired: 'Scaduta: non si può più approvare.',
  },
} satisfies Record<DateLanguage, unknown>;

/** What each tool that asks for a yes does, in plain words; a tool not listed is named as it is. */
const ASKS: Record<string, [en: string, it: string]> = {
  'memory.remember': ['Remember this', 'Ricorda questo'],
  'memory.edit': ['Change something it remembers', 'Cambia un ricordo'],
  'memory.forget': ['Forget something', 'Dimentica un ricordo'],
  'docs.save': ['Save a document', 'Salva un documento'],
  'docs.edit': ['Change a document', 'Modifica un documento'],
  'docs.forget': ['Delete a document', 'Elimina un documento'],
  'gmail.draft': ['Write a mail draft', 'Scrivi una bozza di mail'],
  'gmail.send': ['Send a mail', 'Invia una mail'],
  'reminders.add': ['Add a reminder', 'Aggiungi un promemoria'],
  'reminders.update': ['Change a reminder', 'Modifica un promemoria'],
  'reminders.cancel': ['Cancel a reminder', 'Annulla un promemoria'],
  'settings.schedule': [
    'Change when the daily brief and the nightly memory run start',
    'Cambia l’ora del riepilogo quotidiano e del riordino notturno dei ricordi',
  ],
  'browser.click': ['Click on a web page', 'Clicca su una pagina web'],
  'printer.start': ['Start a print', 'Avvia una stampa'],
  'printer.pause': ['Pause the print', 'Metti in pausa la stampa'],
  'printer.resume': ['Resume the print', 'Riprendi la stampa'],
  'coding.start_job': ['Start a coding job', 'Avvia un lavoro di programmazione'],
  'coding.push_pr': ['Push a pull request', 'Pubblica una pull request'],
  'coding.install_package': ['Install a package', 'Installa un pacchetto'],
  'github.land_pr': ['Land a pull request', 'Unisci una pull request'],
  'github.train_add': ['Add a pull request to the next train', 'Aggiungi una pull request al prossimo treno'],
  'github.update_branch': ['Update a pull request', 'Aggiorna una pull request'],
  'github.rerun_failed': ['Rerun failed checks', 'Rilancia i controlli falliti'],
  'lane.approve': ['Turn on a lane', 'Attiva una corsia'],
  'queue.start_batch': ['Start a batch', 'Avvia un lotto'],
  'queue.set': ['Save a queue', 'Salva una coda'],
  'policy.lower_sync': ['Lower the Sync Ratio threshold', 'Abbassa la soglia del Sync Ratio'],
  'queue.change': ['Add or change a queue', 'Aggiungi o cambia una coda'],
  'queue.go_on': ['Let a queue go on past 90%', 'Lascia andare avanti una coda oltre il 90%'],
  'coding.stop_job': ['Stop a coding job', 'Ferma un lavoro di programmazione'],
  'coding.followup_job': ['Ask a coding job for changes', 'Chiedi modifiche a un lavoro di programmazione'],
  'coding.approve_pr': ['Approve a pull request', 'Approva una pull request'],
  'solution.reorder_pr': ['Change the order of the steps', 'Cambia l’ordine dei passi'],
  'solution.positions_pr': ['Change the order of the Workshop', 'Cambia l’ordine del Workshop'],
  'solution.area_edit_pr': ['Change a project’s areas', 'Cambia le aree di un progetto'],
  'solution.notes_pr': ['Add your notes to the steps', 'Aggiungi le tue note ai passi'],
  'solution.runner_pr': ['Choose who does a step', 'Scegli chi fa un passo'],
  'solution.new_record_pr': ['Add something new to a project', 'Aggiungi una novità a un progetto'],
  'bambu.handoff': ['Open a print in Bambu Connect', 'Apri una stampa in Bambu Connect'],
  'memory.forget_episode': ['Forget a past conversation', 'Dimentica una conversazione passata'],
  'memory.restore_episode': ['Remember a past conversation again', 'Ricorda di nuovo una conversazione passata'],
  'reminders.restore': ['Bring back a reminder', 'Ripristina un promemoria'],
  'pilots.create': ['Add a pilot', 'Aggiungi un pilota'],
  'pilots.promote': ['Promote a pilot', 'Promuovi un pilota'],
  'pilots.split': ['Split a pilot in two', 'Dividi un pilota in due'],
  'pilots.merge': ['Merge two pilots', 'Unisci due piloti'],
  'pilots.tools': ['Change what a pilot can use', 'Cambia ciò che un pilota può usare'],
  'lists.add_items': ['Add to a list', 'Aggiungi a una lista'],
  'lists.set_done': ['Tick an item of a list', 'Spunta una voce di una lista'],
  'lists.remove_item': ['Remove from a list', 'Togli da una lista'],
  'kaji.run': ['Do something on another base', 'Fai qualcosa su un’altra base'],
  'batteries.chat': ['Note something about a battery', 'Annota qualcosa su una batteria'],
  'batteries.resistance': ['Note a battery’s resistance', 'Annota la resistenza di una batteria'],
  'fleet.chat': ['Update the drones, their parts or the spares', 'Aggiorna i droni, i loro pezzi o i ricambi'],
  'fleet.print': ['Prepare a part to print', 'Prepara un pezzo da stampare'],
  'pantry.purchase': ['Note a purchase for the pantry', 'Annota un acquisto per la dispensa'],
  'pantry.shelf_life': ['Set how long a food keeps', 'Imposta quanto dura un alimento'],
  'desktop.record': ['Record the mouse on the computer', 'Registra il mouse sul computer'],
  'desktop.replay': ['Repeat a mouse recording on the computer', 'Ripeti una registrazione del mouse sul computer'],
  'fpv.import_build': ['Import a drone build', 'Importa il progetto di un drone'],
  'fpv.add_doc': ['Add a document about a drone', 'Aggiungi un documento su un drone'],
};

/** The usual names of what a tool is given, in plain words; another name is shown as it is. */
const NAMES: Record<string, [en: string, it: string]> = {
  title: ['Title', 'Titolo'],
  body: ['Text', 'Testo'],
  due: ['When', 'Quando'],
  end: ['Until', 'Fino a'],
  to: ['To', 'A'],
  subject: ['Subject', 'Oggetto'],
  // B-651-T06: the lists of a package card.
  brings: ['Also brings or changes', 'Porta o cambia anche'],
  bringsKnown: ['Also brings, known already', 'Porta anche, già noti'],
  goesAway: ['Goes away', 'Va via'],
};
const plain = (words: Record<string, [string, string]>, key: string, language: DateLanguage) =>
  Object.hasOwn(words, key) ? words[key]![language === 'it' ? 1 : 0] : key;

export interface StateLine {
  mark: string;
  title: string;
  detail: string;
  tone: 'ok' | 'warn' | 'danger' | 'muted';
}

/** The state in one line: a mark, a few words and why, never colour alone. */
export function stateLine(health: HealthGlance, degraded: readonly string[], language: DateLanguage): StateLine {
  const [mark, title, detail] = WORDS[language].state[health] as [string, string, string];
  return {
    mark,
    title,
    detail: health === 'degraded' ? degraded.join(' · ') : detail,
    tone: ({ ok: 'ok', degraded: 'warn', issue: 'danger', unknown: 'muted' } as const)[health],
  };
}

/**
 * The gate's own standard reasons (policy.ts, ballot): how NERV decided to ask, not something to know before the yes, so
 * Home leaves them to the Dashboard's card. Any other reason, such as a warning about a repeat, always shows.
 */
const STANDARD_REASON =
  /^(Sync Ratio \d+% below \d+%\.|Pattern Blue always needs the owner\.|Every call of this tool waits for the owner\.)$/;

/** The length NERV keeps of a request as its sortie's title (runtime-chat.ts). */
const REQUEST_KEPT = 500;

/** A moment as the tools write it, on a whole minute; one with seconds stays as it is, so nothing is left out. */
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:00(\.0+)?)?(Z|[+-]\d\d:\d\d)$/;

/**
 * An approval in plain words. `fields` holds every argument, whole: what the owner approves is never shortened, a moment is
 * told in the owner's time, and a value keeps its lines to itself; '' names a text that stands alone. `why` quotes the
 * request that Misato is working on, then a reason worth knowing and each seat that voted no. `undo` says when no
 * tool undoes the action.
 */
export function askWords(
  row: ApprovalRow,
  language: DateLanguage,
  timeZone?: string,
  sortie?: Pick<SortieRow, 'pilot' | 'title'>,
): { title: string; fields: { name: string; value: string }[]; undo: string; why: string } {
  const w = WORDS[language];
  const entries = Object.entries(row.args);
  // B-613: a name in a print start keeps to its own line.
  const print = startsPrint(row.tool, row.args);
  const value = (v: unknown) =>
    print
      ? flat(typeof v === 'string' ? v : JSON.stringify(v), 5000)
      : typeof v !== 'string'
        ? JSON.stringify(v)
        : INSTANT.test(v)
          ? formatDate(v, language, { timeZone }).full
          : v;
  const extra = printCardText(row.tool, row.args, language);
  // The text of a fleet.print holds its phrase already.
  const card = githubCardText(row.tool, row.args, language) ?? (row.tool === 'fleet.print' ? extra : null);
  const fields =
    card !== null
      ? [{ name: '', value: card }]
      : entries.map(([name, v]) => ({
          name: entries.length === 1 ? '' : plain(NAMES, name, language),
          value: value(v),
        }));
  const against = row.verdicts
    .filter((v) => v.vote === 'reject')
    .map((v) => `${w.seats[v.seat] ?? v.seat.replace(/^extra:/, '')} ${w.says} ${v.reason}`);
  return {
    title: plain(ASKS, row.tool, language),
    fields: extra === null || extra === card ? fields : [...fields, { name: '', value: extra }],
    undo: (row.undo === undefined ? row.effect === 'irreversible' : row.undo === null) ? w.undo : '',
    why: [
      sortie?.pilot === 'misato' ? w.asked(sortie.title.length < REQUEST_KEPT ? sortie.title : sortie.title + '…') : '',
      [STANDARD_REASON.test(row.reason) ? '' : row.reason, ...against].filter(Boolean).join(' · '),
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/** A card's message among the messages: the card by its name, while it waits and after. */
export function approvalMessage(tool: string, waiting: boolean, language: DateLanguage): string {
  const w = WORDS[language];
  return `${plain(ASKS, tool, language)}: ${waiting ? w.waits : w.waited}`;
}

/** What waits on the owner's yes, and how long: an expired card never approves. */
export function expiryLine(expires: number, now: number, language: DateLanguage): string {
  const w = WORDS[language];
  return expires <= now ? w.expired : `${w.nothing} ${w.expires(Math.floor((expires - now) / 60_000))}`;
}

/** A day near today as a word (Yesterday, Today, Tomorrow), any other as its date. */
function nearDay(iso: string, now: Date, language: DateLanguage, timeZone?: string): string {
  const w = WORDS[language];
  const away = dayNumber(new Date(iso), timeZone) - dayNumber(now, timeZone);
  if (away === -1) return w.yesterday;
  if (away === 0) return w.today;
  if (away === 1) return w.tomorrow;
  return formatDate(iso, language, { now, timeZone }).short;
}

export interface ReminderTime {
  due: string;
  kind?: 'at' | 'all-day' | 'from-to' | 'from' | 'until';
  end?: string | null;
}

/** When a reminder is: "Today, 18:00", "28 Dec · all day", "Tomorrow, 10:00–12:00", "Today, until 18:00". */
export function reminderWhen(r: ReminderTime, now: Date, language: DateLanguage, timeZone?: string): string {
  const w = WORDS[language];
  const time = (iso: string) => formatDate(iso, language, { now, timeZone }).time;
  const start = nearDay(r.due, now, language, timeZone);
  if (r.kind === 'all-day') return `${start} · ${w.allDay}`;
  if (r.kind === 'from') return `${start}, ${w.from} ${time(r.due)}`;
  if (r.kind === 'until') {
    const end = r.end ?? r.due;
    return `${nearDay(end, now, language, timeZone)}, ${w.until} ${time(end)}`;
  }
  if (r.kind === 'from-to' && r.end) {
    const day = nearDay(r.end, now, language, timeZone);
    return `${start}, ${time(r.due)}–${day === start ? '' : `${day}, `}${time(r.end)}`;
  }
  return `${start}, ${time(r.due)}`;
}

/** How far away a reminder is, as the old page said it: "in 5 min", "in 3 h", "in 2 d". */
export function reminderIn(due: string, now: Date, language: DateLanguage): string {
  const it = language === 'it';
  const lead = it ? 'tra' : 'in';
  const min = Math.floor((Date.parse(due) - now.getTime()) / 60_000);
  if (min < 1) return it ? 'tra meno di un minuto' : 'in less than a minute';
  if (min < 60) return `${lead} ${min} min`;
  if (min < 24 * 60) return `${lead} ${Math.floor(min / 60)} h`;
  return `${lead} ${Math.floor(min / (24 * 60))} ${it ? 'g' : 'd'}`;
}

/** When a message came: "Today, 07:00". */
export function messageWhen(created: string, now: Date, language: DateLanguage, timeZone?: string): string {
  return `${nearDay(created, now, language, timeZone)}, ${formatDate(created, language, { now, timeZone }).time}`;
}

/** The longest message shown whole in its row; a longer one, or one of several lines, opens with Read. */
const ROW_TEXT = 160;

/** A message's row: its first line, shortened, and whether there is more to read. */
export function messageRow(message: string): { text: string; more: boolean } {
  const first = message.trim().split('\n', 1)[0]!;
  const text = first.length > ROW_TEXT ? first.slice(0, ROW_TEXT - 1).trimEnd() + '…' : first;
  return { text, more: text !== message.trim() };
}
