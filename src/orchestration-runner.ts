/**
 * F-193-T03 (docs/decisions/specialist-orchestration.md §1, §3, §4): runs a plan's pieces. A piece is queued only when
 * every dependency is approved; at most `maxConcurrentChunks` (2) run at once, each holding its item locks (overlapping
 * keys wait for each other) and a model lease (`ModelBudget`, FIFO) for its step. A step past `chunkWallTimeoutMs` is
 * cancelled and keeps its partial handoff; a lock with an uncertain effect blocks the piece. A piece that stops cancels
 * the pieces waiting on it; unless the plan allows partial results nothing new starts after it. What a piece does (its
 * coder and reviewer turns, F-193-T04) is the injected `execute`: it drives the piece's moves from `coding` to a final
 * state through `turn.move`. Calls no model itself.
 */
import { ItemLockCancelledError, ItemLockUncertainError, type ItemLockManager } from './item-locks.ts';
import { ModelBudgetCancelledError, type ModelBudget } from './model-budget.ts';
import { decideBlockedPiece, type OwnerDecision } from './orchestration-owner-cards.ts';
import {
  cutToBytes,
  MAX_SUMMARY_BYTES,
  type ChunkStatus,
  type HandoffInput,
  type OrchestrationStore,
  type RunStatus,
  type StopReason,
} from './orchestration-store.ts';

export const DEFAULT_MAX_CONCURRENT_CHUNKS = 2;
/** §1: `chunkWallTimeoutMs` default and hard ceiling. */
export const CHUNK_WALL_TIMEOUT_MS = { default: 300_000, ceiling: 900_000 };
/** Slack on the lock lease beyond the step's own timeout, so a lease never expires before the step is cancelled. */
const LEASE_SLACK_MS = 5_000;

export interface PieceTurn {
  runId: string;
  chunkId: string;
  goal: string;
  domain: string;
  itemKeys: string[];
  model: string;
  /** Review rounds already used by this piece, and the run's limit (F-193-T04). */
  round: number;
  maxReviewRounds: number;
  /** The reviewer's last findings, when a restart or the owner's Resume runs the piece again (F-193-T13). */
  findings?: string;
  /** Aborts on the wall-clock timeout and when the run is cancelled. */
  signal: AbortSignal;
  /** The coder's output of each approved dependency (already bounded). */
  upstream: { chunkId: string; summary: string; artifactRefs: string[] }[];
  move(to: ChunkStatus, options?: { handoff?: HandoffInput; reason?: StopReason }): void;
  /** Call before a mutating call starts: a restart or timeout after it leaves the effect uncertain. */
  mutationStarted(): void;
  /** The latest partial output, kept in the handoff if the step is cancelled. */
  notePartial(text: string): void;
}
export type PieceExecutor = (turn: PieceTurn) => Promise<void>;

export interface OrchestrationRunnerOptions {
  store: OrchestrationStore;
  budget: ModelBudget;
  locks: ItemLockManager;
  /** The model every step of the run holds a lease on. */
  model: string;
  execute: PieceExecutor;
  /** Called when a run stopped running or was cancelled (F-193-T13: the ended pieces' sorties are closed). */
  settled?: (runId: string) => void;
  maxConcurrentChunks?: number;
  chunkWallTimeoutMs?: number;
}

/** The turn handed to `execute`, with the runner's own handles on it. */
type Turn = PieceTurn & { stepSignal: AbortController; partial: () => string | undefined };
const OPEN: ChunkStatus[] = ['queued', 'coding', 'reviewing', 'refining'];
const text = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** §1 `maxHandoffPayloadBytes`: a partial output or error that would not fit the handoff is cut, and says how much was kept. */
function partialText(partial: string | undefined, bytes: number): string {
  if (partial === undefined) return 'none';
  const size = Buffer.byteLength(partial);
  if (size <= bytes) return partial;
  const note = ` [cut: the first BYTES of ${size} bytes kept]`;
  const head = cutToBytes(partial, bytes - Buffer.byteLength(note) - 8);
  return head + note.replace('BYTES', String(Buffer.byteLength(head)));
}

export class OrchestrationRunner {
  private readonly o: OrchestrationRunnerOptions;
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly cancelling = new Map<string, AbortController>();

