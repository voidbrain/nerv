import type { KeyObject } from 'node:crypto';
import type { AddressGap, HttpsGap } from './address-gap.ts';
import { baseAccent } from './dashboard-theme.ts';
import { join } from 'node:path';
import { announceRefusal, BASE_DASHBOARDS_FILE, BaseDashboards } from './base-dashboards.ts';
import { buildInfo } from './build.ts';
import { channelIsFresh, sanitizeChannel, type ChannelState, type HeardChannel } from './channel-state.ts';
import { readConfig, type Base } from './config.ts';
import type { SortieEvent } from './events.ts';
import { baseKey, type BaseEntry } from './kaji.ts';
import { ONLINE_MS, sanitizeDashboard, type BaseHealth, type HeardHealth, type RegistryPort } from './kaji-link.ts';
import type { ActionDetail, SortieSummary } from './ledger.ts';
import type { TailnetNames } from './pairing-qr.ts';
import {
  OperatorDirectory,
  signOperatorEntry,
  type OperatorResolution,
  type PublicOperatorInfo,
  type SignedOperatorEntry,
} from './operator-directory.ts';

export type RemoteSortieLoader = (
  baseId: string,
  sortieId: string,
) => Promise<{
  base: { id: string; name: string };
  sortie: SortieSummary & { detail: ActionDetail[] };
  events: SortieEvent[];
} | null>;

export interface RuntimeBasesHost {
  readonly home?: string;
  readonly kaji: RegistryPort;
  getSelfKey(): string | undefined;
  setSelfKey(publicKey: string): void;
  health(): Promise<{ processes: { brainAlive?: boolean }; degraded: string[] }>;
  /** F-110-T04: the Telegram freshness window, from the saved setting. */
  channelFreshMs(): number;
  log?(line: string): void;
}

/** How long the answers without a credential reuse the registry's enrolled bases. */
const DASHBOARDS_MS = 10_000;
/** A base's refused addresses are logged at most this often for each reason (F-163-T08). */
const REFUSAL_LOG_MS = 60 * 60_000;

/**
 * Operator directory, base health/channel telemetry, peer base list, and remote sortie loader
 * extracted from Runtime (F-095-T03).
 */
export class RuntimeBases {
  private readonly host: RuntimeBasesHost;
  readonly operatorDirectoryState = new OperatorDirectory();
  private operatorSerial = 0;
  private operatorConfigSignature = '';
  private cachedOwnOperator?: SignedOperatorEntry;
  private selfPrivateKey?: KeyObject;
  private readonly heard = new Map<string, HeardHealth>();
  private readonly channelsHeard = new Map<string, HeardChannel>();
  private readonly reachableHeard = new Map<string, { peers: string[]; at: string }>();
  private ownChannel: () => ChannelState = () => ({ mode: 'unknown', checkedAt: new Date().toISOString() });
  private remoteSortieLoader?: RemoteSortieLoader;
  private readonly dashboardsHeard: BaseDashboards;
  /** B-644: why the address a base announced last was not taken. */
  private readonly notTaken = new Map<string, AddressGap>();
  private readonly refusalLogged = new Map<string, number>();
  private readonly log: (line: string) => void;
  private ownDashboard: () => string | undefined = () => undefined;
  private ownGap: () => HttpsGap | undefined = () => undefined;
  private tailnetNames?: () => Promise<TailnetNames | undefined>;
  private enrolledRead?: { at: number; done: Promise<boolean> };
  private enrolled?: BaseEntry[];
  private configured?: Base;

  constructor(host: RuntimeBasesHost) {
    this.host = host;
    this.log = host.log ?? ((line) => console.error(line));
    this.dashboardsHeard = new BaseDashboards(host.home ? join(host.home, BASE_DASHBOARDS_FILE) : undefined);
  }

  /** Marks which entry is this base (by its public key) for the dashboard, and optionally holds its signing key. */
  setBaseKey(publicKey: string, privateKey?: KeyObject): void {
    this.host.setSelfKey(publicKey);
    if (privateKey) this.selfPrivateKey = privateKey;
  }

