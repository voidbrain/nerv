import { ownerDeclined, type Step } from './misato.ts';
import { flat } from './outside-text.ts';
import type { PrintPartReply } from './print-job.ts';
import { startPrintText } from './print-plate.ts';
import { plainAsk } from './printer-status.ts';

/**
 * B-497-T09: a plate NERV sliced is never lost because the judge refused its start or the model did not answer. NERV
 * itself, not a model, names the parts and asks the owner yes or no; a yes proposes the same start again, which still
 * goes through the judges and waits for the owner's card.
 */
export interface ReadyPlate {
  /** The start to propose: exactly the arguments fleet.print wrote. */
  tool: 'printer.start' | 'kaji.run';
  args: Record<string, unknown>;
  base?: string;
  /** What is on the plate, in fleet.print's own words, or its file name. */
  what: string;
  /** B-497-T10: the lines of the owner's card for this start: estimate, plate, the slicer's warnings, colour. */
  card: Record<Language, string>;
  /** Other plates of this request that are ready too. */
  others: string[];
}
type Language = 'it' | 'en';
type Why = 'refused' | 'no-answer' | 'offline';

const isStart = (step: Step) =>
  step.tool === 'printer.start' || (step.tool === 'kaji.run' && step.args?.tool === 'printer.start');
const pathOf = (step: Step): unknown =>
  (step.tool === 'kaji.run' ? (step.args?.args as Record<string, unknown> | undefined) : step.args)?.gcode3mfPath;

/** The start was refused by a judge, before any card: not by the owner, and nothing ran. */
export const judgeRefused = (step: Step): boolean => isStart(step) && step.outcome === 'reject' && !ownerDeclined(step);

/** NERV's own fixed endings (src/printer-lan.ts, `remoteOutcomeText`) for a start that never reached the printer. */
const NOT_SENT =
  /(?:nothing was sent|the print was not started|nothing ran)\.?$|^\S+ (?:did not run|refused) printer\.start: /i;

/** The starts of this request that went out: `running`, one is or may be on the printer; `why`, one surely is not. */
export interface StartNews {
  running: boolean;
  why?: string;
}
/** `remote`: what other bases answered in this sortie. An error NERV does not know leaves "may be running". */
export function startNews(steps: Step[], maybeRan: (step: Step) => boolean, remote: string[] = []): StartNews {
  const answers = remote.filter((text) => NOT_SENT.test(text));
  const reasons = steps
    .filter((step) => isStart(step) && (step.outcome === 'grant' || maybeRan(step)))
    .map((step) =>
      step.error
        ? NOT_SENT.test(step.error)
          ? step.error
          : ''
        : step.tool === 'kaji.run'
          ? (answers.shift() ?? '')
          : '',
    );
  const why = reasons.findLast(Boolean);
  return { running: reasons.includes(''), ...(why ? { why: flat(why, 300) } : {}) };
}

/** The newest plate that was sliced here and whose start never got as far as a card or the printer. */
export function readyPlate(steps: Step[], maybeRan: (step: Step) => boolean): ReadyPlate | undefined {
  const plates = new Map<string, PrintPartReply>();
  for (const step of steps) {
    const result = step.result as PrintPartReply | undefined;
    if (step.tool === 'fleet.print' && step.outcome === 'grant' && !step.error && result?.sliced && result.lanPrint) {
      plates.delete(result.lanPrint.gcode3mfPath);
      plates.set(result.lanPrint.gcode3mfPath, result);
    } else if (isStart(step) && !judgeRefused(step) && (step.outcome !== 'invalid' || maybeRan(step)))
      plates.delete(String(pathOf(step)));
  }
  const all = [...plates.values()].reverse();
  const plate = all[0];
  if (!plate?.lanPrint) return undefined;
  const base = plate.slicedOn;
  // Each name in quotes: a name can hold a comma, and "and" between two names reads as a third part.
  const named = ({ lanPrint: p, plate: parts }: PrintPartReply) => {
    const list = Array.isArray(parts)
      ? parts.map((part) => `${part.count} × "${flat(part.name, 100)}"`).join(' + ')
      : '';
    const what = list || (p!.parts && flat(p!.parts, 900));
    return what
      ? `${what}${p!.drone ? ` · ${flat(p!.drone, 120)}` : ''}`
      : flat(p!.gcode3mfPath.split(/[\\/]/).at(-1)!, 200);
  };
  const start = base
    ? { tool: 'kaji.run' as const, args: { base, tool: 'printer.start', args: { ...plate.lanPrint } }, base }
    : { tool: 'printer.start' as const, args: { ...plate.lanPrint } };
  const card = (language: Language) => startPrintText(start.tool, start.args, language) ?? '';
  return {
    ...start,
    what: named(plate),
    card: { it: card('it'), en: card('en') },
    others: all.slice(1).map((p) => flat(named(p), 200)),
  };
}

