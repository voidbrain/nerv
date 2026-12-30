import { execFileSync } from 'node:child_process';
import { liveHelpers } from './live-helpers.ts';
import { placesForJobs } from './places.ts';
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import type { Ledger } from './ledger.ts';
import { transaction } from './sqlite-transaction.ts';
import { holdStep, jobHold, STEP_HOLDS_SCHEMA, type JobHold } from './step-holds.ts';
import type { Eva03JobResult, Eva03LedgerEvent } from './eva-runner.ts';
import { formatDate } from './dates.ts';
import { MAX_CODING_JOBS } from './job-rules.ts';
import { REFUSED_BEFORE_GATE, RpcFault } from './rpc.ts';

/**
 * F-049-T13: durable receipts for EVA-03 jobs (decisions/eva-runner.md, "Worker recovery join"). A receipt is written
 * before a job runs and holds an exclusive lock on the job's resource. A job that ends with an uncertain effect, or is
 * found still running after a restart, keeps its lock until the owner reconciles it; a replay of a job ID never runs.
 */
export type EvaReceiptState =
  'running' | 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'not_started' | 'uncertain' | 'reconciled';

export interface EvaReceipt {
  readonly id: string;
  readonly sortieId: string;
  readonly key: string;
  readonly hash: string;
  readonly state: EvaReceiptState;
  readonly started: string;
  readonly ended: string | null;
  readonly detail: string | null;
}

/** States that hold the resource lock: the job may still be running, or what it did is unknown. */
const HOLDS_LOCK: readonly EvaReceiptState[] = ['running', 'uncertain'];

/** A job ID that already has a receipt: it never runs again, whatever its state. */
export class EvaReplayError extends Error {
  readonly receipt: EvaReceipt;
  constructor(receipt: EvaReceipt) {
    super(`EVA job ${receipt.id} already has a receipt (${receipt.state}); it does not run again.`);
    this.name = 'EvaReplayError';
    this.receipt = receipt;
  }
}

/**
 * The resource is held by a running or uncertain job: nothing else runs on it until that one ends or is reconciled.
 * `why`: the reason in words when several may run on it (F-239-T02).
 */
export class EvaLockedError extends Error {
  readonly holder: EvaReceipt;
  constructor(holder: EvaReceipt, why?: string) {
    super(
      why ??
        `${holder.key} is held by EVA job ${holder.id} (${holder.state}); ` +
          (holder.state === 'uncertain' ? 'the owner reconciles it first.' : 'it waits for that job to end.'),
    );
    this.name = 'EvaLockedError';
    this.holder = holder;
  }
}

/**
 * F-226: NERV drains for an update (owner 2026-12-14). While a drain is held no EVA job begins, so the running ones can
 * finish and the update can stop the service without killing agent work. The drain belongs to the updater process that
 * took it: once that process is gone the drain holds nothing.
 */
export interface EvaDrain {
  readonly reason: string;
  readonly started: string;
  readonly owner: number;
}

/** What a drain is for, as its notices and refusals name it. */
export const drainFor = (reason: string, language: 'en' | 'it' = 'en'): string => {
  const [en, it] =
    reason === 'stop'
      ? ['a service stop', 'un arresto del servizio']
      : reason === 'uninstall'
        ? ['an uninstall', 'una disinstallazione']
        : ['an update', 'un aggiornamento'];
  return language === 'it' ? it! : en!;
};

/** An `RpcFault`, so that its words reach the owner through the processes. `card`: a card that keeps waiting. */
export class EvaDrainingError extends RpcFault {
  readonly drain: EvaDrain;
  constructor(drain: EvaDrain, card?: 'en' | 'it') {
    const why = drainFor(drain.reason, card);
    const since = formatDate(drain.started, card ?? 'en').time;
    super(
      REFUSED_BEFORE_GATE,
      card === 'it'
        ? `NERV si sta svuotando per ${why} dalle ${since}: nessun nuovo job di coding parte finché non finisce ` +
            '(`nerv update --cancel-drain` annulla). La card resta in attesa: approvala quando ha finito.'
        : `NERV is draining for ${why} since ${since}: no new coding job starts ` +
            'until it ends (`nerv update --cancel-drain` cancels the drain).' +
            (card ? ' The card stays pending: approve it once it is done.' : ''),
    );
    this.name = 'EvaDrainingError';
    this.drain = drain;
  }
}