  ownOperatorEntry(): SignedOperatorEntry | undefined {
    const cfg = this.host.home ? readConfig(this.host.home) : undefined;
    const baseId = cfg?.base.id;
    const key = this.selfPrivateKey ?? (this.host.home ? baseKey(this.host.home).privateKey : undefined);
    if (!baseId || !key) return undefined;
    const sig = JSON.stringify({ baseId, operator: cfg?.operator ?? null });
    if (sig !== this.operatorConfigSignature || !this.cachedOwnOperator) {
      this.operatorConfigSignature = sig;
      this.operatorSerial += 1;
      this.cachedOwnOperator = signOperatorEntry(baseId, key, cfg?.operator, this.operatorSerial);
    }
    return this.cachedOwnOperator;
  }

  notePeerOperator(baseId: string, entry: SignedOperatorEntry, bases?: BaseEntry[]): void {
    if (bases) {
      this.operatorDirectoryState.record(entry, bases, baseId);
      return;
    }
    void this.host.kaji
      .bases()
      .then((list) => this.operatorDirectoryState.record(entry, list, baseId))
      .catch(() => {});
  }

  private syncOwnOperator(bases: BaseEntry[]): void {
    const own = this.ownOperatorEntry();
    if (own) this.operatorDirectoryState.record(own, bases, own.body.baseId);
  }

  async operators(): Promise<PublicOperatorInfo[]> {
    const [list, seen] = await Promise.all([this.host.kaji.bases(), this.host.kaji.lastSeen()]);
    this.syncOwnOperator(list);
    const selfBaseId = list.find((b) => b.publicKey === this.host.getSelfKey())?.baseId;
    return this.operatorDirectoryState.list(list, seen, selfBaseId);
  }

  async resolveOperator(query: string, options?: { excludeSelf?: boolean }): Promise<OperatorResolution> {
    const [list, seen] = await Promise.all([this.host.kaji.bases(), this.host.kaji.lastSeen()]);
    this.syncOwnOperator(list);
    const selfBaseId = list.find((b) => b.publicKey === this.host.getSelfKey())?.baseId;
    return this.operatorDirectoryState.resolve(query, list, seen, {
      selfBaseId,
      excludeSelf: options?.excludeSelf,
    });
  }

  setChannelState(read: () => ChannelState): void {
    this.ownChannel = read;
  }

  channelState(): ChannelState {
    try {
      const c = sanitizeChannel(this.ownChannel());
      if (c) return c;
    } catch {
      /* telemetry never prevents diagnostics */
    }
    return { mode: 'unknown', checkedAt: new Date().toISOString() };
  }

  notePeerChannel(baseId: string, channel: HeardChannel | null): void {
    if (channel) this.channelsHeard.set(baseId, channel);
    else this.channelsHeard.delete(baseId);
  }

  /**
   * F-163-T01: how this base reads its own dashboard origin (config phone.url, else its tailnet name), and how it asks
   * whose a tailnet name is. The service gives both; without `names` a peer's address is only checked for its form.
   * `gap` is why it has none (B-644).
   */
  setDashboardOrigin(
    read: () => string | undefined,
    names?: () => Promise<TailnetNames | undefined>,
    gap: () => HttpsGap | undefined = () => undefined,
  ): void {
    this.ownDashboard = read;
    this.tailnetNames = names;
    this.ownGap = gap;
  }

  /** This base's own dashboard origin, validated; undefined when none is known. */
  dashboardOrigin(): string | undefined {
    try {
      return sanitizeDashboard(this.ownDashboard());
    } catch {
      return undefined;
    }
  }

