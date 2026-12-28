/**
 * F-193-T02 (docs/decisions/specialist-orchestration.md §4–§5): durable orchestration runs. A run, its pieces (the
 * decision's chunks) and every handoff between roles live in three SQLite tables; each move and its handoff are written
 * in one transaction before the piece advances, and only the decision's state moves are allowed. Restart recovery
 * (§5) keeps terminal pieces, re-runs a review from the saved coder handoff, blocks a piece whose mutating call had
 * started (interrupted_during_mutation) and queues one stopped before any; it calls nothing, so no effect is replayed.
 * F-193-T03: OrchestrationRunner (orchestration-runner.ts) drives the pieces through this store.
 * Additive tables: today's databases gain them at open, no other table or row changes.
 */
import type { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { validatePlan, type Plan, type PlanLimits } from './orchestration-plan.ts';
import { transaction } from './sqlite-transaction.ts';

export type RunStatus = 'planned' | 'running' | 'completed' | 'failed' | 'blocked' | 'cancelled';
export type ChunkStatus =
  'pending' | 'queued' | 'coding' | 'reviewing' | 'refining' | 'approved' | 'failed' | 'blocked' | 'cancelled';
export type Role = 'coordinator' | 'coder' | 'reviewer' | 'owner';
export type Verdict = 'approve' | 'request_changes' | 'escalate';
/** §4: why a piece stopped. */
export type StopReason =
  | 'review_budget_exhausted'
  | 'owner_decision_required'
  | 'uncertain_effect'
  | 'interrupted_during_mutation'
  | 'upstream_failed'
  /** F-193-T03: a step threw, or ran past chunkWallTimeoutMs with no mutating call started. */
  | 'step_failed'
  | 'step_timeout'
  /** F-193-T13: the piece's limits: a coder turn's model calls, its actions, the plan's model calls, the cloud's month. */
  | 'call_limit_reached'
  | 'action_limit_reached'
  | 'plan_call_limit_reached'
  | 'cloud_limit_reached';
const STOP_REASONS: StopReason[] = [
  'review_budget_exhausted',
  'owner_decision_required',
  'uncertain_effect',
  'interrupted_during_mutation',
  'upstream_failed',
  'step_failed',
  'step_timeout',
  'call_limit_reached',
  'action_limit_reached',
  'plan_call_limit_reached',
  'cloud_limit_reached',
];
/** F-193-T13: the model calls one approved plan may make in all, however often it is resumed, restarted or run again. */
export const MAX_PLAN_CALLS = 60;

const CHUNK_STATUSES = "'pending','queued','coding','reviewing','refining','approved','failed','blocked','cancelled'";
export const ORCHESTRATION_SCHEMA = `
 CREATE TABLE IF NOT EXISTS orchestration_runs(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('planned','running','completed','failed','blocked','cancelled')), plan_json TEXT NOT NULL, limits_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS orchestration_chunks(run_id TEXT NOT NULL REFERENCES orchestration_runs(id), chunk_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN (${CHUNK_STATUSES})), depends_on_json TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0, item_keys_json TEXT NOT NULL, reason TEXT CHECK(reason IS NULL OR reason IN (${STOP_REASONS.map((r) => `'${r}'`).join(',')})), mutation_started_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id));
 CREATE TABLE IF NOT EXISTS orchestration_handoffs(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, handoff_seq INTEGER NOT NULL, from_role TEXT NOT NULL, to_role TEXT NOT NULL, verdict TEXT, summary TEXT NOT NULL, artifact_refs_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id, handoff_seq), FOREIGN KEY(run_id, chunk_id) REFERENCES orchestration_chunks(run_id, chunk_id));
 CREATE TABLE IF NOT EXISTS orchestration_piece_sorties(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, sortie_id TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id));
 CREATE TABLE IF NOT EXISTS orchestration_owner_cards(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, stop INTEGER NOT NULL, delivery_id TEXT NOT NULL UNIQUE, settled TEXT, PRIMARY KEY(run_id, chunk_id, stop));
 CREATE TABLE IF NOT EXISTS orchestration_plan_calls(sortie_id TEXT NOT NULL, plan_hash TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(sortie_id, plan_hash));
 CREATE INDEX IF NOT EXISTS orchestration_runs_open ON orchestration_runs(status) WHERE status IN ('planned','running','blocked');
 CREATE INDEX IF NOT EXISTS orchestration_runs_sortie ON orchestration_runs(sortie_id);
 CREATE TRIGGER IF NOT EXISTS orchestration_handoffs_no_update BEFORE UPDATE ON orchestration_handoffs BEGIN SELECT RAISE(ABORT,'handoffs are append-only'); END;
 CREATE TRIGGER IF NOT EXISTS orchestration_handoffs_no_delete BEFORE DELETE ON orchestration_handoffs BEGIN SELECT RAISE(ABORT,'handoffs are append-only'); END;
 CREATE TRIGGER IF NOT EXISTS orchestration_plan_calls_no_decrease BEFORE UPDATE ON orchestration_plan_calls WHEN NEW.calls <= OLD.calls OR NEW.sortie_id <> OLD.sortie_id OR NEW.plan_hash <> OLD.plan_hash BEGIN SELECT RAISE(ABORT,'the count only grows'); END;
 CREATE TRIGGER IF NOT EXISTS orchestration_plan_calls_no_delete BEFORE DELETE ON orchestration_plan_calls BEGIN SELECT RAISE(ABORT,'the count only grows'); END;`;

/** §4: the run's moves. */
const RUN_MOVES: Record<RunStatus, RunStatus[]> = {
  planned: ['running', 'cancelled'],
  running: ['completed', 'failed', 'blocked', 'cancelled'],
  completed: [],
  failed: [],
  // §4: a run blocked for the owner resumes after the owner's decision, or is cancelled.
  blocked: ['running', 'cancelled'],
  cancelled: [],
};
/** Pieces still open: a run that is cancelled or fails cancels them. */
const OPEN_CHUNKS = "'pending','queued','coding','reviewing','refining'";
/** §4: a piece's moves. The moves back to queued after a restart are recovery's own (§5), not listed here. */
const CHUNK_MOVES: Record<ChunkStatus, ChunkStatus[]> = {
  pending: ['queued', 'cancelled'],
  // A queued piece waits for its item locks and the model budget: a lock it cannot take stops it where it waits.
  queued: ['coding', 'failed', 'blocked', 'cancelled'],
  coding: ['reviewing', 'failed', 'blocked', 'cancelled'],
  reviewing: ['refining', 'approved', 'failed', 'blocked', 'cancelled'],
  refining: ['reviewing', 'failed', 'blocked', 'cancelled'],
  approved: [],
  failed: [],
  blocked: [],
  cancelled: [],
};
/** §1: the review-round limit; the plan's limits are validatePlan's. */
const REVIEW_ROUNDS = { default: 3, ceiling: 5 };
/** §1: `maxHandoffPayloadBytes`; a longer summary is cut and refers to its full text (a store with a `spill`), else refused. */
export const MAX_SUMMARY_BYTES = 65_536;

/** The first `bytes` bytes of `text`, cut at a character boundary. */
export function cutToBytes(text: string, bytes: number): string {
  const head = Buffer.from(text).subarray(0, Math.max(0, bytes)).toString('utf8');
  let end = head.length;
  while (end > 0 && head.charCodeAt(end - 1) === 0xfffd) end--; // a character cut in half decodes to U+FFFD
  return head.slice(0, end);
}
const ROLES: Role[] = ['coordinator', 'coder', 'reviewer', 'owner'];
const VERDICTS: Verdict[] = ['approve', 'request_changes', 'escalate'];

export interface HandoffInput {
  from: Role;
  to: Role;
  verdict?: Verdict;
  summary: string;
  artifactRefs?: string[];
}
export interface Handoff extends Required<Omit<HandoffInput, 'verdict'>> {
  seq: number;
  verdict: Verdict | null;
  createdAt: string;
}
export interface ChunkRecord {
  chunkId: string;
  status: ChunkStatus;
  dependsOn: string[];
  itemKeys: string[];
  round: number;
  reason: StopReason | null;
  mutationStartedAt: string | null;
}
export interface RunLimits {
  maxChunksPerRun: number;
  maxDependencyDepth: number;
  maxReviewRounds: number;
}
export interface RunRecord {
  id: string;
  sortieId: string;
  status: RunStatus;
  allowPartial: boolean;
  limits: RunLimits;
  chunks: ChunkRecord[];
}
export interface Recovery {
  /** §5.2: reviews to re-run from the saved coder handoff (the piece stays `reviewing`). */
  reviews: { runId: string; chunkId: string; handoff: Handoff }[];
  queued: { runId: string; chunkId: string }[];
  blocked: { runId: string; chunkId: string }[];
}

interface ChunkRow {
  run_id: string;
  chunk_id: string;
  status: ChunkStatus;
  depends_on_json: string;
  round: number;
  item_keys_json: string;
  reason: StopReason | null;
  mutation_started_at: string | null;
}
interface HandoffRow {
  handoff_seq: number;
  from_role: Role;
  to_role: Role;
  verdict: Verdict | null;
  summary: string;
  artifact_refs_json: string;
  created_at: string;
}

const toChunk = (r: ChunkRow): ChunkRecord => ({
  chunkId: r.chunk_id,
  status: r.status,
  dependsOn: JSON.parse(r.depends_on_json) as string[],
  itemKeys: JSON.parse(r.item_keys_json) as string[],
  round: r.round,
  reason: r.reason,
  mutationStartedAt: r.mutation_started_at,
});
const toHandoff = (r: HandoffRow): Handoff => ({
  seq: r.handoff_seq,
  from: r.from_role,
  to: r.to_role,
  verdict: r.verdict,
  summary: r.summary,
  artifactRefs: JSON.parse(r.artifact_refs_json) as string[],
  createdAt: r.created_at,
});

function reviewRounds(value: number | undefined): number {
  if (value === undefined) return REVIEW_ROUNDS.default;
  if (!Number.isInteger(value) || value < 1 || value > REVIEW_ROUNDS.ceiling)
    throw new Error(`maxReviewRounds is a whole number from 1 to ${REVIEW_ROUNDS.ceiling}.`);
  return value;
}

function checkHandoff(h: HandoffInput): void {
  if (!ROLES.includes(h.from) || !ROLES.includes(h.to)) throw new Error(`A handoff's roles are ${ROLES.join(', ')}.`);
  if (h.verdict !== undefined && !VERDICTS.includes(h.verdict)) throw new Error(`A verdict is ${VERDICTS.join(', ')}.`);
  if (typeof h.summary !== 'string' || !h.summary.trim()) throw new Error('A handoff has a summary.');
  if (Buffer.byteLength(h.summary) > MAX_SUMMARY_BYTES)
    throw new Error(`A handoff summary is at most ${MAX_SUMMARY_BYTES} bytes.`);
  if (h.artifactRefs && !(Array.isArray(h.artifactRefs) && h.artifactRefs.every((x) => typeof x === 'string')))
    throw new Error('artifactRefs is a list of strings.');
}

/**
 * Databases made before a stop reason was added hold a check without it. Nothing creates runs before F-193-T05, so the
 * tables are empty: drop and let ORCHESTRATION_SCHEMA recreate them. A database that already holds runs is not touched.
 */
export function upgradeOrchestrationSchema(db: DatabaseSync): void {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='orchestration_chunks'").get() as
    { sql: string } | undefined;
  if (!table || STOP_REASONS.every((r) => table.sql.includes(`'${r}'`))) return;
  const runs = db.prepare('SELECT count(*) AS n FROM orchestration_runs').get() as { n: number };
  if (runs.n > 0) return;
  db.exec('DROP TABLE orchestration_handoffs; DROP TABLE orchestration_chunks; DROP TABLE orchestration_runs;');
}

export interface OrchestrationStoreOptions {
  /** Keeps the full text of an oversize handoff summary somewhere durable and returns its reference. */
  spill?: (text: string) => string;
}

export class OrchestrationStore {
  private readonly db: DatabaseSync;
  private readonly spill?: (text: string) => string;
  constructor(db: DatabaseSync, options: OrchestrationStoreOptions = {}) {
    this.db = db;
    this.spill = options.spill;
  }

  /** §1: a summary over the limit is cut at a character boundary and refers to its full text (the spill's reference). */
  private bounded(h: HandoffInput): HandoffInput {
    if (!this.spill || typeof h.summary !== 'string' || Buffer.byteLength(h.summary) <= MAX_SUMMARY_BYTES) return h;
    const ref = this.spill(h.summary);
    const note = `\n[summarised: the full text is ${ref}]`;
    return {
      ...h,
      summary: cutToBytes(h.summary, MAX_SUMMARY_BYTES - Buffer.byteLength(note)) + note,
      artifactRefs: [...(h.artifactRefs ?? []), ref],
    };
  }

  /** A run from a plan validated first (F-193-T01): an invalid plan creates nothing. Its pieces start pending. */
  createRun(input: {
    sortieId: string;
    plan: unknown;
    limits?: PlanLimits & { maxReviewRounds?: number };
    id?: string;
    now?: Date;
  }): string {
    const limits: RunLimits = {
      maxChunksPerRun: input.limits?.maxChunksPerRun ?? 8,
      maxDependencyDepth: input.limits?.maxDependencyDepth ?? 4,
      maxReviewRounds: reviewRounds(input.limits?.maxReviewRounds),
    };
    const plan = validatePlan(input.plan, limits);
    const id = input.id ?? randomUUID();
    const at = (input.now ?? new Date()).toISOString();
    transaction(this.db, () => {
      this.db
        .prepare('INSERT INTO orchestration_runs VALUES(?,?,?,?,?,?,?)')
        .run(id, input.sortieId, 'planned', JSON.stringify(plan), JSON.stringify(limits), at, at);
      const add = this.db.prepare(
        "INSERT INTO orchestration_chunks(run_id,chunk_id,status,depends_on_json,item_keys_json,updated_at) VALUES(?,?,'pending',?,?,?)",
      );
      for (const p of plan.pieces) add.run(id, p.id, JSON.stringify(p.dependsOn), JSON.stringify(p.items), at);
    });
    return id;
  }

  run(runId: string): RunRecord | undefined {
    const r = this.db.prepare('SELECT * FROM orchestration_runs WHERE id=?').get(runId) as
      { id: string; sortie_id: string; status: RunStatus; limits_json: string; plan_json: string } | undefined;
    if (!r) return undefined;
    const chunks = this.db
      .prepare('SELECT * FROM orchestration_chunks WHERE run_id=? ORDER BY rowid')
      .all(runId) as unknown as ChunkRow[];
    return {
      id: r.id,
      sortieId: r.sortie_id,
      status: r.status,
      allowPartial: (JSON.parse(r.plan_json) as { allowPartial?: boolean }).allowPartial === true,
      limits: JSON.parse(r.limits_json) as RunLimits,
      chunks: chunks.map(toChunk),
    };
  }

  /** The plan the run was created from. */
  plan(runId: string): Plan {
    const r = this.db.prepare('SELECT plan_json FROM orchestration_runs WHERE id=?').get(runId) as
      { plan_json: string } | undefined;
    if (!r) throw new Error(`No orchestration run ${runId}.`);
    return JSON.parse(r.plan_json) as Plan;
  }

  /**
   * F-193-T13: takes one of the plan's model calls, before the call; false when all are used. Counted per plan and the
   * sortie the owner approved it in, so a Resume, a restart and a second run go on from the calls already made.
   */
  countModelCall(runId: string): boolean {
    const counted = this.db
      .prepare(
        'INSERT INTO orchestration_plan_calls VALUES(?,?,1) ON CONFLICT DO UPDATE SET calls=calls+1 WHERE calls<?',
      )
      .run(...this.planKey(runId), MAX_PLAN_CALLS);
    return Number(counted.changes) === 1;
  }
  planCallsLeft(runId: string): boolean {
    const used = this.db.prepare('SELECT calls FROM orchestration_plan_calls WHERE sortie_id=? AND plan_hash=?');
    return Number(used.get(...this.planKey(runId))?.calls ?? 0) < MAX_PLAN_CALLS;
  }
  private planKey(runId: string): [sortieId: string, planHash: string] {
    const r = this.db.prepare('SELECT sortie_id,plan_json FROM orchestration_runs WHERE id=?').get(runId) as
      { sortie_id: string; plan_json: string } | undefined;
    if (!r) throw new Error(`No orchestration run ${runId}.`);
    return [r.sortie_id, createHash('sha256').update(r.plan_json).digest('hex')];
  }

  /** F-193-T13: the piece's own sortie, once its first turn opened it. */
  pieceSortie(runId: string, chunkId: string): string | undefined {
    const r = this.db
      .prepare('SELECT sortie_id FROM orchestration_piece_sorties WHERE run_id=? AND chunk_id=?')
      .get(runId, chunkId) as { sortie_id: string } | undefined;
    return r?.sortie_id;
  }

  /** The piece's sortie, opened by `open` the first time only: every round and Resume shares its limits. */
  openPieceSortie(runId: string, chunkId: string, open: () => string): string {
    return transaction(this.db, () => {
      const known = this.pieceSortie(runId, chunkId);
      if (known) return known;
      const id = open();
      this.db.prepare('INSERT INTO orchestration_piece_sorties VALUES(?,?,?)').run(runId, chunkId, id);
      return id;
    });
  }

  handoffs(runId: string, chunkId: string): Handoff[] {
    return (
      this.db
        .prepare('SELECT * FROM orchestration_handoffs WHERE run_id=? AND chunk_id=? ORDER BY handoff_seq')
        .all(runId, chunkId) as unknown as HandoffRow[]
    ).map(toHandoff);
  }

  setRunStatus(runId: string, to: RunStatus, now = new Date()): void {
    transaction(this.db, () => {
      const run = this.run(runId);
      if (!run) throw new Error(`No orchestration run ${runId}.`);
      if (!RUN_MOVES[run.status].includes(to)) throw new Error(`${run.status} → ${to} is not an allowed move.`);
      const open = run.chunks.find((c) => c.status !== 'approved');
      if (to === 'completed' && open) throw new Error(`${open.chunkId} is ${open.status}, not approved.`);
      this.db
        .prepare('UPDATE orchestration_runs SET status=?,updated_at=? WHERE id=?')
        .run(to, now.toISOString(), runId);
      // A run that ends leaves no piece open: nothing runs it any more, and recovery looks only at open runs.
      if (to === 'cancelled' || to === 'failed')
        this.db
          .prepare(
            `UPDATE orchestration_chunks SET status='cancelled',updated_at=? WHERE run_id=? AND status IN (${OPEN_CHUNKS})`,
          )
          .run(now.toISOString(), runId);
    });
  }

  /**
   * One piece's move with the handoff that carries it, written together before the piece advances. Into review the
   * coder hands off to the reviewer; out of review the reviewer's verdict comes with it; blocked and failed say why.
   */
  move(
    runId: string,
    chunkId: string,
    to: ChunkStatus,
    options: { handoff?: HandoffInput; reason?: StopReason; now?: Date } = {},
  ): void {
    const now = options.now ?? new Date();
    transaction(this.db, () => {
      const run = this.run(runId);
      const chunk = run?.chunks.find((c) => c.chunkId === chunkId);
      if (!run || !chunk) throw new Error(`No piece ${chunkId} in run ${runId}.`);
      if (run.status !== 'running') throw new Error(`${chunkId}: the run is ${run.status}, not running.`);
      if (!CHUNK_MOVES[chunk.status].includes(to))
        throw new Error(`${chunkId}: ${chunk.status} → ${to} is not an allowed move.`);
      const h = options.handoff && this.bounded(options.handoff);
      if (h) checkHandoff(h);
      if (to === 'queued') {
        const waiting = chunk.dependsOn.filter((d) => run.chunks.find((c) => c.chunkId === d)?.status !== 'approved');
        if (waiting.length) throw new Error(`${chunkId} waits for ${waiting.join(', ')}.`);
      }
      if (to === 'reviewing' && !(h?.from === 'coder' && h.to === 'reviewer'))
        throw new Error(`${chunkId}: reviewing needs the coder's handoff to the reviewer.`);
      if (to === 'approved' && !(h?.from === 'reviewer' && h.verdict === 'approve'))
        throw new Error(`${chunkId}: approved needs the reviewer's approve verdict.`);
      if (to === 'refining') {
        if (!(h?.from === 'reviewer' && h.verdict === 'request_changes'))
          throw new Error(`${chunkId}: refining needs the reviewer's request_changes verdict.`);
        if (chunk.round >= run.limits.maxReviewRounds)
          throw new Error(
            `${chunkId}: review round ${chunk.round} of ${run.limits.maxReviewRounds} used: block it (review_budget_exhausted).`,
          );
      }
      const stops = to === 'blocked' || to === 'failed';
      if (stops && options.reason === undefined) throw new Error(`${chunkId}: ${to} needs a reason.`);
      if (!stops && options.reason !== undefined) throw new Error(`${chunkId}: only blocked and failed take a reason.`);
      if (stops && !STOP_REASONS.includes(options.reason!))
        throw new Error(`${chunkId}: a reason is one of ${STOP_REASONS.join(', ')}.`);
      const at = now.toISOString();
      if (h) this.appendHandoff(runId, chunkId, h, at);
      this.db
        .prepare(
          // A coder's handoff closes its mutation window: a later restart judges only the next turn.
          'UPDATE orchestration_chunks SET status=?,round=round+?,reason=?,mutation_started_at=CASE WHEN ? THEN NULL ELSE mutation_started_at END,updated_at=? WHERE run_id=? AND chunk_id=?',
        )
        .run(to, to === 'refining' ? 1 : 0, options.reason ?? null, to === 'reviewing' ? 1 : 0, at, runId, chunkId);
      if (to === 'failed' || to === 'blocked' || to === 'cancelled') this.cancelDependents(run, chunkId, at);
    });
  }

  /** F-193-T06: the pieces waiting for the owner, in the runs that wait for or run past them; `stop` tells one stop of a piece from the next. */
  blockedPieces(): { runId: string; chunkId: string; reason: StopReason; stop: number }[] {
    return this.db
      .prepare(
        "SELECT c.run_id AS runId, c.chunk_id AS chunkId, c.reason, (SELECT coalesce(max(handoff_seq),0) FROM orchestration_handoffs h WHERE h.run_id=c.run_id AND h.chunk_id=c.chunk_id) AS stop FROM orchestration_chunks c JOIN orchestration_runs r ON r.id=c.run_id WHERE r.status IN ('running','blocked') AND c.status='blocked' ORDER BY c.rowid",
      )
      .all() as unknown as { runId: string; chunkId: string; reason: StopReason; stop: number }[];
  }

  /**
   * F-193-T06, the owner's decision (§4): a blocked piece goes back in the queue with a fresh review budget, the pieces
   * that waited on it wait again, and a run blocked for it runs again. The owner's note is the piece's next handoff.
   */
  resumePiece(runId: string, chunkId: string, now = new Date()): void {
    const at = now.toISOString();
    transaction(this.db, () => {
      const run = this.blockedPiece(runId, chunkId);
      this.appendHandoff(runId, chunkId, { from: 'owner', to: 'coder', summary: 'the owner resumed the piece.' }, at);
      this.db
        .prepare(
          "UPDATE orchestration_chunks SET status='queued',reason=NULL,round=0,mutation_started_at=NULL,updated_at=? WHERE run_id=? AND chunk_id=?",
        )
        .run(at, runId, chunkId);
      const waiting = new Set([chunkId]);
      for (let grew = true; grew;) {
        grew = false;
        for (const c of run.chunks)
          if (
            c.status === 'cancelled' &&
            c.reason === 'upstream_failed' &&
            !waiting.has(c.chunkId) &&
            c.dependsOn.some((d) => waiting.has(d))
          ) {
            waiting.add(c.chunkId);
            grew = true;
          }
      }
      waiting.delete(chunkId);
      const restore = this.db.prepare(
        "UPDATE orchestration_chunks SET status='pending',reason=NULL,updated_at=? WHERE run_id=? AND chunk_id=?",
      );
      for (const id of waiting) restore.run(at, runId, id);
      if (run.status === 'blocked')
        this.db.prepare("UPDATE orchestration_runs SET status='running',updated_at=? WHERE id=?").run(at, runId);
    });
  }

  /** F-193-T06, the owner's decision: a blocked piece is cancelled, and so are the pieces that wait on it. */
  cancelPiece(runId: string, chunkId: string, now = new Date()): void {
    const at = now.toISOString();
    transaction(this.db, () => {
      const run = this.blockedPiece(runId, chunkId);
      this.appendHandoff(
        runId,
        chunkId,
        { from: 'owner', to: 'coordinator', summary: 'the owner cancelled the piece.' },
        at,
      );
      this.db
        .prepare(
          "UPDATE orchestration_chunks SET status='cancelled',reason=NULL,updated_at=? WHERE run_id=? AND chunk_id=?",
        )
        .run(at, runId, chunkId);
      this.cancelDependents(run, chunkId, at);
    });
  }

  private blockedPiece(runId: string, chunkId: string): RunRecord {
    const run = this.run(runId);
    const chunk = run?.chunks.find((c) => c.chunkId === chunkId);
    if (!run || !chunk) throw new Error(`No piece ${chunkId} in run ${runId}.`);
    if (chunk.status !== 'blocked') throw new Error(`${chunkId} is ${chunk.status}, not blocked.`);
    if (run.status !== 'running' && run.status !== 'blocked') throw new Error(`${chunkId}: the run is ${run.status}.`);
    return run;
  }

  /** Written before a coder's mutating call starts: after a crash, this piece is blocked rather than run again. */
  mutationStarted(runId: string, chunkId: string, now = new Date()): void {
    const changed = this.db
      .prepare(
        "UPDATE orchestration_chunks SET mutation_started_at=COALESCE(mutation_started_at,?),updated_at=? WHERE run_id=? AND chunk_id=? AND status IN ('coding','refining')",
      )
      .run(now.toISOString(), now.toISOString(), runId, chunkId);
    if (Number(changed.changes) !== 1) throw new Error(`${chunkId} is not being coded in run ${runId}.`);
  }

  /**
   * §5, at the service's start: for every open run (planned, running or blocked for the owner), terminal pieces stay; a piece in review keeps its state and its
   * review is returned to re-run from the saved coder handoff; a piece stopped while coding or refining is blocked
   * (interrupted_during_mutation) when a mutating call had started, else queued again. Nothing is called here.
   */
  recover(now = new Date()): Recovery {
    const out: Recovery = { reviews: [], queued: [], blocked: [] };
    const at = now.toISOString();
    transaction(this.db, () => {
      const rows = this.db
        .prepare(
          "SELECT c.* FROM orchestration_chunks c JOIN orchestration_runs r ON r.id=c.run_id WHERE r.status IN ('planned','running','blocked') AND c.status IN ('coding','reviewing','refining') ORDER BY c.rowid",
        )
        .all() as unknown as ChunkRow[];
      for (const row of rows) {
        const { run_id: runId, chunk_id: chunkId } = row;
        if (row.status === 'reviewing') {
          const handoff = this.handoffs(runId, chunkId)
            .reverse()
            .find((h) => h.from === 'coder' && h.to === 'reviewer')!;
          out.reviews.push({ runId, chunkId, handoff });
          continue;
        }
        const started = row.mutation_started_at !== null;
        this.appendHandoff(
          runId,
          chunkId,
          {
            from: 'coordinator',
            to: started ? 'owner' : 'coder',
            summary: started
              ? `restart: a mutating call had started at ${row.mutation_started_at} while ${row.status}; not replayed.`
              : `restart while ${row.status}, before any mutating call: queued again.`,
          },
          at,
        );
        this.db
          .prepare(
            'UPDATE orchestration_chunks SET status=?,reason=?,mutation_started_at=NULL,updated_at=? WHERE run_id=? AND chunk_id=?',
          )
          .run(started ? 'blocked' : 'queued', started ? 'interrupted_during_mutation' : null, at, runId, chunkId);
        if (started) {
          out.blocked.push({ runId, chunkId });
          const run = this.run(runId)!;
          this.cancelDependents(run, chunkId, at);
          // A piece blocked for the owner pauses the run (§4) unless the plan lets independent pieces finish; the
          // owner's decision resumes it (blocked → running).
          if (run.status === 'running' && !run.allowPartial)
            this.db.prepare("UPDATE orchestration_runs SET status='blocked',updated_at=? WHERE id=?").run(at, runId);
        } else out.queued.push({ runId, chunkId });
      }
    });
    return out;
  }

  private appendHandoff(runId: string, chunkId: string, h: HandoffInput, at: string): void {
    const seq =
      (
        this.db
          .prepare('SELECT max(handoff_seq) AS n FROM orchestration_handoffs WHERE run_id=? AND chunk_id=?')
          .get(runId, chunkId) as { n: number | null }
      ).n ?? 0;
    this.db
      .prepare('INSERT INTO orchestration_handoffs VALUES(?,?,?,?,?,?,?,?,?)')
      .run(
        runId,
        chunkId,
        seq + 1,
        h.from,
        h.to,
        h.verdict ?? null,
        h.summary,
        JSON.stringify(h.artifactRefs ?? []),
        at,
      );
  }

  /** §4: a piece that failed, blocked or was cancelled cancels every pending piece that depends on it, transitively. */
  private cancelDependents(run: RunRecord, chunkId: string, at: string): void {
    const stopped = new Set([chunkId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of run.chunks)
        if (c.status === 'pending' && !stopped.has(c.chunkId) && c.dependsOn.some((d) => stopped.has(d))) {
          stopped.add(c.chunkId);
          grew = true;
        }
    }
    stopped.delete(chunkId);
    const cancel = this.db.prepare(
      "UPDATE orchestration_chunks SET status='cancelled',reason='upstream_failed',updated_at=? WHERE run_id=? AND chunk_id=? AND status='pending'",
    );
    for (const id of stopped) cancel.run(at, run.id, id);
  }
}