const DRAIN_SCHEMA =
  'CREATE TABLE IF NOT EXISTS eva_drain(id INTEGER PRIMARY KEY CHECK(id=1),reason TEXT NOT NULL,started TEXT NOT NULL,' +
  "owner INTEGER NOT NULL,owner_started TEXT NOT NULL,phase TEXT NOT NULL DEFAULT 'waiting')";

/** The drain in force, or undefined: none, or its updater has exited. */
export function activeDrain(
  db: DatabaseSync,
  runnerRunning: (pid: number, started: string) => boolean = sameProcessRunning,
): EvaDrain | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eva_drain'").get()) return undefined;
  const row = db.prepare('SELECT reason,started,owner,owner_started FROM eva_drain WHERE id=1').get() as
    { reason: string; started: string; owner: number; owner_started: string } | undefined;
  if (!row || !runnerRunning(row.owner, row.owner_started)) return undefined;
  return { reason: row.reason, started: row.started, owner: row.owner };
}

/** Takes the drain for this process (`owner` in tests); refused while another live updater holds one. */
export function requestDrain(db: DatabaseSync, reason: string, now = new Date(), owner = process.pid): EvaDrain {
  db.exec(DRAIN_SCHEMA);
  const ownerStarted = processStarted(owner) ?? '';
  return transaction(db, () => {
    const held = activeDrain(db);
    if (held && held.owner !== owner)
      throw new Error(
        `NERV is already draining for ${drainFor(held.reason)} (pid ${held.owner}); wait for it or cancel its drain.`,
      );
    db.prepare(
      "INSERT OR REPLACE INTO eva_drain(id,reason,started,owner,owner_started,phase) VALUES(1,?,?,?,?,'waiting')",
    ).run(reason, now.toISOString(), owner, ownerStarted);
    return { reason, started: now.toISOString(), owner };
  });
}

/**
 * Ends the drain: this owner's, or any while it still waits (`nerv update --cancel-drain`). Once the update is past
 * waiting a cancel removes nothing: a job started then could be killed by the stop. True when one was removed.
 */
export function clearDrain(db: DatabaseSync, owner?: number): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eva_drain'").get()) return false;
  const r =
    owner === undefined
      ? db.prepare("DELETE FROM eva_drain WHERE phase='waiting'").run()
      : db.prepare('DELETE FROM eva_drain WHERE owner=?').run(owner);
  return r.changes > 0;
}

/**
 * F-226-T02: the jobs marked running whose runner still runs; a runner left unrecorded (0) counts as running. A job
 * whose runner stopped never finishes, so a drain does not wait for it (`nerv eva jobs` reconciles it).
 */
export function liveRunningJobs(db: DatabaseSync): { id: string; started: string }[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eva_jobs'").get()) return [];
  return (
    db
      .prepare("SELECT id,started,runner,runner_started FROM eva_jobs WHERE state='running' ORDER BY started")
      .all() as {
      id: string;
      started: string;
      runner: number;
      runner_started: string;
    }[]
  )
    .filter((r) => r.runner === 0 || sameProcessRunning(r.runner, r.runner_started))
    .map((r) => ({ id: r.id, started: r.started }));
}

/** What a drain waits for: the coding jobs, and the landers and reviews at work. */
export const drainWaitsFor = (db: DatabaseSync) => [...liveRunningJobs(db), ...liveHelpers(db)];

/**
 * The wait is over when no job runs: read and marked in one write transaction, so a cancel lands either before (the
 * update stops) or after (it is refused). True when this owner's drain moved on to updating.
 */
export function drainUpdating(db: DatabaseSync, owner = process.pid, now = new Date()): 'updating' | 'jobs' | 'gone' {
  return transaction(db, () => {
    if (activeDrain(db)?.owner !== owner) return 'gone';
    if (drainWaitsFor(db).length) return 'jobs';
    db.prepare('UPDATE eva_drain SET phase=? WHERE owner=?').run('updating ' + now.toISOString(), owner);
    return 'updating';
  });
}

