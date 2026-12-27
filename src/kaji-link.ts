import { isAccent, type Accent } from './dashboard-theme.ts';
import { baseVersion } from './base-version.ts';
import { PEER_APPROVAL_FEATURE, type PeerApproval } from './peer-approval.ts';
import { validPage, wordsIfLong } from './comms-view.ts';
import { validChatConversation } from './request-queue.ts';
import { WorkerLink, type WorkerAdapter } from './worker-link.ts';
import { refusalLog } from './refusal-log.ts';
import { LinkLoadTracker, type BaseLinkMetrics } from './link-load.ts';
import { sanitizeChannel, type ChannelState, type HeardChannel } from './channel-state.ts';
import { plainHttpsOrigin } from './pairing-address.ts';

import { sanitizePilotOffers, type PilotOffer } from './pilots.ts';
import { verifyOperatorEntry, type SignedOperatorEntry } from './operator-directory.ts';
import type { KeyObject } from 'node:crypto';
import { KAJI_CLOCK_SKEW_MS, signedHeaders, verifySigned, Nonces, type RootTrust } from './kaji-auth.ts';
import type { ApplyReplicationBatchResult, ReplicationBatch } from './coordinator-replication.ts';
import type { SeedReply } from './coordinator-shipping.ts';
import type { ActiveCoordinatorCheckResult } from './coordinator-authority.ts';
import type { LeaseRenewRequest, LeaseRenewResult } from './coordinator-lease.ts';
export { signedHeaders, verifySigned, Nonces } from './kaji-auth.ts';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { type BaseEntry, type SignedRecord } from './kaji.ts';
import { OFFER_NAME } from './mcp.ts';
import { REFUSED_BEFORE_GATE, RpcFault } from './rpc.ts';
import { MainWatcher, type MainWatchOptions } from './main-watcher.ts';
import { sanitizeHostUsage, type HostUsage } from './host-usage.ts';
// Types only: common-settings.ts reads config.ts, whose imports lead back here.
import type { CommonSettingsPort, CommonSettingsRefused } from './common-settings.ts';
/**
 * The Kaji line's live link (F-036, phase 1b). Each base listens on its enrolled address only (the Tailscale IP),
 * speaks only to enrolled bases, and signs every request and reply with its own base key. Heartbeats every 30 s give
 * each base the others' last-seen times (merged: newest wins), and a base that is behind on the registry fetches the
 * missing records and verifies each one against its own pinned root, so a compromised peer cannot add a base.
 * Tailscale encrypts the traffic; these signatures are what make a message trustworthy.
 */
export const KAJI_PORT = 4320;
/** F-215-T02: the main base asks a base for its usage at most this often while a panel is open, and stops this long after the last ask. */
export const USAGE_ASK_MS = 5_000;
export const USAGE_PANEL_IDLE_MS = 15_000;
/** A base's usage sample as the main base holds it: the sample, and when it arrived here (its age is now minus this). */
export interface HeardUsage {
  usage: HostUsage;
  receivedAt: string;
}
export const ONLINE_MS = 90_000;
const MAX_BODY = 256 * 1024,
  HEARTBEAT_MS = 30_000;
/** F-062-T06: an encrypted backup copy (base64 in JSON) may be larger than any other Kaji message. */
export const MAX_BACKUP_BODY = 64 * 1024 * 1024;
/** F-121-T04: a part file for the slicing base (up to 64 MB, base64 in JSON) may be as large as a backup copy's. */
export const MAX_PART_TRANSFER_BODY = Math.ceil((64 * 1024 * 1024) / 3) * 4 + 64 * 1024;
const PART_TIMEOUT_MS = 300_000;
/** F-087-T11: longer than the longest printer read (printer.status, src/executors.ts). */
const PRINTER_TIMEOUT_MS = 60_000;
/** F-087-T16: longer than printer.pause's own bound (src/executors.ts). */
const PAUSE_TIMEOUT_MS = 90_000;
const BACKUP_TIMEOUT_MS = 120_000;
/** At most this many owner-signed records in one epoch push. */
const MAX_EPOCH_PUSH_RECORDS = 1000;
/** The newest coordinator epoch among owner-signed main records (legacy records count as 0). */
export function maxMainEpoch(records: SignedRecord[]): number {
  return records.reduce((m, r) => (r.body.kind === 'main' ? Math.max(m, r.body.coordinatorEpoch ?? 0) : m), 0);
}
/** What the link needs from the registry, implemented by the scheduler process (or directly in tests). */
/** The signed `/kaji/epoch-push` reply (F-016-T18). `ranOrAckedEpoch` is absent from an older NERV (B-121-T02). */
export interface EpochPushReply {
  readonly maxSeenCoordinatorEpoch: number;
  readonly standby?: boolean;
  readonly ranOrAckedEpoch?: number;
}

export interface RegistryPort {
  bases(): Promise<BaseEntry[]>;
  records(): Promise<SignedRecord[]>;
  add(records: SignedRecord[]): Promise<number>;
  seen(updates: Record<string, string>): Promise<void>;
  lastSeen(): Promise<Record<string, string>>;
  /** The owner's main base, if named (F-036 phase 2). Optional: a registry without one has no main base. */
  main?(): Promise<string | undefined>;
  /** F-054-T04: a peer answering again or found unreachable, for the chronicle. Optional: tests may leave it out. */
  reachability?(baseId: string, ok: boolean, at: string): Promise<void>;
  /** Subscribe to registry mutations (add/revoke/main) so links can refresh in-memory authority snapshots. */
  onChange?(listener: () => void | Promise<void>): () => void;
}
/** host or host:port; the default port is KAJI_PORT. IPv4 and hostnames only for now. */
export function endpoint(address: string): { host: string; port: number } {
  const m = /^(.*?)(?::(\d{2,5}))?$/.exec(address)!;
  return { host: m[1]!, port: m[2] ? Number(m[2]) : KAJI_PORT };
}
/** A base's own report of its health (F-036 phase 2): online, or degraded with up to three short reasons. */
export interface BaseHealth {
  state: 'online' | 'degraded';
  reasons: string[];
  /** F-163-T02: the version it runs; an older base says none. */
  version?: string;
  /** F-163-T07: its dashboards' default colour; an older base says none. */
  accent?: Accent;
}
/** A peer's report as this base heard it, stamped with this base's clock when it arrived. */
export interface HeardHealth extends BaseHealth {
  at: string;
}
/** Keeps only a well-formed report; reasons are short display text (never instructions), at most three of 200 characters, the version a short name, and the colour a known accent. */
export function sanitizeHealth(value: unknown): BaseHealth | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const h = value as Record<string, unknown>;
  if (h.state !== 'online' && h.state !== 'degraded') return undefined;
  const reasons = Array.isArray(h.reasons)
    ? h.reasons
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .slice(0, 3)
        .map((r) => r.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200))
    : [];
  const version = baseVersion(h.version);
  return {
    state: h.state,
    reasons: h.state === 'online' ? [] : reasons,
    ...(version ? { version } : {}),
    ...(isAccent(h.accent) ? { accent: h.accent } : {}),
  };
}
/** Missed heartbeats in a row before a peer is logged unreachable: as many as fit in the online window (3 at 30 s / 90 s). */
export const missesToLog = (everyMs: number) => Math.max(1, Math.ceil(ONLINE_MS / everyMs));
/** The actions a base offers the main base (F-036 slice 3b; MCP tools F-021-T04): action names only, at most 20. */
export function sanitizeOffers(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 20 || value.some((v) => typeof v !== 'string' || !OFFER_NAME.test(v)))
    return undefined;
  return [...new Set(value as string[])].filter((t) => t !== 'kaji.run');
}
/**
 * B-497-T01: this base's printer.start takes the parts, drone and sha256 labels; a slicing base that does not say so
 * gets only gcode3mfPath and material, which an older printer.start accepts.
 */
export const PRINT_LABELS_FEATURE = 'print-labels-v1';
/** B-497-T05: this base's printer.start takes the colour label too. */
export const PRINT_COLOUR_FEATURE = 'print-colour-v1';
/** F-250-T01: /kaji/chat takes the page beside the words, and a dashboard conversation by its own id. */
export const CHAT_PAGE_FEATURE = 'chat-page-v1';
/** F-121-T09: what this base understands on the line beyond the base protocol, said in every heartbeat. */
export const KAJI_FEATURES: readonly string[] = [
  PEER_APPROVAL_FEATURE,
  PRINT_LABELS_FEATURE,
  PRINT_COLOUR_FEATURE,
  CHAT_PAGE_FEATURE,
];
/** B-497-T01: a base said `feature` in a heartbeat heard within the online window. */
export const featureHeard = (
  heard: { features: string[]; at: number } | undefined,
  feature: string,
  now = Date.now(),
): boolean => !!heard && now - heard.at < ONLINE_MS && heard.features.includes(feature);
/** A base's features as heard: short names only, at most 10; anything else is dropped. */
export function sanitizeFeatures(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length > 10 ||
    value.some((v) => typeof v !== 'string' || !/^[a-z0-9-]{1,40}$/.test(v))
  )
    return undefined;
  return [...new Set(value as string[])];
}
/** What the main base asks another base's Casper about (F-036 phase 2): the action and its request, never a grant. */
export interface VerdictAsk {
  request: string;
  tool: string;
  args: Record<string, unknown>;
  effect: string;
}
export interface PeerVerdict {
  vote: 'approve' | 'reject' | 'abstain';
  reason: string;
  confidence?: number;
  durationMs?: number;
  transferMs?: number;
}
/** A peer's vote, kept only when well-formed; its reason is short display text. */
export function sanitizeVerdict(value: unknown): PeerVerdict | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (!['approve', 'reject', 'abstain'].includes(v.vote as string) || typeof v.reason !== 'string') return undefined;
  return {
    vote: v.vote as PeerVerdict['vote'],
    reason: v.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300),
    ...(typeof v.confidence === 'number' && v.confidence >= 0 && v.confidence <= 1 ? { confidence: v.confidence } : {}),
    ...(typeof v.durationMs === 'number' && Number.isFinite(v.durationMs) && v.durationMs >= 0
      ? { durationMs: Math.round(v.durationMs) }
      : {}),
  };
}
/** One action the main base asks another base to run, by an id that base remembers (a resend returns the first result). */
export interface RunItem {
  deadline?: number;
  sequence?: number;
  id: string;
  request: string;
  tool: string;
  args: Record<string, unknown>;
  pilot?: string;
  /** F-121-T09: the owner's approval of the kaji.run that sent it (src/peer-approval.ts). */
  approval?: PeerApproval;
}
/** The main base's answer to a dispatched request: the reply Misato gave there (its sortie and cards live there). */
export interface DispatchedReply {
  sortieId: string;
  question?: { text: string; expires: string };
  reply?: string;
  error?: string;
  /** Set by this base, never read from the reply: the main base turned the request away before running anything (B-021). */
  refused?: true;
  steps: unknown[];
  waiting: { approvalId: string; tool: string; reason: string }[];
  base?: { id: string; name: string };
}
/** What a base relays to the main base's Aoba (F-036 phase 2): text to show, and the approval cards it carries. */
export interface Relay {
  text: string;
  cards: { id: string; label: string }[];
  /** F-249-T03: may be shown in the main base's quiet hours; without it the main base holds it for the morning. */
  urgent?: true;
}
const UUID = /^[a-f0-9-]{36}$/;
/** Keeps a relay that is plain text and well-formed card references; the main base builds the buttons itself. */
export function sanitizeRelay(value: unknown): Relay | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.text !== 'string' || !v.text.trim() || v.text.length > 3500) return undefined;
  const cards = Array.isArray(v.cards) ? v.cards : [];
  if (cards.length > 20) return undefined;
  const ok = cards.every(
    (c) =>
      c &&
      typeof c === 'object' &&
      UUID.test((c as { id?: unknown }).id as string) &&
      typeof (c as { label?: unknown }).label === 'string' &&
      (c as { label: string }).label.length <= 20,
  );
  return ok
    ? {
        text: v.text,
        cards: cards.map((c) => ({ id: (c as { id: string }).id, label: (c as { label: string }).label })),
        ...(v.urgent === true ? { urgent: true as const } : {}),
      }
    : undefined;
}
const head = (records: SignedRecord[]) => ({
  count: records.length,
  serial: records.reduce((m, r) => Math.max(m, r.body.serial), 0),
});
/** F-163-T01: a dashboard origin announced on the line is kept only as a plain https origin a phone could open. */
export const sanitizeDashboard = plainHttpsOrigin;

