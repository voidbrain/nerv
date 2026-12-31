import { finishLeftPrint, type DecidedPrint } from './approved-print.ts';
import type { Lang } from './lang.ts';
import { REFUSED_BEFORE_GATE, RpcFault } from './rpc.ts';

/**
 * B-651-T02: what the owner reads after a press, also when its answer comes late or is lost. "Not applied" is said only
 * when it is certain that nothing was decided, and never with the name of an inner process.
 */
export const PRESS_WORDS = {
  en: {
    applying: 'Your answer is being applied. I will say how it ends.',
    applyingShort: 'Being applied…',
    not: 'Not applied',
    notShort: 'Could not apply it.',
    nothing: 'nothing was decided, the card is still open.',
    busy: 'NERV is busy and nothing was decided. Press again in a moment.',
    decided: 'This card is decided. What came of it is on the dashboard.',
    open: 'The card is still open: nothing is decided so far. Press again if you still want it.',
    unknown: 'I cannot tell whether your answer was applied. Look at the card on the dashboard.',
    unsure: 'I cannot tell yet whether your answer was taken. Press again: it counts once.',
    already: (word: string) => `Already answered: ${word}; nothing ran again.`,
    alreadyShort: 'Already answered.',
    approve: 'approved',
    reject: 'rejected',
    approved: 'Approved.',
    done: 'Approved and done',
    failed: 'Approved, but it failed',
    rejected: 'Rejected: nothing ran.',
    expired: 'Expired before you decided: nothing ran.',
    answered: (base: string, why: string) => `Not applied: ${base} answered: ${why}`,
    unreachable: (base: string) => `Not applied: ${base} could not be reached. Try again when it is online.`,
  },
  it: {
    applying: 'Sto applicando la tua risposta. Ti dico come va a finire.',
    applyingShort: 'La sto applicando…',
    not: 'Non applicato',
    notShort: 'Non sono riuscito ad applicarla.',
    nothing: 'non è stato deciso nulla, la scheda è ancora aperta.',
    busy: 'NERV è occupato e non è stato deciso nulla. Premi di nuovo tra poco.',
    decided: "Questa scheda è decisa. Com'è andata è sulla dashboard.",
    open: 'La scheda è ancora aperta: per ora non è deciso nulla. Premi di nuovo se la vuoi ancora.',
    unknown: 'Non so dire se la tua risposta è stata applicata. Guarda la scheda sulla dashboard.',
    unsure: 'Non so ancora dire se la tua risposta è arrivata. Premi di nuovo: conta una volta sola.',
    already: (word: string) => `Ha già una risposta: ${word}; non è ripartito nulla.`,
    alreadyShort: 'Ha già una risposta.',
    approve: 'approvata',
    reject: 'rifiutata',
    approved: 'Approvato.',
    done: 'Approvato e fatto',
    failed: 'Approvato, ma non è riuscito',
    rejected: 'Rifiutato: non è partito nulla.',
    expired: 'Scaduta prima della tua decisione: non è partito nulla.',
    answered: (base: string, why: string) => `Non applicato: ${base} ha risposto: ${why}`,
    unreachable: (base: string) => `Non applicato: ${base} non è raggiungibile. Riprova quando è online.`,
  },
};

export interface Decided {
  /** approve, reject, expired…; or, when no answer came: `error` (nothing was decided), `decided`, `open`, `unknown`. */
  decision: string;
  result?: unknown;
  error?: string;
  notRun?: true;
}

/** Why nothing was decided, when the error itself is certain of it: refused with a reason, or never sent. */
export function notDecided(e: unknown, language: Lang): string | undefined {
  if (!(e instanceof RpcFault)) return undefined;
  if (e.code === REFUSED_BEFORE_GATE) return e.message;
  return e.code === -32004 || e.code === -32006 ? PRESS_WORDS[language].busy : undefined;
}

/** The causes of a request to another base that failed before its connection opened: that base got nothing. */
export const NEVER_SENT: readonly string[] = [
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
];

