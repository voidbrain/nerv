import type { DateLanguage } from './dates.ts';
import { checkedReading, plainAsk, printerStatusText, type PrinterReading } from './printer-status.ts';

/**
 * F-087-T16: pausing and resuming the LAN printer's print. The owner decided on 2026-12-22: "yes, pause without card,
 * resume with card". Both are physical actions like printer.start; a resume needs the same approval card. The one
 * exception is a pause the owner asks for in so many words in NERV's own chat or CLI: `StoreSorties.pausePrinter` is
 * the only code that runs one without a card, and it reads the owner's words again itself (`printerCommand`).
 */
export type PrinterCommand = 'pause' | 'resume';

/**
 * What came of a command: the printer's reading, whether the command went out (once), and whether the printer said so.
 * The state UNKNOWN: no answer came back, so the command may or may not have gone out.
 */
export interface PrinterControl extends PrinterReading {
  sent: boolean;
  confirmed: boolean;
}

const IT_PRINT = String.raw`(?:la\s+)?stampa(?:nte)?`;
const EN_PRINT = String.raw`(?:the\s+|my\s+)?(?:3d\s+)?print(?:er|ing)?`;
const COMMANDS: [PrinterCommand | 'which', RegExp][] = [
  ['pause', new RegExp(`^(?:metti\\s+in\\s+pausa|sospendi|pausa)\\s+${IT_PRINT}$`, 'u')],
  ['pause', new RegExp(`^metti\\s+${IT_PRINT}\\s+in\\s+pausa$`, 'u')],
  ['pause', new RegExp(`^pause\\s+${EN_PRINT}$`, 'u')],
  ['resume', new RegExp(`^(?:riprendi|continua|fai\\s+ripartire)\\s+${IT_PRINT}$`, 'u')],
  ['resume', new RegExp(`^resume\\s+${EN_PRINT}$`, 'u')],
  ['which', /^(?:metti(?:la|lo)?\s+in\s+pausa|pausa|riprendi(?:la|lo)?|(?:pause|resume)(?:\s+it)?)$/u],
];

/**
 * The whole message asks to pause or resume the print, or says only "pausa" or "riprendi", which may also mean one of
 * NERV's queues (`which`: NERV asks). Anything more, a quote or a queue's name is none of them.
 */
export function printerCommand(message: string): PrinterCommand | 'which' | undefined {
  if (message.length > 80) return undefined;
  const ask = plainAsk(message);
  return COMMANDS.find(([, words]) => words.test(ask))?.[0];
}

/** Why a print in this state cannot take the command, or undefined when it can. Resume needs a report free of errors. */
export function commandRefused(command: PrinterCommand, reading: PrinterReading): 'state' | 'errors' | undefined {
  if (reading.state !== (command === 'pause' ? 'RUNNING' : 'PAUSE')) return 'state';
  return command === 'resume' && reading.faults?.length !== 0 ? 'errors' : undefined;
}

