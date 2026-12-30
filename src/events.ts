import type { FileSaved } from './files-view.ts';
import type { Ballot, Executor, Trust } from './policy.ts';
import type { Step } from './misato.ts';
import type { StepTokens } from './run-trace.ts';
import type { SelectionRecord, TalkRecord } from './terminal-ledger.ts';
/**
 * Sortie event schema (F-024): the one shape the ledger writes and every reader (CLI, REST, RPC, the F-019 dashboard,
 * a later OpenTelemetry export) consumes. Each stored event records the schema version it was written under.
 * Version 2 is the shape below (version 1 grant events also carried the grant ID, which readers never receive: it is removed on read); a change to a payload that a reader could misread bumps it, and readers branch on `v`.
 * A new kind does not bump it: readers skip kinds they do not know.
 * B-598-T02: a payload with `hidden: true` had a secret, which is `[redacted]` in it.
 */
export const EVENT_SCHEMA_VERSION = 2;
/** F-049-T13: what the ledger keeps of one EVA-03 job event. */
export interface EvaJobEvent {
  jobId: string;
  evaClass: 'eva-03';
  uncertainExternalEffect: boolean;
  rollbackClaimed: false;
  containment: 'best-effort';
  detail?: string;
}
/** Bounded so a page of 50 events stays well under one IPC frame (rpc.ts MAX_FRAME_BYTES). */
export const MAX_EVENT_PAYLOAD_BYTES = 16_384;
/** The Spear lists at most this many executed effects in its event; the count is always exact. */
export const MAX_SPEAR_HAPPENED = 50;
export interface Happened {
  actionId: string;
  tool: string;
  inverse: string | null;
}
export interface EvaInstanceRef {
  jobId: string;
  evaClass: 'eva-00' | 'eva-01' | 'eva-02' | 'eva-03';
  pilot: string | null;
}
interface DatabaseLook {
  label: string;
  device: string;
  ms: number;
  rows: number;
  ok: boolean;
  /** Written down before a write; the line after it says how it ended. */
  started?: true;
}
export interface EventPayloads {
  'sortie.opened': { source: string; title: string; trust: Trust };
  'sortie.proactive': { trigger: string; slot: string; stage: string; maxActions: number };
  'context.intake': { source: string; trust: Trust };
  /** F-193-T13: a plan's piece in its own sortie: what it was given, each handoff and verdict, each call refused before the gate. */
  'piece.opened': {
    runId: string;
    chunkId: string;
    plan: string;
    goal: string;
    itemKeys: string[];
    pilot: string;
    stage: string;
  };
  'piece.handoff': { from: 'coder' | 'reviewer'; verdict?: string; summary: string };
  'piece.refused': { tool: string; reason: string };
  'ballot': Ballot;
  'grant.issued': { expires: string };
  'grant.used': Record<string, never>;
  'grant.denied': { reason: string };
  'approval.requested': { approvalId: string; expires: string; reason: string };
  'approval.approve': { approvalId: string; source: string };
  'approval.reject': { approvalId: string; source: string };
  'approval.edit': { approvalId: string; source: string };
  'approval.expired': { approvalId: string; source: 'ttl' };
  'spear': { reason: string; revoked: number; stoodDown: number; happenedCount: number; happened: Happened[] };
  /** F-129-T01: `model` is the model that answered, when the round was timed. */
  'misato.reply': { text: string; durationMs?: number; model?: string } & StepTokens;
  'misato.asked': {
    text: string;
    conversation: string;
    expires: string;
    forwarded?: { id: string; name: string };
    durationMs?: number;
  } & StepTokens;
  /** `route`: as in the request, when the owner first named one with this answer. */
  'misato.answered': { text: string; questionSequence: number; route?: string };
  'misato.unanswered': { questionSequence: number };
  /** `about`: the page the request was written from and what was selected there (F-250-T01), never in its text.
      `route`: the one the owner chose for it (F-011-T20), kept for as long as the request goes on; a later NERV may
      have written a name that this one does not know. */
  'misato.request': {
    text: string;
    conversation?: string;
    about?: string;
    route?: string;
    /** F-142-T04: its answer comes from a picture the owner gave, here or in an earlier request. */
    kept?: 'picture';
    /** The marked requests it knows, when it has no picture of its own. */
    of?: string[];
    picture?: { id: string; sha256?: string };
  };
  /** B-175-T09: a failed misato.context read is recorded instead of looking identical to an empty conversation. */
  'misato.context.error': { conversation: string; error: string };
  'misato.step': { step: Step; actionId?: string; durationMs?: number; model?: string } & StepTokens;
  'misato.waiting': { approvalIds: string[] };
  /** B-483: the planner proposed this print-path outside read for a print request; NERV proposed fleet.print instead. */
  'misato.print-route': { proposed: string };
  /** F-025: a consultant's advice before Misato planned (no vote); kept with the sortie for the trace. */
  'misato.consult': {
    advice: string;
    model: string;
    pilot?: { id: string; name: string; why: 'pinned' | 'keywords' };
    durationMs?: number;
  } & StepTokens;
  'misato.resumed': Record<string, never>;
  /** F-051: this request went to the main base over the Kaji line, and what came back. */
  'kaji.forwarded': { base: { id: string; name: string } };
  'kaji.answered': { base: { id: string; name: string }; sortieId: string; transferMs?: number };
  /** F-146-T03: the active skill this request matched, applied to the planner (its instructions are not copied here). */
  'skill.applied': { id: string; version: string; title: string; tools: string[] };
  /** F-146-T03: the active skill this request matched, not applied, and why. */
  'skill.refused': { id: string; version: string; title: string; reason: string };
  /** F-045: no specialist fitted this request; the generic pilot named its domain. Counted to propose a new pilot. */
  'pilot.unmatched': { domain: string; durationMs?: number };
  /** B-011: what another base did with an action this sortie sent it (kaji.run), as the owner reads it. */
  'kaji.result': {
    base: string;
    tool: string;
    outcome: string;
    text: string;
    durationMs?: number;
    transferMs?: number;
  };
  /** F-049-T13: an EVA-03 job's lifecycle on its sortie. Discarding the instance never claims rollback of an effect. */
  'eva03.started': EvaJobEvent;
  'eva03.completed': EvaJobEvent;
  'eva03.failed': EvaJobEvent;
  'eva03.timed_out': EvaJobEvent;
  'eva03.cancelled': EvaJobEvent;
  /** A job found still running after a restart: its effect is uncertain and its lock stays until the owner reconciles. */
  'eva03.recovered': EvaJobEvent;
  /** The owner reconciled an uncertain job and released its lock; `detail` says what they confirmed. */
  'eva03.reconciled': EvaJobEvent;
  /** F-052: a shadow seat's vote that arrived after the gate decided; it never changes the outcome. */
  'ballot.shadow': {
    seat: string;
    vote: 'approve' | 'reject' | 'abstain';
    reason: string;
    confidence?: number;
    durationMs?: number;
    transferMs?: number;
  };
  'action.done': {
    tool: string;
    result: unknown;
    durationMs?: number;
    evaInstance?: EvaInstanceRef;
    executor?: Executor;
  };
  'action.failed': {
    tool: string;
    error: string;
    /** F-249-T04: nobody knows how it ended: it may still run, or have taken effect. */
    unknown?: true;
    durationMs?: number;
    evaInstance?: EvaInstanceRef;
    executor?: Executor;
  };
  /** F-174-T02: a terminal's end, on the sortie that opened it: counts and times, never what was typed or shown. */
  'terminal.closed': {
    folder: string;
    device: string;
    started: string;
    ended: string;
    exitCode: number | null;
    /** null: lost with the terminal host or the Mac, so nobody read them (F-174-T72). */
    bytesIn: number | null;
    bytesOut: number | null;
  };
  /** F-174-T72: the terminal host runs a terminal that this base did not open. */
  'terminal.unknown': { id: string; seenAt: string };
  /** F-174-T41: the owner connected two agent windows, allowed more messages, or the connection ended; never a text. */
  'terminal.talk': Omit<TalkRecord, 'sortieId'>;
  /** F-174-T38: the owner pasted selected code at an agent's prompt: file, lines and window; never the text. */
  'terminal.selection': Omit<SelectionRecord, 'sortieId'>;
  /** F-174-T18: a database was opened, or asked for rows, in the Database window; never the statement or a row. */
  'db.connect': DatabaseLook;
  'db.query': DatabaseLook;
  /** F-174-T82: `rows` are the rows changed. */
  'db.write': DatabaseLook;
  /** F-174-T15: a file was saved in the Coding page's file window; `ok` is false when NERV does not know that it was. */
  'file.save': FileSaved;
  'sortie.done': Record<string, never>;
  /** F-257-T01: this sortie sends the failed sortie `of` again; `repeat`: an earlier attempt may have taken effect. */
  'sortie.retried': { of: string; attempt: number; repeat: boolean };
  /** F-142-T04: this sortie was made from these marked requests, or has read them (src/kept-here.ts). */
  'sortie.kept': { kept: 'picture'; route: 'local'; of: string[] };
  /** F-216-T11: the owner's press that started this coding job without a card, and why it started none. */
  'owner.press': { press: string; from: 'dashboard' | 'phone' };
  'owner.press_refused': { reason: string };
  /** B-495: why the turn failed, in words, when the service knows it. */
  'sortie.failed': { reason?: string };
}
export type EventKind = keyof EventPayloads;
/** What the owner does by hand on the Coding page, noted with no action of its own. */
export type OwnerUseKind =
  'db.connect' | 'db.query' | 'db.write' | 'file.save' | 'terminal.talk' | 'terminal.selection';