/** The longest an update keeps actions from starting: its wait for the running ones (5 minutes) and the stop. */
const GATE_MS = 15 * 60_000;

/**
 * F-249-T05: an updater is about to stop the service, so no action starts, in any process of NERV. It ends when the
 * service is stopped (`drainStopped`), when the updater gives up or dies, and after 15 minutes in any case: where start
 * times cannot be read (Windows), another process can have a dead updater's id.
 */
export function stoppingForUpdate(db: DatabaseSync, now = Date.now()): boolean {
  if (activeDrain(db)?.reason !== 'update') return false;
  const { phase } = db.prepare('SELECT phase FROM eva_drain WHERE id=1').get() as { phase: string };
  return phase.startsWith('updating ') && Math.abs(now - Date.parse(phase.slice('updating '.length))) < GATE_MS;
}

/** The service is stopped: what the update starts next may start actions. Coding jobs still wait for its end. */
export function drainStopped(db: DatabaseSync, owner = process.pid): void {
  db.prepare("UPDATE eva_drain SET phase='stopped' WHERE owner=?").run(owner);
}

interface Row {
  runner: number;
  runner_started: string;
  id: string;
  sortie_id: string;
  lock_key: string;
  hash: string;
  state: EvaReceiptState;
  started: string;
  ended: string | null;
  detail: string | null;
}
const toReceipt = (r: Row): EvaReceipt => ({
  id: r.id,
  sortieId: r.sortie_id,
  key: r.lock_key,
  hash: r.hash,
  state: r.state,
  started: r.started,
  ended: r.ended,
  detail: r.detail === null ? null : redactOutput(r.detail),
});

