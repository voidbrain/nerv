/**
 * F-150: the coordinator's solution order on the live index card, reordered by drag and drop and sent as a reviewed
 * PR (coordinator:F-025 decision b). This file is the contract's shape and pure logic, shared by the service and the
 * card; the job runs and the PR opening live in `solution-order-job.ts`. The reorder job is the coordinator's
 * `tools/reorder.mjs` (show/propose); it validates and rewrites, never writes git.
 */
import { explainActionFailure, type ActionFailure } from './action-failure.ts';

/** One item of the order: `repo:ID` (a record or a step) and its optional note. */
export interface OrderRef {
  ref: string;
  note: string;
}

export type SolutionOrderView =
  | { state: 'ready'; refs: OrderRef[]; base: string }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

export interface ReorderMove {
  ref: string;
  /** null: a record the order did not list, added at `to` (coordinator:F-025-T05). */
  from: number | null;
  to: number;
}

/** The job's propose answer; the service adds `stale` so the card can reload without matching text. */
export type OrderProposal =
  | { ok: true; content: string; title: string | null; moves: ReorderMove[]; base: string }
  | { ok: false; message: string; stale: boolean };

export interface ReorderRequest {
  refs: string[];
  base: string;
  deps: Record<string, string[]>;
  /** B-197-T02: refs the order file does not list yet, ranked with "Add to the end"; the job's --added. */
  added?: string[];
}

/** The coordinator job's stale-list refusal (its src/reorder.mjs contract); the card reloads the list on it. */
export const STALE_ORDER_MESSAGE = 'the order changed since the card loaded it; reload the list and try again';

export function isStaleOrderMessage(message: string): boolean {
  return message === STALE_ORDER_MESSAGE;
}

const REF = /^[a-z][a-z0-9-]*:[BF]-\d{3}(?:-T\d{2})?$/;
const MAX_ITEMS = 200;

const isRef = (v: unknown): v is string => typeof v === 'string' && v.length <= 120 && REF.test(v);

/**
 * F-164-T15: the live index's `solution_order` answer (coordinator:F-032) checked against the contract: the items in
 * rank order, every ref shaped, and the 64-hex base the reorder job checks a proposal against (coordinator:F-032-T05).
 */
export function readLiveIndexOrderAnswer(value: unknown): { refs: OrderRef[]; base: string } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') throw new Error('the live index sent no order');
  if (typeof a.problem === 'string' && a.problem) throw new Error(a.problem.slice(0, 300));
  if (typeof a.base !== 'string' || !/^[a-f0-9]{64}$/.test(a.base))
    throw new Error('the live index sent no order base; update the coordinator index');
  if (!Array.isArray(a.items)) throw new Error('the live index sent no order list');
  const refs = a.items.map((r) => {
    const item = r as Record<string, unknown>;
    if (!item || !isRef(item.ref)) throw new Error('the live index sent a malformed order item');
    return { ref: item.ref, note: typeof item.note === 'string' ? item.note.slice(0, 300) : '' };
  });
  if (refs.length > MAX_ITEMS) throw new Error('the order is too long to reorder');
  return { refs, base: a.base };
}

/** A propose answer checked against the contract: the rewrite with its title and moves, or the refusal message. */
export function readOrderProposeAnswer(
  value: unknown,
):
  | { ok: true; content: string; title: string | null; moves: ReorderMove[]; base: string }
  | { ok: false; message: string } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') throw new Error('the reorder job sent no proposal');
  if (a.ok === false) {
    if (typeof a.message !== 'string' || !a.message) throw new Error('the reorder job refused without a message');
    return { ok: false, message: a.message.slice(0, 300) };
  }
  if (a.ok !== true || typeof a.content !== 'string' || typeof a.base !== 'string' || !/^[a-f0-9]{64}$/.test(a.base))
    throw new Error('the reorder job sent a malformed proposal');
  if (a.title !== null && typeof a.title !== 'string') throw new Error('the reorder job sent a malformed title');
  if (!Array.isArray(a.moves)) throw new Error('the reorder job sent no moves');
  const moves = a.moves.map((m) => {
    const move = m as Record<string, unknown>;
    if (!move || !isRef(move.ref) || (move.from !== null && !Number.isInteger(move.from)) || !Number.isInteger(move.to))
      throw new Error('the reorder job sent a malformed move');
    return { ref: move.ref, from: move.from as number | null, to: move.to as number };
  });
  return { ok: true, content: a.content, title: a.title, moves, base: a.base };
}

