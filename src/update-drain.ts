import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { CODING_JOB_TIMEOUT_MS } from './coding-job-runner.ts';
import { databasePath } from './config.ts';
import { formatDate } from './dates.ts';
import {
  activeDrain,
  clearDrain,
  drainFor,
  drainStopped,
  drainUpdating,
  drainWaitsFor,
  requestDrain,
} from './eva-jobs.ts';
import { unfinishedActions } from './ledger-queries.ts';
import { transaction } from './sqlite-transaction.ts';
import { isHelper } from './live-helpers.ts';
import { terminalEnds, type TerminalEnds } from './terminal-end.ts';
import {
  agentJobsRunning,
  applyService,
  liveDatabase,
  serviceReceipt,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';

/**
 * F-226: the updater drains NERV instead of refusing while coding jobs run (owner 2026-12-14). It takes the drain, so
 * no new job begins, waits for the running ones (each ends by its time limit) and keeps the drain until the update is
 * done. It never stops a job: past the time bound, or when the owner cancels the drain, it gives up and changes nothing.
 * F-226-T02: a lifecycle stop or uninstall, and `nerv service stop`, drain the same way.
 */

export type DrainReason = 'update' | 'stop' | 'uninstall';

/** Time for a job that reached its limit to settle its receipt, on top of the limit itself. */
export const DRAIN_GRACE_MS = 5 * 60_000;
const POLL_MS = 15_000;
/** F-249-T05: how long an update waits for the actions that run: more than the longest limit of one (3 minutes). */
const ACTION_WAIT_MS = 5 * 60_000;
const ACTION_POLL_MS = 2_000;
/** F-174-T51: how long the question about working agents stands while no coding job may start. */
const ANSWER_MS = 5 * 60_000;
const CANCEL_POLL_MS = 1_000;

export interface DrainWait {
  /** The running jobs, by id; the running actions, by tool, when `actions` (F-249-T05). */
  jobs: string[];
  actions?: true;
  /** ISO time: the latest the drain waits, when the last job's time limit and the grace have passed. */
  until: string;
}

/**
 * F-249-T05. `beforeStop`: the last look, right before the service is stopped: why it must not be, or nothing.
 * `stopped`: the service is stopped, so what starts next may start actions.
 */
export type Drained =
  | { ok: true; release: () => void; stopped?: () => void; beforeStop?: () => string[] }
  | { ok: false; reasons: string[]; recovery: string[] };

/** What the terminal prints and the Health page shows as the updater's step while it waits. */
export const drainingLine = (w: DrainWait, reason: DrainReason = 'update', language: 'en' | 'it' = 'en'): string =>
  w.actions
    ? `${drainingStep(w, language).text}. ${drainingStep(w, language).hint}`
    : language === 'it' && reason === 'update'
      ? `Aspetto i job prima dell’aggiornamento: ${w.jobs.join(', ')}, al massimo fino alle ${formatDate(w.until, 'it').time}; intanto non ne parte nessuno. \`nerv update --cancel-drain\` annulla.`
      : `Draining for ${reason === 'update' ? 'update' : drainFor(reason)}: no new coding job starts; waiting for ${w.jobs.join(', ')} until ` +
        `${formatDate(w.until, 'en').time} at the latest. \`nerv update --cancel-drain\` cancels.`;

/** F-267: the same wait for a terminal: the latest time first, so a narrow line keeps it, and the hint apart. */
export const drainingStep = (w: DrainWait, language: 'en' | 'it'): { text: string; hint: string } => {
  const { time } = formatDate(w.until, language);
  if (w.actions)
    return language === 'it'
      ? {
          text: `Aspetto al massimo fino alle ${time} che finisca ${w.jobs.join(', ')}`,
          hint: 'Prima dell’aggiornamento aspetto le azioni in corso; intanto non ne parte nessuna.',
        }
      : {
          text: `Waiting until ${time} at the latest for ${w.jobs.join(', ')} to end`,
          hint: 'The update waits for the running actions; no new one starts.',
        };
  return language === 'it'
    ? {
        text: `Aspetto al massimo fino alle ${time} i job ${w.jobs.join(', ')}`,
        hint: 'Prima dell’aggiornamento aspetto i job in corso; intanto non ne parte nessuno. `nerv update --cancel-drain` annulla.',
      }
    : {
        text: `Waiting until ${time} at the latest for ${w.jobs.join(', ')}`,
        hint: 'The update waits for the running coding jobs; no new one starts. `nerv update --cancel-drain` cancels.',
      };
};

const AGAIN: Record<DrainReason, string> = {
  update: 'Run nerv update again',
  stop: 'Run the stop again',
  uninstall: 'Run the uninstall again',
};

const cancelled = (reason: DrainReason): Drained => ({
  ok: false,
  reasons: ['The drain was cancelled (nerv update --cancel-drain); NERV starts coding jobs again.'],
  recovery: [`${AGAIN[reason]} when you are ready.`],
});

/** The latest a drain that started at `since` waits for jobs started at `started`: the last one's limit and the grace. */
export const drainUntil = (since: number, started: string[]): string =>
  new Date(
    Math.min(since, Math.max(...started.map((s) => Date.parse(s)))) + CODING_JOB_TIMEOUT_MS + DRAIN_GRACE_MS,
  ).toISOString();

/** Opens the live database for each read or write and closes it at once: the update stops and backs up that file. */
function using<T>(open: () => DatabaseSync, work: (db: DatabaseSync) => T): T {
  const db = open();
  try {
    return work(db);
  } finally {
    db.close();
  }
}

export interface DrainOptions {
  /** Called on every poll while jobs run (the step on the Health page must not fall silent). */
  onWait?: (w: DrainWait) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** F-249-T05: whether the service is seen stopped; none of its actions can run then. */
  stopped?: () => Promise<boolean>;
  /** The language of a refusal because of an action. */
  language?: 'en' | 'it';
  /**
   * F-174-T51: why working agents in terminals keep it from going on, or nothing; asked before the wait and after each part of it.
   * The question goes away once `signal` ends.
   */
  agents?: (signal?: AbortSignal) => Promise<string[]>;
  /** How long the question after the wait stands: 5 minutes; no coding job starts meanwhile. */
  answerMs?: number;
}

export async function drainForUpdate(
  options: DrainOptions & { open: () => DatabaseSync; reason?: DrainReason },
): Promise<Drained> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const reason = options.reason ?? 'update';
  const release = () => void using(options.open, (db) => clearDrain(db, process.pid));
  let since: number;
  try {
    since = Date.parse(using(options.open, (db) => requestDrain(db, reason, now())).started);
  } catch (error) {
    return {
      ok: false,
      reasons: [error instanceof Error ? error.message : String(error)],
      recovery: [`${AGAIN[reason]} once the other drain has ended.`],
    };
  }
  try {
    return await wait(options.open, options.onWait, sleep, now, release, since, reason, options);
  } catch (error) {
    release();
    throw error;
  }
}