  constructor(options: OrchestrationRunnerOptions) {
    this.o = options;
    const max = options.maxConcurrentChunks ?? DEFAULT_MAX_CONCURRENT_CHUNKS;
    if (!Number.isInteger(max) || max < 1) throw new Error('maxConcurrentChunks is a whole number of at least 1.');
    this.maxConcurrent = max;
    const ms = options.chunkWallTimeoutMs ?? CHUNK_WALL_TIMEOUT_MS.default;
    if (!Number.isInteger(ms) || ms < 1 || ms > CHUNK_WALL_TIMEOUT_MS.ceiling)
      throw new Error(`chunkWallTimeoutMs is a whole number from 1 to ${CHUNK_WALL_TIMEOUT_MS.ceiling}.`);
    this.timeoutMs = ms;
  }

  /** Cancels a run this runner is running (its steps abort); any other run is cancelled in the store. */
  cancel(runId: string): void {
    const live = this.cancelling.get(runId);
    if (live) live.abort();
    else {
      this.o.store.setRunStatus(runId, 'cancelled');
      this.o.settled?.(runId);
    }
  }

  /**
   * F-193-T06: the owner's answer to a blocked piece's card, then the run goes on; returns the run's state (`running`
   * when it was still running other pieces: that run takes the piece up). Resuming a piece stopped as `uncertain_effect`
   * clears the mark on its items, since the owner was told of it; for any other reason a mark stays and stops the piece.
   */
  async decide(input: { runId: string; chunkId: string; decision: OwnerDecision }): Promise<RunStatus> {
    const { store, locks } = this.o;
    const { runId, chunkId, decision } = input;
    const chunk = store.run(runId)?.chunks.find((c) => c.chunkId === chunkId);
    if (!chunk) throw new Error(`No piece ${chunkId} in run ${runId}.`);
    if (decision === 'cancel_run') {
      this.cancel(runId);
      return store.run(runId)!.status;
    }
    decideBlockedPiece(store, { runId, chunkId, decision });
    if (decision === 'resume' && chunk.reason === 'uncertain_effect')
      for (const key of chunk.itemKeys) locks.reconcile(key);
    return this.cancelling.has(runId) ? 'running' : this.run(runId);
  }

  /** Runs, or resumes after recovery or the owner's decision, until nothing more can start; returns the run's state. */
  async run(runId: string): Promise<RunStatus> {
    const { store } = this.o;
    let run = store.run(runId);
    if (!run) throw new Error(`No orchestration run ${runId}.`);
    if (run.status === 'planned' || run.status === 'blocked') store.setRunStatus(runId, 'running');
    else if (run.status !== 'running') return run.status;
    const plan = store.plan(runId);
    const ctl = new AbortController();
    this.cancelling.set(runId, ctl);
    const inFlight = new Map<string, Promise<void>>();
    try {
      for (;;) {
        run = store.run(runId)!;
        if (run.status !== 'running' || ctl.signal.aborted) break;
        const stopped = run.chunks.some((c) => c.status === 'failed' || c.status === 'blocked');
        if (!stopped || run.allowPartial) {
          for (const c of run.chunks)
            if (
              c.status === 'pending' &&
              c.dependsOn.every((d) => run!.chunks.find((x) => x.chunkId === d)?.status === 'approved')
            )
              store.move(runId, c.chunkId, 'queued');
          for (const c of store.run(runId)!.chunks) {
            if (c.status !== 'queued' || inFlight.has(c.chunkId) || inFlight.size >= this.maxConcurrent) continue;
            const piece = plan.pieces.find((p) => p.id === c.chunkId)!;
            const turn = this.piece(runId, piece, ctl.signal);
            inFlight.set(
              c.chunkId,
              this.step(turn, ctl.signal).finally(() => inFlight.delete(c.chunkId)),
            );
          }
        }
        if (!inFlight.size) break;
        await Promise.race(inFlight.values());
      }
      await Promise.all(inFlight.values());
    } finally {
      this.cancelling.delete(runId);
    }
    const status = this.settle(runId, ctl.signal.aborted);
    this.o.settled?.(runId);
    return status;
  }

  /** The run's own state once nothing is in flight. */
  private settle(runId: string, cancelled: boolean): RunStatus {
    const { store } = this.o;
    const run = store.run(runId)!;
    if (run.status !== 'running') return run.status;
    const to: RunStatus = cancelled
      ? 'cancelled'
      : run.chunks.every((c) => c.status === 'approved')
        ? 'completed'
        : run.chunks.some((c) => c.status === 'blocked')
          ? 'blocked'
          : 'failed';
    store.setRunStatus(runId, to);
    return to;
  }

