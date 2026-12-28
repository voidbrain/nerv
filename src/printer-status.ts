import { createHash } from 'node:crypto';
import { nearWhen, type DateLanguage } from './dates.ts';
import { checkedHead, checkedSpools, reportedSpools, type Spool } from './printer-spools.ts';

/**
 * F-087-T11: what NERV knows of the LAN printer now, and the words it answers with. The reading comes from the
 * printer's own status report (`readPrinter`, src/printer-lan.ts) on the base with `prints.printer`; another base asks
 * that one (`prints.slicer`) over the Kaji line. Only numbers in range and short codes cross over, and for a paused
 * print its name cut to plain characters (its resume card shows it, F-087-T16). F-087-T07's watch reads the same report.
 */
export interface PrinterReading {
  /**
   * The printer's gcode_state (IDLE, PREPARE, SLICING, RUNNING, PAUSE, FINISH, FAILED, …), or why there is none: NONE
   * (no printer set), NOCODE (no access code), OFFLINE, UNREADABLE (`why`), BASE_OFFLINE and BASE_OLD (`base`).
   */
  state: string;
  percent?: number;
  minutesLeft?: number;
  layer?: number;
  layers?: number;
  nozzle?: number;
  bed?: number;
  /** The error codes the printer reports now; absent when its report does not say. */
  faults?: string[];
  base?: string;
  why?: PrinterProblemCode;
  /** F-087-T16: the paused print; absent when the printer does not say which print it is. */
  print?: PausedPrint;
  /** F-087-T21: the spools with a filament set; absent from a base that cannot start from one (older). */
  spools?: Spool[];
  /** What is in the print head, as `ams.tray_now` says it: 254 the external spool's, 255 none, 0-15 the AMS place. */
  head?: number;
}
/** A paused print: its name as the owner reads it, and what ties a resume card to it and to this very pause. */
export interface PausedPrint {
  name: string;
  id: string;
}

/**
 * Why a printer could not be read, as a fixed word: an error's own text may hold the printer's address or serial, and
 * this crosses the Kaji line, the chat and the model (review of #2385).
 */
const PROBLEMS = ['CERTIFICATE', 'CA_FILE', 'CONNECTION', 'CODE', 'SILENT', 'BASE_REFUSED', 'BASE_ANSWER'] as const;
export type PrinterProblemCode = (typeof PROBLEMS)[number];

const STATE = /^[A-Z][A-Z0-9_-]{0,19}$/;
const FAULT = /^(?:[0-9A-F]{4}-[0-9A-F]{4}|HMS(?:_[0-9A-F]{4}){4})$/;

/** A number the printer may report, rounded; anything else, or out of range, is left out. */
const within = (value: unknown, min: number, max: number): number | undefined =>
  typeof value === 'number' && value >= min && value <= max ? Math.round(value) : undefined;

const hex = (value: number) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

/**
 * The errors in a full status report: `print_error`, and the `hms` notices that are not only information (the severity
 * is the code's upper half, 4 is information). Undefined when the report has no `print_error`: then nothing is known.
 */
export function printerFaults(report: Record<string, unknown>): string[] | undefined {
  if (typeof report.print_error !== 'number') return undefined;
  const error = hex(report.print_error);
  const faults = report.print_error === 0 ? [] : [`${error.slice(0, 4)}-${error.slice(4)}`];
  for (const h of Array.isArray(report.hms) ? (report.hms as { attr?: unknown; code?: unknown }[]) : []) {
    if (typeof h?.attr !== 'number' || typeof h.code !== 'number' || h.code >>> 16 === 4) continue;
    faults.push(`HMS_${`${hex(h.attr)}${hex(h.code)}`.match(/.{4}/g)!.join('_')}`);
  }
  return faults.slice(0, 10);
}

const PRINT_ID = /^[0-9a-f]{32}$/;
/** A print's name as plain characters: it is the printer's text, shown on a card. */
const printName = (value: unknown): string =>
  typeof value === 'string'
    ? value
        .replace(/^.*[/\\]/, '')
        .replace(/[^\p{L}\p{N} ._()+-]+/gu, ' ')
        .trim()
        .slice(0, 80)
    : '';

/**
 * F-087-T16: the paused print of a full report. The id changes with the job, its file, its start, the place it stopped
 * at, and `turn`, which changes with every command NERV sends to the printer. A print resumed and paused again at the
 * printer's own screen within the same layer and percent reads the same.
 */