const UNANSWERED = {
  en: [
    'Nobody answered within 5 minutes whether working agents may end, so it is a no.',
    'Run it again when you can answer.',
  ],
  it: [
    'Nessuno ha risposto entro 5 minuti se gli agenti al lavoro possono finire, quindi è un no.',
    'Ripeti il comando quando puoi rispondere.',
  ],
};

/** Asks about the working agents for a limited time, and no longer than this process holds the drain. */
async function agentsHold(
  open: () => DatabaseSync,
  { agents, answerMs = ANSWER_MS, language = 'en' }: Pick<DrainOptions, 'agents' | 'answerMs' | 'language'>,
): Promise<string[]> {
  if (!agents) return [];
  const over = new AbortController();
  let watch: NodeJS.Timeout | undefined;
  let limit: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      agents(over.signal),
      new Promise<string[]>((done) => {
        limit = setTimeout(() => done(UNANSWERED[language]), answerMs);
        watch = setInterval(() => {
          try {
            // Cancelled: the caller looks again and says so.
            if (using(open, (db) => activeDrain(db)?.owner !== process.pid)) done([]);
          } catch {
            // The database is busy: the next look is in a second.
          }
        }, CANCEL_POLL_MS);
      }),
    ]);
  } finally {
    clearTimeout(limit);
    clearInterval(watch);
    over.abort();
  }
}

