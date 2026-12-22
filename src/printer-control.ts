import type { DateLanguage } from './dates.ts';
import { checkedReading, plainAsk, printerStatusText, type PrinterReading } from './printer-status.ts';

/**
 * F-087-T16: pausing and resuming the LAN printer's print. The owner decided on 2026-12-22: "yes, pause without card,
 * resume with card". Both are physical actions like printer.start; a resume needs the same approval card. The one
 * exception is a pause the owner asks for in so many words in NERV's own chat or CLI: `StoreSorties.pausePrinter` is
 * the only code that runs one without a card, and it reads the owner's words again itself (`printerCommand`).
 */
export type PrinterCommand = 'pause' | 'resume';

/** Why NERV itself sent nothing, decided before anything went out; in words below. */
const REFUSED = [
  ...(['busy', 'late', 'log', 'changed', 'unnamed', 'repeated'] as const),
  ...(['words', 'peer', 'standby', 'rules'] as const),
];
export type RefusedCode = (typeof REFUSED)[number];

/**
 * What came of a command: the printer's reading, whether the command went out (once), and whether the printer said so.
 * `sent: false` is said only of a command NERV did not send. The state UNKNOWN: it may or may not have gone out; the
 * state REFUSED: `refused` says why, and the printer was not read.
 */
export interface PrinterControl extends PrinterReading {
  sent: boolean;
  confirmed: boolean;
  refused?: RefusedCode;
}
const UNKNOWN: PrinterControl = { state: 'UNKNOWN', sent: false, confirmed: false };
export const unknownControl = (): PrinterControl => ({ ...UNKNOWN });

const IT_PRINT = String.raw`(?:la\s+)?stampa(?:nte)?`;
const EN_PRINT = String.raw`(?:the\s+|my\s+)?(?:3d\s+)?print(?:er|ing)?`;
type Asked = PrinterCommand | 'pause?' | 'which' | 'stop';
const COMMANDS: [Asked, RegExp][] = [
  ['pause', new RegExp(`^(?:metti\\s+in\\s+pausa|sospendi|pausa)\\s+${IT_PRINT}$`, 'u')],
  ['pause', new RegExp(`^metti\\s+${IT_PRINT}\\s+in\\s+pausa$`, 'u')],
  ['pause', new RegExp(`^pause\\s+${EN_PRINT}$`, 'u')],
  ['resume', new RegExp(`^(?:riprendi|continua|fai\\s+ripartire)\\s+${IT_PRINT}$`, 'u')],
  ['resume', new RegExp(`^resume\\s+${EN_PRINT}$`, 'u')],
  ['stop', new RegExp(`^(?:ferma|blocca|annulla|interrompi|arresta|cancella|termina|stoppa)\\s+${IT_PRINT}$`, 'u')],
  ['stop', new RegExp(`^(?:stop|cancel|abort|end|kill|halt)\\s+${EN_PRINT}$`, 'u')],
  ['which', /^(?:metti(?:la|lo)?\s+in\s+pausa|pausa|riprendi(?:la|lo)?|(?:pause|resume)(?:\s+it)?)$/u],
];

/**
 * The whole message asks to pause or resume the print, or says only "pausa" or "riprendi", which may also mean one of
 * NERV's queues (`which`: NERV asks), or asks to stop it (`stop`: a fixed answer, NERV has no such command). Anything
 * more, a quote or a queue's name is none of them. A pause written as a question is `pause?`: NERV asks first.
 */
export function printerCommand(message: string): Asked | undefined {
  if (message.length > 80) return undefined;
  const ask = plainAsk(message);
  const asked = COMMANDS.find(([, words]) => words.test(ask))?.[0];
  return asked === 'pause' && message.includes('?') ? 'pause?' : asked;
}

/**
 * The owner's reply to "now?" (`WORDS.sure`) or, with a question `open`, to "now, or is that the answer?" (`WORDS.now`):
 * anything else is an ordinary message.
 */