/** The answer that may still come after this error. */
export const lateAnswer = (e: unknown): Promise<unknown> | undefined => (e instanceof RpcFault ? e.late : undefined);

/** Finishes the print a decision left (B-585-T08), also when its answer comes late. */
export async function finishDecided(
  nervous: Parameters<typeof finishLeftPrint>[0],
  decided: Promise<unknown>,
  print: Parameters<typeof finishLeftPrint>[2],
) {
  const finish = (v: unknown) => finishLeftPrint(nervous, v as DecidedPrint, print);
  const answer = await decided.catch((e: unknown) => {
    const late = lateAnswer(e)?.then(finish);
    if (!late) throw e;
    late.catch(() => {});
    throw new RpcFault((e as RpcFault).code, (e as RpcFault).message, late);
  });
  return finish(answer);
}

export function pause(ms: number, stop?: AbortSignal): Promise<undefined> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(timer);
      stop?.removeEventListener('abort', end);
      done(undefined);
    };
    const timer = setTimeout(end, ms);
    if (stop?.aborted) end();
    else stop?.addEventListener('abort', end, { once: true });
  });
}

/** How long a late answer is waited for: its own limit has passed already. */
const LATE_MS = 10 * 60_000;
const LOOK_EVERY_MS = 2000;
const LOOKS = 30;

/**
 * How a decision ended that threw `e`: its late answer, else whether the card is still `open`. Nothing is decided again.
 * `inOrder`: the process that decides also answers `open`, in order, so an open card after the press was never decided.
 * One such answer may have been asked before the press (reads are joined, B-436-T07); the second was not.
 */
export async function endOfDecision(
  e: unknown,
  open: () => Promise<boolean>,
  o: { language: Lang; inOrder: boolean; stop?: AbortSignal; lookEveryMs?: number },
): Promise<Decided> {
  const nothing = (error: string): Decided => ({ decision: 'error', error });
  const refused = notDecided(e, o.language);
  if (refused !== undefined) return nothing(refused);
  const late = lateAnswer(e);
  if (late) {
    const over = new AbortController();
    const end = await Promise.race([
      late.then(
        (v) => v as Decided,
        (x: unknown) => {
          const why = notDecided(x, o.language);
          return why === undefined ? undefined : nothing(why);
        },
      ),
      pause(LATE_MS, o.stop ? AbortSignal.any([o.stop, over.signal]) : over.signal),
    ]);
    over.abort();
    if (end) return end;
  }
  let stillOpen = 0;
  for (let look = 0; look < LOOKS && !o.stop?.aborted; look++) {
    const waits = await open().catch(() => undefined);
    if (waits === false) return { decision: 'decided' };
    stillOpen = waits ? stillOpen + 1 : 0;
    if (o.inOrder && stillOpen === 2) return nothing(PRESS_WORDS[o.language].nothing);
    if (!o.inOrder || !waits) await pause(o.lookEveryMs ?? LOOK_EVERY_MS, o.stop);
  }
  return { decision: stillOpen ? 'open' : 'unknown' };
}

/** What the owner reads after a decision, the same for a tap here and one relayed from the main base. */
export function decisionText(result: Decided & { already?: boolean }, language: Lang = 'en'): string {
  const w = PRESS_WORDS[language];
  const { decision, error } = result;
  if (result.notRun && error) return error;
  if (result.already)
    return w.already(decision === 'approve' ? w.approve : decision === 'reject' ? w.reject : decision);
  if (decision === 'approve')
    return error
      ? `${w.failed}: ${error}`
      : result.result !== undefined
        ? `${w.done}: ${JSON.stringify(result.result).slice(0, 500)}`
        : w.approved;
  if (decision === 'reject') return w.rejected;
  if (decision === 'expired' || decision === 'decided' || decision === 'open' || decision === 'unknown')
    return w[decision];
  return `${w.not}: ${error ?? decision}`;
}