function pausedPrint(report: Record<string, unknown>, turn: string): PausedPrint | undefined {
  const name = printName(report.subtask_name) || printName(report.gcode_file);
  if (!name) return undefined;
  const { subtask_name, gcode_file, gcode_start_time, task_id, subtask_id } = report;
  const { layer_num, mc_percent, mc_print_line_number } = report;
  const what = [subtask_name, gcode_file, gcode_start_time, task_id, subtask_id];
  const where = [layer_num, mc_percent, mc_print_line_number, turn];
  const id = createHash('sha256')
    .update(JSON.stringify([...what, ...where]))
    .digest('hex');
  return { name, id: id.slice(0, 32) };
}

/** The reading of a full status report, whose state is already a clean word. `turn`: see `pausedPrint`. */
export function printerReading(state: string, report: Record<string, unknown>, turn = ''): PrinterReading {
  return checkedReading({
    state,
    percent: report.mc_percent,
    minutesLeft: report.mc_remaining_time,
    layer: report.layer_num,
    layers: report.total_layer_num,
    nozzle: report.nozzle_temper,
    bed: report.bed_temper,
    faults: printerFaults(report),
    ...reportedSpools(report),
    print: state === 'PAUSE' ? pausedPrint(report, turn) : undefined,
  })!;
}

/** A reading with only its known fields, in range; undefined when it names no state. */
export function checkedReading(value: unknown): PrinterReading | undefined {
  const v = value as Record<string, unknown> | null | undefined;
  if (!v || typeof v !== 'object' || typeof v.state !== 'string' || !STATE.test(v.state)) return undefined;
  const numbers = {
    percent: within(v.percent, 0, 100),
    minutesLeft: within(v.minutesLeft, 0, 60_000),
    layer: within(v.layer, 0, 100_000),
    layers: within(v.layers, 0, 100_000),
    nozzle: within(v.nozzle, -50, 500),
    bed: within(v.bed, -50, 500),
  };
  const { name, id } = (v.print ?? {}) as { name?: unknown; id?: unknown };
  const spools = checkedSpools(v.spools);
  const head = checkedHead(v.head);
  return {
    state: v.state,
    ...Object.fromEntries(Object.entries(numbers).filter(([, n]) => n !== undefined)),
    ...(Array.isArray(v.faults)
      ? { faults: v.faults.filter((f): f is string => typeof f === 'string' && FAULT.test(f)).slice(0, 10) }
      : {}),
    ...(PROBLEMS.includes(v.why as PrinterProblemCode) ? { why: v.why as PrinterProblemCode } : {}),
    ...(printName(name) && typeof id === 'string' && PRINT_ID.test(id) ? { print: { name: printName(name), id } } : {}),
    ...(spools ? { spools } : {}),
    ...(head !== undefined ? { head } : {}),
  };
}

// --- The Kaji line: the base with the printer is asked by the others ------------------------------------------------

/** On the base with the printer (`POST /kaji/printer`): only a base in `prints.accept` is answered. */
export async function answerPrinterAsk(
  accept: readonly string[],
  from: string,
  read: () => Promise<PrinterReading>,
): Promise<{ status: number; value: unknown }> {
  if (!accept.includes(from))
    return { status: 403, value: { error: `this base does not show its printer to ${from}` } };
  return { status: 200, value: { printer: await read() } };
}

/** On the asking base: the printer as `base` reads it, or why it could not be asked. */
export async function askRemotePrinter(base: string, ask: () => Promise<unknown>): Promise<PrinterReading> {
  try {
    const answer = (await ask()) as { printer?: unknown } | undefined;
    return checkedReading(answer?.printer) ?? { state: 'UNREADABLE', why: 'BASE_ANSWER' };
  } catch (error) {
    const e = error as { code?: string; status?: number };
    if (e.code !== 'EREFUSED') return { state: 'BASE_OFFLINE', base };
    if (e.status === 404) return { state: 'BASE_OLD', base };
    return { state: 'UNREADABLE', why: 'BASE_REFUSED' };
  }
}

/** The result of printer.status, or of printer.pause, on a base whose printer is on another one: the coordinator asks that base (`remote`). */
export interface PendingPrinterStatus {
  state: 'ASKING';
  line: string;
  remote: string;
}
export const isPendingPrinterStatus = (value: unknown): value is PendingPrinterStatus =>
  (value as PendingPrinterStatus | null)?.state === 'ASKING' &&
  typeof (value as PendingPrinterStatus).remote === 'string';

// --- Words -----------------------------------------------------------------------------------------------------------