export function pauseChoice(message: string, open: boolean): 'pause' | 'answer' | undefined {
  const said = plainAsk(message);
  if (printerCommand(message) === 'pause') return 'pause';
  if (!open) return /^(?:s[iì]|ok|yes|adesso|ora|subito|now)$/u.test(said) ? 'pause' : undefined;
  if (/^(?:adesso|ora|subito|pausa|in pausa|metti(?:la)? in pausa|now|pause|pause it|pause (?:it )?now)$/u.test(said))
    return 'pause';
  return /^(?:(?:è |e' )?(?:la )?risposta|(?:it's |that's |it is |that is )?(?:the )?answer)$/u.test(said)
    ? 'answer'
    : undefined;
}

/** Which printer an answer is about, by its base and never its address or serial; empty when none is set. */
export const printerName = (config?: {
  base: { id: string };
  prints?: { printer?: unknown; slicer?: string };
}): string => {
  const base = config?.prints?.printer ? config.base.id : config?.prints?.slicer;
  return base ? `A1 (${base}): ` : '';
};

/** Why a print in this state cannot take the command, or undefined when it can. Resume needs a report free of errors. */
export function commandRefused(command: PrinterCommand, reading: PrinterReading): 'state' | 'errors' | undefined {
  if (reading.state !== (command === 'pause' ? 'RUNNING' : 'PAUSE')) return 'state';
  return command === 'resume' && reading.faults?.length !== 0 ? 'errors' : undefined;
}

const WORDS = {
  it: {
    done: 'Fatto, lo conferma la stampante.',
    not: { pause: 'Non ho messo in pausa niente.', resume: 'Non ho ripreso la stampa.' },
    unconfirmed:
      'Ho mandato il comando alla stampante una volta, ma la stampante non ha confermato: guardala prima di riprovare.',
    lost: (base: string) => `${base} non ha risposto: non so se la stampa è in pausa. Guarda la stampante.`,
    unknown: {
      pause: 'Qualcosa è andato storto: non so se la stampa è in pausa. Guarda la stampante.',
      resume: 'Qualcosa è andato storto: non so se la stampa è ripartita. Guarda la stampante.',
    },
    refused: {
      busy: 'Un altro comando alla stampante è in corso e non ne ho mandato un secondo: guarda la stampante.',
      repeated: 'Ho già ricevuto questa richiesta e vale una volta sola: adesso non ho mandato niente.',
      late: 'La stampante ha risposto troppo tardi.',
      log: 'NERV non riesce a scrivere il suo registro dei comandi: controlla lo spazio su disco.',
      changed: 'La stampa non è più quella della card, o non è più la stessa pausa: chiedilo di nuovo.',
      unnamed: 'La stampante non dice quale stampa è in pausa: riprendila dal suo schermo.',
      words: 'Scrivilo da solo, in un messaggio nuovo.',
      peer: 'La base della stampante lo accetta solo dalla base principale, se è in prints.accept.',
      standby: 'Questa base adesso non è quella principale: scrivilo alla base principale.',
      rules: 'Le regole di sicurezza di NERV non lo permettono.',
    },
    sure: 'Metto in pausa la stampa adesso? Scrivi «adesso».',
    now: 'Metto in pausa la stampa adesso, o è la risposta alla domanda? Scrivi «adesso» o «è la risposta».',
    stop: 'NERV non può fermare o annullare una stampa: può metterla in pausa («metti in pausa la stampa»). Per fermarla usa lo schermo della stampante.',
    noErrorField: 'La stampante non dice se ha errori: controllala prima.',
    faulty: 'Risolvi prima l’errore sulla stampante.',
    typed: 'Per sicurezza lo faccio solo se lo scrivi tu nella chat della base principale di NERV.',
    which: {
      pause:
        'Che cosa metto in pausa: la stampa o una coda? Per la stampa scrivi «metti in pausa la stampa»; ogni coda ha i suoi pulsanti nella dashboard.',
      resume:
        'Che cosa riprendo: la stampa o una coda? Per la stampa scrivi «riprendi la stampa»; ogni coda ha i suoi pulsanti nella dashboard.',
    },
    card: (print: string) =>
      `Per riprendere «${print}» approva la card entro 10 minuti, dopo aver controllato che nessuno abbia le mani nella macchina.`,
    approved: (base: string) =>
      `Approvato: il comando va a ${base}, che risponde qui con quello che dice la stampante.`,
    notOffered: (base: string) =>
      `Non ho ripreso la stampa. ${base} non offre ancora printer.resume: su quella base ripeti nerv kaji offer con le offerte di adesso più printer.resume.`,
  },
  en: {
    done: 'Done, the printer confirms it.',
    not: { pause: 'I did not pause anything.', resume: 'I did not resume the print.' },
    unconfirmed:
      'I sent the command to the printer once, but it has not confirmed: check the printer before you try again.',
    lost: (base: string) => `${base} did not answer: I do not know whether the print is paused. Check the printer.`,
    unknown: {
      pause: 'Something went wrong: I do not know whether the print is paused. Check the printer.',
      resume: 'Something went wrong: I do not know whether the print is running again. Check the printer.',
    },
    refused: {
      busy: 'Another command to the printer is under way and I did not send a second one: check the printer.',
      repeated: 'I already got this request and it counts once: I sent nothing now.',
      late: 'The printer answered too late.',
      log: 'NERV cannot write its log of printer commands: check the disk space.',
      changed: 'It is no longer the print on the card, or no longer the same pause: ask again.',
      unnamed: 'The printer does not say which print is paused: resume it on its own screen.',
      words: 'Write it alone, in a new message.',
      peer: "The printer's base takes it only from the main base, when prints.accept lists it.",
      standby: 'This base is not the main one now: write it to the main base.',
      rules: "NERV's safety rules do not allow it.",
    },
    sure: 'Do I pause the print now? Write "now".',
    now: 'Do I pause the print now, or is that the answer to the question? Write "now" or "that\'s the answer".',
    stop: 'NERV cannot stop or cancel a print: it can pause it ("pause the print"). To stop it, use the printer\'s own screen.',
    noErrorField: 'The printer does not say whether it has errors: check it first.',
    faulty: 'Clear the error on the printer first.',
    typed: "For safety I do it only when you write it yourself in the chat of NERV's main base.",
    which: {
      pause:
        'What do I pause: the print or a queue? For the print write "pause the print"; each queue has its own buttons in the dashboard.',
      resume:
        'What do I resume: the print or a queue? For the print write "resume the print"; each queue has its own buttons in the dashboard.',
    },
    card: (print: string) =>
      `To resume «${print}», check that nobody has hands in the machine, then approve the card within 10 minutes.`,
    approved: (base: string) => `Approved: the command goes to ${base}, which answers here with what the printer says.`,
    notOffered: (base: string) =>
      `I did not resume the print. ${base} does not offer printer.resume yet: on that base run nerv kaji offer again with its offers of now plus printer.resume.`,
  },
} as const;
export const printerControlWords = (language: DateLanguage) => WORDS[language];

/** The question for a bare "metti in pausa" or "riprendi". */
export const whichPrinterCommand = (message: string, language: DateLanguage): string =>
  WORDS[language].which[/paus/i.test(message) ? 'pause' : 'resume'];

/** What the owner reads: done only when the printer reported it, else what is known. */
export function printerControlText(
  command: PrinterCommand,
  r: PrinterControl,
  language: DateLanguage,
  at: { now: Date; timeZone: string },
): string {
  const w = WORDS[language];
  if (r.sent && r.confirmed) return `${w.done} ${printerStatusText(r, language, at)}`;
  if (r.sent) return w.unconfirmed;
  if (r.state === 'UNKNOWN') return w.unknown[command];
  if (r.refused === 'busy') return w.refused.busy;
  if (r.refused === 'repeated') return `${w.refused.repeated} ${printerStatusText(r, language, at)}`;
  if (r.refused) return `${w.not[command]} ${w.refused[r.refused]}`;
  if (r.state === 'BASE_OFFLINE' && command === 'pause') return w.lost(r.base ?? '?');
  const status = `${w.not[command]} ${printerStatusText(r, language, at)}`;
  if (commandRefused(command, r) !== 'errors') return status;
  return `${status} ${r.faults ? w.faulty : w.noErrorField}`;
}

/**
 * What a model may see of an action's arguments: a resume without the id that ties its card to the print (review of
 * #2387). The id is for the card and the printer's base only.
 */
export function promptArgs(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'printer.resume') return { print: args.print };
  return tool === 'kaji.run' && args.tool === 'printer.resume'
    ? { ...args, args: { print: (args.args as { print?: unknown } | undefined)?.print } }
    : args;
}

/** printer.pause's and printer.resume's result: what happened and the line the owner reads, without the print's id. */
export const printerControlResult = (
  command: PrinterCommand,
  { print: _print, ...r }: PrinterControl,
  language: DateLanguage,
  timeZone: string,
) => ({ ...r, line: printerControlText(command, r, language, { now: new Date(), timeZone }) });

/** How long a resume card waits: the owner approves it standing at the printer, not an hour later. */
export const RESUME_CARD_MS = 10 * 60_000;
/** On every resume card, whoever proposed it: the print by name, and what to check first (in both languages). */
export const resumeCardReason = (print: string): string =>
  `«${print}»: prima di approvare controlla che nessuno abbia le mani nella macchina. / Before you approve, check that nobody has hands in the machine.`;

// --- The Kaji line: the main base passes on the owner's words ---------------------------------------------------------

/**
 * On the base with the printer (`POST /kaji/printer/pause`): the body is the owner's words and the name of his request,
 * and the words must say pause here too. `pause` refuses any sender but the main base in `prints.accept`
 * (StoreSorties.pausePrinter); when it fails otherwise, the command may have gone out.
 */
export async function answerPrinterPause(
  body: unknown,
  pause: (words: string, id: string) => Promise<PrinterControl>,
): Promise<{ status: number; value: unknown }> {
  const { words, id, ...more } = (body ?? {}) as { words?: unknown; id?: unknown };
  if (
    typeof words !== 'string' ||
    printerCommand(words) !== 'pause' ||
    typeof id !== 'string' ||
    !/^[0-9a-f]{32}$/.test(id) ||
    Object.keys(more).length
  )
    return { status: 400, value: { error: 'not a request to pause the print' } };
  return { status: 200, value: { printer: await pause(words, id).catch(unknownControl) } };
}

/** On the main base: asks once. No answer means not known, never "not paused". */
export async function askRemotePause(base: string, ask: () => Promise<unknown>): Promise<PrinterControl> {
  const no = { sent: false, confirmed: false };
  try {
    const printer = ((await ask()) as { printer?: unknown } | undefined)?.printer;
    const reading = checkedReading(printer);
    const { sent, confirmed, refused } = (printer ?? {}) as { sent?: unknown; confirmed?: unknown; refused?: unknown };
    const why = REFUSED.find((code) => code === refused);
    // An answer that is not understood: the command may have gone out.
    if (!reading || typeof sent !== 'boolean' || typeof confirmed !== 'boolean' || refused !== why)
      return unknownControl();
    if (reading.state === 'REFUSED' && !why) return unknownControl();
    return { ...reading, sent, confirmed, ...(why ? { refused: why } : {}) };
  } catch (error) {
    const e = error as { code?: string; status?: number };
    if (e.code !== 'EREFUSED') return { state: 'BASE_OFFLINE', base, ...no };
    if (e.status === 404) return { state: 'BASE_OLD', base, ...no };
    // Refused at its door, before its pause was called.
    if (e.status === 400 || e.status === 401 || e.status === 403) return { state: 'REFUSED', refused: 'peer', ...no };
    return unknownControl();
  }
}