  private piece(
    runId: string,
    piece: { id: string; goal: string; domain: string; items: string[]; dependsOn: string[] },
    runSignal: AbortSignal,
  ) {
    const { store } = this.o;
    const stepSignal = new AbortController();
    const upstream = piece.dependsOn.map((d) => {
      const out = store.handoffs(runId, d).findLast((h) => h.from === 'coder');
      return { chunkId: d, summary: out?.summary ?? '', artifactRefs: out?.artifactRefs ?? [] };
    });
    const review = store.handoffs(runId, piece.id).findLast((h) => h.from === 'reviewer');
    const inTime = () => {
      if (stepSignal.signal.aborted) throw new Error(`${piece.id}: this attempt timed out and can no longer act.`);
    };
    let partial: string | undefined;
    const run = store.run(runId)!;
    const turn: Turn = {
      round: run.chunks.find((c) => c.chunkId === piece.id)?.round ?? 0,
      maxReviewRounds: run.limits.maxReviewRounds,
      runId,
      chunkId: piece.id,
      goal: piece.goal,
      domain: piece.domain,
      itemKeys: piece.items,
      model: this.o.model,
      signal: AbortSignal.any([runSignal, stepSignal.signal]),
      upstream,
      ...(review?.verdict === 'request_changes' ? { findings: review.summary } : {}),
      move: (to, options) => {
        inTime();
        store.move(runId, piece.id, to, options);
      },
      mutationStarted: () => {
        inTime();
        store.mutationStarted(runId, piece.id);
      },
      notePartial: (t) => {
        inTime();
        partial = t;
      },
      stepSignal,
      partial: () => partial,
    };
    return turn;
  }

  /**
   * One piece: item locks, then the model lease, then the step under its wall-clock timeout. Rejects only when the
   * store refuses to record the piece's stop while the run is still running, so that error reaches `run()`'s caller.
   */
  private async step(turn: Turn, runSignal: AbortSignal): Promise<void> {
    const { store, locks, budget, model } = this.o;
    const { runId, chunkId } = turn;
    const stop = (to: 'failed' | 'blocked', reason: StopReason, summary: string) => {
      const run = store.run(runId);
      const chunk = run?.chunks.find((c) => c.chunkId === chunkId);
      // The run ended under the step (cancelled or failed): nothing more to record on the piece.
      if (run?.status !== 'running' || !chunk || !OPEN.includes(chunk.status)) return;
      store.move(runId, chunkId, to, { reason, handoff: { from: 'coordinator', to: 'owner', summary } });
    };
    const releases: (() => void)[] = [];
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const lease = await locks.acquire(turn.itemKeys, {
        owner: `${runId}/${chunkId}`,
        signal: runSignal,
        leaseMs: this.timeoutMs + LEASE_SLACK_MS,
        externalEffect: true,
      });
      releases.push(() => lease.release());
      const slot = await budget.acquire(model, runSignal);
      releases.push(() => slot.release());
      if (runSignal.aborted) return;
      store.move(runId, chunkId, 'coding');
      // The step is raced against its timeout: an executor that ignores `turn.signal` is given up on at the timeout, so
      // its lock lease (timeout + slack) and model slot are released while it still runs, never held past the lease.
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          turn.stepSignal.abort();
          reject(new Error('timeout'));
        }, this.timeoutMs);
      });
      const executing = this.o.execute(turn);
      executing.catch(() => undefined); // a late failure of an abandoned step is not an unhandled rejection
      await Promise.race([executing, expired]);
      if (timedOut) throw new Error('timeout');
      const after = store.run(runId)?.chunks.find((c) => c.chunkId === chunkId);
      if (!runSignal.aborted && after && OPEN.includes(after.status))
        stop('failed', 'step_failed', `the step ended while the piece was ${after.status}, without a final state.`);
    } catch (err) {
      if (err instanceof ItemLockUncertainError)
        stop('blocked', 'uncertain_effect', `${err.message} (${err.record.owner}, expired ${err.record.expiredAt}).`);
      else if (timedOut) {
        const started = store.run(runId)?.chunks.find((c) => c.chunkId === chunkId)?.mutationStartedAt;
        const head = `timed out after ${this.timeoutMs} ms; partial output: `;
        const tail = started ? `. A mutating call had started at ${started}.` : '.';
        const note = head + partialText(turn.partial(), MAX_SUMMARY_BYTES - Buffer.byteLength(head + tail)) + tail;
        stop(started ? 'blocked' : 'failed', started ? 'uncertain_effect' : 'step_timeout', note);
      } else if (!(
        runSignal.aborted ||
        err instanceof ItemLockCancelledError ||
        err instanceof ModelBudgetCancelledError
      )) {
        const head = 'the step failed: ';
        stop('failed', 'step_failed', head + partialText(text(err), MAX_SUMMARY_BYTES - Buffer.byteLength(head)));
      }
    } finally {
      clearTimeout(timer);
      for (const release of releases.reverse()) release();
    }
  }
}
