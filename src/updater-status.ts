import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManualUpdateDeps, ManualUpdateResult } from './manual-update.ts';
import { applyService, planService } from './node-lifecycle-execution.ts';
import type { UpdateProgress } from './update-progress.ts';

/**
 * B-123: what the dashboard shows beside Update now. The updater runs outside the service (B-108) and its one-time
 * inbox report consumes `updater-result.json`, so the last run is also kept here, never consumed: running (with its
 * step) until the updater writes its outcome, then that outcome until the owner dismisses it or a new run replaces it.
 */
export const UPDATER_STATUS = 'updater-status.json';

export type UpdaterState = 'running' | 'completed' | 'refused' | 'failed' | 'uncertain';

export interface UpdaterStatus {
  version: 1;
  state: UpdaterState;
  channel: string;
  revision: string | null;
  /** F-267-T03: the revision's version as the page's header names it (`1.N`), once the install folder has it. */
  release?: string;
  /** F-267-T03: the updater began to stop NERV: until the run ends, what NERV cannot answer is the update's doing. */
  down?: true;
  /** When this run was handed off (or started from a terminal). */
  startedAt: string;
  /** The last change: the hand-off, a step, or the outcome. */
  at: string;
  /** While running: what the updater is doing now. */
  step?: string;
  /** B-661: when that step began; a wait repeats its step, and only `at` moves on. */
  stepSince?: string;
  reasons: string[];
  recovery: string[];
  dismissed?: boolean;
}

/** A run that has said nothing for this long is shown as uncertain (the file itself is left as it is). */
export const UPDATER_SILENCE_MS = 15 * 60_000;
const STATES: readonly UpdaterState[] = ['running', 'completed', 'refused', 'failed', 'uncertain'];
const LOG_HINT = 'Check ~/.nerv/updater.log; the inbox reports the result once the updater writes it.';
const short = (revision: string | null) => (revision ?? '').slice(0, 7);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 500)) : [];