export class KajiLink {
  readonly baseId: string;
  readonly key: KeyObject;
  readonly publicKey: string;
  readonly port: RegistryPort;
  readonly log: (line: string) => void;
  /** B-436-T04: a call the process queue refused or answered late is retried on the next pass; one line a minute per kind. */
  private readonly refused: ReturnType<typeof refusalLog>;
  readonly linkLoad = new LinkLoadTracker();
  linkMetrics(): BaseLinkMetrics[] {
    return this.linkLoad.snapshot();
  }
  private readonly workers?: WorkerLink;
  get workerLink(): WorkerLink | undefined {
    return this.workers;
  }
  private server?: Server;
  private timer?: NodeJS.Timeout;
  private nonces = new Nonces();
  private listening?: string;
  private stopped = false;
  /** B-043: one tick at a time, across a stop and start too. A tick still waiting on the registry (the nervous process)
  or a slow peer is not joined by another every interval; their requests would pile up against the process queue bound. */
  private ticking = false;
  /** B-051: coalesce concurrent bases() lookups while a call is in flight, so concurrent inbound requests (or an unverified
  probe) do not flood the nervous child process queue. Once settled, the in-flight reference is cleared so subsequent
  requests make a fresh lookup, preserving revocation freshness per lookup. */
  private inFlightBases?: Promise<BaseEntry[]>;
  private async bases(): Promise<BaseEntry[]> {
    if (this.inFlightBases) return this.inFlightBases;
    const promise = this.port.bases().finally(() => {
      if (this.inFlightBases === promise) this.inFlightBases = undefined;
    });
    this.inFlightBases = promise;
    return promise;
  }
  /** Per peer, whether heartbeats reach it, logged only when that changes. A peer counts as unreachable in the log only
  after enough missed heartbeats in a row to fill the online window (one slow Tailscale path or a machine waking from
  sleep is not news: the dashboard keeps it online for ONLINE_MS anyway). */
  private reachable = new Map<string, boolean>();
  private misses = new Map<string, number>();
  private mark(peer: string, ok: boolean, detail = '', every = this.every) {
    if (ok) {
      this.misses.set(peer, 0);
      if (this.reachable.get(peer) !== true) {
        this.log(`Kaji: ${peer} reachable.`);
        // After a restart the first answer also closes an outage recorded before it; nothing open, nothing recorded.
        this.port.reachability?.(peer, true, new Date().toISOString()).catch(() => {});
      }
      this.reachable.set(peer, true);
      return;
    }
    const n = (this.misses.get(peer) ?? 0) + 1;
    this.misses.set(peer, n);
    if (n >= missesToLog(every) && this.reachable.get(peer) !== false) {
      this.log(`Kaji: ${peer} unreachable${detail ? ` (${detail})` : ''}; ${n} heartbeats missed.`);
      this.port.reachability?.(peer, false, new Date().toISOString()).catch(() => {});
      this.reachable.set(peer, false);
    }
  }
  private every = HEARTBEAT_MS;
  private readonly watcher: MainWatcher | undefined;
  private readonly trust?: RootTrust;
  private readonly settings?: CommonSettingsPort;
  constructor(options: {
    trust?: RootTrust;
    worker?: WorkerAdapter;
    baseId: string;
    key: KeyObject;
    publicKey: string;
    registry: RegistryPort;
    log?: (line: string) => void;
    channel?: () => ChannelState;
    onChannel?: (baseId: string, channel: HeardChannel | null) => void;
    /** F-163-T01: this base's own dashboard origin (said in every heartbeat) and a peer's, first-hand: null when malformed. */
    dashboard?: () => string | undefined;
    onDashboard?: (baseId: string, origin: string | null) => void;
    health?: () => Promise<BaseHealth>;
    onHealth?: (baseId: string, health: HeardHealth) => void;
    /**
     * F-135-T03: whether the part that delivers reminders (the scheduler) answers. While it does not, this base sends
     * no heartbeat and answers none, so a hung main base goes silent to its watcher, as a stopped one does.
     */
    alive?: () => Promise<boolean>;
    onRelay?: (from: string, relay: Relay) => Promise<boolean>;
    onChat?: (from: string, message: string, conversation?: string, about?: string) => Promise<DispatchedReply>;
    offers?: () => string[];
    onOffers?: (baseId: string, offers: string[]) => void;
    /** F-121-T09: what a base said it understands on the line (KAJI_FEATURES), first-hand from its heartbeat. */
    onFeatures?: (baseId: string, features: string[]) => void;
    /** F-215-T02: this base's own host usage, said in every heartbeat and on a signed `/kaji/usage` ask. */
    usage?: () => Promise<HostUsage>;
    pilots?: () => PilotOffer[];
    onPilots?: (baseId: string, pilots: PilotOffer[]) => void;
    operator?: () => SignedOperatorEntry | undefined;
    onOperator?: (baseId: string, entry: SignedOperatorEntry, bases: BaseEntry[]) => void;
    onVerdict?: (from: string, ask: VerdictAsk) => Promise<PeerVerdict | null>;
    onPendingApprovals?: (ids: string[]) => Promise<string[]>;
    onDecide?: (approvalId: string, decision: 'approve' | 'reject', from: string) => Promise<string>;
    onSortie?: (from: string, sortieId: string) => Promise<{ sortie: unknown; events: unknown[] } | null>;
    /** F-172-T03: a request that fails its signature check (not a clock skew) is an attack signal. */
    onAttack?: (detail: string) => void;
    /** F-107-T02: reachable peers reported first-hand by a base in its heartbeat (enrolled base IDs). */
    onReachable?: (baseId: string, peers: string[]) => void;
    /** F-062-T06: stores an encrypted backup copy from an enrolled base, if this base accepts copies from it. */
    onBackup?: (from: string, date: string, copy: Buffer) => Promise<'stored' | 'refused'>;
    /** F-121-T04: slices a part file another base sends (`POST /kaji/print`); the answer is signed back as is. */
    onPartTransfer?: (from: string, body: unknown) => Promise<{ status: number; value: unknown }>;
    /** F-121-T04: refuses a part transfer before its body is read (claimed sender, declared size). */
    admitPartTransfer?: (claimedFrom: string, declaredBytes: number) => { status: number; error: string } | undefined;
    /** F-087-T11: this base's printer for another base (`POST /kaji/printer`), read only; the answer is signed back. */
    onPrinterAsk?: (from: string) => Promise<{ status: number; value: unknown }>;
    /** F-087-T16: the main base passes on the owner's words to pause this base's print (`POST /kaji/printer/pause`). */
    onPrinterPause?: (from: string, body: unknown) => Promise<{ status: number; value: unknown }>;
    /** F-016-T04: applies an incremental coordinator replication batch on a standby base. */
    onReplicate?: (from: string, batch: ReplicationBatch) => Promise<ApplyReplicationBatchResult>;
    /** F-016-T20: one frame of a signed seed snapshot from the main, applied as this base's standby store. */
    onSeed?: (from: string, frame: string) => Promise<SeedReply>;
    /**
     * F-016-T20 review (#725): whether this base, still a standby, takes batches from `from` at `coordinatorEpoch`
     * although its registry already names a newer main (the relocation records reached it before the drain): only
     * the base named main at the epoch its standby store holds, for exactly that epoch.
     */
    standbyFeedFrom?: (from: string, coordinatorEpoch: number) => boolean;
    /** F-016-T06: handles standby-acked coordinator lease renewal on a standby base. */
    onLeaseRenew?: (from: string, req: LeaseRenewRequest) => Promise<LeaseRenewResult>;
    /** F-016-T05: synchronous coordinator authority check for coordinator-hosted endpoints. */
    checkCoordinatorAuthority?: () => ActiveCoordinatorCheckResult;
    /** F-016-T05: minimum seen coordinatorEpoch enforced on incoming coordinator-authenticated RPCs. */
    minCoordinatorEpoch?: () => number;
    /** F-016-T18 re-review: this base holds the coordinator standby store (said in epoch-push replies). */
    holdsStandby?: () => boolean;
    /** B-121-T02: the newest coordinator epoch this base ran or acked a lease at (said in epoch-push replies). */
    ranOrAckedEpoch?: () => number;
    /** F-135-T02: on a base that is not the main one, tell the owner when the main base goes silent and comes back. */
    watchMain?: MainWatchOptions;
    /** F-110-T05: common settings, pushed by the main base and pulled by a base that is behind. */
    settings?: CommonSettingsPort;
  }) {
    this.trust = options.trust;
    this.settings = options.settings;
    this.baseId = options.baseId;
    this.key = options.key;
    this.publicKey = options.publicKey;
    this.port = options.registry;
    this.log = options.log ?? ((l) => console.error(l));
    this.refused = refusalLog(this.log);
    this.channel = options.channel;
    this.onChannel = options.onChannel;
    this.dashboard = options.dashboard;
    this.onDashboard = options.onDashboard;
    this.health = options.health;
    this.alive = options.alive;
    this.onHealth = options.onHealth;
    this.onReachable = options.onReachable;
    this.onRelay = options.onRelay;
    this.onBackup = options.onBackup;
    this.onPartTransfer = options.onPartTransfer;
    this.admitPartTransfer = options.admitPartTransfer;
    this.onPrinterAsk = options.onPrinterAsk;
    this.onPrinterPause = options.onPrinterPause;
    this.onReplicate = options.onReplicate;
    this.onSeed = options.onSeed;
    this.standbyFeedFrom = options.standbyFeedFrom;
    this.onLeaseRenew = options.onLeaseRenew;
    this.checkCoordinatorAuthority = options.checkCoordinatorAuthority;
    this.minCoordinatorEpoch = options.minCoordinatorEpoch;
    this.holdsStandby = options.holdsStandby;
    this.watcher = options.watchMain ? new MainWatcher(options.watchMain) : undefined;
    this.ranOrAckedEpoch = options.ranOrAckedEpoch;
    this.onDecide = options.onDecide;
    this.onPendingApprovals = options.onPendingApprovals;
    this.onSortie = options.onSortie;
    this.onAttack = options.onAttack;
    this.onChat = options.onChat;
    this.offers = options.offers;
    this.onOffers = options.onOffers;
    this.onFeatures = options.onFeatures;
    this.usage = options.usage;
    this.pilotOffers = options.pilots;
    this.onPilots = options.onPilots;
    this.ownOperator = options.operator;
    this.onOperator = options.onOperator;
    this.onVerdict = options.onVerdict;
    if (options.worker)
      this.workers = new WorkerLink({
        trust: this.trust,
        id: this.baseId,
        key: this.key,
        registry: this.port,
        adapter: options.worker,
        linkLoad: this.linkLoad,
        offers: options.offers,
        onOffers: options.onOffers,
        onAttack: options.onAttack,
        log: this.log,
        address: (address) => {
          const { host, port } = endpoint(address);
          return `ws://${host}:${port}`;
        },
      });
  }
  private readonly channel: (() => ChannelState) | undefined;
  private readonly onChannel: ((baseId: string, channel: HeardChannel | null) => void) | undefined;
  private ownChannel() {
    try {
      return sanitizeChannel(this.channel?.());
    } catch {
      return undefined;
    }
  }
  private heardChannel(from: string, value: unknown) {
    const c = sanitizeChannel(value);
    this.onChannel?.(from, c ? { ...c, receivedAt: new Date().toISOString() } : null);
  }
  private readonly dashboard: (() => string | undefined) | undefined;
  private readonly onDashboard: ((baseId: string, origin: string | null) => void) | undefined;
  private ownDashboard() {
    try {
      return sanitizeDashboard(this.dashboard?.());
    } catch {
      return undefined;
    }
  }
  private heardDashboard(from: string, value: unknown) {
    // none said (an older base, or one that has just started and does not know its address yet): the last one stays
    if (value !== undefined) this.onDashboard?.(from, sanitizeDashboard(value) ?? null);
  }
  private readonly onVerdict: ((from: string, ask: VerdictAsk) => Promise<PeerVerdict | null>) | undefined;
  private readonly offers: (() => string[]) | undefined;
  private readonly onOffers: ((baseId: string, offers: string[]) => void) | undefined;
  private readonly onFeatures: ((baseId: string, features: string[]) => void) | undefined;
  private readonly pilotOffers: (() => PilotOffer[]) | undefined;
  private readonly onPilots: ((baseId: string, pilots: PilotOffer[]) => void) | undefined;
  private readonly ownOperator: (() => SignedOperatorEntry | undefined) | undefined;
  private readonly onOperator: ((baseId: string, entry: SignedOperatorEntry, bases: BaseEntry[]) => void) | undefined;
  private heardOperator(from: string, value: unknown, bases: BaseEntry[]) {
    if (value === undefined) return;
    const verified = verifyOperatorEntry(value, bases);
    if (verified && verified.body.baseId === from) this.onOperator?.(from, verified, bases);
  }
  private readonly onChat:
    ((from: string, message: string, conversation?: string, about?: string) => Promise<DispatchedReply>) | undefined;
  private readonly onPendingApprovals: ((ids: string[]) => Promise<string[]>) | undefined;
  private readonly onRelay: ((from: string, relay: Relay) => Promise<boolean>) | undefined;
  private readonly checkCoordinatorAuthority: (() => ActiveCoordinatorCheckResult) | undefined;
  private readonly minCoordinatorEpoch: (() => number) | undefined;
  private readonly holdsStandby: (() => boolean) | undefined;
  private readonly ranOrAckedEpoch: (() => number) | undefined;
  private staleEpochReply(
    headers: IncomingMessage['headers'],
    reply: (status: number, value: unknown) => void,
  ): boolean {
    const raw = headers['x-kaji-coordinator-epoch'];
    const minEpoch = this.minCoordinatorEpoch?.() ?? 0;
    if (raw === undefined && minEpoch <= 0) return false;
    const hdr = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : undefined;
    if (raw !== undefined && hdr === undefined) {
      reply(400, { error: 'invalid coordinator epoch header' });
      return true;
    }
    if (hdr !== undefined && hdr < minEpoch) {
      reply(409, { error: 'stale_coordinator_epoch', minCoordinatorEpoch: minEpoch });
      return true;
    }
    return false;
  }
  private coordinatorUnavailableReply(reply: (status: number, value: unknown) => void): boolean {
    const auth = this.checkCoordinatorAuthority?.();
    if (!auth || auth.ok) return false;
    reply(auth.reason === 'coordinator_not_active' ? 503 : 409, { error: auth.reason, detail: auth.detail });
    return true;
  }
  private readonly onBackup: ((from: string, date: string, copy: Buffer) => Promise<'stored' | 'refused'>) | undefined;
  private readonly onPartTransfer:
    ((from: string, body: unknown) => Promise<{ status: number; value: unknown }>) | undefined;
  private readonly admitPartTransfer:
    ((claimedFrom: string, declaredBytes: number) => { status: number; error: string } | undefined) | undefined;
  private readonly onPrinterAsk: ((from: string) => Promise<{ status: number; value: unknown }>) | undefined;
  private readonly onPrinterPause:
    ((from: string, body: unknown) => Promise<{ status: number; value: unknown }>) | undefined;
  private readonly onReplicate:
    ((from: string, batch: ReplicationBatch) => Promise<ApplyReplicationBatchResult>) | undefined;
  private readonly onSeed: ((from: string, frame: string) => Promise<SeedReply>) | undefined;
  private readonly standbyFeedFrom: ((from: string, coordinatorEpoch: number) => boolean) | undefined;
  /** F-016-T20: a coordinator stream request carries a lease that has not passed (beyond the clock skew). */
  private staleLeaseReply(
    headers: IncomingMessage['headers'],
    reply: (status: number, value: unknown) => void,
  ): boolean {
    const leaseExpiresAt = Number(headers['x-kaji-lease-expires-at']);
    if (Number.isFinite(leaseExpiresAt) && Date.now() - KAJI_CLOCK_SKEW_MS <= leaseExpiresAt) return false;
    reply(409, { error: 'stale_coordinator_lease' });
    return true;
  }
  private readonly onLeaseRenew: ((from: string, req: LeaseRenewRequest) => Promise<LeaseRenewResult>) | undefined;
  private readonly onDecide:
    ((approvalId: string, decision: 'approve' | 'reject', from: string) => Promise<string>) | undefined;
  private readonly onAttack: ((detail: string) => void) | undefined;
  private readonly onSortie:
    ((from: string, sortieId: string) => Promise<{ sortie: unknown; events: unknown[] } | null>) | undefined;
  private readonly health: (() => Promise<BaseHealth>) | undefined;
  private readonly alive: (() => Promise<boolean>) | undefined;
  private deliveryDown = false;
  private readonly onHealth: ((baseId: string, health: HeardHealth) => void) | undefined;
  private readonly onReachable: ((baseId: string, peers: string[]) => void) | undefined;
  /** F-107-T02: enrolled peer base IDs this base currently reaches. */
  private ownReachable(bases: readonly BaseEntry[]): string[] {
    return bases
      .filter((b) => b.status === 'enrolled' && b.baseId !== this.baseId && this.reachable.get(b.baseId) === true)
      .map((b) => b.baseId)
      .sort();
  }
  /** F-107-T02: validates a base's first-hand reachable-peers list against enrolled bases. */
  private heardReachable(from: string, value: unknown, bases: readonly BaseEntry[]) {
    if (!Array.isArray(value) || value.length > 64) return;
    const enrolled = new Set(bases.filter((b) => b.status === 'enrolled' && b.baseId !== from).map((b) => b.baseId));
    const clean = [...new Set(value.filter((id): id is string => typeof id === 'string' && enrolled.has(id)))].sort();
    this.onReachable?.(from, clean);
  }
  /** This base's health for a heartbeat; a check that fails is itself a degraded reason. Omitted when no check is wired. */
  private async own(): Promise<BaseHealth | undefined> {
    if (!this.health) return undefined;
    try {
      return sanitizeHealth(await this.health()) ?? { state: 'degraded', reasons: ['health report invalid'] };
    } catch {
      return { state: 'degraded', reasons: ['health check failed'] };
    }
  }
  /** Offers are first-hand too: what a base says it lets the main base run there. */
  private heardOffers(from: string, value: unknown) {
    if (value === undefined) return;
    const o = sanitizeOffers(value);
    if (o) this.onOffers?.(from, o);
  }
  /** F-121-T09: features are first-hand too; an older base sends none. */
  private heardFeatures(from: string, value: unknown) {
    const f = sanitizeFeatures(value);
    if (f) this.onFeatures?.(from, f);
  }
  private readonly usage: (() => Promise<HostUsage>) | undefined;
  private readonly usageHeard = new Map<string, HeardUsage>();
  private readonly usageDropped = new Set<string>();
  private readonly usageAskedAt = new Map<string, number>();
  private usagePanelAt = 0;
  private usageTimer?: NodeJS.Timeout;
  /** This base's host usage for a message; omitted when none is wired or the sample fails or is invalid. */
  private async ownUsage(): Promise<HostUsage | undefined> {
    if (!this.usage) return undefined;
    try {
      return sanitizeHostUsage(await this.usage());
    } catch {
      return undefined;
    }
  }
  /** F-215-T02: usage is first-hand: kept under the signed sender only, never for a third base; an invalid sample is dropped and logged once per base. */
  private heardUsage(from: string, value: unknown) {
    if (value === undefined) return;
    const usage = sanitizeHostUsage(value);
    if (!usage) {
      if (!this.usageDropped.has(from)) this.log(`Kaji: a usage sample from ${from} was invalid; dropped.`);
      this.usageDropped.add(from);
      return;
    }
    this.usageDropped.delete(from);
    this.usageHeard.set(from, { usage, receivedAt: new Date().toISOString() });
  }
  /** The last usage sample heard from each base, with when it arrived: an unreachable base keeps its last one. */
  peerUsage(): Record<string, HeardUsage> {
    return Object.fromEntries(this.usageHeard);
  }
  /**
   * F-215-T02, on the main base: a usage panel is open. Asks every other base now and then every 5 s (per base) until no
   * panel has asked for 15 s; nothing is asked of a base while no panel is open.
   */
  requestUsage(): void {
    this.usagePanelAt = Date.now();
    if (!this.usageTimer && !this.stopped) {
      this.usageTimer = setInterval(() => void this.pollUsage(), USAGE_ASK_MS);
      this.usageTimer.unref();
    }
    void this.pollUsage();
  }
  /** One ask round: stops the timer when no panel asked within 15 s; asks each base not asked in the last 5 s. */
  async pollUsage(now = Date.now()): Promise<void> {
    if (now - this.usagePanelAt > USAGE_PANEL_IDLE_MS || this.stopped) {
      if (this.usageTimer) clearInterval(this.usageTimer);
      this.usageTimer = undefined;
      return;
    }
    if ((await this.port.main?.()) !== this.baseId) return;
    const peers = (await this.bases()).filter((b) => b.status === 'enrolled' && b.publicKey !== this.publicKey);
    await Promise.all(
      peers.map(async (peer) => {
        const last = this.usageAskedAt.get(peer.baseId);
        if (last !== undefined && now - last < USAGE_ASK_MS) return;
        this.usageAskedAt.set(peer.baseId, now);
        try {
          const r = (await this.call(peer, 'POST', '/kaji/usage', {}, 3000)) as { usage?: unknown };
          this.heardUsage(peer.baseId, r.usage);
        } catch {
          // Unreachable or refused: the heartbeat marks reachability; the last sample stays, with its age.
        }
      }),
    );
  }
  /** Pilots offered by a base in its heartbeat (F-045-T01): first-hand only, validated against PilotOffer schema. */
  private heardPilots(from: string, value: unknown) {
    if (value === undefined) return;
    const p = sanitizePilotOffers(value);
    if (p) this.onPilots?.(from, p);
  }
  /** Health is first-hand only: taken from the peer's own signed message, never relayed for a third base. */
  private heard(from: string, value: unknown) {
    const h = sanitizeHealth(value);
    if (h) this.onHealth?.(from, { ...h, at: new Date().toISOString() });
  }
  /** This base as the registry knows it (by its own public key), if enrolled and not revoked. */
  private async me(): Promise<BaseEntry | undefined> {
    return (await this.bases()).find((b) => b.publicKey === this.publicKey && b.status === 'enrolled');
  }
  async start(everyMs = HEARTBEAT_MS): Promise<void> {
    this.stopped = false;
    this.workers?.start();
    const tick = async () => {
      if (this.stopped || this.ticking) return;
      this.ticking = true;
      try {
        await this.listen();
        if (!this.stopped) await this.heartbeat();
      } catch (e) {
        this.refused('Kaji', e, 'heartbeat failed');
      } finally {
        this.ticking = false;
      }
    };
    this.every = everyMs;
    await tick();
    if (!this.stopped)
      this.timer = setInterval(() => {
        void tick();
      }, everyMs);
  }
  /** Stops the heartbeat and the listener. Open connections are closed first: a server only finishes closing when none is
     left, and a peer's keep-alive connection could otherwise hold the stop (and a service shutdown) forever. A tick already
     under way when stop() runs (looking up this base's address) must not open a listener or set a timer afterwards:
     either would keep the process alive with nothing left to close it (B-001). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = undefined;
    await this.workers?.stop();
    await this.closeServer();
    this.listening = undefined;
  }
  private async closeServer(): Promise<void> {
    this.workers?.dropIncoming();
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  }
  /** Listens on the enrolled address only; retried on every tick (Tailscale may come up later, the address may change). */
  private async listen(): Promise<void> {
    const me = await this.me();
    if (this.stopped) return;
    if (!me) {
      if (!this.listening) this.log('Kaji: this base is not enrolled yet (kaji list); not listening.');
      return;
    }
    if (this.listening === me.address) return;
    await this.closeServer();
    const { host, port } = endpoint(me.address);
    const server = createServer((req, res) => {
      void this.serve(req, res.writeHead.bind(res), (body) => res.end(body), res.setHeader.bind(res));
    });
    this.workers?.attach(server);
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(port, host, () => {
        server.off('error', fail);
        done();
      });
    });
    if (this.stopped) {
      await new Promise<void>((done) => server.close(() => done()));
      return;
    }
    this.server = server;
    this.listening = me.address;
    this.log(`Kaji: listening on ${host}:${port} as ${this.baseId}.`);
  }
  private async serve(
    req: IncomingMessage,
    writeHead: (s: number, h?: Record<string, string>) => unknown,
    end: (b: string) => void,
    setHeader: (k: string, v: string) => unknown,
  ): Promise<void> {
    let fromBase: string | undefined;
    let reqBytes = 0;
    const reply = (status: number, value: unknown) => {
      const body = JSON.stringify(value);
      if (fromBase) this.linkLoad.recordInbound(fromBase, reqBytes, Buffer.byteLength(body));
      const h = signedHeaders(
        this.baseId,
        this.key,
        'res',
        req.method ?? '',
        req.url ?? '',
        body,
        undefined,
        this.trust?.required ? this.trust.root : undefined,
        typeof req.headers['x-kaji-nonce'] === 'string' ? req.headers['x-kaji-nonce'] : undefined,
      );
      for (const [k, v] of Object.entries(h)) setHeader(k, v);
      writeHead(status, { 'content-type': 'application/json' });
      end(body);
    };
    try {
      // F-121-T04: a part transfer too large, from a base not accepted, or while the slicer lane is full is refused
      // before its body is read.
      if (req.method === 'POST' && req.url === '/kaji/print') {
        const declared = Number(req.headers['content-length'] ?? 0);
        if (!Number.isFinite(declared) || declared > MAX_PART_TRANSFER_BODY) {
          reply(413, { error: 'part transfer too large' });
          return;
        }
        const claimed = req.headers['x-kaji-base'];
        const refusal = this.admitPartTransfer
          ? this.admitPartTransfer(typeof claimed === 'string' ? claimed : '', declared)
          : this.onPartTransfer
            ? undefined
            : { status: 403, error: 'this base does not slice parts' };
        if (refusal) {
          reply(refusal.status, { error: refusal.error });
          return;
        }
      }
      let body = '';
      const limit =
        req.method === 'POST' &&
        (req.url === '/kaji/backup' || req.url === '/kaji/replicate' || req.url === '/kaji/standby/seed')
          ? MAX_BACKUP_BODY
          : req.method === 'POST' && req.url === '/kaji/print'
            ? MAX_PART_TRANSFER_BODY
            : MAX_BODY;
      for await (const chunk of req) {
        body += chunk;
        if (body.length > limit) throw new Error('too large');
      }
      reqBytes = Buffer.byteLength(body);
      const bases = await this.bases();
      let from: string;
      try {
        from = verifySigned(
          req.headers as Record<string, string>,
          'req',
          req.method ?? '',
          req.url ?? '',
          body,
          bases,
          this.nonces,
          undefined,
          this.trust,
        );
      } catch (e) {
        const why = e instanceof Error ? e.message : 'invalid';
        // Only what no enrolled base sends by mistake: no signature, a bad one, a replay. A drifting clock, an unknown or
        // revoked base still heartbeating, a root rotation in progress and a full replay cache are faults, not attacks.
        if (why === 'unsigned' || why === 'bad signature' || why === 'replayed') {
          const claimed = String(req.headers['x-kaji-base'] ?? 'no base').slice(0, 40);
          this.onAttack?.(`${claimed} ${(req.url ?? '').slice(0, 60)}: ${why}`);
        }
        throw e;
      }
      fromBase = from;
      if (req.method === 'POST' && req.url === '/kaji/heartbeat') {
        // F-135-T03: a base whose reminder delivery hangs answers no heartbeat: its watcher hears it as silent.
        if (this.alive && !(await this.alive())) {
          reply(503, { error: 'reminder delivery not answering' });
          return;
        }
        const hb = JSON.parse(body) as {
          seen?: Record<string, string>;
          health?: unknown;
          offers?: unknown;
          features?: unknown;
          pilots?: unknown;
          channel?: unknown;
          dashboard?: unknown;
          operator?: unknown;
          reachable?: unknown;
          usage?: unknown;
        };
        const now = new Date().toISOString();
        await this.port.seen({ ...sanitizeSeen(hb.seen, bases), [from]: now, [this.baseId]: now });
        this.heard(from, hb.health);
        this.heardOffers(from, hb.offers);
        this.heardFeatures(from, hb.features);
        this.heardPilots(from, hb.pilots);
        this.heardChannel(from, hb.channel);
        this.heardDashboard(from, hb.dashboard);
        this.heardOperator(from, hb.operator, bases);
        this.heardReachable(from, hb.reachable, bases);
        this.heardUsage(from, hb.usage);
        const health = await this.own();
        const usage = await this.ownUsage();
        const offers = this.offers?.();
        const pilots = this.pilotOffers?.();
        const channel = this.ownChannel();
        const dashboard = this.ownDashboard();
        const operator = this.ownOperator?.();
        const reachable = this.ownReachable(bases);
        this.onReachable?.(this.baseId, reachable);
        const settings = this.settings?.head();
        reply(200, {
          head: head(await this.port.records()),
          seen: await this.port.lastSeen(),
          reachable,
          features: KAJI_FEATURES,
          ...(settings ? { settings } : {}),
          ...(health ? { health } : {}),
          ...(usage ? { usage } : {}),
          ...(offers ? { offers } : {}),
          ...(pilots ? { pilots } : {}),
          ...(channel ? { channel } : {}),
          ...(dashboard ? { dashboard } : {}),
          ...(operator ? { operator } : {}),
        });
        return;
      }
      // F-215-T02: the main base asks for this base's usage now (a usage panel is open there). Only this base's own.
      if (req.method === 'POST' && req.url === '/kaji/usage') {
        if ((await this.port.main?.()) !== from || !this.usage) {
          reply(403, { error: 'only the main base asks for usage here' });
          return;
        }
        const usage = await this.ownUsage();
        if (!usage) {
          reply(503, { error: 'usage unavailable' });
          return;
        }
        reply(200, { usage });
        return;
      }
      // F-110-T05: a common settings record. Pushed only by the main base; anyone may pull the one held here, since the
      // record carries the main base's own signature and every base checks it again on receipt.
      if (req.url === '/kaji/settings' && (req.method === 'POST' || req.method === 'GET')) {
        if (!this.settings) {
          reply(404, { error: 'this base takes no common settings' });
          return;
        }
        if (req.method === 'GET') {
          reply(200, { record: this.settings.record() ?? null });
          return;
        }
        let record: unknown;
        try {
          record = JSON.parse(body);
        } catch {
          reply(400, { error: 'malformed' });
          return;
        }
        try {
          reply(200, { outcome: await this.settings.receive(record, from) });
        } catch (e) {
          if (!(e instanceof Error) || e.name !== 'CommonSettingsRefused') throw e;
          const refusal = e as CommonSettingsRefused;
          this.log(`Kaji: common settings from ${from} refused (${refusal.message}).`);
          reply(refusal.status, { error: refusal.code });
        }
        return;
      }
      if (req.method === 'GET' && req.url === '/kaji/registry') {
        reply(200, { records: await this.port.records() });
        return;
      }
      // F-036 phase 2. Only the main base shows what the others relay; only a decision from the main base is applied here.
      // F-062-T06: an encrypted backup copy from an enrolled base. Stored only when this base accepts that sender.
      if (req.method === 'POST' && req.url === '/kaji/backup') {
        const b = JSON.parse(body) as { date?: unknown; copy?: unknown };
        if (typeof b.date !== 'string' || typeof b.copy !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.copy)) {
          reply(400, { error: 'invalid backup copy' });
          return;
        }
        const outcome = this.onBackup ? await this.onBackup(from, b.date, Buffer.from(b.copy, 'base64')) : 'refused';
        reply(outcome === 'stored' ? 200 : 403, outcome === 'stored' ? { stored: true } : { error: 'not accepted' });
        return;
      }
      // F-121-T04: a part to slice here, from a base this base accepts (print-transfer.ts checks it all).
      if (req.method === 'POST' && req.url === '/kaji/print') {
        const answer = this.onPartTransfer
          ? await this.onPartTransfer(from, JSON.parse(body))
          : { status: 403, value: { error: 'this base does not slice parts' } };
        reply(answer.status, answer.value);
        return;
      }
      // F-087-T11: how this base's printer is, for a base it prints for.
      if (req.method === 'POST' && req.url === '/kaji/printer') {
        const answer = this.onPrinterAsk
          ? await this.onPrinterAsk(from)
          : { status: 403, value: { error: 'this base has no printer to show' } };
        reply(answer.status, answer.value);
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/printer/pause') {
        const answer = this.onPrinterPause
          ? await this.onPrinterPause(from, JSON.parse(body))
          : { status: 403, value: { error: 'this base has no printer to pause' } };
        reply(answer.status, answer.value);
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/relay') {
        const relay = sanitizeRelay(JSON.parse(body));
        if (!relay) {
          reply(400, { error: 'invalid relay' });
          return;
        }
        if ((await this.port.main?.()) !== this.baseId || !this.onRelay) {
          reply(409, { error: 'not the main base' });
          return;
        }
        if (this.coordinatorUnavailableReply(reply) || this.staleEpochReply(req.headers, reply)) return;
        reply(200, { delivered: await this.onRelay(from, relay) });
        return;
      }
      // F-036 dispatch: a request asked on another base, answered by the main base's Misato.
      if (req.method === 'POST' && req.url === '/kaji/chat') {
        const c = JSON.parse(body) as { message?: unknown; conversation?: unknown; about?: unknown };
        if (
          typeof c.message !== 'string' ||
          !c.message.trim() ||
          c.message.length > 4000 ||
          (c.conversation !== undefined && !validChatConversation(c.conversation)) ||
          (c.about !== undefined && !validPage(c.about))
        ) {
          reply(400, { error: 'invalid request' });
          return;
        }
        if ((await this.port.main?.()) !== this.baseId || !this.onChat) {
          reply(409, { error: 'not the main base' });
          return;
        }
        if (this.coordinatorUnavailableReply(reply) || this.staleEpochReply(req.headers, reply)) return;
        reply(200, await this.onChat(from, c.message, c.conversation, c.about));
        return;
      }
      // F-036 phase 2: the main base asks this base's Casper for a vote on one of its actions (veto-only there).
      if (req.method === 'POST' && req.url === '/kaji/verdict') {
        const a = JSON.parse(body) as { request?: unknown; tool?: unknown; args?: unknown; effect?: unknown };
        if (
          typeof a.request !== 'string' ||
          a.request.length > 4000 ||
          typeof a.tool !== 'string' ||
          !OFFER_NAME.test(a.tool) ||
          !a.args ||
          typeof a.args !== 'object' ||
          Array.isArray(a.args) ||
          typeof a.effect !== 'string'
        ) {
          reply(400, { error: 'invalid ask' });
          return;
        }
        if ((await this.port.main?.()) !== from || !this.onVerdict) {
          reply(403, { error: 'only the main base asks for votes here' });
          return;
        }
        if (this.staleEpochReply(req.headers, reply)) return;
        reply(200, {
          verdict: await this.onVerdict(from, {
            request: a.request,
            tool: a.tool,
            args: a.args as Record<string, unknown>,
            effect: a.effect,
          }),
        });
        return;
      }
      // F-036 slice 3b: one action the main base asks this base to run (only the main base may ask; this base's gate decides).
      if (req.method === 'POST' && req.url === '/kaji/run') {
        reply((await this.port.main?.()) === from ? 409 : 403, {
          error: 'Execution requires the negotiated worker protocol; nothing ran.',
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/approvals/pending') {
        const value = JSON.parse(body) as { ids?: unknown };
        if (
          !Array.isArray(value.ids) ||
          value.ids.length > 200 ||
          new Set(value.ids).size !== value.ids.length ||
          !value.ids.every((id) => typeof id === 'string' && UUID.test(id))
        ) {
          reply(400, { error: 'invalid approval IDs' });
          return;
        }
        if ((await this.port.main?.()) !== from || !this.onPendingApprovals) {
          reply(403, { error: 'only the main base checks cards here' });
          return;
        }
        reply(200, { ids: await this.onPendingApprovals(value.ids) });
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/replicate') {
        const epochHdr = Number(req.headers['x-kaji-coordinator-epoch']);
        const batch = JSON.parse(body) as ReplicationBatch;
        const fromMain = (await this.port.main?.()) === from;
        // F-016-T20 review (#725): the old main's final batches still reach a standby that already holds the
        // relocation records, for the epoch its store holds only.
        const feed = !fromMain && this.standbyFeedFrom?.(from, batch.coordinatorEpoch) === true;
        if ((!fromMain && !feed) || !this.onReplicate) {
          reply(403, { error: 'only the main base replicates here' });
          return;
        }
        // F-016-T20: never a batch from an older epoch than this base holds (the feed is bound to its store's epoch).
        if (!feed && this.staleEpochReply(req.headers, reply)) return;
        if (!Number.isInteger(epochHdr) || epochHdr < 1 || epochHdr !== batch.coordinatorEpoch) {
          reply(409, { error: 'stale_coordinator_lease' });
          return;
        }
        if (this.staleLeaseReply(req.headers, reply)) return;
        const result = await this.onReplicate(from, batch);
        reply(result.ok ? 200 : result.reason === 'need_resync' ? 409 : 400, result);
        return;
      }
      // F-016-T20: a seed snapshot frame from the main (its signature, root and epoch are verified on import).
      // A seed carries state, not authority, so it needs no live lease: a promoted main seeds its first standby
      // before any base acks its lease (only a standby store acks).
      if (req.method === 'POST' && req.url === '/kaji/standby/seed') {
        if ((await this.port.main?.()) !== from || !this.onSeed) {
          reply(403, { error: 'only the main base seeds a standby here' });
          return;
        }
        if (this.staleEpochReply(req.headers, reply)) return;
        const result = await this.onSeed(from, body);
        reply(result.ok ? 200 : 409, result);
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/decide') {
        const d = JSON.parse(body) as { approvalId?: unknown; decision?: unknown };
        if (
          typeof d.approvalId !== 'string' ||
          !UUID.test(d.approvalId) ||
          (d.decision !== 'approve' && d.decision !== 'reject')
        ) {
          reply(400, { error: 'invalid decision' });
          return;
        }
        if ((await this.port.main?.()) !== from || !this.onDecide) {
          reply(403, { error: 'only the main base decides here' });
          return;
        }
        if (this.staleEpochReply(req.headers, reply)) return;
        try {
          reply(200, { outcome: await this.onDecide(d.approvalId, d.decision, from) });
        } catch (e) {
          // F-249-T05: refused with a reason for the owner; the card keeps waiting.
          if (!(e instanceof RpcFault) || e.code !== REFUSED_BEFORE_GATE) throw e;
          reply(409, { error: e.message });
        }
        return;
      }
      // F-016-T18: any enrolled base pushes owner-signed records (a new main, a revoke). Each is verified against the
      // root before it is kept; the reply names the newest coordinator epoch this base now holds and (B-121-T02) the
      // newest it ran or acked a lease at. A push with no records commits nothing: `kaji promote` probes with one.
      if (req.method === 'POST' && req.url === '/kaji/epoch-push') {
        const parsed = JSON.parse(body) as { records?: unknown };
        if (!Array.isArray(parsed.records) || parsed.records.length > MAX_EPOCH_PUSH_RECORDS) {
          reply(400, { error: 'invalid epoch push' });
          return;
        }
        await this.port.add(parsed.records as SignedRecord[]);
        reply(200, {
          baseId: this.baseId,
          maxSeenCoordinatorEpoch: maxMainEpoch(await this.port.records()),
          standby: this.holdsStandby?.() === true,
          ...(this.ranOrAckedEpoch ? { ranOrAckedEpoch: this.ranOrAckedEpoch() } : {}),
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/lease/renew') {
        if (!this.onLeaseRenew) {
          reply(403, { error: 'only the main base may renew its lease' });
          return;
        }
        const parsed = JSON.parse(body) as Partial<LeaseRenewRequest>;
        if (
          typeof parsed.coordinatorEpoch !== 'number' ||
          !Number.isSafeInteger(parsed.coordinatorEpoch) ||
          parsed.coordinatorEpoch < 1 ||
          typeof parsed.leaseSeq !== 'number' ||
          !Number.isSafeInteger(parsed.leaseSeq) ||
          parsed.leaseSeq < 1
        ) {
          reply(400, { error: 'invalid lease renewal request' });
          return;
        }
        const epochHdr = Number(req.headers['x-kaji-coordinator-epoch']);
        if (!Number.isSafeInteger(epochHdr) || epochHdr !== parsed.coordinatorEpoch) {
          reply(400, { error: 'mismatched coordinator epoch header' });
          return;
        }
        if ((await this.port.main?.()) !== from) {
          // F-016-T16 review: a base holding a newer owner-signed main answers with that epoch (a signed reply),
          // so the old main fences at once; a base that merely lags answers 403 and fences nobody.
          const maxSeen = maxMainEpoch(await this.port.records());
          if (maxSeen > parsed.coordinatorEpoch)
            reply(409, {
              ok: false,
              reason: 'stale_coordinator_epoch',
              maxSeenCoordinatorEpoch: maxSeen,
              error: `This base holds a main record at coordinator epoch ${maxSeen}.`,
            } satisfies LeaseRenewResult);
          else reply(403, { error: 'only the main base may renew its lease' });
          return;
        }
        const result = await this.onLeaseRenew(from, {
          coordinatorEpoch: parsed.coordinatorEpoch,
          leaseSeq: parsed.leaseSeq,
        });
        reply(result.ok ? 200 : 409, result);
        return;
      }
      if (req.method === 'POST' && req.url === '/kaji/sortie') {
        const s = JSON.parse(body) as { sortieId?: unknown };
        if (typeof s.sortieId !== 'string' || !UUID.test(s.sortieId)) {
          reply(400, { error: 'invalid sortie ID' });
          return;
        }
        if (!this.onSortie) {
          reply(503, { error: 'sortie inspection unavailable' });
          return;
        }
        const found = await this.onSortie(from, s.sortieId);
        if (!found) {
          reply(404, { error: 'No sortie with that ID.' });
          return;
        }
        reply(200, found);
        return;
      }
      reply(404, { error: 'unknown' });
    } catch (e) {
      this.log(`Kaji: refused a request (${e instanceof Error ? e.message : 'invalid'}).`);
      reply(403, { error: 'refused' });
    }
  }
  /** This base's signed request headers; the reply is checked against their nonce (B-125). */
  private signRequest(method: string, path: string, body: string): Record<string, string> {
    return signedHeaders(
      this.baseId,
      this.key,
      'req',
      method,
      path,
      body,
      undefined,
      this.trust?.required ? this.trust.root : undefined,
    );
  }
  /** Signed request to one peer; the reply must be signed by that same peer. */
  private async call(
    peer: BaseEntry,
    method: 'GET' | 'POST',
    path: string,
    value?: unknown,
    timeoutMs = 8000,
  ): Promise<unknown> {
    const body = value === undefined ? '' : JSON.stringify(value);
    const { host, port } = endpoint(peer.address);
    const done = this.linkLoad.trackOutboundStart(peer.baseId, Buffer.byteLength(body));
    let bytesIn = 0;
    try {
      const signed = this.signRequest(method, path, body);
      const res = await send(
        host,
        port,
        method,
        path,
        {
          'content-type': 'application/json',
          ...signed,
        },
        method === 'POST' ? body : undefined,
        timeoutMs,
      );
      const text = res.text;
      bytesIn = Buffer.byteLength(text);
      const headers = res.headers;
      const from = verifySigned(
        headers,
        'res',
        method,
        path,
        text,
        await this.bases(),
        this.nonces,
        undefined,
        this.trust,
        signed['x-kaji-nonce'],
      );
      if (from !== peer.baseId) throw new Error(`${peer.baseId} answered as ${from}`);
      if (!res.ok)
        throw Object.assign(new Error(`${peer.baseId} refused (${res.status})`), { status: res.status, text });
      return JSON.parse(text);
    } finally {
      done(bytesIn);
    }
  }
  /**
   * F-062-T06: sends an encrypted backup copy to an enrolled peer. Rejects with code EREFUSED (and the HTTP status) when
   * the peer answered no, or EUNREACHABLE when it could not be reached or did not answer.
   */
  async sendBackup(peerId: string, date: string, copy: Buffer): Promise<void> {
    const peer = (await this.bases()).find((b) => b.baseId === peerId && b.status === 'enrolled');
    if (!peer) throw Object.assign(new Error(`${peerId} is not an enrolled base`), { code: 'EREFUSED', status: 404 });
    try {
      const r = (await this.call(
        peer,
        'POST',
        '/kaji/backup',
        { date, copy: copy.toString('base64') },
        BACKUP_TIMEOUT_MS,
      )) as { stored?: unknown };
      if (r.stored !== true) throw Object.assign(new Error('not stored'), { code: 'EREFUSED', status: 200 });
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'EREFUSED') throw e;
      const status = e instanceof Error ? /refused \((\d+)\)$/.exec(e.message)?.[1] : undefined;
      throw Object.assign(new Error('backup copy not delivered'), {
        code: status ? 'EREFUSED' : 'EUNREACHABLE',
        ...(status ? { status: Number(status) } : {}),
      });
    }
  }
  /**
   * F-121-T04: sends a part message to the slicing base and resolves with its signed answer. Rejects with code EREFUSED
   * (the HTTP status and the base's own reason as the message) or EUNREACHABLE.
   */
  sendPartTransfer(peerId: string, message: unknown): Promise<unknown> {
    return this.askPeer(peerId, '/kaji/print', message, PART_TIMEOUT_MS);
  }
  /** F-087-T11: asks the base with the printer how it is; rejects as sendPartTransfer does. */
  askPrinter(peerId: string): Promise<unknown> {
    return this.askPeer(peerId, '/kaji/printer', {}, PRINTER_TIMEOUT_MS);
  }
  /** F-087-T16: passes the owner's words to the base with the printer, once; rejects as sendPartTransfer does. */
  pausePrinter(peerId: string, words: string, id: string): Promise<unknown> {
    return this.askPeer(peerId, '/kaji/printer/pause', { words, id }, PAUSE_TIMEOUT_MS);
  }
  private async askPeer(peerId: string, path: string, message: unknown, timeoutMs: number): Promise<unknown> {
    const peer = (await this.bases()).find((b) => b.baseId === peerId && b.status === 'enrolled');
    if (!peer) throw Object.assign(new Error(`${peerId} is not an enrolled base`), { code: 'EREFUSED', status: 404 });
    try {
      return await this.call(peer, 'POST', path, message, timeoutMs);
    } catch (e) {
      const refused = e as { status?: unknown; text?: unknown };
      if (typeof refused.status !== 'number') throw Object.assign(new Error('not delivered'), { code: 'EUNREACHABLE' });
      throw this.refusal(refused);
    }
  }
  /** The error of an answer that said no: the base's own reason, else its status. */
  private refusal({ status, text }: { status?: unknown; text?: unknown }): Error {
    let reason = `refused (${status})`;
    try {
      const { error } = JSON.parse(String(text)) as { error?: unknown };
      if (typeof error === 'string' && error) reason = error.slice(0, 500);
    } catch {
      /* the status is the reason */
    }
    return Object.assign(new Error(reason), { code: 'EREFUSED', status });
  }
  /** Sends a relay to the main base (F-036 phase 2); false when there is none, it is this base, or it cannot be reached. */
  async relay(relay: Relay): Promise<boolean> {
    const main = await this.port.main?.();
    if (!main || main === this.baseId) return false;
    const peer = (await this.bases()).find((b) => b.baseId === main && b.status === 'enrolled');
    if (!peer) return false;
    try {
      return ((await this.call(peer, 'POST', '/kaji/relay', relay)) as { delivered?: boolean }).delivered === true;
    } catch (e) {
      this.log(`Kaji: relay to ${main} failed (${e instanceof Error ? e.message : 'error'}).`);
      return false;
    }
  }
  /** Sends a request to the main base's Misato (F-036 dispatch). undefined only when it was never sent (no main base, it is
     this base, or it cannot be reached), so the caller may answer locally; once sent, a slow or failed answer is reported,
     never run a second time here. */
  async chat(
    message: string,
    conversation: string | undefined,
    timeoutMs: number,
    about?: string,
  ): Promise<DispatchedReply | undefined> {
    const main = await this.port.main?.();
    if (!main || main === this.baseId) return undefined;
    const peer = (await this.bases()).find((b) => b.baseId === main && b.status === 'enrolled');
    if (!peer) return undefined;
    try {
      const answer = (await this.call(
        peer,
        'POST',
        '/kaji/chat',
        { message, ...(conversation ? { conversation } : {}), ...(about ? { about } : {}) },
        timeoutMs,
      )) as DispatchedReply;
      delete answer.refused;
      return answer;
    } catch (e) {
      const text = e instanceof Error ? e.message : 'error';
      // Never sent: the connection itself failed. Anything later (a reset, a timeout) may have reached Misato already.
      const code = (e as { cause?: { code?: string } }).cause?.code;
      if (
        code &&
        ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
      )
        return undefined;
      // B-021: a 400/401/403/409 is checked before /kaji/chat runs anything there: a definite refusal, not an unknown outcome.
      if (/refused \((400|401|403|409)\)/.test(text))
        return {
          sortieId: '',
          error: `${main} refused the request (${text}); nothing ran there.`,
          refused: true,
          steps: [],
          waiting: [],
        };
      return {
        sortieId: '',
        error: `${main} did not answer (${text}); it may still be working on it, so the request was not repeated here.`,
        steps: [],
        waiting: [],
      };
    }
  }
  /** Sends one action to a base (F-036 slice 3b). reached:false means it never got there (send again later, same id);
     refused carries that base's reason (it does not offer it, or it is not this base's to ask). */
  async run(
    baseId: string,
    item: RunItem,
    timeoutMs: number,
    dispatching: () => Promise<void> = async () => {},
  ): Promise<{ reached: boolean; result?: unknown; refused?: string }> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) return { reached: true, refused: `${baseId} is not an enrolled base` };
    if (!this.workers?.connected(baseId) || !item.sequence)
      return { reached: false, refused: 'Waiting for a negotiated durable worker channel.' };
    try {
      await dispatching();
      const result = await this.workers.run(baseId, item, timeoutMs);
      return result && typeof result === 'object' && (result as { retry?: unknown }).retry === true
        ? { reached: false }
        : { reached: true, result };
    } catch (e) {
      const text = e instanceof Error ? e.message : 'error';
      const code = (e as { cause?: { code?: string } }).cause?.code;
      if (/refused \((400|403|409)\)/.test(text)) return { reached: true, refused: text };
      return { reached: false, ...(code ? { refused: code } : {}) };
    }
  }
  async cancel(baseId: string, id: string, reason: string): Promise<{ status: string; result?: unknown }> {
    if (!this.workers) throw new Error('No worker channel configured.');
    return this.workers.cancel(baseId, id, reason);
  }
  /** Asks one base's Casper for a vote; anything but a well-formed vote in time is an abstain, so a slow base never blocks. */
  async verdict(baseId: string, ask: VerdictAsk, timeoutMs: number): Promise<PeerVerdict> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) return { vote: 'abstain', reason: 'not an enrolled base' };
    try {
      const v = sanitizeVerdict(
        (
          (await this.call(
            peer,
            'POST',
            '/kaji/verdict',
            { ...ask, request: wordsIfLong(ask.request) },
            timeoutMs,
          )) as { verdict?: unknown }
        ).verdict,
      );
      return v ?? { vote: 'abstain', reason: 'no verdict (no local model there, or an unreadable answer)' };
    } catch (e) {
      return {
        vote: 'abstain',
        reason:
          e instanceof Error && /timeout|aborted/i.test(e.message) ? 'did not answer in time' : 'could not be reached',
      };
    }
  }
  /** A coordinator stream request (replicate, seed): epoch, fence and lease headers, a signed body and reply. */
  private async coordinatorPost(
    baseId: string,
    path: string,
    body: string,
    coordinator: { epoch: number; fence?: number; leaseExpiresAt: number },
    timeoutMs: number,
  ): Promise<{ status: number; text: string }> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) throw new Error(`Base ${baseId} is not enrolled.`);
    const { host, port } = endpoint(peer.address);
    const signed = this.signRequest('POST', path, body);
    const res = await send(
      host,
      port,
      'POST',
      path,
      {
        'content-type': 'application/json',
        'x-kaji-coordinator-epoch': String(coordinator.epoch),
        ...(coordinator.fence !== undefined ? { 'x-kaji-coordinator-fence': String(coordinator.fence) } : {}),
        'x-kaji-lease-expires-at': String(coordinator.leaseExpiresAt),
        ...signed,
      },
      body,
      timeoutMs,
    );
    const replyFrom = verifySigned(
      res.headers,
      'res',
      'POST',
      path,
      res.text,
      [peer],
      this.nonces,
      undefined,
      this.trust,
      signed['x-kaji-nonce'],
    );
    if (replyFrom !== peer.baseId) throw new Error(`Unexpected base answered ${path}.`);
    return res;
  }
  /** Ships an incremental coordinator replication batch to an enrolled standby base (F-016-T04). */
  async replicate(
    baseId: string,
    batch: ReplicationBatch,
    leaseExpiresAt: number,
  ): Promise<ApplyReplicationBatchResult> {
    const res = await this.coordinatorPost(
      baseId,
      '/kaji/replicate',
      JSON.stringify(batch),
      { epoch: batch.coordinatorEpoch, fence: batch.coordinatorFence, leaseExpiresAt },
      10000,
    );
    if (res.status === 200) {
      return JSON.parse(res.text) as ApplyReplicationBatchResult;
    }
    // The standby's own answer (a gap, another epoch, no standby store, an invalid batch) is a result the
    // shipper acts on (F-016-T20); a refusal by the line (not main, stale epoch or lease) is an error.
    if (res.status === 409 || res.status === 400) {
      const parsed = JSON.parse(res.text) as ApplyReplicationBatchResult & { reason?: string; error?: string };
      if (parsed.ok === false && ['need_resync', 'not_standby', 'invalid_batch', 'busy'].includes(parsed.reason))
        return parsed;
    }
    throw new Error(`${baseId} refused (${res.status}): ${res.text}`);
  }
  /** F-016-T20: sends one frame of a signed seed snapshot to the standby base. */
  async seedStandby(
    baseId: string,
    frame: Buffer,
    coordinatorEpoch: number,
    leaseExpiresAt: number,
  ): Promise<SeedReply> {
    const res = await this.coordinatorPost(
      baseId,
      '/kaji/standby/seed',
      frame.toString('utf8'),
      { epoch: coordinatorEpoch, leaseExpiresAt },
      BACKUP_TIMEOUT_MS,
    );
    const parsed = JSON.parse(res.text) as SeedReply & { error?: string };
    if (res.status === 200 || (res.status === 409 && 'ok' in parsed)) return parsed;
    throw new Error(`${baseId} refused (${res.status}): ${res.text}`);
  }
  /**
   * F-016-T18: pushes owner-signed records to a base; returns the coordinator epoch it holds afterwards and, when
   * the base reports it (B-121-T02; an older NERV does not), the newest epoch it ran or acked a lease at.
   */
  async pushEpoch(baseId: string, records: SignedRecord[]): Promise<EpochPushReply> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) throw new Error(`Base ${baseId} is not enrolled.`);
    const body = JSON.stringify({ records });
    const { host, port } = endpoint(peer.address);
    const path = '/kaji/epoch-push';
    const signed = this.signRequest('POST', path, body);
    const res = await send(
      host,
      port,
      'POST',
      path,
      {
        'content-type': 'application/json',
        ...signed,
      },
      body,
      5000,
    );
    const replyFrom = verifySigned(
      res.headers,
      'res',
      'POST',
      path,
      res.text,
      [peer],
      this.nonces,
      undefined,
      this.trust,
      signed['x-kaji-nonce'],
    );
    if (replyFrom !== peer.baseId) throw new Error('Unexpected base answered the epoch push.');
    if (res.status !== 200) throw new Error(`${peer.baseId} refused (${res.status}): ${res.text}`);
    const reply = JSON.parse(res.text) as {
      baseId?: unknown;
      maxSeenCoordinatorEpoch?: unknown;
      standby?: unknown;
      ranOrAckedEpoch?: unknown;
    };
    if (
      reply.baseId !== peer.baseId ||
      !Number.isSafeInteger(reply.maxSeenCoordinatorEpoch) ||
      (reply.ranOrAckedEpoch !== undefined &&
        (!Number.isSafeInteger(reply.ranOrAckedEpoch) || (reply.ranOrAckedEpoch as number) < 0))
    )
      throw new Error('Invalid epoch push reply.');
    return {
      maxSeenCoordinatorEpoch: reply.maxSeenCoordinatorEpoch as number,
      standby: reply.standby === true,
      ...(reply.ranOrAckedEpoch !== undefined ? { ranOrAckedEpoch: reply.ranOrAckedEpoch as number } : {}),
    };
  }
  /** F-016-T06: requests a standby-acked lease renewal for the active coordinator. */
  async renewLease(baseId: string, req: LeaseRenewRequest): Promise<LeaseRenewResult> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) throw new Error(`Base ${baseId} is not enrolled.`);
    const body = JSON.stringify(req);
    const { host, port } = endpoint(peer.address);
    const signed = this.signRequest('POST', '/kaji/lease/renew', body);
    const res = await send(
      host,
      port,
      'POST',
      '/kaji/lease/renew',
      {
        'content-type': 'application/json',
        'x-kaji-coordinator-epoch': String(req.coordinatorEpoch),
        ...signed,
      },
      body,
      5000,
    );
    const replyFrom = verifySigned(
      res.headers,
      'res',
      'POST',
      '/kaji/lease/renew',
      res.text,
      [peer],
      this.nonces,
      undefined,
      this.trust,
      signed['x-kaji-nonce'],
    );
    if (replyFrom !== peer.baseId) throw new Error('Unexpected base answered lease renewal.');
    if (res.status === 200 || res.status === 409) {
      return JSON.parse(res.text) as LeaseRenewResult;
    }
    throw new Error(`${peer.baseId} refused (${res.status}): ${res.text}`);
  }
  /** Authoritative status for relayed cards; an unavailable/older peer leaves cleanup pending. */
  async pendingApprovalIds(baseId: string, ids: string[]): Promise<string[]> {
    if (ids.length > 200 || new Set(ids).size !== ids.length || ids.some((id) => !UUID.test(id)))
      throw new Error('Invalid approval IDs.');
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) throw new Error('Not an enrolled base.');
    const value = (await this.call(peer, 'POST', '/kaji/approvals/pending', { ids }, 2000)) as { ids?: unknown };
    if (
      !Array.isArray(value.ids) ||
      value.ids.length > ids.length ||
      !value.ids.every((id) => typeof id === 'string' && ids.includes(id))
    )
      throw new Error('Invalid approval status reply.');
    return value.ids;
  }
  /** Passes the owner's tap on a relayed card back to the base that owns the card; its outcome text comes back. */
  async decide(baseId: string, approvalId: string, decision: 'approve' | 'reject'): Promise<string> {
    const peer = (await this.bases()).find((b) => b.baseId === baseId && b.status === 'enrolled');
    if (!peer) throw new Error(`${baseId} is not an enrolled base.`);
    const answer = (await this.call(peer, 'POST', '/kaji/decide', { approvalId, decision }).catch((e: unknown) => {
      const refused = e as { status?: unknown };
      throw typeof refused.status === 'number' ? this.refusal(refused) : e;
    })) as { outcome?: string };
    return answer.outcome ?? 'No outcome.';
  }
  /** Inspects a sortie on an enrolled peer base over the signed Kaji link (F-051). */
  async inspectSortie(
    baseId: string,
    sortieId: string,
  ): Promise<{ base: { id: string; name: string }; sortie: unknown; events: unknown[] } | null> {
    if (!UUID.test(sortieId)) throw new Error('Invalid sortie ID.');
    const peer = (await this.bases()).find(
      (b) => b.baseId.toLowerCase() === baseId.toLowerCase() && b.status === 'enrolled',
    );
    if (!peer) throw new Error(`Base ${baseId} is not enrolled.`);
    if (peer.baseId === this.baseId) throw new Error('Use the local sortie endpoint for this base.');
    try {
      const data = (await this.call(peer, 'POST', '/kaji/sortie', { sortieId }, 5000)) as {
        sortie: unknown;
        events: unknown[];
      };
      return { base: { id: peer.baseId, name: peer.name }, sortie: data.sortie, events: data.events };
    } catch (e) {
      if (e instanceof Error && /refused \(404\)/.test(e.message)) return null;
      throw e;
    }
  }
  /** F-110-T05, on the main base: sends a common settings record to every other enrolled base; answers how many took it. */
  async pushSettings(record: unknown): Promise<number> {
    const peers = (await this.bases()).filter((b) => b.status === 'enrolled' && b.publicKey !== this.publicKey);
    const sent = await Promise.allSettled(peers.map((peer) => this.call(peer, 'POST', '/kaji/settings', record)));
    sent.forEach((s, i) => {
      if (s.status === 'rejected')
        this.log(
          `Kaji: common settings not taken by ${peers[i]!.baseId} (${s.reason instanceof Error ? s.reason.message : 'error'}).`,
        );
    });
    return sent.filter((s) => s.status === 'fulfilled').length;
  }
  private async pullSettings(peer: BaseEntry): Promise<void> {
    try {
      const got = (await this.call(peer, 'GET', '/kaji/settings')) as { record?: unknown };
      if (got.record) await this.settings!.receive(got.record);
    } catch (e) {
      this.log(`Kaji: common settings from ${peer.baseId} not applied (${e instanceof Error ? e.message : 'error'}).`);
    }
  }
  /** One round: greet every other enrolled base, merge what they have seen, catch up on the registry if behind. */
  async heartbeat(): Promise<void> {
    const me = await this.me();
    if (!me) return;
    const delivering = !this.alive || (await this.alive());
    if (delivering === this.deliveryDown) {
      this.deliveryDown = !delivering;
      this.log(
        delivering
          ? 'Kaji: reminder delivery answers again; heartbeats resume.'
          : 'Kaji: reminder delivery is not answering; no heartbeat is sent or answered.',
      );
    }
    if (!delivering) return;
    const bases = await this.bases();
    const main = this.watcher ? await this.port.main?.() : undefined;
    await this.port.seen({ [this.baseId]: new Date().toISOString() });
    const health = await this.own();
    const usage = await this.ownUsage();
    let heardMain = false;
    for (const peer of bases.filter((b) => b.status === 'enrolled' && b.publicKey !== this.publicKey)) {
      try {
        const offers = this.offers?.();
        const pilots = this.pilotOffers?.();
        const channel = this.ownChannel();
        const dashboard = this.ownDashboard();
        const operator = this.ownOperator?.();
        const ownReach = this.ownReachable(bases);
        this.onReachable?.(this.baseId, ownReach);
        const settingsHead = this.settings?.head();
        const r = (await this.call(peer, 'POST', '/kaji/heartbeat', {
          seen: await this.port.lastSeen(),
          reachable: ownReach,
          features: KAJI_FEATURES,
          ...(settingsHead ? { settings: settingsHead } : {}),
          ...(health ? { health } : {}),
          ...(usage ? { usage } : {}),
          ...(offers ? { offers } : {}),
          ...(pilots ? { pilots } : {}),
          ...(channel ? { channel } : {}),
          ...(dashboard ? { dashboard } : {}),
          ...(operator ? { operator } : {}),
        })) as {
          head: { count: number; serial: number };
          seen?: Record<string, string>;
          health?: unknown;
          offers?: unknown;
          features?: unknown;
          pilots?: unknown;
          channel?: unknown;
          dashboard?: unknown;
          operator?: unknown;
          reachable?: unknown;
          settings?: unknown;
          usage?: unknown;
        };
        await this.port.seen({ ...sanitizeSeen(r.seen, bases), [peer.baseId]: new Date().toISOString() });
        this.mark(peer.baseId, true);
        heardMain ||= peer.baseId === main;
        this.heard(peer.baseId, r.health);
        this.heardOffers(peer.baseId, r.offers);
        this.heardFeatures(peer.baseId, r.features);
        this.heardPilots(peer.baseId, r.pilots);
        this.heardChannel(peer.baseId, r.channel);
        this.heardDashboard(peer.baseId, r.dashboard);
        this.heardOperator(peer.baseId, r.operator, bases);
        this.heardReachable(peer.baseId, r.reachable, bases);
        this.heardUsage(peer.baseId, r.usage);
        const mine = head(await this.port.records());
        if (r.head.count > mine.count || r.head.serial > mine.serial) {
          const got = (await this.call(peer, 'GET', '/kaji/registry')) as { records: SignedRecord[] };
          const added = await this.port.add(got.records);
          if (added) this.log(`Kaji: ${added} new registry record(s) from ${peer.baseId}.`);
        }
        // F-110-T05: behind on common settings (after the registry, so a new main is known first): pull and check.
        if (this.settings && newerSettings(r.settings, this.settings.head())) await this.pullSettings(peer);
      } catch (e) {
        this.mark(peer.baseId, false, e instanceof Error ? e.message : 'error');
      }
    }
    this.onReachable?.(this.baseId, this.ownReachable(bases));
    await this.watch(bases, main, heardMain);
  }
  /** F-135-T02: the first other base by ID speaks for all of them, so the owner gets one notice, not one per base. */
  private async watch(bases: BaseEntry[], main: string | undefined, heard: boolean) {
    const entry = bases.find((b) => b.baseId === main && b.status === 'enrolled');
    if (!this.watcher || !entry || main === this.baseId) return;
    const others = bases.filter((b) => b.status === 'enrolled' && b.baseId !== main).map((b) => b.baseId);
    if (others.sort()[0] !== this.baseId) return;
    const label = entry.name ? `${entry.name} (${entry.baseId})` : entry.baseId;
    await this.watcher
      .beat({ id: entry.baseId, label }, heard, (await this.port.lastSeen())[entry.baseId])
      .catch((e: unknown) => this.refused('Kaji: the main base notice', e, 'not sent'));
  }
}
/**
 * One request to a peer with no connection pool (agent:false): the connection closes when the answer is in, so no idle
 * keep-alive socket is left to hold a process open (on Windows a test file never exited; a service stop could wait).
 * Errors keep fetch's shape: a connection that never opened is a TypeError whose cause has the code (ECONNREFUSED…),
 * a timeout is a TimeoutError, so callers can tell "never sent" from "may have arrived".
 */