async function wait(
  open: () => DatabaseSync,
  onWait: ((w: DrainWait) => void) | undefined,
  sleep: (ms: number) => Promise<void>,
  now: () => Date,
  release: () => void,
  since: number,
  reason: DrainReason,
  service: Pick<DrainOptions, 'stopped' | 'language' | 'agents' | 'answerMs'>,
): Promise<Drained> {
  for (;;) {
    const state = using(open, (db) => ({
      mine: activeDrain(db)?.owner === process.pid,
      jobs: drainWaitsFor(db),
    }));
    if (!state.mine) return cancelled(reason);
    if (!state.jobs.length) {
      // Asked while the drain still counts as waiting: a cancel ends it, and actions go on.
      const held = await agentsHold(open, service);
      if (held.length) {
        release();
        return { ok: false, reasons: held.slice(0, 1), recovery: held.slice(1) };
      }
      const phase = using(open, (db) => drainUpdating(db, process.pid, now()));
      if (phase === 'updating')
        return reason === 'update' ? actionsEnded(open, onWait, sleep, now, release, service) : { ok: true, release };
      if (phase === 'jobs') continue;
      return cancelled(reason);
    }
    // No job begins after the drain started, unless the running service predates the gate: the bound never moves past
    // the drain's start, so such jobs cannot extend the wait.
    const until = drainUntil(
      since,
      state.jobs.map((j) => j.started),
    );
    const ids = state.jobs.map((j) => j.id);
    const helpers = ids.some(isHelper);
    if (now().toISOString() > until) {
      release();
      return {
        ok: false,
        // F-256-T18: a lander or a review is named as what it is: no coding job is behind it.
        reasons: [
          helpers
            ? `Still at work after the longest wait: ${ids.join(', ')}. An update never stops running work, so it gives up.`
            : `Coding jobs still marked running past their time limit: ${ids.join(', ')}. A drain never stops agent work, so it gives up; NERV starts coding jobs again.`,
        ],
        recovery: [
          helpers
            ? `Health shows it under Roles. ${AGAIN[reason]} once it has ended.`
            : `\`nerv eva jobs\` lists them and marks one whose runner stopped as interrupted. ${AGAIN[reason]} once none runs.`,
        ],
      };
    }
    onWait?.({ jobs: ids, until });
    await sleep(POLL_MS);
  }
}

/** One look at the database: closes the gate again, also after a sleep that outlasted it, and reads what still runs. */
const look = (db: DatabaseSync, now: Date) =>
  transaction(db, () => ({ phase: drainUpdating(db, process.pid, now), ...unfinishedActions(db, now) }));

/** The database is locked or broken, so nobody knows what runs. */
const unchecked = (error: unknown, language: 'en' | 'it' = 'en'): string =>
  (language === 'it'
    ? 'NERV non ha potuto controllare che cosa è ancora in corso, quindi non si è fermato.'
    : 'NERV could not check what is still running, so it did not stop.') +
  ` (${error instanceof Error ? error.message : String(error)})`;

/** Why an action holds the update back, by name and until when, and what to do. */
function held(
  { running, unknown, until }: ReturnType<typeof unfinishedActions>,
  language: 'en' | 'it' = 'en',
): { reasons: string[]; recovery: string[] } {
  const { time } = formatDate(until, language);
  const names = (unknown.length ? unknown : running).join(', ');
  return language === 'it'
    ? {
        reasons: [
          `${unknown.length ? `NERV non sa se ${names} è finito` : `${names} non è ancora finito`}. Può bloccare l’aggiornamento fino alle ${time}.`,
        ],
        recovery: [`Controlla com’è andata, poi ripeti nerv update: dopo le ${time} non lo aspetta più.`],
      }
    : {
        reasons: [
          `${unknown.length ? `NERV does not know whether ${names} has ended` : `${names} has not ended yet`}. It can hold the update back until ${time}.`,
        ],
        recovery: [`Check how it went, then run nerv update again: after ${time} it waits for it no more.`],
      };
}

/**
 * F-249-T05: from here on the service starts no action (`stoppingForUpdate`), so the ones that run can only get fewer.
 * Waits for them; when one does not end, or nobody knows whether it has, the update gives up and changes nothing.
 */
