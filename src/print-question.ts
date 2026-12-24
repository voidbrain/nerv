import { ownerDeclined, type Step } from './misato.ts';
import type { PrintPartReply } from './print-job.ts';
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
  /** Other plates of this request that are ready too. */
  others: string[];
}
type Why = 'refused' | 'no-answer' | 'offline';

const isStart = (step: Step) =>
  step.tool === 'printer.start' || (step.tool === 'kaji.run' && step.args?.tool === 'printer.start');
const pathOf = (step: Step): unknown =>
  (step.tool === 'kaji.run' ? (step.args?.args as Record<string, unknown> | undefined) : step.args)?.gcode3mfPath;

/** The start was refused by a judge, before any card: not by the owner, and nothing ran. */
export const judgeRefused = (step: Step): boolean => isStart(step) && step.outcome === 'reject' && !ownerDeclined(step);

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
    const list = Array.isArray(parts) ? parts.map((part) => `${part.count} × "${part.name}"`).join(' + ') : '';
    const what = list || p!.parts;
    return (what ? `${what}${p!.drone ? ` · ${p!.drone}` : ''}` : p!.gcode3mfPath.split(/[\\/]/).at(-1)!).slice(0, 400);
  };
  return {
    ...(base
      ? { tool: 'kaji.run' as const, args: { base, tool: 'printer.start', args: { ...plate.lanPrint } }, base }
      : { tool: 'printer.start' as const, args: { ...plate.lanPrint } }),
    what: named(plate),
    others: all.slice(1, 3).map(named),
  };
}

const WORDS = {
  it: {
    ask: (what: string) =>
      `La piastra è pronta: ${what}. La stampo? Rispondi sì o no: dopo il sì arriva la scheda da approvare.`,
    refused: 'Un controllo di NERV non ha riconosciuto in questa piastra quello che hai chiesto.',
    'no-answer': 'La stampa non è partita: il modello non ha finito la risposta.',
    offline: (base: string) => `${base} adesso non risponde.`,
    others: (what: string) => `È pronta anche: ${what}; chiedila dopo.`,
    no: 'Va bene, non la stampo.',
    again: (what: string) =>
      `Non la stampo: un controllo di NERV l'ha rifiutata di nuovo. La piastra (${what}) resta pronta nella cartella prints-out.`,
    closed: (what: string) =>
      `La piastra è pronta: ${what}. La stampa non è partita: per avviarla, chiedimi di nuovo di stamparla.`,
  },
  en: {
    ask: (what: string) =>
      `The plate is ready: ${what}. Shall I print it? Answer yes or no: after a yes you get the card to approve.`,
    refused: 'A check by NERV did not recognise in this plate what you asked for.',
    'no-answer': 'The print has not started: the model did not finish its answer.',
    offline: (base: string) => `${base} does not answer now.`,
    others: (what: string) => `Also ready: ${what}; ask for it afterwards.`,
    no: 'All right, I will not print it.',
    again: (what: string) =>
      `I will not print it: a check by NERV refused it again. The plate (${what}) stays ready in the prints-out folder.`,
    closed: (what: string) =>
      `The plate is ready: ${what}. The print has not started: to start it, ask me again to print it.`,
  },
} as const;
type Language = keyof typeof WORDS;

export function startQuestion(language: Language, plate: ReadyPlate, why: Why): string {
  const words = WORDS[language];
  return [
    why === 'offline' ? words.offline(plate.base ?? 'NERV') : words[why],
    ...(plate.others.length ? [words.others(plate.others.join('; '))] : []),
    words.ask(plate.what),
  ].join(' ');
}
/** Whether the question the owner answers is this one, about this plate. */
export const askedStart = (question: string | undefined, plate: ReadyPlate): boolean =>
  question !== undefined && (['it', 'en'] as const).some((l) => question.endsWith(WORDS[l].ask(plate.what)));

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
export const startReply = (language: Language, plate: ReadyPlate, how: 'no' | 'again' | 'closed'): string =>
  how === 'no' ? WORDS[language].no : WORDS[language][how](plate.what);