function send(
  host: string,
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }> {
  return new Promise((done, fail) => {
    const req = httpRequest(
      {
        host,
        port,
        method,
        path,
        agent: false,
        headers: { ...headers, ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) {
            req.destroy(new Error('answer too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          clearTimeout(timer);
          const h: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h[k] = v;
          done({
            status: res.statusCode ?? 0,
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
            headers: h,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (e) => {
          clearTimeout(timer);
          fail(e);
        });
      },
    );
    const timer = setTimeout(() => {
      const e = new Error('The operation was aborted due to timeout');
      e.name = 'TimeoutError';
      req.destroy(e);
    }, timeoutMs);
    req.on('error', (e) => {
      clearTimeout(timer);
      fail(e.name === 'TimeoutError' ? e : Object.assign(new TypeError('fetch failed'), { cause: e }));
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}
/** Only enrolled base ids and valid, not-in-the-future times are merged from a peer's view. */
function sanitizeSeen(seen: unknown, bases: BaseEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!seen || typeof seen !== 'object') return out;
  const ids = new Set(bases.map((b) => b.baseId));
  for (const [id, at] of Object.entries(seen as Record<string, unknown>))
    if (
      ids.has(id) &&
      typeof at === 'string' &&
      Number.isFinite(Date.parse(at)) &&
      Date.parse(at) <= Date.now() + KAJI_CLOCK_SKEW_MS
    )
      out[id] = new Date(Date.parse(at)).toISOString();
  return out;
}
/** F-110-T05: whether a peer's (epoch, seq) head is newer than this base's; a malformed head is not. */
function newerSettings(theirs: unknown, mine: { epoch: number; seq: number } | undefined): boolean {
  if (!theirs || typeof theirs !== 'object') return false;
  const { epoch, seq } = theirs as { epoch?: unknown; seq?: unknown };
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(seq)) return false;
  if (!mine) return true;
  return (epoch as number) > mine.epoch || (epoch === mine.epoch && (seq as number) > mine.seq);
}