const WORDS = {
  it: {
    done: 'Fatto, lo conferma la stampante.',
    not: { pause: 'Non ho messo in pausa niente.', resume: 'Non ho ripreso la stampa.' },
    notPaused: (why: string) => `Non ho messo in pausa la stampa. ${why}`,
    unconfirmed:
      'Ho mandato il comando alla stampante una volta, ma la stampante non ha confermato: guardala prima di riprovare.',
    lost: (base: string) => `${base} non ha risposto: non so se la stampa è in pausa. Guarda la stampante.`,
    unknown: 'NERV non ha avuto risposta: non so se la stampa è in pausa. Guarda la stampante.',
    noErrorField: 'La stampante non dice se ha errori: controllala prima.',
    faulty: 'Risolvi prima l’errore sulla stampante.',
    typed: 'Per sicurezza lo faccio solo se lo scrivi tu nella chat della base principale di NERV.',
    which: {
      pause:
        'Che cosa metto in pausa: la stampa o una coda? Per la stampa scrivi «metti in pausa la stampa»; ogni coda ha i suoi pulsanti nella dashboard.',
      resume:
        'Che cosa riprendo: la stampa o una coda? Per la stampa scrivi «riprendi la stampa»; ogni coda ha i suoi pulsanti nella dashboard.',
    },
    card: 'Per riprenderla approva la card.',
    approved: (base: string) =>
      `Approvato: il comando va a ${base}, che risponde qui con quello che dice la stampante.`,
    notOffered: (base: string) =>
      `Non ho ripreso la stampa. ${base} non offre ancora printer.resume: su quella base ripeti nerv kaji offer con le offerte di adesso più printer.resume.`,
  },
  en: {
    done: 'Done, the printer confirms it.',
    not: { pause: 'I did not pause anything.', resume: 'I did not resume the print.' },
    notPaused: (why: string) => `I did not pause the print. ${why}`,
    unconfirmed:
      'I sent the command to the printer once, but it has not confirmed: check the printer before you try again.',
    lost: (base: string) => `${base} did not answer: I do not know whether the print is paused. Check the printer.`,
    unknown: 'NERV got no answer: I do not know whether the print is paused. Check the printer.',
    noErrorField: 'The printer does not say whether it has errors: check it first.',
    faulty: 'Clear the error on the printer first.',
    typed: "For safety I do it only when you write it yourself in the chat of NERV's main base.",
    which: {
      pause:
        'What do I pause: the print or a queue? For the print write "pause the print"; each queue has its own buttons in the dashboard.',
      resume:
        'What do I resume: the print or a queue? For the print write "resume the print"; each queue has its own buttons in the dashboard.',
    },
    card: 'Approve the card to resume it.',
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
  if (r.state === 'UNKNOWN') return w.unknown;
  if (r.state === 'BASE_OFFLINE' && command === 'pause') return w.lost(r.base ?? '?');
  const status = `${w.not[command]} ${printerStatusText(r, language, at)}`;
  if (commandRefused(command, r) !== 'errors') return status;
  return `${status} ${r.faults ? w.faulty : w.noErrorField}`;
}

/** printer.pause's and printer.resume's result: what happened and the line the owner reads. */
export const printerControlResult = (
  command: PrinterCommand,
  r: PrinterControl,
  language: DateLanguage,
  timeZone: string,
) => ({ ...r, line: printerControlText(command, r, language, { now: new Date(), timeZone }) });

// --- The Kaji line: the main base passes on the owner's words ---------------------------------------------------------

/**
 * On the base with the printer (`POST /kaji/printer/pause`): the body is the owner's words and nothing else, and they
 * must say pause here too. `pause` refuses any sender but the main base in `prints.accept` (StoreSorties.pausePrinter).
 */
export async function answerPrinterPause(
  body: unknown,
  pause: (words: string) => Promise<PrinterControl>,
): Promise<{ status: number; value: unknown }> {
  const words = (body as { words?: unknown } | null | undefined)?.words;
  if (typeof words !== 'string' || Object.keys(body as object).length !== 1 || printerCommand(words) !== 'pause')
    return { status: 400, value: { error: 'not a request to pause the print' } };
  try {
    return { status: 200, value: { printer: await pause(words) } };
  } catch (error) {
    return { status: 403, value: { error: (error instanceof Error ? error.message : 'refused').slice(0, 250) } };
  }
}

/** On the main base: asks once. No answer means not known, never "not paused". */
export async function askRemotePause(base: string, ask: () => Promise<unknown>): Promise<PrinterControl> {
  const no = { sent: false, confirmed: false };
  try {
    const printer = ((await ask()) as { printer?: unknown } | undefined)?.printer;
    const reading = checkedReading(printer);
    const { sent, confirmed } = (printer ?? {}) as { sent?: unknown; confirmed?: unknown };
    // An answer that is not understood: the command may have gone out.
    if (!reading || typeof sent !== 'boolean' || typeof confirmed !== 'boolean') return { state: 'UNKNOWN', ...no };
    return { ...reading, sent, confirmed };
  } catch (error) {
    const e = error as { code?: string; status?: number; message?: string };
    if (e.code !== 'EREFUSED') return { state: 'BASE_OFFLINE', base, ...no };
    if (e.status === 404) return { state: 'BASE_OLD', base, ...no };
    return { state: 'UNREADABLE', why: `${base}: ${(e.message ?? 'refused').slice(0, 250)}`, ...no };
  }
}