function write(home: string, status: UpdaterStatus): void {
  const path = join(home, UPDATER_STATUS);
  writeFileSync(path + '.tmp', JSON.stringify(status) + '\n', { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

function readRaw(home: string): UpdaterStatus | null {
  const path = join(home, UPDATER_STATUS);
  if (!existsSync(path)) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (v.version !== 1 || !STATES.includes(v.state as UpdaterState)) return null;
    if (typeof v.startedAt !== 'string' || typeof v.at !== 'string' || !Number.isFinite(Date.parse(v.at))) return null;
    return {
      version: 1,
      state: v.state as UpdaterState,
      channel: typeof v.channel === 'string' ? v.channel : 'main',
      revision: typeof v.revision === 'string' ? v.revision : null,
      ...(typeof v.release === 'string' ? { release: v.release.slice(0, 20) } : {}),
      ...(v.down === true ? { down: true as const } : {}),
      startedAt: v.startedAt,
      at: v.at,
      ...(typeof v.step === 'string' ? { step: v.step.slice(0, 200) } : {}),
      ...(typeof v.stepSince === 'string' ? { stepSince: v.stepSince } : {}),
      reasons: strings(v.reasons),
      recovery: strings(v.recovery),
      ...(v.dismissed === true ? { dismissed: true } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The status to show, or null (none, unreadable). A run silent for 15 minutes reads as uncertain: the updater may have
 * died without writing its outcome.
 */
export function readUpdaterStatus(home: string, now = Date.now()): UpdaterStatus | null {
  const status = readRaw(home);
  if (!status || status.state !== 'running' || now - Date.parse(status.at) < UPDATER_SILENCE_MS) return status;
  return {
    ...status,
    state: 'uncertain',
    // B-441-T10: the cause in plain words and a recovery the owner can paste as it is.
    reasons: [
      `The update has not reported any progress since ${status.at}` +
        (status.step ? ` (last step: ${status.step})` : '') +
        '; it may have stopped halfway.',
    ],
    recovery: [
      'Paste `tail -n 50 ~/.nerv/updater.log` to see where it stopped.',
      'If NERV is not running, paste `nerv nodes lifecycle-inspect --action start`.',
      LOG_HINT,
    ],
  };
}

/** A new run: replaces whatever was shown before, dismissed or not. The same revision still running keeps its start. */
export function markUpdaterRunning(home: string, input: { channel: string; revision: string }): void {
  const now = new Date().toISOString();
  const previous = readRaw(home);
  const same = previous?.state === 'running' && previous.revision === input.revision;
  write(home, {
    version: 1,
    state: 'running',
    channel: input.channel,
    revision: input.revision,
    startedAt: same ? previous.startedAt : now,
    at: now,
    reasons: [],
    recovery: [],
  });
}

/** Best effort: a step is display only and never stops the update. */
export function markUpdaterStep(home: string, step: string): void {
  try {
    const status = readRaw(home);
    if (status?.state !== 'running') return;
    const at = new Date().toISOString();
    // The file keeps 200 characters of a step.
    const stepSince = status.step === step.slice(0, 200) ? (status.stepSince ?? status.at) : at;
    write(home, { ...status, step, stepSince, at });
  } catch {
    /* display only */
  }
}

/** Best effort, as a step: which version the running update installs, or that it takes NERV down now. */
function noteUpdater(home: string, note: Pick<UpdaterStatus, 'release' | 'down'>): void {
  try {
    const status = readRaw(home);
    if (status?.state === 'running') write(home, { ...status, ...note });
  } catch {
    /* display only */
  }
}

function finish(home: string, input: Omit<UpdaterStatus, 'version' | 'startedAt' | 'at'>): void {
  const now = new Date().toISOString();
  const previous = readRaw(home);
  const same = previous?.state === 'running' && previous.revision === input.revision;
  write(home, {
    version: 1,
    ...input,
    ...(same && previous.release ? { release: previous.release } : {}),
    startedAt: same ? previous.startedAt : now,
    at: now,
  });
}

/** The updater's outcome (called with the inbox copy, `writeUpdaterResult`). `started` is not an outcome. */
export function markUpdaterFinished(home: string, result: ManualUpdateResult): void {
  if (result.outcome === 'started') return;
  finish(home, {
    state: result.outcome,
    channel: result.channel,
    revision: result.revision,
    reasons: result.reasons ?? [],
    recovery: result.recovery ?? [],
  });
}

/**
 * B-589-T02: the owner confirmed at `confirmedAt` that this revision runs healthy, so an outcome shown for it from
 * before that is settled as completed, without the steps that would stop NERV. A later run's outcome stays. A run still
 * shown as running stays too, and the answer is the time from which it no longer counts as running.
 */
export function settleUpdaterStatus(home: string, revision: string, confirmedAt: string): string | undefined {
  const status = readRaw(home);
  if (!status || status.revision !== revision || status.state === 'completed') return undefined;
  if (Date.parse(status.at) > Date.parse(confirmedAt)) return undefined;
  if (readUpdaterStatus(home)?.state === 'running')
    return new Date(Date.parse(status.at) + UPDATER_SILENCE_MS).toISOString();
  const { step: _step, down: _down, ...rest } = status;
  write(home, { ...rest, state: 'completed', at: new Date().toISOString(), reasons: [], recovery: [] });
  return undefined;
}

/** The updater threw before it had an outcome. */
export function markUpdaterFailed(home: string, input: { channel: string; revision: string }, error: unknown): void {
  finish(home, {
    state: 'failed',
    channel: input.channel,
    revision: input.revision,
    reasons: [error instanceof Error ? error.message : String(error)],
    recovery: [
      'The update stopped with an error; check ~/.nerv/updater.log and `nerv nodes lifecycle-inspect --action start` if NERV is not running.',
    ],
  });
}

/** Hide the shown outcome until a new run. A running update cannot be dismissed. */
export function dismissUpdaterStatus(home: string): 'dismissed' | 'running' | 'none' {
  const status = readUpdaterStatus(home);
  if (!status) return 'none';
  if (status.state === 'running') return 'running';
  const raw = readRaw(home)!;
  write(home, { ...raw, dismissed: true });
  return 'dismissed';
}

/**
 * The service's hand-off: marks the run started before the updater job starts (it can finish first), and a job that
 * does not start is a refusal, never a run left "running".
 */
export function trackUpdaterStart(
  home: string,
  start: NonNullable<ManualUpdateDeps['startUpdater']>,
): NonNullable<ManualUpdateDeps['startUpdater']> {
  return async (input) => {
    markUpdaterRunning(home, input);
    try {
      await start(input);
    } catch (error) {
      finish(home, {
        state: 'refused',
        channel: input.channel,
        revision: input.revision,
        reasons: [`The updater did not start: ${error instanceof Error ? error.message : String(error)}`],
        recovery: [`Run \`nerv nodes self-update --revision ${input.revision}\` from a terminal.`],
      });
      throw error;
    }
  };
}

/** The update's steps in words, the only list: the Health page, the terminal and the updater's log show these. */
export const UPDATE_STEPS = {
  en: {
    check: 'Checking for a new version',
    fetch: (rev: string) => `Fetching ${rev} into the install folder`,
    plan: 'Checking the update plan',
    space: 'Checking the free disk space',
    stop: 'Stopping the service',
    install: (rev: string) => `Installing ${rev} and starting it`,
    backup: 'Backing up the data',
    rehearse: 'Trying the new version on a copy of the data',
    dependencies: 'Installing the dependencies',
    build: (rev: string) => `Building ${rev}`,
    start: 'Starting the service again',
    verify: 'Checking that NERV answers',
  },
  it: {
    check: 'Cerco una nuova versione',
    fetch: (rev: string) => `Scarico ${rev} nella cartella di installazione`,
    plan: 'Controllo il piano di aggiornamento',
    space: 'Controllo lo spazio libero su disco',
    stop: 'Fermo il servizio',
    install: (rev: string) => `Installo ${rev} e lo avvio`,
    backup: 'Faccio una copia dei dati',
    rehearse: 'Provo la nuova versione su una copia dei dati',
    dependencies: 'Installo le dipendenze',
    build: (rev: string) => `Compilo ${rev}`,
    start: 'Riavvio il servizio',
    verify: 'Controllo che NERV risponda',
  },
} as const;

/** A version is only shown: the update waits for it this long, never for a git that hangs. */
const RELEASE_MS = 3000;
async function inTime(release: Promise<string | null> | undefined): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), RELEASE_MS)));
  try {
    return await Promise.race([release ?? null, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The updater's steps, recorded (and told to `progress`) as they begin; the update itself is unchanged. */
export function withUpdaterSteps(
  home: string,
  deps: ManualUpdateDeps,
  language: 'en' | 'it' = 'en',
  progress?: UpdateProgress,
): ManualUpdateDeps {
  const w = UPDATE_STEPS[language];
  const step = (text: string) => {
    markUpdaterStep(home, text);
    progress?.step(text);
  };
  const plan = deps.plan ?? planService;
  const apply = deps.applyPlan ?? applyService;
  return {
    ...deps,
    ...(deps.fetchRevision
      ? {
          fetchRevision: async (revision: string) => {
            step(w.fetch(short(revision)));
            await deps.fetchRevision!(revision);
            const release = await inTime(deps.releaseOf?.(revision));
            if (release) noteUpdater(home, { release });
          },
        }
      : {}),
    // B-555-T02: a step only when it refuses, so that the plan's own step is not the one shown as failed.
    ...(deps.shortOfSpace
      ? {
          shortOfSpace: () => {
            const full = deps.shortOfSpace!();
            if (full) step(w.space);
            return full;
          },
        }
      : {}),
    plan: (host, action, nextRevision) => {
      if (action === 'update') step(w.plan);
      return plan(host, action, nextRevision);
    },
    applyPlan: async (host, servicePlan, confirm, _onStep, beforeStop) => {
      const rev = short(servicePlan.nextRevision ?? readRaw(home)?.revision ?? null);
      // The lifecycle's own steps (applyService); a short one belongs to the longer one after it.
      const parts: Record<string, string> = {
        backup: w.backup,
        fetch: w.rehearse,
        rehearse: w.rehearse,
        checkout: w.dependencies,
        dependencies: w.dependencies,
        build: w.build(rev),
        start: w.start,
        verify: w.verify,
      };
      noteUpdater(home, { down: true });
      if (servicePlan.action === 'stop') step(w.stop);
      else if (servicePlan.action === 'start') step(w.start);
      else markUpdaterStep(home, w.install(rev)); // its parts follow at once
      let running: string | undefined;
      const receipt = await apply(
        host,
        servicePlan,
        confirm,
        (name) => {
          const part = name.endsWith(':started') ? parts[name.split(':')[0]!] : undefined;
          if (part && part !== running && servicePlan.action === 'update') step((running = part));
        },
        beforeStop,
      );
      progress?.done(receipt.state === 'completed');
      return receipt;
    },
  };
}