/** The jobs that hold `key` (running or uncertain), oldest first, read in the caller's transaction. */
export function lockHolders(db: DatabaseSync, key: string): EvaReceipt[] {
  const states = HOLDS_LOCK.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM eva_jobs WHERE lock_key=? AND state IN (${states}) ORDER BY started, id`)
    .all(key, ...HOLDS_LOCK) as unknown as Row[];
  return rows.map(toReceipt);
}

/** B-436-T11: this process's start time never changes, and asking `ps` for it holds every answer: once is enough. */
let ownStart: string | null | undefined;
const ownStarted = () => (ownStart ??= processStarted(process.pid)) ?? '';

export class EvaJobs {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS eva_jobs(id TEXT PRIMARY KEY,sortie_id TEXT NOT NULL,lock_key TEXT NOT NULL,
      hash TEXT NOT NULL,state TEXT NOT NULL,started TEXT NOT NULL,ended TEXT,detail TEXT,runner INTEGER NOT NULL DEFAULT 0,
      runner_started TEXT NOT NULL DEFAULT '');
      CREATE INDEX IF NOT EXISTS eva_jobs_lock ON eva_jobs(lock_key,state);`);
    db.exec(DRAIN_SCHEMA);
    db.exec(STEP_HOLDS_SCHEMA);
  }

  receipt(id: string): EvaReceipt | undefined {
    const row = this.db.prepare('SELECT * FROM eva_jobs WHERE id=?').get(id) as Row | undefined;
    return row && toReceipt(row);
  }

  /** The newest receipts first, for `nerv eva jobs`. */
  list(limit = 50): EvaReceipt[] {
    return (this.db.prepare('SELECT * FROM eva_jobs ORDER BY started DESC LIMIT ?').all(limit) as unknown as Row[]).map(
      toReceipt,
    );
  }

  /**
   * Writes the receipt and takes the lock before anything runs; refuses a drain, a replay and a held resource.
   * F-239-T02: with `beside` several jobs may hold the resource: asked in the same write transaction, null when this one
   * may too, else why not (undefined: the holder is named).
   */
  begin(
    job: { id: string; sortieId: string; key: string; hash: string },
    now = new Date(),
    beside?: () => string | null | undefined,
  ): EvaReceipt {
    const runnerStarted = ownStarted();
    return transaction(this.db, () => {
      // F-226: read in the same write transaction as the insert, so a job either began before the drain (and the
      // updater waits for it) or is refused.
      const drain = activeDrain(this.db);
      if (drain) throw new EvaDrainingError(drain);
      const seen = this.receipt(job.id);
      if (seen) throw new EvaReplayError(seen);
      // F-239-T06: a coding job in a free repository is compared too when five run over all of them.
      const crowded = job.key.startsWith('coding:') && placesForJobs(this.db) >= MAX_CODING_JOBS;
      const holder =
        lockHolders(this.db, job.key)[0] ??
        (crowded
          ? (
              this.db
                .prepare(
                  `SELECT * FROM eva_jobs WHERE lock_key LIKE 'coding:%' AND state IN ('running','uncertain') ORDER BY started LIMIT 1`,
                )
                .all() as unknown as Row[]
            ).map(toReceipt)[0]
          : undefined);
      const why = holder && beside?.();
      if (holder && why !== null) throw new EvaLockedError(holder, why);
      this.db
        .prepare("INSERT INTO eva_jobs VALUES(?,?,?,?,'running',?,NULL,NULL,?,?)")
        .run(job.id, job.sortieId, job.key, job.hash, now.toISOString(), process.pid, runnerStarted);
      return this.receipt(job.id)!;
    });
  }

  /**
   * Ends a running job; an uncertain effect keeps the lock (state `uncertain`) until the owner reconciles it. Returns
   * false when the receipt was already settled (recovery marked it uncertain): that settlement stands.
   * B-516-T08: `hold` is the step whose finished work waits for its PR: held in the transaction that frees the lock.
   */
  finish(
    id: string,
    state: Exclude<EvaReceiptState, 'running' | 'reconciled'>,
    detail?: string,
    now = new Date(),
    hold?: JobHold,
  ): boolean {
    return transaction(this.db, () => {
      const ended =
        this.db
          .prepare("UPDATE eva_jobs SET state=?,ended=?,detail=? WHERE id=? AND state='running'")
          .run(state, now.toISOString(), detail?.slice(0, 600) ?? null, id).changes > 0;
      if (ended && hold) holdStep(this.db, hold, now);
      return ended;
    });
  }

  /**
   * A job still marked running whose runner is gone was interrupted; its effect is unknown, so it keeps its lock and its
   * sortie closes as failed. The runner is the process with the recorded pid and start time: a pid reused by another
   * process does not count, and a job whose runner still runs (this process or another `nerv`) is left running.
   */
  recover(
    ledger: Ledger,
    now = new Date(),
    runnerRunning: (pid: number, started: string) => boolean = sameProcessRunning,
  ): EvaReceipt[] {
    // At the service's start, before any job: a job that begins inside its caller's transaction finds it known.
    ownStarted();
    return transaction(this.db, () => {
      const rows = (this.db.prepare("SELECT * FROM eva_jobs WHERE state='running'").all() as unknown as Row[]).filter(
        (r) => !runnerRunning(r.runner, r.runner_started),
      );
      const note =
        'Interrupted: its runner stopped, so what the job did is unknown and its processes may still be running; ' +
        'its lock stays until the owner reconciles it.';
      for (const r of rows) {
        this.db
          .prepare("UPDATE eva_jobs SET state='uncertain',ended=?,detail=? WHERE id=?")
          .run(now.toISOString(), note, r.id);
        ledger.evaJob(r.sortie_id, 'eva03.recovered', event(r.id, true, note), now);
        ledger.close(r.sortie_id, 'failed', now);
      }
      return rows.map((r) => this.receipt(r.id)!);
    });
  }

  /**
   * The owner's decision on an uncertain job: what they confirmed is kept, and the lock is released. B-516-T08: a coding
   * job's branch may have its work, so its step is held until that branch is read (CodingJobs.checkHolds).
   */
  reconcile(ledger: Ledger, id: string, confirmed: string, now = new Date()): EvaReceipt {
    if (!confirmed.trim()) throw new Error('Say what you confirmed about the job (what it did or did not do).');
    return transaction(this.db, () => {
      const r = this.receipt(id);
      if (!r || r.state !== 'uncertain') throw new Error(`EVA job ${id} is not uncertain; nothing to reconcile.`);
      this.db
        .prepare("UPDATE eva_jobs SET state='reconciled',detail=? WHERE id=?")
        .run(`${r.detail ?? ''} Reconciled: ${confirmed}`.trim().slice(0, 600), id);
      const { key } = this.db.prepare('SELECT lock_key AS key FROM eva_jobs WHERE id=?').get(id) as { key: string };
      const repo = /^coding:(.+)$/.exec(key)?.[1];
      const hold = repo && jobHold(repo, id.replace(/^coding-/, ''));
      if (hold) holdStep(this.db, hold, now);
      // The effect stays as uncertain as it was; reconciling records the owner's word and frees the resource.
      ledger.evaJob(r.sortieId, 'eva03.reconciled', event(id, true, `Owner: ${confirmed}`.slice(0, 600)), now);
      return this.receipt(id)!;
    });
  }
}

