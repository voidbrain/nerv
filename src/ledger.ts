import { promptArgs } from './printer-control.ts';
import { LedgerQueries } from './ledger-queries.ts';
import { LedgerApprovals } from './ledger-approvals.ts';
import { transaction } from './sqlite-transaction.ts';
import { overlappingDomains } from './pilots.ts';
import type { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import {
  ballot,
  BLUE_REASON,
  canLeaveMachine,
  defaultPolicy,
  patternOf,
  intentChecked,
  validatePolicy,
  type Ballot,
  type Executor,
  type Pattern,
  type Policy,
  type Stage,
  type Tool,
  type Trust,
  type Verdict,
} from './policy.ts';
import { asksForSecret, hideParts, hideSecrets, redactValue, secretParts } from './chat-secrets.ts';
import { changesNothing } from './fleet-chat.ts';
import type { Step } from './misato.ts';
import { DOCUMENTS_IN, namedSources, oneLine, OWN_DATA, outsideSentence, visible } from './outside-text.ts';
import type { StepTokens } from './run-trace.ts';
import { type RoleTimingStats } from './timing.ts';
import type { TraceEvent } from './trace-event.ts';
import {
  EVENT_SCHEMA_VERSION,
  encodePayload,
  hides,
  readPayload,
  type EvaInstanceRef,
  type EventKind,
  type EventPayloads,
  type SortieEvent,
} from './events.ts';
/** F-250-T03: the events that are words of the owner or of Misato, and how many a page of older messages has. */
const SAID = ['misato.request', 'misato.asked', 'misato.answered', 'misato.reply'];
const SAID_PAGE = 40;
/** Central Dogma (F-024): sorties, actions, grants (A.T. Fields), approvals (Misato's apartment) and append-only events. */
export const LEDGER_SCHEMA = `
 CREATE TABLE IF NOT EXISTS sorties(id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, trust TEXT NOT NULL, status TEXT NOT NULL, rejects INTEGER NOT NULL DEFAULT 0, spent REAL NOT NULL DEFAULT 0, created TEXT NOT NULL, closed TEXT);
 CREATE TABLE IF NOT EXISTS sortie_controls(sortie_id TEXT PRIMARY KEY REFERENCES sorties(id), stage TEXT NOT NULL, max_actions INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL REFERENCES sorties(id), tool TEXT NOT NULL, args TEXT NOT NULL, ballot TEXT NOT NULL, created TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, action_id TEXT NOT NULL UNIQUE REFERENCES actions(id), tool TEXT NOT NULL, args_hash TEXT NOT NULL, expires TEXT NOT NULL, used TEXT, revoked TEXT);
 CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, action_id TEXT NOT NULL UNIQUE REFERENCES actions(id), card TEXT NOT NULL, expires TEXT NOT NULL, decision TEXT, decided TEXT, source TEXT);
 CREATE TABLE IF NOT EXISTS events(sequence INTEGER PRIMARY KEY AUTOINCREMENT, sortie_id TEXT NOT NULL, action_id TEXT, kind TEXT NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL, v INTEGER NOT NULL DEFAULT 1);
 CREATE INDEX IF NOT EXISTS events_sortie ON events(sortie_id, sequence);
 CREATE INDEX IF NOT EXISTS approvals_pending ON approvals(expires) WHERE decision IS NULL;
 CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
 CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;`;
export interface Proposal {
  tool: string;
  args: Record<string, unknown>;
  stage: Stage;
  cost?: number;
  casper?: Verdict;
  extras?: Verdict[];
  /** F-223-T03: the lane the lane starter proposes this start for; set only in-process, never from a request body. */
  lane?: string;
  /** F-223-T03: the commit the store checked and the step files' blob hashes at it. */
  laneSnapshot?: { commit: string; blobs: Record<string, string | null> };
  /** F-224: this card's own time to wait for the owner, instead of the ledger's; set only by NERV's own callers. */
  approvalTtlMs?: number;
  /** B-447-T01: why this card asks although a standing approval might cover it; set only by NERV's own callers. */
  askReason?: string;
  /** F-257-T01: the owner decides this one on a card, even where the gate would grant it; set only by NERV's own callers. */
  alwaysAsk?: true;
  /** B-497-T03: the card carries no seat's own words, only its vote (the log keeps them); set only by NERV's own callers. */
  votesOnly?: true;
  /** F-193-T13: called right before a granted executor runs; a throw stops it. In-process only. */
  beforeRun?: () => void;
}
/** F-223-T03: the gate's lane question, answered inside the proposal's transaction (Store wires the lanes). */
export type LaneCoverHook = (input: {
  laneId: string;
  tool: string;
  args: Record<string, unknown>;
  trust: Trust;
  plainBlue: boolean;
  snapshot?: { commit: string; blobs: Record<string, string | null> };
}) => { covered: boolean; reason: string };
export interface Card {
  sortieId: string;
  actionId: string;
  tool: string;
  args: Record<string, unknown>;
  effect: string;
  pattern: string;
  sync: Ballot['sync'];
  verdicts: Verdict[];
  reason: string;
  /** B-585: the reason's first sentence, when text from outside is in the request: for one message of several cards. */
  outside?: string;
  expires: string;
  /** F-249-T03: its end is fixed by the job that asked (a worker's lease): the night does not move it. */
  fixedEnd?: true;
  /** F-249-T03: held in quiet hours: the owner is not asked before this. */
  heldUntil?: string;
}
export interface Approval {
  notify?: false;
  /** F-249-T03: the conversation whose request it comes from, and when that was. */
  asked?: { conversation: string; at: string };
  id: string;
  card: Card;
  expires: string;
  decision: string | null;
  /** B-405: when the action was put to the owner. */
  created?: string;
  /** B-405: the tool that undoes the action, or null when nothing does. */
  undo?: string | null;
}
export type SortieOrigin = 'telegram' | 'terminal' | 'page' | 'brief' | `base:${string}`;
export interface SortieSummary {
  id: string;
  source: string;
  title: string;
  trust: string;
  status: string;
  created: string;
  closed: string | null;
  actions: number;
  waiting: number;
  patterns: string[];
  why: string;
  /** B-405-T03: what its actions cost, in dollars, when the ledger has a cost. */
  spent?: number;
  /** F-130-T42: where the request came from, when that is known; never the chat's id. */
  origin?: SortieOrigin;
  /** F-130-T42: the last line of Misato's latest reply. */
  reply?: string;
  question?: { text: string; expires: string };
  /** F-249-T04: open, and nothing of it runs or can start before the morning: it only waits for held cards. */
  resting?: true;
  /** F-249-T04: open or closed, an action of it ended without a known outcome in the last hour. */
  unsettled?: true;
}
export interface ActionDetail {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  ballot: Ballot;
  created: string;
  status: 'proposed' | 'waiting' | 'done' | 'failed' | 'rejected' | 'stood-down';
  durationMs?: number;
  evaInstance?: EvaInstanceRef;
}
export interface Proposed {
  actionId: string;
  ballot: Ballot;
  grantId?: string;
  approvalId?: string;
}
export type Decision = 'approve' | 'reject' | 'edit';
/** Bounded so a page of approval cards fits one IPC frame (rpc.ts MAX_FRAME_BYTES). */
export const MAX_ARGS_BYTES = 8192;
/** A verdict reason is shown to the owner, not scored: long model text is cut so the ballot event stays bounded. */
const MAX_REASON_CHARS = 500;
/** Payload bytes per event page, so a page fits one IPC frame (rpc.ts MAX_FRAME_BYTES) with room for the envelope. */
const EVENT_PAGE_BYTES = 32_768;
const clampVerdict = (v: Verdict | undefined) =>
  v && typeof v.reason === 'string' ? { ...v, reason: hideSecrets(v.reason).slice(0, MAX_REASON_CHARS) } : v;
/** B-598-T02: the events an open request reads back to go on (`said`, `claimResume`). */
const READ_BACK: ReadonlySet<EventKind> = new Set<EventKind>([
  'misato.request',
  'misato.asked',
  'misato.answered',
  'misato.step',
  'misato.consult',
  'action.done',
  'action.failed',
]);
/** Key order never changes the hash, so a grant binds the exact arguments that were reviewed. */
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canonical((v as Record<string, unknown>)[k]))
          .join(',')}}`
      : JSON.stringify(v);
export const argsHash = (args: Record<string, unknown>) => createHash('sha256').update(canonical(args)).digest('hex');
/** B-443: sorties whose request the owner typed (direct owner actions, Misato's chat requests). */
const OWNER_TYPED_SOURCES = new Set(['owner', 'misato']);
const iso = (now: Date, plus = 0) => new Date(now.getTime() + plus).toISOString();
export class Ledger {
  readonly db: DatabaseSync;
  readonly tools: ReadonlyMap<string, Tool>;
  readonly policy: Policy;
  readonly grantTtlMs: number;
  readonly approvalTtlMs: number;
  /** F-223-T03: set by the Store; without it no proposal is ever covered by a lane. */
  laneCover?: LaneCoverHook;
  /** F-249-T05: set by the Store; throws when the tool may not start, so a card that is approved then keeps waiting. */
  mayStart?: (tool: string) => void;
  /** Granted MCP tools (F-021), refreshed from config by the scheduler before each preview and action. */
  private external = new Map<string, Tool>();
  /** B-598: the arguments of open actions that hold a secret, as they were proposed: only here, never in the database. */
  private readonly unkept = new Map<string, Record<string, unknown>>();
  /**
   * B-598-T02: what an open request said with a secret in it, by event: only here, so that it goes on with the secret
   * after the owner's decision or answer. Let go when the request ends; after a restart it is gone (`hides`).
   */
  private readonly unsaid = new Map<number, { sortieId: string; payload: unknown }>();
  /** B-598-T02: what the owner answered when a request asked for a secret, by request: hidden in all it writes after. */
  private readonly answered = new Map<string, string[]>();
  /** What the database may keep of something this request says or does. */
  private hide<T>(sortieId: string, value: T): T {
    return this.hider(sortieId)(value);
  }
  private hideArgs(sortieId: string, args: Record<string, unknown>): Record<string, unknown> {
    return this.hide(sortieId, { args }).args;
  }
  /** The same for what outlives the request, such as one sent to another base. */
  hider(sortieId: string): <T>(value: T) => T {
    const parts = this.answered.get(sortieId) ?? [];
    return (value) => hideParts(redactValue(value), parts);
  }
  /** Too long a text is hidden before it is cut: a part of a secret no longer looks like one. */
  private cut(sortieId: string, text: string, max: number): string {
    return text.length <= max ? text : this.hide(sortieId, text).slice(0, max);
  }
  /** The arguments an action runs with; `kept` is what the database has of them. */
  argsOf(actionId: string, kept: string): Record<string, unknown> {
    return this.unkept.get(actionId) ?? (JSON.parse(kept) as Record<string, unknown>);
  }
  /** The owner's corrected arguments for an action that still waits: what the database may keep of them. */
  replaceArgs(actionId: string, args: Record<string, unknown>): void {
    const { sortie_id } = this.db.prepare('SELECT sortie_id FROM actions WHERE id=?').get(actionId) as {
      sortie_id: string;
    };
    const kept = JSON.stringify(this.hideArgs(sortie_id, args));
    if (this.unkept.has(actionId)) this.unkept.set(actionId, args);
    this.db.prepare('UPDATE actions SET args=? WHERE id=?').run(kept, actionId);
  }
  /** Whether a text of this request holds a secret, one the owner answered with included. */
  hidesIn(sortieId: string, text: string): boolean {
    return this.hide(sortieId, text) !== text;
  }
  hidesSecret(actionId: string): boolean {
    const row = this.db.prepare('SELECT ballot FROM actions WHERE id=?').get(actionId) as
      { ballot: string } | undefined;
    return !!row && (JSON.parse(row.ballot) as Ballot).hidden === true;
  }
  /** NERV restarted, or this base took over: the hidden value is gone, so the action can no longer run as approved. */
  secretLost(actionId: string): boolean {
    return !this.unkept.has(actionId) && this.hidesSecret(actionId);
  }
  /** Lets go of the arguments of actions that ended or can no longer run. */
  private forgetEnded(): void {
    const open = this.db.prepare(
      `SELECT 1 FROM actions x LEFT JOIN approvals a ON a.action_id=x.id LEFT JOIN grants g ON g.action_id=x.id
       WHERE x.id=? AND ((a.id IS NOT NULL AND a.decision IS NULL) OR (g.id IS NOT NULL AND g.revoked IS NULL))
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.sortie_id=x.sortie_id AND e.action_id=x.id AND e.kind IN ('action.done','action.failed'))`,
    );
    for (const id of this.unkept.keys()) if (!open.get(id)) this.unkept.delete(id);
    for (const [sequence, { sortieId }] of this.unsaid) if (!this.isOpen(sortieId)) this.unsaid.delete(sequence);
    // An action can end after its request, and say the secret in its error.
    const of = this.db.prepare('SELECT 1 FROM actions WHERE id=? AND sortie_id=?');
    for (const id of this.answered.keys())
      if (!this.isOpen(id) && ![...this.unkept.keys()].some((action) => of.get(action, id))) this.answered.delete(id);
  }
  private isOpen(sortieId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sorties WHERE id=? AND status='open'").get(sortieId);
  }
  setExternal(tools: Tool[]): void {
    this.external = new Map(tools.map((t) => [t.name, t]));
  }
  /** A built-in tool or a granted MCP tool of this base. */
  knows(tool: string): boolean {
    return this.tools.has(tool) || this.external.has(tool);
  }
  isExternal(tool: string): boolean {
    return this.external.has(tool) && !this.tools.has(tool);
  }
  constructor(
    db: DatabaseSync,
    options: { tools?: Tool[]; policy?: Policy; grantTtlMs?: number; approvalTtlMs?: number } = {},
  ) {
    this.db = db;
    this.tools = new Map((options.tools ?? []).map((t) => [t.name, t]));
    this.policy = validatePolicy(options.policy ?? defaultPolicy);
    this.upgradeProvenance();
    this.grantTtlMs = options.grantTtlMs ?? 60_000;
    this.approvalTtlMs = options.approvalTtlMs ?? 3_600_000;
  }
  /** Existing unlabelled planner context cannot be retrospectively certified as owner-only. */
  private upgradeProvenance(): void {
    this.tx(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS provenance_migrations(id TEXT PRIMARY KEY)');
      if (this.db.prepare("SELECT 1 FROM provenance_migrations WHERE id='context-v1'").get()) return;
      const rows = this.db
        .prepare("SELECT id FROM sorties WHERE source NOT IN ('owner') AND trust='trusted'")
        .all() as { id: string }[];
      for (const { id } of rows) {
        this.db.prepare("UPDATE sorties SET trust='tainted' WHERE id=?").run(id);
        this.event(id, null, 'context.intake', { source: 'legacy:unlabelled-context', trust: 'tainted' }, new Date());
      }
      this.db.exec("INSERT INTO provenance_migrations VALUES('context-v1')");
    });
  }
  /** Every event is written here, so every one keeps its secrets hidden (B-598-T02); `hidden` marks one that had any. */
  private event<K extends EventKind>(
    sortieId: string,
    actionId: string | null,
    kind: K,
    payload: EventPayloads[K],
    now: Date,
    kept = this.hide(sortieId, payload),
  ) {
    const hidden = JSON.stringify(kept) !== JSON.stringify(payload);
    const text = encodePayload(kind, hidden ? { ...kept, hidden: true } : payload);
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO events(sortie_id,action_id,kind,payload,created,v) VALUES(?,?,?,?,?,?)')
      .run(sortieId, actionId, kind, text, iso(now), EVENT_SCHEMA_VERSION);
    // A transaction that was taken back gives its number to the next event.
    this.unsaid.delete(Number(lastInsertRowid));
    if (hidden && READ_BACK.has(kind) && this.isOpen(sortieId))
      this.unsaid.set(Number(lastInsertRowid), { sortieId, payload });
  }
  private tx<T>(work: () => T): T {
    return transaction(this.db, work);
  }
  private issue(actionId: string, tool: string, args: Record<string, unknown>, sortieId: string, now: Date): string {
    this.mayStart?.(tool);
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO grants VALUES(?,?,?,?,?,NULL,NULL)')
      .run(id, actionId, tool, argsHash(args), iso(now, this.grantTtlMs));
    this.event(sortieId, actionId, 'grant.issued', { expires: iso(now, this.grantTtlMs) }, now);
    return id;
  }
  openSortie(source: string, title: string, trust: Trust, now = new Date()): string {
    if (
      typeof source !== 'string' ||
      !source ||
      source.length > 100 ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 500 ||
      (trust !== 'trusted' && trust !== 'tainted')
    )
      throw new Error('Invalid sortie.');
    title = hideSecrets(title.trim());
    // Avoid four-character short-ID collisions with existing sorties when possible (B-061).
    let id = randomUUID();
    const exists = this.db.prepare('SELECT 1 FROM sorties WHERE id LIKE ? LIMIT 1');
    for (let i = 0; i < 16 && exists.get(id.slice(0, 4) + '%'); i++) id = randomUUID();
    return this.tx(() => {
      this.db
        .prepare('INSERT INTO sorties(id,source,title,trust,status,created) VALUES(?,?,?,?,?,?)')
        .run(id, source, title, trust, 'open', iso(now));
      this.event(id, null, 'sortie.opened', { source, title, trust }, now);
      return id;
    });
  }
  /** F-257-T01: links a new sortie to the failed one it re-sends. */
  retried(sortieId: string, link: EventPayloads['sortie.retried'], now = new Date()): void {
    this.event(sortieId, null, 'sortie.retried', link, now);
  }
  /** Scheduler-owned proactive limits are frozen at admission, outside planner arguments. */
  openProactive(
    trigger: string,
    slot: string,
    title: string,
    controls: { stage: Stage; maxActions: number },
    now = new Date(),
  ): string {
    if (
      !/^[a-z][a-z0-9-]{1,30}$/.test(trigger) ||
      typeof slot !== 'string' ||
      !slot ||
      slot.length > 100 ||
      !['prototype', 'test', 'production'].includes(controls.stage) ||
      !Number.isInteger(controls.maxActions) ||
      controls.maxActions < 1 ||
      controls.maxActions > 6
    )
      throw new Error('Invalid proactive controls.');
    return this.tx(() => {
      const id = this.openSortie('hyuga', title, 'trusted', now);
      this.db.prepare('INSERT INTO sortie_controls VALUES(?,?,?)').run(id, controls.stage, controls.maxActions);
      this.event(id, null, 'sortie.proactive', { trigger, slot, ...controls }, now);
      return id;
    });
  }
  /** Naoko: persist source labels and only increase Ireul taint. Content never chooses its own trust. */
  intake(sortieId: string, source: string, trust: Trust, now = new Date()): void {
    if (
      typeof source !== 'string' ||
      !source.trim() ||
      source.length > 100 ||
      (trust !== 'trusted' && trust !== 'tainted')
    )
      throw new Error('Invalid context source.');
    this.tx(() => {
      const s = this.db.prepare('SELECT status FROM sorties WHERE id=?').get(sortieId) as
        { status: string } | undefined;
      if (s?.status !== 'open') throw new Error('Sortie is not open.');
      if (trust === 'tainted') this.db.prepare("UPDATE sorties SET trust='tainted' WHERE id=?").run(sortieId);
      this.event(sortieId, null, 'context.intake', { source, trust }, now);
    });
  }
  /** The same source again adds no event: for a check that runs at every turn. */
  intakeOnce(sortieId: string, source: string, trust: Trust): void {
    const known = this.db
      .prepare(
        "SELECT 1 FROM events WHERE sortie_id=? AND kind='context.intake' AND json_extract(payload,'$.source')=? AND json_extract(payload,'$.trust')=?",
      )
      .get(sortieId, source, trust);
    if (!known) this.intake(sortieId, source, trust);
  }
  /**
   * F-021-T04: outside content that reached a sortie after it may have closed (another base's MCP result): the sortie is
   * marked tainted and the intake recorded, whatever its status, so later context that cites it is not trusted.
   */
  taintLate(sortieId: string, source: string, now = new Date()): void {
    if (typeof source !== 'string' || !source.trim() || source.length > 100) throw new Error('Invalid context source.');
    this.tx(() => {
      if (!this.db.prepare("UPDATE sorties SET trust='tainted' WHERE id=?").run(sortieId).changes) return;
      this.event(sortieId, null, 'context.intake', { source, trust: 'tainted' }, now);
    });
  }
  trust(sortieId: string): Trust {
    const s = this.db.prepare('SELECT trust FROM sorties WHERE id=?').get(sortieId) as { trust: Trust } | undefined;
    if (!s) throw new Error('No sortie with that ID.');
    return s.trust;
  }
  /**
   * B-443 (owner decision 2026-12-17): the trust the gate's ballot uses. A request the owner typed (an owner or Misato
   * sortie opened trusted) whose only tainted inputs are memories Lilith recalled into it (`memory:`), or earlier turns
   * of its conversation tainted only that way, is judged as the owner's request: the memories add context, every action
   * still passes the gate. Everything else answers the sortie's trust, which stays tainted for cloud privacy and the
   * provenance of what the sortie produces.
   */
  gateTrust(sortieId: string, depth = 0): Trust {
    const s = this.db.prepare('SELECT source,trust FROM sorties WHERE id=?').get(sortieId) as
      { source: string; trust: Trust } | undefined;
    if (!s) throw new Error('No sortie with that ID.');
    if (s.trust === 'trusted') return 'trusted';
    if (!OWNER_TYPED_SOURCES.has(s.source) || depth > 3) return 'tainted';
    const payloads = (kind: string) =>
      (
        this.db
          .prepare('SELECT payload FROM events WHERE sortie_id=? AND kind=? ORDER BY sequence')
          .all(sortieId, kind) as { payload: string }[]
      ).map((e) => JSON.parse(e.payload) as { source: string; trust: Trust });
    if (payloads('sortie.opened')[0]?.trust !== 'trusted') return 'tainted';
    const tainted = payloads('context.intake').filter((e) => e.trust === 'tainted');
    const recalledOnly = (source: string) => {
      if (source.startsWith('memory:')) return true;
      const earlier = source.startsWith('conversation:') ? source.slice('conversation:'.length) : '';
      if (!earlier || earlier === sortieId) return false;
      try {
        return this.gateTrust(earlier, depth + 1) === 'trusted';
      } catch {
        return false;
      }
    };
    return tainted.length && tainted.every((e) => recalledOnly(e.source)) ? 'trusted' : 'tainted';
  }
  /**
   * B-585: the sources of text from outside in this request, followed through the conversation and the pieces it builds
   * on; empty when there is none. Stricter than `trust`, which the owner's own data taints too (cloud privacy), so his
   * everyday changes need no card. Text from a server he marked as his (`nerv tools mine`) counts as his own.
   * Anything unknown counts as outside. `action`: the one being proposed, for a request that is sent again.
   */
  outsideText(sortieId: string, action?: Pick<Proposal, 'tool' | 'args'>, before = Number.MAX_SAFE_INTEGER): string[] {
    const found = new Set<string>();
    const seen = new Set<string>();
    const queue = [sortieId];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const events = this.db
        .prepare(
          "SELECT kind,payload FROM events WHERE sortie_id=? AND kind IN ('sortie.opened','context.intake') AND sequence<? ORDER BY sequence",
        )
        .all(id, id === sortieId ? before : Number.MAX_SAFE_INTEGER) as { kind: string; payload: string }[];
      if (!events.length) found.add('an unknown request');
      for (const e of events) {
        const { source, trust } = JSON.parse(e.payload) as { source: string; trust: Trust };
        if (trust !== 'tainted') continue;
        if (e.kind === 'sortie.opened') {
          const first = this.sentAgain(id, id === sortieId ? action : undefined);
          const names = first ? this.outsideText(first.of, action, first.before) : [`a request from ${source}`];
          for (const name of names) found.add(name);
        }
        if (e.kind === 'sortie.opened' || OWN_DATA.test(source)) continue;
        else if (source.startsWith('mcp:') && this.external.get(source.slice(4))?.mine) continue;
        else if (/^(conversation|piece):/.test(source)) queue.push(source.slice(source.indexOf(':') + 1));
        else this.sourcesOf(id, source.replace(/^(tool|mcp):/, ''), found, queue);
      }
    }
    return [...found];
  }
  /**
   * The failed request this one sends again (F-257-T01). For the very same action with the same values it counts up to
   * where that was proposed: what came later, such as the action's own error, cannot be in it. Anything else may have
   * been written after reading that error, so then the whole request counts.
   */
  private sentAgain(sortieId: string, action?: Pick<Proposal, 'tool' | 'args'>) {
    const link = this.db
      .prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='sortie.retried'")
      .get(sortieId) as { payload: string } | undefined;
    if (!link) return undefined;
    const { of } = JSON.parse(link.payload) as EventPayloads['sortie.retried'];
    const failed = this.db
      .prepare(
        `SELECT x.tool,x.args,(SELECT min(sequence) FROM events WHERE action_id=x.id AND kind='ballot') AS proposed
         FROM events e JOIN actions x ON x.id=e.action_id
         WHERE e.sortie_id=? AND e.kind IN ('action.done','action.failed') ORDER BY e.sequence DESC LIMIT 1`,
      )
      .get(of) as { tool: string; args: string; proposed: number } | undefined;
    const same =
      failed &&
      action?.tool === failed.tool &&
      argsHash(action.args) === argsHash(JSON.parse(failed.args) as Record<string, unknown>);
    return { of, before: same ? failed.proposed : undefined };
  }
  /** What a tool's results in this request hold: the mails or page, the requests its documents came from, or its name. */
  private sourcesOf(sortieId: string, tool: string, found: Set<string>, queue: string[]): void {
    const rows = this.db
      .prepare(
        "SELECT payload FROM events WHERE sortie_id=? AND kind='action.done' AND json_extract(payload,'$.tool')=? ORDER BY sequence",
      )
      .all(sortieId, tool) as { payload: string }[];
    const results = rows.map((row) => (JSON.parse(row.payload) as { result?: unknown }).result);
    const documents = results
      .flatMap((r) => DOCUMENTS_IN[tool]?.(r) ?? [])
      .flatMap((id) => (id && this.savedDocument(id)) || [])
      .filter((d) => d.requests.length || d.unknown);
    // A request it was saved or edited in may be this one: the queue visits each once.
    for (const d of documents) {
      queue.push(...d.requests);
      if (d.unknown) found.add(`saved document "${oneLine(d.title)}"`);
    }
    if (documents.length) return;
    const named = results.flatMap(namedSources);
    for (const name of named.length ? named : [tool]) found.add(name);
  }
  /**
   * A saved document and every request that wrote into it: the untrusted one it is marked with, and each whose edit was
   * let through (its grant was used), so that no later edit can hide an earlier source. `unknown`: marked with none.
   */
  private savedDocument(id: string) {
    const d = this.db.prepare('SELECT title,tainted,sortie_id FROM saved_documents WHERE id=?').get(id) as
      { title: string; tainted: number; sortie_id: string | null } | undefined;
    if (!d) return undefined;
    const edits = this.db
      .prepare(
        "SELECT DISTINCT a.sortie_id FROM actions a JOIN grants g ON g.action_id=a.id WHERE a.tool='docs.edit' AND g.used IS NOT NULL AND json_extract(a.args,'$.id')=?",
      )
      .all(id) as { sortie_id: string }[];
    const requests = edits.map((e) => e.sortie_id);
    if (d.tainted && d.sortie_id) requests.push(d.sortie_id);
    return { title: d.title, tainted: d.tainted === 1, requests, unknown: d.tainted === 1 && !d.sortie_id };
  }
  /** B-585: whether a saved document holds text from outside, only the owner's private data, or neither. */
  documentText(id: string): 'outside' | 'own' | 'trusted' {
    const d = this.savedDocument(id);
    if (d?.unknown || d?.requests.some((r) => this.outsideText(r).length)) return 'outside';
    return d?.tainted ? 'own' : 'trusted';
  }
  /** Every agent action passes here. A reject goes back to the planner; after maxRejects it escalates to the owner. */
  propose(sortieId: string, p: Proposal, now = new Date(), approvalUntil?: number): Proposed {
    if (
      !p ||
      typeof p.tool !== 'string' ||
      !p.tool ||
      p.tool.length > 100 ||
      !p.args ||
      typeof p.args !== 'object' ||
      Array.isArray(p.args) ||
      Buffer.byteLength(JSON.stringify(p.args)) > MAX_ARGS_BYTES
    )
      throw new Error('Invalid action.');
    return this.tx(() => {
      const sortie = this.db.prepare('SELECT * FROM sorties WHERE id=?').get(sortieId) as
        { trust: Trust; status: string; rejects: number; spent: number } | undefined;
      if (!sortie || sortie.status !== 'open') throw new Error('Sortie is not open.');
      const controls = this.db
        .prepare('SELECT stage,max_actions FROM sortie_controls WHERE sortie_id=?')
        .get(sortieId) as { stage: Stage; max_actions: number } | undefined;
      const stages: Stage[] = ['prototype', 'test', 'production'];
      const stage = controls && stages.indexOf(controls.stage) < stages.indexOf(p.stage) ? controls.stage : p.stage;
      const outside = this.outsideText(sortieId, p);
      // A question put to a tool that can also write (fleet.chat, batteries.chat) is reading, which stays free.
      const asks = outside.length > 0 && !changesNothing(p.tool, p.args);
      // What the owner approves counts as his own afterwards: nothing may be in it that no card can show.
      if (asks && this.tools.get(p.tool)?.effect === 'write-local') p = { ...p, args: visible(p.args) };
      const result = ballot(
        {
          tool: p.tool,
          args: p.args,
          trust: this.gateTrust(sortieId),
          ...(asks ? { outside: true } : {}),
          stage,
          cost: p.cost ?? 0,
          ...(controls ? { proactive: true } : {}),
        },
        this.tools.get(p.tool) ?? this.external.get(p.tool),
        this.policy,
        sortie.spent,
        clampVerdict(p.casper),
        p.extras?.map((v) => clampVerdict(v)!),
      );
      if (controls) {
        const reserved = (
          this.db
            .prepare(
              "SELECT count(*) AS n FROM actions WHERE sortie_id=? AND json_extract(ballot,'$.outcome') IN ('grant','approval')",
            )
            .get(sortieId) as { n: number }
        ).n;
        if (reserved >= controls.max_actions) {
          result.verdicts.push({ seat: 'balthasar', vote: 'reject', reason: 'Proactive action budget exhausted.' });
          Object.assign(result, { outcome: 'reject', blocked: 'budget', reason: 'Proactive action budget exhausted.' });
        }
      }
      // F-223-T03: a start from the lane starter: covered only when Pattern Blue's own "the owner decides" is all that
      // stands (no veto, Casper approved) and the lane matches; any miss keeps the card and names the miss on it.
      if (p.lane) {
        const cover = this.laneCover?.({
          laneId: p.lane,
          tool: p.tool,
          args: p.args,
          trust: sortie.trust,
          plainBlue: result.outcome === 'approval' && result.pattern === 'blue' && result.reason === BLUE_REASON,
          ...(p.laneSnapshot ? { snapshot: p.laneSnapshot } : {}),
        }) ?? { covered: false, reason: `Not covered by lane ${p.lane}: lanes are not available here.` };
        if (cover.covered) Object.assign(result, { outcome: 'grant', reason: cover.reason });
        else {
          if (result.outcome === 'approval') result.reason = `${cover.reason} ${result.reason}`;
          // The card the owner decides is an ordinary start: no lane cap, no lane spend, no fixed commit.
          const { laneId: _lane, startRef: _ref, ...args } = p.args;
          p = { ...p, args };
        }
      }
      if (p.alwaysAsk && result.outcome === 'grant')
        Object.assign(result, { outcome: 'approval', reason: 'The owner decides.' });
      if (result.outcome === 'reject' && !result.blocked && sortie.rejects + 1 > this.policy.maxRejects)
        Object.assign(result, {
          outcome: 'approval',
          reason: p.votesOnly
            ? 'Reject limit reached; the owner decides.'
            : `Reject limit reached (${result.reason}); the owner decides.`,
        });
      if (p.askReason && result.outcome === 'approval') result.reason = `${p.askReason} ${result.reason}`;
      const keptArgs = this.hideArgs(sortieId, p.args);
      const kept = JSON.stringify(keptArgs);
      if (kept !== JSON.stringify(p.args)) {
        result.hidden = true;
        if (result.outcome === 'approval')
          result.reason = `A secret is hidden on this card; the action runs with it. ${result.reason}`;
      }
      // B-585: on every card of such a request, first: also the ones that asked before.
      const source = outside.length && result.outcome === 'approval' ? outsideSentence(outside) : undefined;
      if (source) result.reason = `${source} ${result.reason}`;
      const actionId = randomUUID();
      if (result.hidden) this.unkept.set(actionId, p.args);
      result.reason = this.hide(sortieId, result.reason);
      result.verdicts = result.verdicts.map((v) => ({ ...v, reason: this.hide(sortieId, v.reason) }));
      this.db
        .prepare('INSERT INTO actions VALUES(?,?,?,?,?,?)')
        .run(actionId, sortieId, p.tool, kept, JSON.stringify(result), iso(now));
      this.event(sortieId, actionId, 'ballot', result, now);
      if (result.outcome === 'reject') {
        this.db.prepare('UPDATE sorties SET rejects=rejects+1 WHERE id=?').run(sortieId);
        return { actionId, ballot: result };
      }
      this.db.prepare('UPDATE sorties SET spent=spent+? WHERE id=?').run(p.cost ?? 0, sortieId);
      if (result.outcome === 'grant')
        return { actionId, ballot: result, grantId: this.issue(actionId, p.tool, p.args, sortieId, now) };
      const approvalId = randomUUID();
      const card: Card = {
        sortieId,
        actionId,
        tool: p.tool,
        args: keptArgs,
        effect: result.effect,
        pattern: result.pattern,
        sync: result.sync,
        verdicts: p.votesOnly ? result.verdicts.map((v) => ({ ...v, reason: '' })) : result.verdicts,
        reason: result.reason,
        ...(source ? { outside: source } : {}),
        expires: new Date(
          Math.min(now.getTime() + (p.approvalTtlMs ?? this.approvalTtlMs), approvalUntil ?? Number.MAX_SAFE_INTEGER),
        ).toISOString(),
        ...(approvalUntil === undefined ? {} : { fixedEnd: true as const }),
      };
      this.db
        .prepare('INSERT INTO approvals VALUES(?,?,?,?,NULL,NULL,NULL)')
        .run(approvalId, actionId, JSON.stringify(card), card.expires);
      this.event(
        sortieId,
        actionId,
        'approval.requested',
        { approvalId, expires: card.expires, reason: result.reason },
        now,
      );
      return { actionId, ballot: result, approvalId };
    });
  }
  /** The Pattern a proposal would get, without recording anything: the coordinator asks Casper only when it is not Green. */
  preview(
    sortieId: string,
    tool: string,
  ): { pattern: Pattern; effect: Ballot['effect']; intent: boolean; trust: Trust; cloudAllowed: boolean } {
    const sortie = this.db.prepare('SELECT trust,status FROM sorties WHERE id=?').get(sortieId) as
      { trust: Trust; status: string } | undefined;
    if (!sortie || sortie.status !== 'open') throw new Error('Sortie is not open.');
    const t = this.tools.get(tool) ?? this.external.get(tool);
    const effect = t?.effect ?? 'irreversible';
    const pattern = patternOf(effect, this.gateTrust(sortieId), tool, this.policy, t?.owner === true);
    return {
      pattern,
      effect,
      intent: intentChecked(pattern, t),
      trust: sortie.trust,
      cloudAllowed: canLeaveMachine({ tool, effect, trust: sortie.trust }, this.policy),
    };
  }
  /** The reviewed action behind a grant, and whether the grant is still unused. Grant IDs stay inside this process. */
  grantAction(
    grantId: string,
  ): { sortieId: string; actionId: string; tool: string; args: Record<string, unknown>; used: boolean } | undefined {
    const row = this.db
      .prepare(
        'SELECT x.sortie_id,x.id,x.tool,x.args,g.used FROM grants g JOIN actions x ON x.id=g.action_id WHERE g.id=?',
      )
      .get(grantId) as { sortie_id: string; id: string; tool: string; args: string; used: string | null } | undefined;
    return (
      row && {
        sortieId: row.sortie_id,
        actionId: row.id,
        tool: row.tool,
        args: this.argsOf(row.id, row.args),
        used: row.used !== null || this.approvals.waits(row.id),
      }
    );
  }
  /** Misato's loop state, kept in the ledger so a resume after the owner's decision needs no coordinator memory (F-033). */
  note<
    K extends
      | 'misato.request'
      | 'piece.opened'
      | 'piece.handoff'
      | 'piece.refused'
      | 'misato.context.error'
      | 'misato.step'
      | 'misato.waiting'
      | 'misato.consult'
      | 'pilot.unmatched'
      | 'skill.applied'
      | 'skill.refused'
      | 'kaji.forwarded'
      | 'kaji.answered'
      | 'misato.print-route'
      | 'owner.press'
      | 'owner.press_refused'
      | 'terminal.closed'
      | 'terminal.unknown'
      | 'db.connect'
      | 'db.query',
  >(sortieId: string, kind: K, payload: EventPayloads[K], now = new Date()): void {
    this.tx(() => this.event(sortieId, null, kind, payload, now));
  }
  /** Pending clarification in one conversation; expiry never becomes an answer. */
  question(
    conversation: string,
    now = new Date(),
  ): {
    sortieId: string;
    sequence: number;
    text: string;
    expires: string;
    forwarded?: { id: string; name: string };
  } | null {
    if (
      typeof conversation !== 'string' ||
      !/^[a-z]+(:[a-z0-9-]{1,30})?$/.test(conversation) ||
      conversation.length > 40
    )
      throw new Error('Invalid conversation.');
    const row = this.db
      .prepare(
        `SELECT e.sortie_id,e.sequence,e.payload FROM events e JOIN sorties s ON s.id=e.sortie_id
   WHERE s.status='open' AND e.kind='misato.asked' AND json_extract(e.payload,'$.conversation')=? AND json_extract(e.payload,'$.expires')>?
   AND NOT EXISTS (SELECT 1 FROM events a WHERE a.sortie_id=e.sortie_id AND a.sequence>e.sequence AND a.kind IN ('misato.answered','misato.asked'))
   ORDER BY e.sequence DESC LIMIT 1`,
      )
      .get(conversation, iso(now)) as { sortie_id: string; sequence: number; payload: string } | undefined;
    if (!row) return null;
    const p = JSON.parse(row.payload) as EventPayloads['misato.asked'];
    return {
      sortieId: row.sortie_id,
      sequence: row.sequence,
      text: p.text,
      expires: p.expires,
      ...(p.forwarded ? { forwarded: p.forwarded } : {}),
    };
  }
  ask(
    sortieId: string,
    text: string,
    conversation: string,
    forwarded?: { id: string; name: string },
    now = new Date(),
    durationMs?: number,
    tokens: StepTokens = {},
  ): { text: string; expires: string } {
    return this.tx(() => {
      if (this.question(conversation, now)) throw new Error('A clarification already waits in this conversation.');
      const s = this.db.prepare('SELECT status FROM sorties WHERE id=?').get(sortieId) as
        { status: string } | undefined;
      if (s?.status !== 'open' || !text.trim() || text.length > 4000) throw new Error('Invalid clarification.');
      const expires = iso(now, 86_400_000);
      this.event(
        sortieId,
        null,
        'misato.asked',
        {
          text,
          conversation,
          expires,
          ...(forwarded ? { forwarded } : {}),
          ...(durationMs !== undefined ? { durationMs, ...tokens } : {}),
        },
        now,
      );
      return { text, expires };
    });
  }
  answer(conversation: string, sequence: number, text: string, now = new Date()): { sortieId: string } | null {
    return this.tx(() => {
      const q = this.question(conversation, now);
      if (!q || q.sequence !== sequence) return null;
      if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new Error('Invalid answer.');
      const payload = { text, questionSequence: q.sequence };
      // B-598-T02: a bare password does not look like one; the question says what it is.
      if (asksForSecret(q.text, text)) {
        this.answered.set(q.sortieId, [...(this.answered.get(q.sortieId) ?? []), ...secretParts(text)]);
        this.event(q.sortieId, null, 'misato.answered', payload, now, { ...payload, text: '[redacted]' });
      } else this.event(q.sortieId, null, 'misato.answered', payload, now);
      return { sortieId: q.sortieId };
    });
  }
  private exchange(
    sortieId: string,
    requestPayload: string,
  ): { request: string; about?: string; reply?: string; actions?: string[]; source?: string; tainted?: boolean } {
    const reply = this.db
      .prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='misato.reply' ORDER BY sequence DESC LIMIT 1")
      .get(sortieId) as { payload: string } | undefined;
    const ran = (
      this.db
        .prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='action.done' ORDER BY sequence")
        .all(sortieId) as { payload: string }[]
    ).map((e) => {
      const p = JSON.parse(e.payload) as { tool: string; result: unknown };
      return `${p.tool} → ${JSON.stringify(p.result).slice(0, 300)}`;
    });
    const { text, about } = JSON.parse(requestPayload) as { text: string; about?: string };
    return {
      source: sortieId,
      tainted: this.trust(sortieId) === 'tainted',
      request: text,
      ...(about ? { about } : {}),
      ...(reply ? { reply: (JSON.parse(reply.payload) as { text: string }).text } : {}),
      ...(ran.length ? { actions: ran } : {}),
    };
  }
  /** The last exchanges of one conversation within `withinMs`, oldest first: request, Misato's reply and the actions that ran. */
  conversation(
    key: string,
    withinMs = 30 * 60_000,
    limit = 3,
    now = new Date(),
  ): {
    request: string;
    about?: string;
    reply?: string;
    actions?: string[];
    source?: string;
    tainted?: boolean;
    /** B-598-T02: a secret is hidden in it. */
    secretGone?: true;
  }[] {
    if (typeof key !== 'string' || !/^[a-z]+(:[a-z0-9-]{1,30})?$/.test(key) || key.length > 40)
      throw new Error('Invalid conversation.');
    const rows = this.db
      .prepare(
        "SELECT sortie_id,payload FROM events WHERE kind='misato.request' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.conversation') END=? AND created>? ORDER BY sequence DESC LIMIT ?",
      )
      .all(key, iso(now, -withinMs), limit) as { sortie_id: string; payload: string }[];
    const hidden = this.db.prepare(
      "SELECT 1 FROM events WHERE sortie_id=? AND kind IN ('misato.request','misato.reply','action.done') AND json_extract(payload,'$.hidden')=1 LIMIT 1",
    );
    return rows.reverse().map((r) => ({
      ...this.exchange(r.sortie_id, r.payload),
      ...(hidden.get(r.sortie_id) ? { secretGone: true as const } : {}),
    }));
  }
  /**
   * F-250-T03: what the owner and Misato said, in every conversation, before `before` (a sequence), oldest first: a
   * page of at most SAID_PAGE lines, its texts alone, with the cursor of the page before it. A message whose text is no
   * longer kept (the nightly prune, F-137-T03, leaves "…") or that cannot be read is left out.
   */
  saidBefore(before = Number.MAX_SAFE_INTEGER): {
    events: (TraceEvent & { conversation: string | null })[];
    next: number | null;
  } {
    if (!Number.isSafeInteger(before) || before < 1) throw new Error('Invalid cursor.');
    // Each kind by the index on kind and sequence, and a sortie's request by the one on sortie (hence +r.kind), so a
    // page costs the same however long the history is.
    const newest = SAID.map(
      (kind) =>
        `SELECT * FROM (SELECT e.* FROM events e CROSS JOIN sorties s ON s.id=e.sortie_id WHERE e.kind='${kind}' AND e.sequence<:before AND s.source='misato' AND CASE WHEN json_valid(e.payload) THEN json_extract(e.payload,'$.text') END<>'…' ORDER BY e.sequence DESC LIMIT :limit)`,
    ).join(' UNION ALL ');
    const rows = this.db
      .prepare(
        `SELECT e.sequence,e.sortie_id AS sortieId,e.kind,json_extract(e.payload,'$.text') AS text,e.created,
   (SELECT CASE WHEN json_valid(r.payload) THEN json_extract(r.payload,'$.conversation') END FROM events r WHERE r.sortie_id=e.sortie_id AND +r.kind='misato.request' ORDER BY r.sequence LIMIT 1) AS conversation
   FROM (${newest}) e ORDER BY e.sequence DESC LIMIT :limit`,
      )
      .all({ before, limit: SAID_PAGE + 1 }) as unknown as (TraceEvent & {
      text: string;
      conversation: string | null;
    })[];
    const events: (TraceEvent & { conversation: string | null })[] = [];
    let bytes = 0;
    for (const { text, ...e } of rows) {
      bytes += Buffer.byteLength(JSON.stringify(text)) + 300;
      if (events.length === SAID_PAGE || (events.length && bytes > EVENT_PAGE_BYTES)) break;
      events.unshift({ ...e, payload: { text } });
    }
    return { events, next: events.length < rows.length ? events[0]!.sequence : null };
  }
  /** When the owner last asked Misato anything, for Instrumentality's idle mode. */
  lastRequestAt(): string | null {
    return (
      this.db.prepare("SELECT max(created) AS t FROM events WHERE kind='misato.request'").get() as { t: string | null }
    ).t;
  }
  /** Every exchange with Misato in [since, until), oldest first, across conversations: Instrumentality's input. */
  exchangesBetween(
    since: string,
    until: string,
    limit = 200,
  ): { request: string; reply?: string; actions?: string[]; source?: string; tainted?: boolean }[] {
    const rows = this.db
      .prepare(
        "SELECT sortie_id,payload FROM events WHERE kind='misato.request' AND sortie_id NOT IN (SELECT id FROM sorties WHERE source='hyuga') AND created>=? AND created<? ORDER BY sequence LIMIT ?",
      )
      .all(since, until, limit) as { sortie_id: string; payload: string }[];
    return rows.map((r) => this.exchange(r.sortie_id, r.payload));
  }
  /** Open Misato sorties whose latest wait is over: every approval it waited for is decided, and no resume has claimed it. */
  resumable(): string[] {
    return (
      this.db
        .prepare(
          `SELECT s.id FROM sorties s WHERE s.source IN ('misato','hyuga') AND s.status='open'
   AND NOT EXISTS (SELECT 1 FROM events q WHERE q.sortie_id=s.id AND q.kind='misato.asked' AND q.sequence>coalesce((SELECT max(sequence) FROM events a WHERE a.sortie_id=s.id AND a.kind='misato.answered'),0))
   AND (SELECT max(sequence) FROM events WHERE sortie_id=s.id AND kind='misato.waiting') > coalesce((SELECT max(sequence) FROM events WHERE sortie_id=s.id AND kind='misato.resumed'),0)
   AND NOT EXISTS (SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=s.id AND a.decision IS NULL)
   AND s.id NOT IN (SELECT value FROM json_each(?))
   ORDER BY s.created LIMIT 20`,
        )
        .all(JSON.stringify([...this.busySorties()])) as { id: string }[]
    ).map((r) => r.id);
  }
  /**
   * B-013: Misato sorties opened before `before` (by an earlier run of the service) that are still open and wait for
   * nothing: no approval pending and no unanswered wait. Their work was cut off by a restart; nobody would ever finish them.
   */
  interrupted(before: string): { id: string; title: string; ran: string[] }[] {
    if (typeof before !== 'string' || !Number.isFinite(Date.parse(before))) throw new Error('Invalid date.');
    const rows = this.db
      .prepare(
        `SELECT s.id,s.title FROM sorties s WHERE s.source='misato' AND s.status='open' AND s.created<?
   AND NOT EXISTS (SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=s.id AND a.decision IS NULL)
   AND NOT EXISTS (SELECT 1 FROM events q WHERE q.sortie_id=s.id AND q.kind='misato.asked' AND q.sequence>coalesce((SELECT max(sequence) FROM events a WHERE a.sortie_id=s.id AND a.kind='misato.answered'),0))
   AND coalesce((SELECT max(sequence) FROM events WHERE sortie_id=s.id AND kind='misato.waiting'),0) <= coalesce((SELECT max(sequence) FROM events WHERE sortie_id=s.id AND kind='misato.resumed'),0)
   ORDER BY s.created LIMIT 20`,
      )
      .all(new Date(before).toISOString()) as { id: string; title: string }[];
    return rows.map((r) => ({
      ...r,
      ran: (
        this.db
          .prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='action.done' ORDER BY sequence")
          .all(r.id) as { payload: string }[]
      ).map((e) => (JSON.parse(e.payload) as { tool: string }).tool),
    }));
  }
  /** Closes one interrupted sortie as failed, with the reply the owner gets; false if it was not open any more. */
  closeInterrupted(sortieId: string, reply: string, now = new Date()): boolean {
    // One transaction: the reply and the close (close() opens its own, which cannot nest).
    return this.tx(() => {
      const changed =
        Number(
          this.db
            .prepare("UPDATE sorties SET status='failed',closed=? WHERE id=? AND status='open'")
            .run(iso(now), sortieId).changes,
        ) > 0;
      if (!changed) return false;
      this.event(sortieId, null, 'misato.reply', { text: this.cut(sortieId, reply, 4000) }, now);
      this.event(sortieId, null, 'sortie.failed', {}, now);
      return true;
    });
  }
  /** Claims one resume, once: records misato.resumed and returns the request, the steps so far and what became of each awaited approval. */
  claimResume(
    sortieId: string,
    now = new Date(),
  ): {
    request: string;
    /** B-598-T02: a secret of the request is gone: what is given here has it hidden. */
    secretGone?: true;
    steps: { step: Step; actionId?: string }[];
    decisions: {
      actionId: string;
      tool: string;
      args: Record<string, unknown>;
      decision: string;
      result?: unknown;
      error?: string;
      /** B-536-T02: approved, and its single-use grant was never used: it did not run (yet, for an outside tool). */
      notRun?: true;
    }[];
  } | null {
    return this.tx(() => {
      if (!this.resumable().includes(sortieId)) return null;
      let secretGone = false;
      const said = (r: { sequence: number; payload: string }) => {
        const payload = this.unsaid.get(r.sequence)?.payload ?? (JSON.parse(r.payload) as unknown);
        secretGone ||= hides(payload);
        return payload;
      };
      const read = (kind: string) =>
        (
          this.db
            .prepare('SELECT sequence,payload FROM events WHERE sortie_id=? AND kind=? ORDER BY sequence')
            .all(sortieId, kind) as { sequence: number; payload: string }[]
        ).map(said);
      const request =
        (read('misato.request').at(-1) as { text: string } | undefined)?.text ??
        (this.db.prepare('SELECT title FROM sorties WHERE id=?').get(sortieId) as { title: string }).title;
      const steps = read('misato.step') as { step: Step; actionId?: string }[];
      const ids = (read('misato.waiting').at(-1) as { approvalIds: string[] }).approvalIds;
      const decisions = ids.flatMap((id) => {
        const row = this.db
          .prepare(
            'SELECT a.decision,x.id AS action_id,x.tool,x.args,g.id IS NOT NULL AND g.used IS NULL AS unused FROM approvals a JOIN actions x ON x.id=a.action_id LEFT JOIN grants g ON g.action_id=x.id WHERE a.id=?',
          )
          .get(id) as { decision: string; action_id: string; tool: string; args: string; unused: number } | undefined;
        if (!row) return [];
        const done = this.db
          .prepare(
            "SELECT sequence,kind,payload FROM events WHERE action_id=? AND kind IN ('action.done','action.failed') ORDER BY sequence DESC LIMIT 1",
          )
          .get(row.action_id) as { sequence: number; kind: string; payload: string } | undefined;
        const outcome = done ? (said(done) as { result?: unknown; error?: string }) : {};
        // Its real arguments, also once it ran: those of its step, unless the owner corrected them on the card.
        const args =
          this.unkept.get(row.action_id) ??
          steps
            .filter((s) => s.actionId === row.action_id)
            .map((s) => s.step.args)
            .find((a) => a && JSON.stringify(this.hideArgs(sortieId, a)) === row.args);
        if (!args && this.hidesSecret(row.action_id)) secretGone = true;
        return [
          {
            actionId: row.action_id,
            tool: row.tool,
            args: promptArgs(row.tool, args ?? (JSON.parse(row.args) as Record<string, unknown>)),
            decision: row.decision,
            ...(done?.kind === 'action.done' ? { result: outcome.result } : {}),
            ...(done?.kind === 'action.failed' ? { error: outcome.error } : {}),
            ...(row.decision === 'approve' && row.unused ? { notRun: true as const } : {}),
          },
        ];
      });
      this.event(sortieId, null, 'misato.resumed', {}, now);
      return { request, ...(secretGone ? { secretGone } : {}), steps, decisions };
    });
  }
  private _queries?: LedgerQueries;
  private get queries(): LedgerQueries {
    return (this._queries ??= new LedgerQueries({
      db: this.db,
      events: (sortieId, after, limit) => this.events(sortieId, after, limit),
      remoteResults: (sortieId) => this.remoteResults(sortieId),
    }));
  }
  sorties(limit = 20, before?: string, q?: string): SortieSummary[] {
    return this.queries.sorties(limit, before, q);
  }
  sortie(id: string): ReturnType<LedgerQueries['sortie']> {
    return this.queries.sortie(id);
  }
  timingSummary(since: string): RoleTimingStats[] {
    return this.queries.timingSummary(since);
  }
  closedSince(since: string) {
    return this.queries.closedSince(since);
  }
  explain(query: string) {
    return this.queries.explain(query);
  }
  /** F-052: a shadow seat's late vote, kept with its action; the action must belong to the sortie. */
  shadowVote(sortieId: string, actionId: string, payload: EventPayloads['ballot.shadow'], now = new Date()): void {
    if (!this.db.prepare('SELECT 1 FROM actions WHERE id=? AND sortie_id=?').get(actionId, sortieId))
      throw new Error('Unknown action.');
    this.tx(() => this.event(sortieId, actionId, 'ballot.shadow', payload, now));
  }
  /** B-011: another base's outcome for an action this sortie sent it, kept with the sortie (also after it closed). */
  remoteResult(sortieId: string, payload: EventPayloads['kaji.result'], now = new Date()): void {
    this.tx(() => this.event(sortieId, null, 'kaji.result', payload, now));
  }
  /** B-094: the plain-words results other bases sent for this sortie, oldest first (at most five). */
  remoteResults(sortieId: string): string[] {
    return (
      this.db
        .prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='kaji.result' ORDER BY sequence LIMIT 5")
        .all(sortieId) as { payload: string }[]
    ).map((r) => (JSON.parse(r.payload) as { text: string }).text);
  }
  /** F-049-T13: an EVA-03 job event on its sortie, appended and never erased. */
  evaJob(
    sortieId: string,
    kind:
      | 'eva03.started'
      | 'eva03.completed'
      | 'eva03.failed'
      | 'eva03.timed_out'
      | 'eva03.cancelled'
      | 'eva03.recovered'
      | 'eva03.reconciled',
    payload: EventPayloads['eva03.started'],
    now = new Date(),
  ): void {
    this.tx(() => this.event(sortieId, null, kind, payload, now));
  }
  /** F-045: requests since `since` that no pilot fitted, for one domain, and the state of a pilots.create proposal for it. */
  unmatched(
    domain: string,
    since: string,
  ): { count: number; sorties: { id: string; title: string }[]; proposal: 'pending' | 'declined' | null } {
    if (typeof domain !== 'string' || !domain || domain.length > 40 || !Number.isFinite(Date.parse(since)))
      throw new Error('Invalid domain query.');
    const at = new Date(since).toISOString();
    const rows = (
      this.db
        .prepare(
          "SELECT DISTINCT s.id,s.title,json_extract(e.payload,'$.domain') AS domain FROM events e JOIN sorties s ON s.id=e.sortie_id WHERE e.kind='pilot.unmatched' AND e.created>? ORDER BY e.sequence DESC",
        )
        .all(at) as { id: string; title: string; domain: string }[]
    ).filter((r) => overlappingDomains(domain, r.domain));
    const proposals = (
      this.db
        .prepare(
          "SELECT a.decision,a.expires,a.decided,json_extract(x.args,'$.domain') AS domain FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.tool='pilots.create' AND (a.decision IS NULL OR a.decided>?) ORDER BY x.created DESC",
        )
        .all(at) as { decision: string | null; expires: string; decided: string | null; domain: string }[]
    ).filter((p) => overlappingDomains(domain, p.domain));
    const proposal = proposals.some((p) => p.decision === null && p.expires > iso(new Date()))
      ? 'pending'
      : proposals.some((p) => p.decision && p.decision !== 'approve' && (p.decided ?? '') > at)
        ? 'declined'
        : null;
    return { count: rows.length, sorties: rows.slice(0, 5).map(({ id, title }) => ({ id, title })), proposal };
  }
  /** Misato's reply to the owner, kept with the sortie it answers. */
  reply(
    sortieId: string,
    text: string,
    now = new Date(),
    durationMs?: number,
    model?: string,
    tokens: StepTokens = {},
  ): void {
    this.tx(() =>
      this.event(
        sortieId,
        null,
        'misato.reply',
        {
          text: this.cut(sortieId, text, 4000),
          ...(durationMs !== undefined ? { durationMs, ...tokens } : {}),
          ...(model ? { model: model.slice(0, 200) } : {}),
        },
        now,
      ),
    );
  }
  /** The EVA class the ballot chose for an action (the dashboard trace names it). */
  private ballotExecutor(actionId: string): Executor | undefined {
    const row = this.db.prepare('SELECT ballot FROM actions WHERE id=?').get(actionId) as
      { ballot: string } | undefined;
    return row ? (JSON.parse(row.ballot) as Ballot).executor : undefined;
  }
  /** Records what an executor did after `authorize` let it run. */
  finished(
    sortieId: string,
    actionId: string,
    tool: string,
    outcome: { result: unknown } | { error: string; unknown?: true },
    now = new Date(),
    durationMs?: number,
    evaInstance?: EvaInstanceRef,
  ): void {
    this.tx(() => {
      const executor = this.ballotExecutor(actionId);
      if ('error' in outcome)
        this.event(
          sortieId,
          actionId,
          'action.failed',
          {
            tool,
            error: this.cut(sortieId, outcome.error, 500),
            ...(outcome.unknown ? { unknown: true as const } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(evaInstance ? { evaInstance } : {}),
            ...(executor ? { executor } : {}),
          },
          now,
        );
      else
        this.event(
          sortieId,
          actionId,
          'action.done',
          {
            tool,
            result: outcome.result,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(evaInstance ? { evaInstance } : {}),
            ...(executor ? { executor } : {}),
          },
          now,
        );
    });
  }
  private _approvals?: LedgerApprovals;
  private get approvals(): LedgerApprovals {
    return (this._approvals ??= new LedgerApprovals({
      db: this.db,
      tools: this.tools,
      grantTtlMs: this.grantTtlMs,
      tx: (fn) => this.tx(fn),
      event: (sortieId, actionId, kind, payload, now) => this.event(sortieId, actionId, kind, payload, now),
      issue: (actionId, tool, args, sortieId, now) => this.issue(actionId, tool, args, sortieId, now),
      argsOf: (actionId, kept) => this.argsOf(actionId, kept),
      secretLost: (actionId) => this.secretLost(actionId),
    }));
  }
  pendingApprovals(now = new Date(), limit = 5, offset = 0): Approval[] {
    return this.approvals.pendingApprovals(now, limit, offset);
  }
  waitingQuestions(now = new Date(), limit = 10): { sortieId: string; title: string; text: string; expires: string }[] {
    return this.approvals.waitingQuestions(now, limit);
  }
  pendingApprovalIds(ids: string[], now = new Date()): string[] {
    return this.approvals.pendingApprovalIds(ids, now);
  }
  holdApprovals(ids: string[], until: Date, now = new Date()): void {
    this.approvals.hold(ids, until, now);
  }
  decide(approvalId: string, decision: Decision, source: string, now = new Date()) {
    return this.approvals.decide(approvalId, decision, source, now);
  }
  withdraw(
    approvalId: string,
    decision: Exclude<Decision, 'approve'>,
    source: string,
    now = new Date(),
    takenBack = false,
  ): boolean {
    return this.approvals.withdraw(approvalId, decision, source, now, takenBack);
  }
  revokeUnrun(actionId: string, now = new Date()): boolean {
    return this.approvals.revokeUnrun(actionId, now);
  }
  expiredSince(since: string, limit = 20): { tool: string; sortieId: string; title: string; expired: string }[] {
    return this.approvals.expiredSince(since, limit);
  }
  expire(now = new Date()): number {
    const expired = this.approvals.expire(now);
    this.forgetEnded();
    return expired;
  }
  authorize(grantId: string, tool: string, args: Record<string, unknown>, now = new Date()): void {
    return this.approvals.authorize(grantId, tool, args, now);
  }
  waitInLine(actionId: string, ms: number): void {
    this.approvals.waitInLine(actionId, ms);
  }
  waits(actionId: string): boolean {
    return this.approvals.waits(actionId);
  }
  dropFromLine(actionId: string): void {
    this.approvals.dropFromLine(actionId);
  }
  leaveLine(actionId: string): boolean {
    return this.approvals.leaveLine(actionId);
  }
  /** B-436-T03: approved actions of open sorties that started and have no result yet. */
  running(): { sortieId: string; actionId: string; tool: string }[] {
    return this.db
      .prepare(
        // `e.sortie_id`: events have an index by sortie, none by action.
        `SELECT s.id AS sortieId,x.id AS actionId,x.tool FROM sorties s JOIN actions x ON x.sortie_id=s.id
   JOIN approvals a ON a.action_id=x.id AND a.decision='approve' JOIN grants g ON g.action_id=x.id AND g.used IS NOT NULL
   WHERE s.status='open' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.sortie_id=x.sortie_id AND e.action_id=x.id AND e.kind IN ('action.done','action.failed'))`,
      )
      .all() as { sortieId: string; actionId: string; tool: string }[];
  }
  /**
   * The open sorties that wait for such an action of NERV's own, or for one still in line. An outside tool's call is the coordinator's: when its
   * result could not be recorded, nothing here would ever end that wait.
   */
  busySorties(): Set<string> {
    return new Set([
      ...this.running()
        .filter((r) => this.tools.has(r.tool))
        .map((r) => r.sortieId),
      ...this.approvals.sortiesInLine(),
    ]);
  }
  spear(sortieId: string, reason: string, now = new Date()) {
    return this.approvals.spear(sortieId, reason, now);
  }
  close(sortieId: string, status: 'done' | 'failed', now = new Date(), reason?: string): boolean {
    return this.tx(() => {
      const changed =
        Number(
          this.db
            .prepare("UPDATE sorties SET status=?,closed=? WHERE id=? AND status='open'")
            .run(status, iso(now), sortieId).changes,
        ) > 0;
      if (changed) for (const [n, e] of this.unsaid) if (e.sortieId === sortieId) this.unsaid.delete(n);
      if (changed && status === 'failed') this.event(sortieId, null, 'sortie.failed', reason ? { reason } : {}, now);
      else if (changed) this.event(sortieId, null, 'sortie.done', {}, now);
      return changed;
    });
  }
  /** B-427: the last event sequence of each open sortie (the newest 50 with events): the stream compares it to hear a new event. */
  openEventCursors(): { id: string; sequence: number }[] {
    return this.db
      .prepare(
        "SELECT e.sortie_id AS id, MAX(e.sequence) AS sequence FROM events e JOIN sorties s ON s.id=e.sortie_id WHERE s.status='open' GROUP BY e.sortie_id ORDER BY sequence DESC LIMIT 50",
      )
      .all() as { id: string; sequence: number }[];
  }
  /** B-598-T02: `events` for the open request itself to go on: with its secrets while they are in memory, else `hides`. */
  said(sortieId: string, after = 0, limit = 50): SortieEvent[] {
    return this.events(sortieId, after, limit, (r) => {
      const real = this.unsaid.get(r.sequence);
      return real ? JSON.stringify(real.payload) : r.payload;
    });
  }
  /** Events in order after `after`: at most `limit`, and fewer when their payloads would exceed one frame (always at least one). Page on with the last sequence. */
  events(
    sortieId: string,
    after = 0,
    limit = 50,
    read: (r: { sequence: number; payload: string }) => string = (r) => r.payload,
  ): SortieEvent[] {
    if (
      typeof sortieId !== 'string' ||
      !sortieId ||
      sortieId.length > 100 ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw new Error('Invalid event page.');
    const rows = this.db
      .prepare(
        'SELECT v,sequence,sortie_id AS sortieId,action_id AS actionId,kind,payload,created FROM events WHERE sortie_id=? AND sequence>? ORDER BY sequence LIMIT ?',
      )
      .all(sortieId, after, limit) as unknown as (Omit<SortieEvent, 'payload'> & { payload: string })[];
    const page: SortieEvent[] = [];
    let bytes = 0;
    for (const r of rows) {
      const text = read(r);
      bytes += Buffer.byteLength(text);
      if (page.length && bytes > EVENT_PAGE_BYTES) break;
      page.push({ ...r, payload: readPayload(r.kind, text) } as SortieEvent);
    }
    return page;
  }
}
