/**
 * F-164-T92: a queue's state (Running, Waiting, Paused, Stuck or Idle) and why its agent cannot run, in plain words
 * (English and Italian), with what the queue does next: stop and tell the owner once, wait for a provider's reset,
 * or retry once in a fresh session. Plain TypeScript, no framework; the queue supervisor (F-221-T01) applies it.
 */
import { saysLimit } from './headless-resume.ts';
import { RUNNERS, runnerAgent, type Runner } from './queue-runs.ts';
import { AGY_OTHERS, isStaleBucket, type AllowanceSnapshot } from './usage-allowance.ts';

export type QueueState = 'running' | 'waiting' | 'paused' | 'stuck' | 'idle';
export type RunFailureCause =
  | 'runner-missing'
  | 'signed-out'
  | 'bad-config'
  | 'quota'
  | 'rate-limit'
  | 'crash'
  | 'timeout'
  | 'test-first'
  | 'fix-missing'
  /** B-493-T07: NERV's check of agy's sandbox refused the job, as the job's end says; never read from a failure's words. */
  | 'sandbox-check'
  /** B-493-T07: that check could not be done, or the job's packages not installed: also only as the job's end says. */
  | 'check-unfinished'
  | 'check-not-made'
  | 'install-failed'
  | 'use-limit'
  | 'day-credit'
  /** B-614: a job stopped at its usage limit could not go on after the reset. */
  | 'not-resumed'
  /** F-239-T02: the owner has not said yet which Git settings of the repository stay after a stop. */
  | 'git-settings';
export interface Words {
  en: string;
  it: string;
}
export interface RunFailureText {
  reason: string;
  fix: string;
}
export interface RunFailure {
  cause: RunFailureCause;
  /** When the provider's limit resets (ISO time), for a quota or rate limit that says so. */
  resetAt: string | null;
  en: RunFailureText;
  it: RunFailureText;
}
export type FailureAction =
  | { do: 'stuck'; stepBack: boolean; notify: true; logTail: string | null }
  | { do: 'wait'; until: string }
  | { do: 'retry'; freshSession: true }
  /** B-582: the step is left out with the reason, and the queue goes on. */
  | { do: 'skip' };

/** The lines of a failed run's log kept on a Stuck queue. */
const LOG_TAIL_LINES = 10;

const SIGN_IN: Record<string, string> = { claude: 'claude /login', codex: 'codex login', antigravity: 'agy' };

const KINDS: readonly { cause: RunFailureCause; test: Pick<RegExp, 'test'> }[] = [
  { cause: 'runner-missing', test: /is not installed or not on PATH|ENOENT/i },
  {
    cause: 'signed-out',
    test: /not logged in|please run \/login|invalid api key|authentication_error|unauthori[sz]ed|\b401\b|codex login/i,
  },
  { cause: 'rate-limit', test: /rate.?limit|\b429\b|too many requests|overloaded/i },
  { cause: 'quota', test: { test: (text) => saysLimit(text) || /quota|credit balance/i.test(text) } },
  { cause: 'timeout', test: /timed out after/i },
  {
    cause: 'bad-config',
    test: /could not start|needs a local model|unknown model|invalid model|no headless job adapter|not in codingRepos/i,
  },
];