const POLITE =
  /^(?:(?:ciao|hey|ehi|hi)\s+)?(?:(?:nerv|misato)\s+)?|\s+(?:per favore|per piacere|grazie|please|now|adesso|ora)$/g;
const IT_THING = String.raw`(?:la\s+|della\s+|di\s+)?(?:stampa(?:nte)?|stampa\s+in\s+corso|stampante\s+3d)`;
const EN_THING = String.raw`(?:the\s+|my\s+)?(?:3d\s+)?print(?:er)?`;
const STATUS_ASKS = [
  String.raw`(?:(?:qual\s+(?:è|e')|com'(?:è|e')|dimmi|mostrami)\s+)?(?:lo\s+)?stato\s+${IT_THING}`,
  String.raw`a\s+che\s+punto\s+(?:è|e'|e|siamo\s+con)\s+${IT_THING}(?:\s+sulla\s+stampante)?`,
  String.raw`come\s+(?:va|procede|sta(?:\s+andando)?)\s+${IT_THING}`,
  String.raw`quanto\s+manca(?:\s+(?:al)?la\s+(?:fine\s+della\s+)?stampa)`,
  String.raw`(?:la\s+stampa\s+(?:è|e')\s+finita|(?:è|e')\s+finita\s+la\s+stampa)`,
  String.raw`(?:(?:what(?:'s|\s+is)|show(?:\s+me)?|check)\s+)?${EN_THING}\s+status`,
  String.raw`(?:what(?:'s|\s+is)\s+)?(?:the\s+)?status\s+of\s+${EN_THING}`,
  String.raw`how(?:'s|\s+is)\s+${EN_THING}(?:\s+(?:going|doing|coming\s+along))?`,
  String.raw`how\s+far\s+(?:along\s+)?is\s+${EN_THING}(?:\s+on\s+the\s+printer)?`,
  String.raw`how\s+long\s+(?:until|till|before)\s+${EN_THING}\s+(?:is\s+(?:done|finished|over)|ends|finishes)`,
  String.raw`is\s+${EN_THING}\s+(?:done|finished)(?:\s+yet)?`,
].map((ask) => new RegExp(`^${ask}$`, 'u'));

/** The owner's words as the phrase lists read them: lower case, one space, no closing mark or courtesy. */
export const plainAsk = (message: string): string =>
  message
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[\s,]+/g, ' ')
    .replace(/[?!. ]+$/, '')
    .trim()
    .replace(POLITE, '');

/** The whole message asks how the printer or its print is; anything more than that goes to Misato as before. */
export const isPrinterStatusAsk = (message: string): boolean =>
  message.length <= 120 && STATUS_ASKS.some((ask) => ask.test(plainAsk(message)));