async function actionsEnded(
  open: () => DatabaseSync,
  onWait: ((w: DrainWait) => void) | undefined,
  sleep: (ms: number) => Promise<void>,
  now: () => Date,
  release: () => void,
  service: Pick<DrainOptions, 'stopped' | 'language' | 'agents' | 'answerMs'>,
): Promise<Drained> {
  const { stopped, language } = service;
  let waited = false;
  const latest = new Date(now().getTime() + ACTION_WAIT_MS).toISOString();
  for (;;) {
    let seen: ReturnType<typeof look>;
    try {
      seen = using(open, (db) => look(db, now()));
    } catch (error) {
      try {
        release();
      } catch {
        // Still locked: the gate opens when this process ends, or after its 15 minutes.
      }
      return {
        ok: false,
        reasons: [unchecked(error, language)],
        recovery: [
          language === 'it' ? 'Aspetta un minuto e ripeti nerv update.' : 'Wait a minute, then run nerv update again.',
        ],
      };
    }
    if (seen.phase === 'gone') return cancelled('update');
    const { running, unknown } = seen;
    if (!(running.length || unknown.length) || (await stopped?.())) {
      if (waited) {
        // F-174-T51: an agent may have begun meanwhile. The answer can take minutes, so the actions are read again.
        waited = false;
        const agents = await agentsHold(open, service);
        if (!agents.length) continue;
        release();
        return { ok: false, reasons: agents.slice(0, 1), recovery: agents.slice(1) };
      }
      return {
        ok: true,
        release,
        stopped: () => using(open, (db) => drainStopped(db)),
        beforeStop: () => {
          try {
            const last = using(open, (db) => look(db, now()));
            if (last.phase === 'gone')
              return [
                language === 'it'
                  ? 'L’attesa per l’aggiornamento è finita prima dell’arresto.'
                  : 'The drain ended before the stop.',
              ];
            if (last.phase === 'jobs')
              return [
                agentJobsRunning(
                  using(open, drainWaitsFor).map((j) => j.id),
                  language,
                ),
              ];
            return last.running.length || last.unknown.length ? held(last, language).reasons : [];
          } catch (error) {
            return [unchecked(error, language)];
          }
        },
      };
    }
    if (unknown.length || now().toISOString() > latest) {
      release();
      return { ok: false, ...held(seen, language) };
    }
    onWait?.({ jobs: running, actions: true, until: latest });
    await sleep(ACTION_POLL_MS);
    waited = true;
  }
}

/** Drains the live database of the data home `home`. With no database nothing runs a job, so there is nothing to drain. */
export async function drainLive(home: string, reason: DrainReason, options: DrainOptions = {}): Promise<Drained> {
  const path = databasePath(home);
  if (!existsSync(path)) return { ok: true, release: () => {} };
  // An update asked before it planned.
  const first = reason === 'update' ? [] : ((await options.agents?.()) ?? []);
  if (first.length) return { ok: false, reasons: first.slice(0, 1), recovery: first.slice(1) };
  return drainForUpdate({ open: () => liveDatabase(path, false), reason, ...options });
}

/**
 * F-226-T03: the drain `nerv service move` and `kaji promote` take before they stop the service, told in the terminal
 * while it waits.
 */
export const stopDrain = (home: string, options: DrainOptions = {}): Promise<Drained> =>
  drainLive(home, 'stop', { onWait: (w) => console.error(drainingLine(w, 'stop')), ...options });

/**
 * F-226-T02: a stop or uninstall of the service runs drained: it waits for the running coding jobs, with no new one
 * starting, and keeps the drain while it works; past the time bound or on a cancel it refuses with nothing stopped.
 * Other actions run as they are.
 */
export async function lifecycleDrained<T>(
  home: string,
  action: string,
  work: () => Promise<T>,
  options: DrainOptions = {},
): Promise<T> {
  if (action !== 'stop' && action !== 'uninstall') return work();
  const drain = await drainLive(home, action, {
    onWait: (w) => console.error(drainingLine(w, action)),
    ...options,
  });
  if (!drain.ok) throw Error([...drain.reasons, ...drain.recovery, 'Nothing was stopped.'].join(' '));
  try {
    return await work();
  } finally {
    try {
      drain.release();
    } catch {
      /* the drain goes stale with this process */
    }
  }
}

/**
 * `nodes lifecycle-apply`: drained for a stop or uninstall; a plan already applied returns its receipt at once. Only the
 * owner comes this way, so both end the terminals too (F-174-T72); the updater applies its own stop and leaves them.
 */
export async function applyDrained(
  host: ServiceHost,
  plan: ServicePlan,
  confirm: string,
  options: DrainOptions = {},
  ends: TerminalEnds = terminalEnds(host.context.home),
): Promise<ServiceReceipt> {
  if (serviceReceipt(host, plan.digest).state !== 'absent') return applyService(host, plan, confirm);
  const { action } = plan;
  if (action !== 'stop' && action !== 'uninstall') return applyService(host, plan, confirm);
  const work = async () => {
    const receipt = await applyService(host, plan, confirm, undefined, undefined, () => ends.before());
    if (receipt.state === 'completed') await ends.after(action === 'uninstall');
    return receipt;
  };
  return lifecycleDrained(host.context.home, action, work, options);
}