/** The work graph's dependsOn edges as the job's --deps-file: {ref: [prereqs]}, both ends within the order. */
export function orderDepsFromGraph(
  nodes: readonly { id: string; dependsOn: string[] }[],
  refs: readonly string[],
): Record<string, string[]> {
  const inOrder = new Set(refs);
  const deps: Record<string, string[]> = {};
  for (const node of nodes) {
    if (!inOrder.has(node.id)) continue;
    const prereqs = node.dependsOn.filter((id) => inOrder.has(id));
    if (prereqs.length) deps[node.id] = prereqs;
  }
  return deps;
}

/** The card's propose/executor arguments, validated: distinct refs, the loaded base, and optional dependency edges. */
export function parseReorderRequest(value: unknown): ReorderRequest {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !['refs', 'base', 'deps', 'added'].includes(k))
  )
    throw new Error('A reorder takes refs, base and optional deps and added.');
  if (!Array.isArray(v.refs) || v.refs.length === 0 || v.refs.length > MAX_ITEMS || !v.refs.every(isRef))
    throw new Error(`refs must be 1 to ${MAX_ITEMS} references of the form repo:ID (a record or a step).`);
  if (new Set(v.refs).size !== v.refs.length) throw new Error('refs must not repeat a reference.');
  if (typeof v.base !== 'string' || !/^[a-f0-9]{64}$/.test(v.base))
    throw new Error('base must be the loaded order base.');
  const deps: Record<string, string[]> = {};
  if (v.deps !== undefined) {
    const d = v.deps as Record<string, unknown>;
    if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length > MAX_ITEMS)
      throw new Error('deps must be an object of reference lists.');
    for (const [ref, prereqs] of Object.entries(d)) {
      if (!isRef(ref) || !Array.isArray(prereqs) || prereqs.length > MAX_ITEMS || !prereqs.every(isRef))
        throw new Error('deps must map a reference to its prerequisite references.');
      deps[ref] = prereqs as string[];
    }
  }
  if (v.added === undefined) return { refs: v.refs as string[], base: v.base, deps };
  const refs = v.refs as string[];
  if (
    !Array.isArray(v.added) ||
    !v.added.every((r) => isRef(r) && refs.includes(r)) ||
    new Set(v.added).size !== v.added.length
  )
    throw new Error('added must list, once each, references placed in refs.');
  return { refs, base: v.base, deps, added: v.added as string[] };
}

export type ReorderOutcome =
  | { state: 'waiting' }
  | { state: 'done'; prUrl: string }
  | { state: 'failed'; message: string; stale: boolean; failure?: ActionFailure }
  | { state: 'rejected' }
  | { state: 'expired' }
  /** B-424: the sortie ended without running the reorder (a veto, the reason; or closed failed, no reason). */
  | { state: 'stopped'; reason: string | null };

/** B-424: how long the Order tab follows a sortie whose gate reply never came before it says it lost track. */
export const FOLLOW_SORTIE_MS = 10 * 60_000;

/**
 * What became of the reorder action, from the sortie events the card polls (action.done/failed, the card's decision).
 * B-424: `actionId` null follows a sortie whose gate reply never came (the reorder is its only action).
 */
export function reorderOutcome(
  events: readonly { kind: string; actionId: string | null; payload: unknown }[],
  actionId: string | null,
  approvalId: string | null,
): ReorderOutcome {
  for (const e of events) {
    const payload = (e.payload ?? {}) as Record<string, unknown>;
    const ours = actionId === null || e.actionId === actionId;
    if (ours && e.kind === 'action.done') {
      const result = (payload.result ?? {}) as Record<string, unknown>;
      const prUrl = typeof result.prUrl === 'string' && /^https:\/\/\S+$/.test(result.prUrl) ? result.prUrl : null;
      return prUrl
        ? { state: 'done', prUrl }
        : { state: 'failed', message: 'the reorder finished without a PR link', stale: false };
    }
    if (ours && e.kind === 'ballot' && payload.outcome === 'reject')
      return { state: 'stopped', reason: typeof payload.reason === 'string' ? payload.reason : null };
    if (e.kind === 'sortie.failed') return { state: 'stopped', reason: null };
    if (ours && e.kind === 'action.failed') {
      const message = typeof payload.error === 'string' && payload.error ? payload.error : 'the reorder failed';
      return { state: 'failed', message, stale: isStaleOrderMessage(message), failure: explainActionFailure(message) };
    }
    if (
      (approvalId ? payload.approvalId === approvalId : actionId === null) &&
      (e.kind === 'approval.reject' || e.kind === 'approval.expired')
    )
      return { state: e.kind === 'approval.reject' ? 'rejected' : 'expired' };
  }
  return { state: 'waiting' };
}