function texts(
  cause: RunFailureCause,
  runner: string,
  resetAt: string | null,
): { en: RunFailureText; it: RunFailureText } {
  // F-272-T13: without a known reset the queue is Stuck, and nothing resumes by itself.
  const wait = resetAt
    ? `Nothing to do: the queue resumes at ${resetAt}.`
    : 'NERV does not know when it resets: once it has, press Pause, then Resume, on the queue in the River.';
  const waitIt = resetAt
    ? `Niente da fare: la coda riparte a ${resetAt}.`
    : 'NERV non sa quando si ripristina: dopo il ripristino premi Metti in pausa e poi Riprendi sulla coda nel River.';
  switch (cause) {
    case 'runner-missing':
      return {
        en: {
          reason: `${runner} is not installed on this Mac, or NERV cannot find it.`,
          fix: `Install ${runner}, check that “${runner} --version” works in Terminal, then press Pause, then Resume, on the queue in the River.`,
        },
        it: {
          reason: `${runner} non è installato su questo Mac, o NERV non lo trova.`,
          fix: `Installa ${runner}, controlla che “${runner} --version” funzioni nel Terminale, poi premi Metti in pausa e poi Riprendi sulla coda nel River.`,
        },
      };
    case 'signed-out': {
      const cmd = SIGN_IN[runner] ?? `${runner} login`;
      return {
        en: {
          reason: `${runner} is signed out.`,
          fix: `Run “${cmd}” in Terminal, then press Pause, then Resume, on the queue in the River.`,
        },
        it: {
          reason: `${runner} non ha un accesso attivo.`,
          fix: `Esegui “${cmd}” nel Terminale, poi premi Metti in pausa e poi Riprendi sulla coda nel River.`,
        },
      };
    }
    case 'bad-config':
      return {
        en: {
          reason: `${runner} could not start with this queue's settings.`,
          fix: "Check the queue's runner and model on the Timeline, then press Pause, then Resume, on the queue in the River.",
        },
        it: {
          reason: `${runner} non è partito con le impostazioni di questa coda.`,
          fix: 'Controlla agente e modello della coda nella Timeline, poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'quota':
      return {
        en: { reason: `${runner} reached its usage limit.`, fix: wait },
        it: {
          reason: `${runner} ha raggiunto il limite di utilizzo.`,
          fix: waitIt,
        },
      };
    case 'rate-limit':
      return {
        en: {
          reason: `${runner} is asked to slow down by its provider.`,
          fix: wait,
        },
        it: {
          reason: `Il fornitore chiede a ${runner} di rallentare.`,
          fix: waitIt,
        },
      };
    case 'timeout':
      return {
        en: {
          reason: `${runner} ran out of time on the step.`,
          fix: 'Read the log’s last lines, then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `${runner} ha finito il tempo sul passo.`,
          fix: 'Leggi le ultime righe del log, poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'test-first':
      return {
        en: {
          reason: `${runner} committed the fix without committing its failing test first.`,
          fix: 'Redo the step on a new branch: a first commit with only the failing test, then the fix; then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `${runner} ha fatto il commit della correzione senza prima un commit del solo test che fallisce.`,
          fix: 'Rifai il passo su un nuovo branch: un primo commit con il solo test che fallisce, poi la correzione; poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'fix-missing':
      return {
        en: {
          reason: `${runner} committed only the failing test, the fix is missing.`,
          fix: 'Redo the step on a new branch: the failing test, then the fix (a step that is only a test names only test files in its resources); then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `${runner} ha fatto il commit di solo il test che fallisce, manca la correzione.`,
          fix: 'Rifai il passo su un nuovo branch: il test che fallisce, poi la correzione (un passo che è solo un test indica solo file di test nelle sue resources); poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'sandbox-check':
      // Only NERV's own words: what the check found is on the job's page.
      return {
        en: {
          reason: `${runner} did not start: NERV's check of its sandbox refused the job.`,
          fix: 'The job’s page says why. If it names a saved “always allow” rule, remove the rule in agy with /permissions. Then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `${runner} non è partito: il controllo di NERV sulla sua sandbox ha rifiutato il lavoro.`,
          fix: 'La pagina del lavoro dice perché. Se nomina una regola salvata “consenti sempre”, togli la regola in agy con /permissions. Poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'check-unfinished':
      return {
        en: {
          reason: `NERV could not finish its check of ${runner} before the job: it did not answer, or it updated itself.`,
          fix: `The job’s page says what it answered. Check that ${runner} works in Terminal, then press Pause, then Resume, on the queue in the River.`,
        },
        it: {
          reason: `NERV non ha potuto finire il controllo di ${runner} prima del lavoro: non ha risposto, o si è aggiornato.`,
          fix: `La pagina del lavoro dice che cosa ha risposto. Controlla che ${runner} funzioni nel Terminale, poi premi Metti in pausa e poi Riprendi sulla coda nel River.`,
        },
      };
    case 'check-not-made':
      return {
        en: {
          reason: `NERV could not finish its check of ${runner} before the job: NERV itself could not write, start or read what the check needs.`,
          fix: 'The job’s page says what. Settle that, then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `NERV non ha potuto finire il controllo di ${runner} prima del lavoro: NERV stesso non ha potuto scrivere, avviare o leggere ciò che serve al controllo.`,
          fix: 'La pagina del lavoro dice che cosa. Risolvi, poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'install-failed':
      return {
        en: {
          reason: `NERV could not install the job's packages, so ${runner} did not start.`,
          fix: 'The job’s page says why. Settle that, or give the queue another agent, then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `NERV non ha potuto installare i pacchetti del lavoro, quindi ${runner} non è partito.`,
          fix: 'La pagina del lavoro dice perché. Risolvi, o dai alla coda un altro agente, poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
    case 'use-limit':
      return {
        en: {
          reason: 'Stopped: it reached its limit.',
          fix: 'Its work is on its branch; the queue goes on with the next step.',
        },
        it: {
          reason: 'Fermato: ha raggiunto il suo limite.',
          fix: 'Il suo lavoro è sul suo branch; la coda continua con il passo successivo.',
        },
      };
    case 'day-credit':
      return {
        en: {
          reason: "The day's API credit is used up.",
          fix: 'Nothing to do: the step starts again when there is credit for a whole job.',
        },
        it: {
          reason: 'Il credito API di oggi è finito.',
          fix: 'Niente da fare: il passo riparte quando c’è credito per un job intero.',
        },
      };
    case 'not-resumed':
      return {
        en: {
          reason: `The job stopped at ${runner}'s usage limit could not go on after the reset.`,
          fix: 'Its work is on its branch and in its folder. Look at it on the job’s page, then press Pause, then Resume, on the queue in the River: the step starts in a new session.',
        },
        it: {
          reason: `Il lavoro fermato dal limite di utilizzo di ${runner} non è potuto proseguire dopo il ripristino.`,
          fix: 'Quello che ha fatto è sul suo branch e nella sua cartella. Guardalo nella pagina del lavoro, poi premi Metti in pausa e poi Riprendi sulla coda nel River: il passo parte in una nuova sessione.',
        },
      };
    case 'git-settings':
      return {
        en: {
          reason: 'NERV waits for your answer about the Git settings of the repository.',
          fix: 'Answer at the top of any page: the step then starts again by itself.',
        },
        it: {
          reason: 'NERV aspetta la tua risposta sulle impostazioni Git del repository.',
          fix: 'Rispondi in cima a una pagina qualsiasi: poi il passo riparte da solo.',
        },
      };
    case 'crash':
      return {
        en: {
          reason: `${runner} stopped with an error.`,
          fix: 'Read the log’s last lines, then press Pause, then Resume, on the queue in the River.',
        },
        it: {
          reason: `${runner} si è fermato con un errore.`,
          fix: 'Leggi le ultime righe del log, poi premi Metti in pausa e poi Riprendi sulla coda nel River.',
        },
      };
  }
}

/** Why a runner's run failed, from its error text; `limitResetAt` (epoch ms) is the reset the runner reported. */
export function classifyRunFailure(runner: string, error: string, limitResetAt?: number): RunFailure {
  const cause =
    limitResetAt !== undefined ? 'quota' : (KINDS.find((k) => k.test.test(error))?.cause ?? ('crash' as const));
  return describeFailure(cause, runner, limitResetAt !== undefined ? new Date(limitResetAt).toISOString() : null);
}

/** F-221-T01: a cause already known (the job's end says it) in words. */
export function describeFailure(cause: RunFailureCause, runner: string, resetAt: string | null): RunFailure {
  return { cause, resetAt, ...texts(cause, runner, resetAt) };
}

/**
 * What the queue does after a failed run. `attempt` counts this step's runs in a row (1 for the first). Cannot start:
 * Stuck, the step back to Ready, one message. A limit: wait for its reset, telling no one; without a reset still ahead,
 * Stuck. A crash or timeout: one retry in a fresh session, then Stuck with the log's last lines. Nothing loops.
 */
export function afterRunFailure(
  failure: Pick<RunFailure, 'cause' | 'resetAt'>,
  attempt: number,
  log: string,
  now: number,
): FailureAction {
  switch (failure.cause) {
    case 'runner-missing':
    case 'signed-out':
    case 'bad-config':
    case 'sandbox-check':
    case 'install-failed':
    case 'not-resumed':
      return { do: 'stuck', stepBack: true, notify: true, logTail: null };
    case 'check-unfinished':
    case 'check-not-made':
      return attempt < 2
        ? { do: 'retry', freshSession: true }
        : { do: 'stuck', stepBack: true, notify: true, logTail: null };
    case 'quota':
    case 'rate-limit':
      return failure.resetAt !== null && Date.parse(failure.resetAt) > now
        ? { do: 'wait', until: failure.resetAt }
        : { do: 'stuck', stepBack: true, notify: true, logTail: null };
    case 'test-first':
    case 'fix-missing':
      // B-476-T01, B-551-T01: sent back once in a fresh session, whose brief says to commit the test, then the fix; then
      // Stuck.
      return attempt < 2
        ? { do: 'retry', freshSession: true }
        : { do: 'stuck', stepBack: false, notify: true, logTail: null };
    case 'use-limit':
      return { do: 'skip' };
    // F-268-T05: the supervisor asks first whether the credit is there. F-239-T02: the start is held until the answer.
    case 'day-credit':
    case 'git-settings':
      return { do: 'retry', freshSession: true };
    case 'crash':
    case 'timeout':
      return attempt < 2
        ? { do: 'retry', freshSession: true }
        : { do: 'stuck', stepBack: false, notify: true, logTail: log.split('\n').slice(-LOG_TAIL_LINES).join('\n') };
  }
}

/** When a provider's full window resets, from the usage data behind the header's usage bar (F-170-T06); the latest
 *  when several windows are full, null when none is full or its reset is unknown or past. */
export function quotaResetAt(provider: string, snapshots: readonly AllowanceSnapshot[], now: number): string | null {
  const resets = snapshots
    .filter((s) => s.provider === provider)
    .flatMap((s) => s.buckets)
    .filter((b) => b.usedPercent >= 100 && b.resetsAt !== null && Date.parse(b.resetsAt) > now)
    .map((b) => Date.parse(b.resetsAt as string));
  return resets.length ? new Date(Math.max(...resets)).toISOString() : null;
}

/**
 * B-492-T01: the provider whose reading holds a job's limits (`AllowanceSnapshot.provider`): the runner's own name, but
 * Antigravity counts its Claude and GPT models apart from Gemini, which its default is.
 */
export const allowanceProvider = (runner: string, model: string): string =>
  runner === 'antigravity' && /^(claude|gpt)/i.test(model) ? AGY_OTHERS : runner;

/**
 * B-614: whether a window of `provider` is used to 90% or more and has not renewed: a job that goes on by itself waits. A
 * queue's own hold at 90% is F-268-T07's.
 */
export const nearLimit = (provider: string, snapshots: readonly AllowanceSnapshot[], now: number): boolean =>
  snapshots.some(
    (s) =>
      s.provider === provider &&
      s.buckets.some((b) => b.usedPercent >= 90 && b.resetsAt !== null && !isStaleBucket(b, s.observedAt, now)),
  );

/** The provider whose allowance a runner spends; null for a local model, which has none. */
const PROVIDER: Record<string, string | null | undefined> = {
  claude: 'claude',
  'claude-sdk': 'claude',
  codex: 'codex',
  'opencode-local': null,
};

/**
 * F-221-T02 (owner 2026-12-16, "Any runner"): the runners other than the held one that could finish its steps now: a
 * provider with a reading (so the owner is signed in there) and no full window still ahead, or a local model when one is
 * set. A runner on the held provider shares its limit and is left out. The queue only offers these; the owner taps.
 */
export function runnersWithRoom(
  held: string,
  snapshots: readonly AllowanceSnapshot[],
  now: number,
  localModel: boolean,
): Runner[] {
  return RUNNERS.filter((r) => {
    if (r === held || !runnerAgent(r)) return false;
    const provider = PROVIDER[r];
    if (provider === undefined || provider === PROVIDER[held]) return false;
    if (provider === null) return localModel;
    const mine = snapshots.filter((s) => s.provider === provider);
    return (
      mine.length > 0 &&
      // B-439-T07: a stale full window is unknown, not full.
      !mine.some((s) =>
        s.buckets.some(
          (b) =>
            b.usedPercent >= 100 &&
            !isStaleBucket(b, s.observedAt, now) &&
            (b.resetsAt === null || Date.parse(b.resetsAt) > now),
        ),
      )
    );
  });
}

export interface QueueStateInput {
  paused: boolean;
  stuck: RunFailure | null;
  running: boolean;
  /** A start time or a provider's reset (`until`), or the steps it waits on (`on`). */
  waits: { until: string } | { on: readonly string[] } | null;
  openSteps: number;
}

/** A queue's one state and its reason in words; Paused wins, then Stuck, Running, Waiting, Idle. */
export function queueState(q: QueueStateInput): { state: QueueState; reason: Words | null } {
  if (q.paused) return { state: 'paused', reason: { en: 'Paused by you.', it: 'In pausa, da te.' } };
  if (q.stuck) return { state: 'stuck', reason: { en: q.stuck.en.reason, it: q.stuck.it.reason } };
  if (q.running) return { state: 'running', reason: null };
  if (q.waits && 'until' in q.waits)
    return {
      state: 'waiting',
      reason: { en: `Waits until ${q.waits.until}.`, it: `Attende fino a ${q.waits.until}.` },
    };
  if (q.waits && q.waits.on.length) {
    const on = q.waits.on.join(', ');
    return { state: 'waiting', reason: { en: `Waits on ${on}.`, it: `Attende ${on}.` } };
  }
  return { state: 'idle', reason: null };
}