const WORDS = {
  it: {
    IDLE: 'La stampante è accesa e non sta stampando',
    PREPARE: 'La stampante si prepara a stampare',
    SLICING: 'La stampante si prepara a stampare',
    RUNNING: 'La stampante sta stampando',
    PAUSE: 'La stampa è in pausa',
    FINISH: "L'ultima stampa è finita; ora la stampante non sta stampando",
    FAILED: "L'ultima stampa non è arrivata alla fine (annullata o fallita); ora la stampante non sta stampando",
    NONE: 'Nessuna stampante è collegata a NERV',
    NOCODE: 'Il codice di accesso della stampante non è impostato: esegui nerv printer code sulla sua base',
    OFFLINE: 'La stampante non risponde: è spenta o non è in rete',
    other: (state: string) => `La stampante segnala lo stato ${state}`,
    unreadable: 'Non riesco a leggere la stampante',
    problems: {
      CERTIFICATE: 'il dispositivo che risponde non è la stampante configurata (certificato diverso)',
      CA_FILE:
        'il suo certificato non si può verificare: controlla il file indicato da prints.printer.ca sulla base della stampante',
      CONNECTION: 'la connessione sicura con la stampante non è riuscita',
      CODE: 'la stampante rifiuta il codice di accesso: controllalo con nerv printer code sulla sua base',
      SILENT: 'la stampante si è collegata ma non ha mandato il suo stato',
      BASE_REFUSED: 'la base della stampante non accetta domande da questa base (prints.accept)',
      BASE_ANSWER: 'la base della stampante ha dato una risposta che NERV non capisce',
    },
    baseOffline: (base: string) => `${base}, la base della stampante, non risponde: non so come sta la stampante`,
    baseOld: (base: string) => `${base}, la base della stampante, non sa ancora rispondere: va aggiornata`,
    layer: (n: number, of?: number) => `strato ${n}${of ? ` di ${of}` : ''}`,
    left: (time: string, end?: string) => `mancano circa ${time}${end ? ` (fine: ${end})` : ''}`,
    nozzle: 'ugello',
    bed: 'piatto',
    faults: 'La stampante segnala',
  },
  en: {
    IDLE: 'The printer is on and is not printing',
    PREPARE: 'The printer is getting ready to print',
    SLICING: 'The printer is getting ready to print',
    RUNNING: 'The printer is printing',
    PAUSE: 'The print is paused',
    FINISH: 'The last print is finished; the printer is not printing now',
    FAILED: 'The last print did not finish (cancelled or failed); the printer is not printing now',
    NONE: 'No printer is connected to NERV',
    NOCODE: "The printer's access code is not set: run nerv printer code on its base",
    OFFLINE: 'The printer does not answer: it is off or not on the network',
    other: (state: string) => `The printer reports the state ${state}`,
    unreadable: 'I cannot read the printer',
    problems: {
      CERTIFICATE: 'the device that answers is not the configured printer (another certificate)',
      CA_FILE: "its certificate cannot be verified: check the file named by prints.printer.ca on the printer's base",
      CONNECTION: 'the secure connection to the printer failed',
      CODE: 'the printer refuses the access code: check it with nerv printer code on its base',
      SILENT: 'the printer connected but did not send its state',
      BASE_REFUSED: 'the base with the printer takes no questions from this base (prints.accept)',
      BASE_ANSWER: 'the base with the printer gave an answer NERV does not understand',
    },
    baseOffline: (base: string) =>
      `${base}, the base with the printer, does not answer: I do not know how the printer is`,
    baseOld: (base: string) => `${base}, the base with the printer, cannot answer yet: it needs an update`,
    layer: (n: number, of?: number) => `layer ${n}${of ? ` of ${of}` : ''}`,
    left: (time: string, end?: string) => `about ${time} left${end ? ` (done: ${end})` : ''}`,
    nozzle: 'nozzle',
    bed: 'bed',
    faults: 'The printer reports',
  },
} as const;
const JOB = new Set(['PREPARE', 'SLICING', 'RUNNING', 'PAUSE']);

const duration = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;

/** The reading as the owner reads it: the state first, then the job, the temperatures and the errors it reports. */
export function printerStatusText(
  r: PrinterReading,
  language: DateLanguage,
  at: { now: Date; timeZone: string },
): string {
  const w = WORDS[language];
  if (r.state === 'UNREADABLE') return `${w.unreadable}${r.why ? `: ${w.problems[r.why]}` : ''}.`;
  if (r.state === 'BASE_OFFLINE') return `${w.baseOffline(r.base ?? '?')}.`;
  if (r.state === 'BASE_OLD') return `${w.baseOld(r.base ?? '?')}.`;
  const known = (w as Record<string, unknown>)[r.state];
  const head = typeof known === 'string' && STATE.test(r.state) ? known : w.other(r.state);
  const job: string[] = [];
  if (JOB.has(r.state)) {
    if (r.percent !== undefined) job.push(`${r.percent}%`);
    if (r.layer) job.push(w.layer(r.layer, r.layers));
    if (r.minutesLeft) {
      const end = at.now.getTime() + r.minutesLeft * 60_000;
      // A paused print has no finish time.
      job.push(
        w.left(
          duration(r.minutesLeft),
          r.state === 'PAUSE' ? undefined : nearWhen(end, at.now.getTime(), language, { timeZone: at.timeZone }),
        ),
      );
    }
  }
  const heat = [
    ...(r.nozzle !== undefined ? [`${w.nozzle} ${r.nozzle} °C`] : []),
    ...(r.bed !== undefined ? [`${w.bed} ${r.bed} °C`] : []),
  ].join(', ');
  return [
    `${head}${job.length ? `: ${job.join(', ')}` : ''}.`,
    ...(heat ? [`${heat[0]!.toUpperCase()}${heat.slice(1)}.`] : []),
    ...(r.faults?.length ? [`${w.faults}: ${r.faults.join(', ')}.`] : []),
  ].join(' ');
}

/** printer.status's result, which a model may read: the reading without the paused print, and the owner's line. */
export const printerStatusResult = (
  { print: _print, ...reading }: PrinterReading,
  language: DateLanguage,
  timeZone: string,
) => ({
  ...reading,
  line: printerStatusText(reading, language, { now: new Date(), timeZone }),
});