export const EVENT_KINDS = [
  'sortie.proactive',
  'context.intake',
  'piece.opened',
  'piece.handoff',
  'piece.refused',
  'sortie.opened',
  'ballot',
  'grant.issued',
  'grant.used',
  'grant.denied',
  'approval.requested',
  'approval.approve',
  'approval.reject',
  'approval.edit',
  'approval.expired',
  'spear',
  'misato.reply',
  'misato.request',
  'misato.context.error',
  'misato.asked',
  'misato.answered',
  'misato.unanswered',
  'misato.step',
  'misato.waiting',
  'misato.print-route',
  'misato.consult',
  'kaji.forwarded',
  'kaji.answered',
  'pilot.unmatched',
  'skill.applied',
  'skill.refused',
  'kaji.result',
  'ballot.shadow',
  'eva03.started',
  'eva03.completed',
  'eva03.failed',
  'eva03.timed_out',
  'eva03.cancelled',
  'eva03.recovered',
  'eva03.reconciled',
  'misato.resumed',
  'action.done',
  'action.failed',
  'terminal.closed',
  'terminal.unknown',
  'terminal.talk',
  'terminal.selection',
  'db.connect',
  'db.query',
  'db.write',
  'file.save',
  'sortie.done',
  'sortie.retried',
  'sortie.kept',
  'owner.press',
  'owner.press_refused',
  'sortie.failed',
] as const satisfies readonly EventKind[];
/** One event as read back. `v` is the schema version it was written under; events written before versioning read as 1. */
export type SortieEvent = {
  [K in EventKind]: {
    v: number;
    sequence: number;
    sortieId: string;
    actionId: string | null;
    kind: K;
    payload: EventPayloads[K];
    created: string;
  };
}[EventKind];
/** B-598-T02: this payload had a secret, which is hidden in it. */
export const hides = (payload: unknown): boolean => (payload as { hidden?: unknown } | null)?.hidden === true;
/** Serialises a payload for storage, refusing unknown kinds and oversized payloads so the ledger never stores an unbounded event. */
/** Grant IDs never leave the scheduler process; version 1 rows stored them, so every read drops them. */
export function readPayload(kind: string, text: string): unknown {
  const value = JSON.parse(text) as unknown;
  if (kind.startsWith('grant.') && value && typeof value === 'object' && 'grantId' in value) {
    const { grantId: _, ...rest } = value as Record<string, unknown>;
    return rest;
  }
  return value;
}
export function encodePayload<K extends EventKind>(kind: K, payload: EventPayloads[K]): string {
  if (!(EVENT_KINDS as readonly string[]).includes(kind)) throw new Error(`Unknown event kind: ${kind}.`);
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text) > MAX_EVENT_PAYLOAD_BYTES) throw new Error(`Event payload too large: ${kind}.`);
  return text;
}