/**
 * A process's start time as `ps` prints it; null when no process has that pid; undefined when it cannot be read
 * (no `ps`, as on Windows, or it failed). Always in UTC and in English, so that every process of NERV reads the same
 * text; `local`: as this process's own time zone and language print it.
 */
function processStarted(pid: number, local = false): string | null | undefined {
  if (!pid) return null;
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      ...(local ? {} : { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }),
    });
    return out.trim() || null;
  } catch (e) {
    // ps exits 1 with no output when the pid is not running; anything else means it could not tell.
    return (e as { status?: number }).status === 1 ? null : undefined;
  }
}

function pidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The recorded runner still runs: same pid and, when both are known, the same start time (a reused pid does not
 * count). Where start times cannot be read, a live pid counts as the runner: a job is never taken from a live runner.
 */
function sameProcessRunning(pid: number, started: string): boolean {
  const now = processStarted(pid);
  if (now === undefined) return pidAlive(pid);
  if (now === null) return false;
  // A job or a drain that began before B-436-T11 has its text in local time.
  return started === '' || now === started || processStarted(pid, true) === started;
}

const event = (jobId: string, uncertain: boolean, detail?: string) => ({
  jobId,
  evaClass: 'eva-03' as const,
  uncertainExternalEffect: uncertain,
  rollbackClaimed: false as const,
  containment: 'best-effort' as const,
  // Bounded: an event stays far below the ledger's payload limit whatever the runner reported.
  ...(detail ? { detail: detail.slice(0, 600) } : {}),
});

/**
 * F-049-T13: runs one EVA-03 job across receipt, runner and ledger. The receipt and lock come first; every runner event
 * is appended to the sortie as it happens; the receipt ends in the job's outcome, or `uncertain` when its effect is.
 */
export async function runEva03Durably(options: {
  readonly jobs: EvaJobs;
  readonly ledger: Ledger;
  readonly sortieId: string;
  readonly jobId: string;
  /** The resource the job may change, held exclusively while it runs or is uncertain. */
  readonly key: string;
  readonly hash: string;
  readonly run: (onLedgerEvent: (e: Eva03LedgerEvent) => void) => Promise<Eva03JobResult>;
}): Promise<Eva03JobResult> {
  const { jobs, ledger, sortieId, jobId } = options;
  jobs.begin({ id: jobId, sortieId, key: options.key, hash: options.hash });
  let last: Eva03LedgerEvent | undefined;
  let result: Eva03JobResult;
  try {
    result = await options.run((e) => {
      last = e;
      ledger.evaJob(sortieId, e.kind, event(e.jobId, e.uncertainExternalEffect, e.detail));
    });
  } catch (e) {
    // The runner threw before it could report an end: nothing proves the job did not act.
    const detail = `The runner failed: ${e instanceof Error ? e.message : String(e)}`;
    ledger.evaJob(sortieId, 'eva03.failed', event(jobId, true, detail));
    jobs.finish(jobId, 'uncertain', detail);
    throw e;
  }
  const outcome = last?.kind.replace('eva03.', '') as 'completed' | 'failed' | 'timed_out' | 'cancelled' | undefined;
  // False when recovery already settled the receipt while the job ran: that settlement stands, the result is kept.
  jobs.finish(jobId, !outcome || last!.uncertainExternalEffect ? 'uncertain' : outcome, last?.detail);
  return result;
}