const WORDS = {
  it: {
    ask: (what: string, card: string) =>
      `La piastra è pronta: ${what}.\n${card}\nLa stampo? Rispondi sì o no: dopo il sì arriva la scheda da approvare.`,
    refused: 'Un controllo di NERV non ha riconosciuto in questa piastra quello che hai chiesto.',
    'no-answer': 'Il modello non ha finito la risposta e questa piastra non è partita.',
    offline: (base: string) => `${base} adesso non risponde.`,
    running: 'Una stampa di questa richiesta può essere già in corso: guarda prima la stampante.',
    notSent: (why: string) => `La stampa non è partita: ${why}`,
    unfinished: 'Il modello non ha finito la risposta.',
    later: 'La piastra resta pronta: quando è tutto a posto, chiedimi di nuovo di stamparla.',
    others: (what: string) => `È pronta anche: ${what}; chiedila dopo.`,
    no: 'Va bene, non la stampo.',
    again: (what: string, base?: string) =>
      `Non la stampo: un controllo di NERV l'ha rifiutata di nuovo. La piastra (${what}) resta pronta nella cartella prints-out${base ? ` di ${base}` : ''}.`,
    closed: (what: string) =>
      `La piastra è pronta: ${what}. Questa piastra non è partita: per avviarla, chiedimi di nuovo di stamparla.`,
  },
  en: {
    ask: (what: string, card: string) =>
      `The plate is ready: ${what}.\n${card}\nShall I print it? Answer yes or no: after a yes you get the card to approve.`,
    refused: 'A check by NERV did not recognise in this plate what you asked for.',
    'no-answer': 'The model did not finish its answer, and this plate has not started.',
    offline: (base: string) => `${base} does not answer now.`,
    running: 'A print of this request may already be running: look at the printer first.',
    notSent: (why: string) => `The print has not started: ${why}`,
    unfinished: 'The model did not finish its answer.',
    later: 'The plate stays ready: when all is in order, ask me again to print it.',
    others: (what: string) => `Also ready: ${what}; ask for it afterwards.`,
    no: 'All right, I will not print it.',
    again: (what: string, base?: string) =>
      `I will not print it: a check by NERV refused it again. The plate (${what}) stays ready in the prints-out folder${base ? ` of ${base}` : ''}.`,
    closed: (what: string) =>
      `The plate is ready: ${what}. This plate has not started: to start it, ask me again to print it.`,
  },
} as const;

const newsLines = (language: Language, news?: StartNews): string[] => [
  ...(news?.running ? [WORDS[language].running] : []),
  ...(news?.why ? [WORDS[language].notSent(news.why)] : []),
];

export function startQuestion(language: Language, plate: ReadyPlate, why: Why, news?: StartNews): string {
  const words = WORDS[language];
  return [
    ...newsLines(language, news),
    why === 'offline' ? words.offline(plate.base ?? 'NERV') : words[why],
    ...(plate.others.length ? [words.others(plate.others.join('; '))] : []),
    words.ask(plate.what, plate.card[language]),
  ].join(' ');
}
/** Whether the question the owner answers is this one, about this plate. */
export const askedStart = (question: string | undefined, plate: ReadyPlate): boolean =>
  question !== undefined &&
  (['it', 'en'] as const).some((l) => question.endsWith(WORDS[l].ask(plate.what, plate.card[l])));

/** A whole message that is a yes or a no; anything else goes to Misato as an answer. */
export function startChoice(message: string): 'yes' | 'no' | undefined {
  const said = plainAsk(message);
  if (
    /^(?:s[iì]|ok|okay|va bene|yes|yep|sure)(?: (?:grazie|thanks|stampa(?:la)?|avvia(?:la)?|print it|start it))?$/u.test(
      said,
    )
  )
    return 'yes';
  if (/^(?:stampala|avviala|avvia la stampa|print it|start it|start the print)$/u.test(said)) return 'yes';
  return /^(?:no|nope)(?: (?:grazie|thanks))?$/u.test(said) ? 'no' : undefined;
}
export function startReply(language: Language, plate: ReadyPlate, how: 'no' | 'again' | 'closed', news?: StartNews) {
  const words = WORDS[language];
  const said =
    how === 'no' ? words.no : how === 'again' ? words.again(plate.what, plate.base) : words.closed(plate.what);
  return [...newsLines(language, news), said].join(' ');
}
/** The reply of a turn that failed after a start: may be running, or NERV's own reason why it did not start. */
export const startedReply = (language: Language, news: StartNews): string =>
  [...newsLines(language, news), news.running ? WORDS[language].unfinished : WORDS[language].later].join(' ');