  /** A peer's dashboard origin as it announced it (null: malformed). Refused unless it is its own. */
  async notePeerDashboard(baseId: string, origin: string | null): Promise<void> {
    await this.readEnrolled();
    const base = this.enrolled?.find((b) => b.baseId === baseId);
    if (!base) return; // enrolled since the last read: its next heartbeat says it again
    const names = await this.tailnetNames?.();
    const refusal = (said: string) =>
      this.tailnetNames ? announceRefusal(said, base, this.dashboardOrigin(), names) : null;
    // The kept address is checked with every announcement, whatever it says; not when Tailscale cannot be asked.
    const kept = this.dashboardsHeard.get(baseId);
    if (names && kept && refusal(kept)) this.dashboardsHeard.drop(baseId);
    const why = origin ? refusal(origin) : 'it is not a plain https address';
    if (why) this.notTaken.set(baseId, this.tailnetNames && !names && origin ? 'cannot-ask' : 'refused');
    else this.notTaken.delete(baseId);
    if (origin && !why) {
      if (this.dashboardsHeard.has(base, origin)) return;
      // Asking Tailscale takes seconds: a base revoked meanwhile, or a registry that fails now, keeps nothing (F-163-T08).
      const still = (await this.readEnrolled(true)) && this.enrolled?.find((b) => b.baseId === baseId);
      if (still && still.publicKey === base.publicKey && still.address === base.address)
        this.dashboardsHeard.keep(still, origin);
      return;
    }
    const now = Date.now();
    const about = `${baseId} ${why}`;
    if (now - (this.refusalLogged.get(about) ?? -Infinity) < REFUSAL_LOG_MS) return;
    this.refusalLogged.set(about, now);
    this.log(`Dashboard address of ${baseId} refused${origin ? ` (${origin})` : ''}: ${why}.`);
  }

  /**
   * Reads the enrolled bases, at most once in DASHBOARDS_MS unless `fresh`; false when the read failed, which leaves the
   * last list in force.
   */
  private readEnrolled(fresh = false): Promise<boolean> {
    const now = Date.now();
    if (fresh || !this.enrolledRead || now - this.enrolledRead.at >= DASHBOARDS_MS) {
      const read: { at: number; done: Promise<boolean> } = {
        at: now,
        done: this.host.kaji.bases().then(
          (all) => {
            // a later read is under way: its list is the newer one, so wait for that
            if (this.enrolledRead && this.enrolledRead !== read) return this.enrolledRead.done;
            this.enrolled = all.filter((b) => b.status === 'enrolled');
            this.dashboardsHeard.prune(this.enrolled);
            return true;
          },
          () => false,
        ),
      };
      this.enrolledRead = read;
    }
    return this.enrolledRead.done;
  }

  /**
   * F-163-T01: this base's id and the other bases' dashboard origins, for the answers given without a credential
   * (/api/alive, the page's CSP): the last list known, at once. The registry is read behind it, so a slow or failing
   * registry neither holds a page back nor makes a running base look off.
   */
  dashboards(): { self?: string; origins: string[] } {
    void this.readEnrolled();
    const selfKey = this.host.getSelfKey();
    return {
      self: this.enrolled?.find((b) => b.publicKey === selfKey)?.baseId ?? this.configuredBase()?.id,
      origins: this.dashboardsHeard.origins(),
    };
  }

  /** The base config.json gives: its id for when the registry has not answered, and its colour; read once. */
  private configuredBase(): Base | undefined {
    if (this.configured === undefined && this.host.home)
      try {
        this.configured = readConfig(this.host.home).base;
      } catch {
        /* an unreadable config is doctor's to report */
      }
    return this.configured;
  }

  notePeerHealth(baseId: string, health: HeardHealth): void {
    this.heard.set(baseId, health);
    // B-644: nothing answers on its address any more.
    if (health.https === 'off') this.dashboardsHeard.drop(baseId);
  }

  notePeerReachable(baseId: string, peers: string[], at = new Date().toISOString()): void {
    this.reachableHeard.set(baseId, { peers: [...peers], at });
  }

  /** This base's health as it reports it to its peers: degraded with the reasons doctor and status give, and its version. */
  async baseHealth(): Promise<BaseHealth> {
    const h = await this.host.health();
    const reasons = [
      ...new Set([...(h.processes.brainAlive === false ? ['brain process not alive'] : []), ...h.degraded]),
    ].slice(0, 3);
    const accent = this.configuredBase()?.accent;
    const https = this.ownGap();
    return {
      state: reasons.length ? 'degraded' : 'online',
      reasons,
      version: buildInfo().version,
      ...(accent ? { accent } : {}),
      ...(https ? { https } : {}),
    };
  }

  async bases() {
    const [list, seen, main] = await Promise.all([
      this.host.kaji.bases(),
      this.host.kaji.lastSeen(),
      this.host.kaji.main?.(),
    ]);
    this.syncOwnOperator(list);
    const selfKey = this.host.getSelfKey();
    const selfBaseId = list.find((b) => b.publicKey === selfKey)?.baseId;
    const directory = new Map(this.operatorDirectoryState.list(list, seen, selfBaseId).map((o) => [o.baseId, o]));
    const now = Date.now();
    const mine = await this.baseHealth().catch((): BaseHealth => ({
      state: 'degraded',
      reasons: ['health check failed'],
    }));
    return list.map((b) => {
      const self = b.publicKey === selfKey;
      const online =
        b.status === 'enrolled' && (self || (!!seen[b.baseId] && now - Date.parse(seen[b.baseId]!) < ONLINE_MS));
      // A peer's report counts only while it is online; an older base that sends none has health null (online/offline only).
      const heard = this.heard.get(b.baseId);
      const health = self
        ? { ...mine, at: new Date(now).toISOString() }
        : online && heard && now - Date.parse(heard.at) < ONLINE_MS
          ? heard
          : null;
      const reported = this.channelsHeard.get(b.baseId);
      const channel = self ? { ...this.channelState(), receivedAt: new Date(now).toISOString() } : (reported ?? null);
      const channelFresh =
        !!channel &&
        online &&
        now - Date.parse(channel.receivedAt) < ONLINE_MS &&
        channelIsFresh(channel, now, this.host.channelFreshMs());
      const op = directory.get(b.baseId);
      const heardReach = this.reachableHeard.get(b.baseId);
      const reachable =
        b.status !== 'enrolled'
          ? null
          : self
            ? heardReach && now - Date.parse(heardReach.at) < ONLINE_MS
              ? heardReach.peers
              : null
            : online && heardReach && now - Date.parse(heardReach.at) < ONLINE_MS
              ? heardReach.peers
              : null;
      const dashboard =
        b.status !== 'enrolled' ? undefined : self ? this.dashboardOrigin() : this.dashboardsHeard.get(b.baseId);
      const addressGap = b.status !== 'enrolled' || self ? undefined : (heard?.https ?? this.notTaken.get(b.baseId));
      // F-163-T02: a base that is offline keeps the version it said last.
      const version = b.status !== 'enrolled' ? undefined : self ? buildInfo().version : heard?.version;
      return {
        ...b,
        ...(version ? { version } : {}),
        ...(dashboard ? { dashboard } : addressGap ? { addressGap } : {}),
        // F-163-T07: its dashboards' default colour, as its config says it (a peer's: as heard last), else by its id.
        accent: baseAccent(b.baseId, self ? this.configuredBase()?.accent : heard?.accent),
        channel,
        channelFresh,
        reachable,
        operator: op ? { name: op.operatorName, aliases: op.aliases, defaulted: op.defaulted, stale: op.stale } : null,
        lastSeen: seen[b.baseId] ?? null,
        online,
        self,
        health,
        main: b.baseId === main,
      };
    });
  }

  /** The owner's main base as this base sees it (F-036 phase 2): whether it is this base and whether it is online now. */
  async mainBase(): Promise<{ baseId: string; self: boolean; online: boolean } | undefined> {
    const main = await this.host.kaji.main?.();
    if (!main) return undefined;
    const b = (await this.bases()).find((x) => x.baseId === main);
    return b ? { baseId: main, self: b.self, online: b.online } : undefined;
  }

  setRemoteSortie(loader: RemoteSortieLoader): void {
    this.remoteSortieLoader = loader;
  }

  async remoteSortie(baseId: string, sortieId: string) {
    if (!this.remoteSortieLoader) throw new Error('Kaji unavailable.');
    return this.remoteSortieLoader(baseId, sortieId);
  }
}
