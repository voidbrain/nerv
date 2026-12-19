import { OFFER_NAME } from './mcp.ts';
import { createPublicKey, randomUUID, type KeyObject } from 'node:crypto';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { KAJI_CLOCK_SKEW_MS, signedHeaders, verifySigned, Nonces, type RootTrust } from './kaji-auth.ts';
import type { BaseEntry } from './kaji.ts';
import type { RegistryPort } from './kaji-link.ts';
import { LinkLoadTracker } from './link-load.ts';
import { validateParams, MAX_FRAME_BYTES, MAX_RPC_CONNECTIONS, MAX_RPC_INFLIGHT } from './rpc.ts';
import { WORKER_LEASE_MS, WORKER_RESULT_BYTES, type WorkerItem, type WorkerContext } from './worker-jobs.ts';
import {
  isTailscaleAddress,
  ModelError,
  validateWorkerInferRequest,
  verifyRemoteInferenceReply,
  WORKER_MAX_INFER_PROMPT_BYTES,
  WORKER_MAX_INFER_SYSTEM_BYTES,
  type WorkerInferReply,
  type WorkerInferRequest,
} from './model.ts';
export const WORKER_PROTOCOL_VERSION = 1;
/** How long stop() waits for a connection attempt and session cleanups still in flight (B-118). */
const WORKER_STOP_GRACE_MS = 5000;
/** B-444-T05: the least time between two presence writes for one peer (online lasts 90 s, ONLINE_MS). */
const SEEN_EVERY_MS = 5000;
const PATH = '/kaji/worker';
const MAX_WORKER_BODY_BYTES = WORKER_MAX_INFER_PROMPT_BYTES + WORKER_MAX_INFER_SYSTEM_BYTES + 4096;
// Four requests and their four responses may arrive in one WebSocket read.
const MAX_QUEUED_FRAMES = MAX_RPC_INFLIGHT * 2;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every((k) => allowed.includes(k));
export interface WorkerAdapter {
  open(owner: string, session: string, key: string, ownerKey: string): Promise<{ epoch: number; cursor: number }>;
  close(owner: string, session: string): Promise<void>;
  cancel(owner: string, id: string, reason: string, ownerKey: string): Promise<{ status: string; result?: unknown }>;
  run(owner: string, item: WorkerItem, context: WorkerContext): Promise<unknown>;
  infer?(owner: string, req: WorkerInferRequest): Promise<WorkerInferReply>;
}
interface Settings {
  trust?: RootTrust;
  id: string;
  key: KeyObject;
  registry: RegistryPort;
  adapter: WorkerAdapter;
  address: (value: string) => string;
  log?: (text: string) => void;
  heartbeatMs?: number;
  requestMs?: number;
  reconnectMs?: number;
  offers?: () => string[];
  onOffers?: (id: string, offers: string[]) => void;
  linkLoad?: LinkLoadTracker;
  /** F-172-T05: an upgrade with no signature, a bad one or a replay (what no enrolled base sends by mistake). */
  onAttack?: (detail: string) => void;
}
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}
/** Every frame is signed for its fresh session and monotonically increasing direction counter. */
class Peer {
  readonly ws: WebSocket;
  readonly link: WorkerLink;
  readonly remote: string;
  readonly role: 'coordinator' | 'worker';
  readonly remoteKey: string;
  session: string;
  ready = false;
  epoch = 0;
  cursor = 0;
  private sent = 0;
  private received = 0;
  private active = 0;
  private queued = 0;
  private lastFrameAt = 0;
  // B-046: at most one heartbeat in flight per direction, outside the work in-flight bound (MAX_RPC_INFLIGHT), so busy
  // work slots (deferred approvals, slow runs) never refuse the heartbeat that proves the session is alive.
  private pingOutstanding = false;
  private pingId = '';
  private pingActive = false;
  private incoming: Promise<void> = Promise.resolve();
  private ended = false;
  private pending = new Map<string, Pending>();
  private heartbeat?: NodeJS.Timeout;
  private helloTimer: NodeJS.Timeout;
  constructor(
    link: WorkerLink,
    ws: WebSocket,
    remote: string,
    role: 'coordinator' | 'worker',
    remoteKey: string,
    session = '',
  ) {
    this.link = link;
    this.ws = ws;
    this.remote = remote;
    this.role = role;
    this.remoteKey = remoteKey;
    this.session = session;
    this.helloTimer = setTimeout(() => this.end(), 5000);
    ws.on('error', () => this.end());
    ws.once('close', () => this.end());
    ws.on('message', (data, binary) => {
      const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (this.ended) return;
      this.link.linkLoad.recordBytes(this.remote, 0, bytes.length);
      this.lastFrameAt = performance.now();
      if (binary || this.queued >= MAX_QUEUED_FRAMES || bytes.length > MAX_FRAME_BYTES) {
        this.end();
        return;
      }
      this.queued++;
      this.incoming = this.incoming
        .then(() => this.receive(bytes.toString()))
        .finally(() => {
          this.queued--;
        })
        .catch(() => this.end());
    });
  }
  private async receive(raw: string): Promise<void> {
    if (this.ended) return;
    const envelope: unknown = JSON.parse(raw);
    if (
      !object(envelope) ||
      !keys(envelope, ['session', 'body', 'headers']) ||
      typeof envelope.session !== 'string' ||
      !uuid.test(envelope.session) ||
      typeof envelope.body !== 'string' ||
      Buffer.byteLength(envelope.body) > MAX_WORKER_BODY_BYTES ||
      !object(envelope.headers)
    )
      throw Error('Invalid worker envelope.');
    if (this.session && this.session !== envelope.session) throw Error('Worker session differs.');
    const payload: unknown = JSON.parse(envelope.body);
    if (
      !object(payload) ||
      !keys(payload, ['sequence', 'rpc']) ||
      payload.sequence !== this.received + 1 ||
      !object(payload.rpc)
    )
      throw Error('Worker frame sequence differs.');
    const rpc = payload.rpc;
    if (rpc.jsonrpc !== '2.0' || typeof rpc.id !== 'string' || !uuid.test(rpc.id)) throw Error('Invalid worker RPC.');
    const request = typeof rpc.method === 'string';
    const snapshot = this.link.currentAuthority();
    if (!snapshot) throw Error('Worker authority unavailable.');
    const { bases, main } = snapshot;
    if (
      main !== (this.role === 'worker' ? this.remote : this.link.settings.id) ||
      !bases.some((b) => b.baseId === this.link.settings.id && b.status === 'enrolled')
    )
      throw Error('Worker authority changed.');
    // Counter/session binding rejects replay; the fresh nonce helper here performs signature/time verification only.
    const from = verifySigned(
      envelope.headers as Record<string, string>,
      request ? 'req' : 'res',
      'FRAME',
      PATH + '/' + envelope.session,
      envelope.body,
      bases,
      new Nonces(),
      undefined,
      this.link.settings.trust,
    );
    if (from !== this.remote || !bases.some((b) => b.baseId === from && b.publicKey === this.remoteKey))
      throw Error('Unexpected worker identity.');
    this.session = envelope.session;
    this.received++;
    if (!request) {
      if (!keys(rpc, ['jsonrpc', 'id', 'result', 'error']) || 'result' in rpc === 'error' in rpc)
        throw Error('Invalid worker response.');
      const pending = this.pending.get(rpc.id);
      if (!pending) throw Error('Unknown worker response.');
      this.pending.delete(rpc.id);
      clearTimeout(pending.timer);
      if ('error' in rpc) {
        const message =
          object(rpc.error) && typeof rpc.error.message === 'string' && rpc.error.message.trim()
            ? rpc.error.message
            : 'Worker RPC refused.';
        pending.reject(Error(message));
      } else pending.resolve(rpc.result);
      return;
    }
    if (!keys(rpc, ['jsonrpc', 'id', 'method', 'params']) || !object(rpc.params))
      throw Error('Invalid worker request.');
    // One ping at a time has its own slot; an overlapping one (a peer on code before this change pings on every tick)
    // takes a work slot under the usual bound, as before, rather than ending the session.
    const ping = rpc.method === 'worker.ping' && !this.pingActive;
    if (!ping && this.active >= MAX_RPC_INFLIGHT) throw Error('Worker incoming request bound reached.');
    if (ping) this.pingActive = true;
    else this.active++;
    void this.handle(rpc.method as string, rpc.params)
      .then(
        (result) => {
          this.reply(rpc.id as string, result);
          // Publish only after the acknowledgement is queued ahead of any dispatched work.
          if (rpc.method === 'worker.hello' && this.role === 'coordinator' && !this.ended) {
            clearTimeout(this.helloTimer);
            this.link.accept(this);
            this.startHeartbeat();
          }
        },
        (err: unknown) =>
          this.reply(rpc.id as string, undefined, true, err instanceof ModelError ? err.message : undefined),
      )
      .finally(() => {
        if (ping) this.pingActive = false;
        else this.active--;
      })
      .catch(() => this.end());
  }
  private async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'worker.hello' && this.role === 'coordinator' && !this.ready) {
      if (
        !keys(params, ['version', 'epoch', 'cursor', 'offers']) ||
        params.version !== WORKER_PROTOCOL_VERSION ||
        !Number.isSafeInteger(params.epoch) ||
        Number(params.epoch) < 1 ||
        !Number.isSafeInteger(params.cursor) ||
        Number(params.cursor) < 0
      )
        throw Error('Unsupported worker protocol.');
      await this.link.observe(this.remote, params.offers);
      this.epoch = Number(params.epoch);
      this.cursor = Number(params.cursor);
      this.ready = true;
      return {
        version: WORKER_PROTOCOL_VERSION,
        session: this.session,
        epoch: this.epoch,
        cursor: this.cursor,
        offers: this.link.settings.offers?.() ?? [],
      };
    }
    if (!this.ready) throw Error('Worker negotiation required.');
    if (method === 'worker.ping') {
      if (this.role === 'coordinator') {
        if (!keys(params, ['offers'])) throw Error('Invalid worker heartbeat.');
        await this.link.observe(this.remote, params.offers);
        return { version: WORKER_PROTOCOL_VERSION, offers: this.link.settings.offers?.() ?? [] };
      } else if (Object.keys(params).length) throw Error('Invalid coordinator heartbeat.');
      return { version: WORKER_PROTOCOL_VERSION };
    }
    if (method === 'worker.cancel' && this.role === 'worker') {
      if (
        !keys(params, ['id', 'reason']) ||
        typeof params.id !== 'string' ||
        !uuid.test(params.id) ||
        typeof params.reason !== 'string' ||
        !params.reason.trim() ||
        params.reason.length > 500
      )
        throw Error('Invalid worker cancellation.');
      return this.link.settings.adapter.cancel(this.remote, params.id, params.reason, this.remoteKey);
    }
    if (method === 'worker.run' && this.role === 'worker') {
      if (
        !keys(params, ['item', 'epoch', 'expires']) ||
        !Number.isSafeInteger(params.expires) ||
        params.epoch !== this.epoch ||
        !object(params.item) ||
        !Number.isSafeInteger(params.item.sequence) ||
        Number(params.item.sequence) < 1
      )
        throw Error('Invalid worker delivery.');
      const context = {
        session: this.session,
        epoch: this.epoch,
        expires: Number(params.expires) - KAJI_CLOCK_SKEW_MS,
        ownerKey: this.remoteKey,
      };
      validateParams('worker.claim', {
        owner: this.remote,
        ownerKey: this.remoteKey,
        key: createPublicKey(this.link.settings.key).export({ type: 'spki', format: 'der' }).toString('base64'),
        item: params.item,
        context: { session: context.session, epoch: context.epoch, expires: context.expires },
      });
      const result = await this.link.settings.adapter.run(this.remote, params.item as unknown as WorkerItem, context);
      if (!object(result) || Buffer.byteLength(JSON.stringify(result)) > WORKER_RESULT_BYTES)
        throw Error('Invalid worker result.');
      return result;
    }
    if (method === 'worker.infer') return this.handleInfer(params);
    throw Error('Worker communication edge denied.');
  }
  private async handleInfer(params: Record<string, unknown>): Promise<WorkerInferReply> {
    const validated = validateWorkerInferRequest(params);
    if (this.role === 'coordinator') {
      if (validated.callerBaseId !== this.remote) {
        throw new ModelError('Remote inference caller identity mismatch.');
      }
      if (validated.targetBaseId === this.link.settings.id) {
        return this.serveLocalInfer(validated.callerBaseId, validated);
      }
      return this.link.forwardInfer(validated);
    }
    if (validated.targetBaseId !== this.link.settings.id) {
      throw new ModelError(
        `Remote inference target mismatch: ${validated.targetBaseId} is not ${this.link.settings.id}.`,
      );
    }
    if (validated.callerBaseId !== this.remote) {
      const main = await this.link.settings.registry.main?.();
      if (main !== this.remote) throw new ModelError('Remote inference caller identity mismatch.');
    }
    return this.serveLocalInfer(validated.callerBaseId, validated);
  }
  private async serveLocalInfer(callerBaseId: string, validated: WorkerInferRequest): Promise<WorkerInferReply> {
    const offered = this.link.settings.offers?.() ?? [];
    if (!offered.includes('model.infer') || !this.link.settings.adapter.infer) {
      throw new ModelError(`Base ${this.link.settings.id} does not offer 'model.infer'.`);
    }
    const reply = await this.link.settings.adapter.infer(callerBaseId, validated);
    return verifyRemoteInferenceReply(validated.model, reply);
  }
  private write(rpc: Record<string, unknown>, request: boolean): void {
    if (this.ended || this.ws.readyState !== WebSocket.OPEN) throw Error('Worker connection closed.');
    const body = JSON.stringify({ sequence: this.sent + 1, rpc });
    if (Buffer.byteLength(body) > MAX_WORKER_BODY_BYTES) throw Error('Worker message exceeds its bound.');
    const encoded = JSON.stringify({
      session: this.session,
      body,
      headers: signedHeaders(
        this.link.settings.id,
        this.link.settings.key,
        request ? 'req' : 'res',
        'FRAME',
        PATH + '/' + this.session,
        body,
        undefined,
        this.link.settings.trust?.required ? this.link.settings.trust.root : undefined,
      ),
    });
    // A message whose encoded frame is too large is refused on its own: the session and its other requests stay up.
    // Within the raw content limits, JSON escaping (body, then body inside the envelope) can still exceed the frame.
    if (Buffer.byteLength(encoded) > MAX_FRAME_BYTES) throw Error('Worker message exceeds its bound after encoding.');
    if (this.ws.bufferedAmount + Buffer.byteLength(encoded) > MAX_FRAME_BYTES) {
      this.end();
      throw Error('Worker transport saturated.');
    }
    this.sent++;
    this.link.linkLoad.recordBytes(this.remote, Buffer.byteLength(encoded), 0);
    this.ws.send(encoded, (e) => {
      if (e) this.end();
    });
  }
  private reply(id: string, result?: unknown, failed = false, errorMessage?: string) {
    if (this.ended) return;
    this.write(
      {
        jsonrpc: '2.0',
        id,
        ...(failed
          ? { error: { code: -32003, message: errorMessage ?? 'Worker request refused.' } }
          : { result: result ?? null }),
      },
      false,
    );
  }
  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.link.requestMs,
    heartbeat = false,
  ): Promise<unknown> {
    // The outstanding heartbeat (one at most, see startHeartbeat) does not take a work slot.
    if (!heartbeat && this.pending.size - (this.pending.has(this.pingId) ? 1 : 0) >= MAX_RPC_INFLIGHT)
      return Promise.reject(Error('Worker pending request bound reached.'));
    const finishInFlight = this.link.linkLoad.incInFlight(this.remote);
    return new Promise((rawResolve, rawReject) => {
      const resolve = (v: unknown) => {
        finishInFlight();
        rawResolve(v);
      };
      const reject = (e: unknown) => {
        finishInFlight();
        rawReject(e);
      };
      // B-046: a timeout that fires late because this process's event loop was stalled is not evidence the peer is
      // gone: the peer did not get its full budget, and expired timers run before sockets are read. Such a late verdict
      // is deferred once by a fresh budget from the moment the loop resumed; a peer that really is gone still times out
      // after it (worst case: budget + stall + budget, plus at most one budget while received frames are still being
      // verified, below). An on-time timeout is final, as before. Whether a system
      // sleep counts as a stall depends on the platform's monotonic clock; it is not relied on here.
      // Every verdict (on time, late, or after the grace budget, whose timer can itself fire late after a second stall)
      // first lets an answer already received win. It waits one full loop turn (two nested setImmediate): on Unix the
      // poll phase reads the socket before the first one runs, but on Windows (IOCP) the poll phase only collects the
      // completion and the read callback runs in the next turn's pending phase (#278 Windows CI run 43105159883).
      // The verdict then waits for the frames already queued on `incoming` to be verified and applied, for at most one
      // more budget: each queued frame awaits the registry (in serve, nervous-process calls with their own timeouts), so
      // waiting for the whole queue could delay a verdict by many budgets.
      const id = randomUUID(),
        started = performance.now(),
        afterLoopTurn = (next: () => void) => setImmediate(() => setImmediate(next)),
        // B-046 diagnosis: a timeout verdict carries what it saw (no payload, identity or secret), so a CI failure that
        // ends a session says whether the loop was stalled, frames were still queued or nothing arrived.
        timing: Record<string, unknown> = { method, role: this.role, budgetMs: timeoutMs },
        expire = () =>
          afterLoopTurn(() => {
            let cap: NodeJS.Timeout | undefined;
            const queuedAtVerdict = this.queued;
            void Promise.race([this.incoming, new Promise<void>((done) => (cap = setTimeout(done, timeoutMs)))]).then(
              () => {
                clearTimeout(cap);
                if (!this.pending.has(id)) return;
                const now = performance.now();
                reject(
                  Error('Worker result unknown after timeout.', {
                    cause: {
                      ...timing,
                      atMs: Math.round(now),
                      elapsedMs: Math.round(now - started),
                      queuedAtVerdict,
                      queuedAfterWait: this.queued,
                      lastFrameAgoMs: this.lastFrameAt ? Math.round(now - this.lastFrameAt) : null,
                      pending: this.pending.size,
                      incomingActive: this.active,
                      incomingPing: this.pingActive,
                    },
                  }),
                );
              },
            );
          }),
        timer = setTimeout(() => {
          const pending = this.pending.get(id);
          if (!pending) return;
          const late = performance.now() - started - timeoutMs;
          timing.firstLatenessMs = Math.round(late);
          if (late > Math.max(25, timeoutMs / 4)) {
            timing.graced = true;
            pending.timer = setTimeout(expire, timeoutMs);
          } else expire();
        }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (heartbeat) this.pingId = id;
      // Timed-out requests retain admission until a late result or disconnect; timeout does not prove cancellation.
      try {
        this.write({ jsonrpc: '2.0', id, method, params }, true);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async negotiate(epoch: number, cursor: number): Promise<void> {
    this.epoch = epoch;
    this.cursor = cursor;
    const reply = await this.request(
      'worker.hello',
      { version: WORKER_PROTOCOL_VERSION, epoch, cursor, offers: this.link.settings.offers?.() ?? [] },
      5000,
    );
    if (
      !object(reply) ||
      reply.version !== WORKER_PROTOCOL_VERSION ||
      reply.session !== this.session ||
      reply.epoch !== epoch ||
      reply.cursor !== cursor
    )
      throw Error('Worker negotiation failed.');
    this.ready = true;
    clearTimeout(this.helloTimer);
    this.startHeartbeat();
    if (reply.offers !== undefined) await this.link.observe(this.remote, reply.offers);
  }
  private startHeartbeat() {
    this.heartbeat = setInterval(() => {
      // The ping still in flight decides liveness (its verdict ends the session); a tick does not stack another one.
      if (this.pingOutstanding) return;
      this.pingOutstanding = true;
      this.request(
        'worker.ping',
        this.role === 'worker' ? { offers: this.link.settings.offers?.() ?? [] } : {},
        Math.min(this.link.heartbeatMs, this.link.requestMs),
        true,
      ).then(
        (res) => {
          this.pingOutstanding = false;
          if (this.role === 'worker' && object(res) && res.offers !== undefined) {
            void this.link.observe(this.remote, res.offers).catch(() => {});
          }
        },
        (e: unknown) => this.end(e),
      );
    }, this.link.heartbeatMs);
  }
  /** `cause` (B-046 diagnosis) is attached to the rejections of requests still pending, never to a reply. */
  end(cause?: unknown) {
    if (this.ended) return;
    this.ended = true;
    this.ready = false;
    clearTimeout(this.helloTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('Worker connection lost; result may be unknown.', cause === undefined ? undefined : { cause }));
    }
    this.pending.clear();
    this.ws.terminate();
    this.link.closed(this);
  }
}
/** Outbound workers authenticate with their enrolled base keys, never the owner's root/API credential. */
export class WorkerLink {
  readonly settings: Settings;
  readonly heartbeatMs: number;
  readonly requestMs: number;
  readonly linkLoad: LinkLoadTracker;
  private reconnectMs: number;
  private hasConnectedOnce = new Set<string>();
  private server = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  private peers = new Map<string, Peer>();
  private client?: Peer;
  private connecting?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private stopped = true;
  private upgradeSockets = new Set<Duplex>();
  private connectingSocket?: WebSocket;
  private upgrades = 0;
  private nextAttempt = 0;
  private failures = 0;
  private cleanup = new Set<Promise<void>>();
  private authority?: { bases: BaseEntry[]; main?: string };
  private authorityInFlight?: Promise<{ bases: BaseEntry[]; main?: string }>;
  private authorityDirty = false;
  private authorityTimer?: NodeJS.Timeout;
  private unwatchRegistry?: () => void;
  constructor(settings: Settings) {
    this.settings = settings;
    this.heartbeatMs = settings.heartbeatMs ?? 30000;
    this.requestMs = settings.requestMs ?? 10000;
    this.reconnectMs = settings.reconnectMs ?? 1000;
    this.linkLoad = settings.linkLoad ?? new LinkLoadTracker();
    this.unwatchRegistry = settings.registry.onChange?.(() => this.refreshAuthority(true).then(() => undefined));
  }
  currentAuthority() {
    return this.authority;
  }
  async refreshAuthority(force = false): Promise<{ bases: BaseEntry[]; main?: string }> {
    if (force) this.authorityDirty = true;
    while (this.authorityInFlight) {
      const current = await this.authorityInFlight;
      if (!this.authorityDirty) return current;
    }
    this.authorityInFlight = (async () => {
      try {
        do {
          this.authorityDirty = false;
          const [bases, main] = await Promise.all([
            this.settings.registry.bases(),
            this.settings.registry.main?.() ?? Promise.resolve(undefined),
          ]);
          this.authority = { bases, main };
        } while (this.authorityDirty);
        return this.authority;
      } finally {
        this.authorityInFlight = undefined;
      }
    })();
    return this.authorityInFlight;
  }
  attach(server: Server) {
    server.on('upgrade', (request, socket, head) => {
      void this.upgrade(request, socket, head);
    });
  }
  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const refuse = (status: number) => {
      if (socket.destroyed) return;
      socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`, () => socket.destroy());
    };
    if (this.stopped || this.server.clients.size + this.upgrades >= MAX_RPC_CONNECTIONS) {
      refuse(503);
      return;
    }
    if (
      request.method !== 'GET' ||
      request.url !== PATH ||
      'origin' in request.headers ||
      request.headers.authorization
    ) {
      refuse(401);
      return;
    }
    this.upgrades++;
    this.upgradeSockets.add(socket);
    const deadline = setTimeout(() => socket.destroy(), 5000);
    try {
      const { bases, main } = await this.refreshAuthority();
      if (main !== this.settings.id) throw Error('Not coordinator.');
      let from: string;
      try {
        from = verifySigned(
          request.headers as Record<string, string>,
          'req',
          'GET',
          PATH,
          '',
          bases,
          this.upgradeNonces,
          undefined,
          this.settings.trust,
        );
      } catch (e) {
        const why = e instanceof Error ? e.message : 'invalid';
        // As the Kaji listener (F-172-T03): an unknown base, a drifting clock or a root rotation is a fault, not an attack.
        if (why === 'unsigned' || why === 'bad signature' || why === 'replayed')
          this.settings.onAttack?.(
            `${String(request.headers['x-kaji-base'] ?? 'no base').slice(0, 40)} ${PATH}: ${why}`,
          );
        throw e;
      }
      if (from === this.settings.id) throw Error('Self connection.');
      if (this.stopped || socket.destroyed) throw Error('Stopped.');
      clearTimeout(deadline);
      this.server.handleUpgrade(request, socket, head, (ws) => {
        new Peer(this, ws, from, 'coordinator', bases.find((b) => b.baseId === from)!.publicKey);
      });
    } catch {
      refuse(401);
    } finally {
      clearTimeout(deadline);
      this.upgradeSockets.delete(socket);
      this.upgrades--;
    }
  }
  private upgradeNonces = new Nonces(4096);
  private peerOffers = new Map<string, string[]>();
  offersOf(base: string): string[] | undefined {
    const offers = this.peerOffers.get(base);
    return offers ? [...offers] : undefined;
  }
  async observe(remote: string, offers: unknown) {
    if (
      !Array.isArray(offers) ||
      offers.length > 20 ||
      offers.some((v) => typeof v !== 'string' || !OFFER_NAME.test(v) || v === 'kaji.run')
    )
      throw Error('Invalid worker capabilities.');
    const unique = [...new Set(offers as string[])];
    this.peerOffers.set(remote, unique);
    this.settings.onOffers?.(remote, unique);
    // B-444-T03: the hello and the ping are answered without waiting for the store to record presence. That write
    // (a nervous-process call) took 0.6-2.6 s on loaded Windows runners, past the ping budget and near the 5 s hello
    // budget, so a slow store ended or blocked healthy sessions. The arriving frame is the liveness event; the budgets
    // still end a session whose peer stops answering. A failed write is retried by the next ping (`seen` keeps the newest).
    this.recordSeen(remote);
  }
  // B-444-T05: the store serves one call at a time, so a presence write per heartbeat that takes longer than the
  // heartbeat interval piled up ahead of a worker.run's own calls and held its reply past the request budget (a
  // follow-up write queued behind each of them did the same). Presence is news only at the scale of ONLINE_MS (90 s):
  // one write per peer at most every SEEN_EVERY_MS, none while the last is still in flight.
  private seenAt = new Map<string, number>();
  private seenInFlight = new Set<string>();
  private recordSeen(remote: string) {
    const now = Date.now();
    if (this.seenInFlight.has(remote) || now - (this.seenAt.get(remote) ?? 0) < SEEN_EVERY_MS) return;
    this.seenAt.set(remote, now);
    this.seenInFlight.add(remote);
    void this.settings.registry
      .seen({ [remote]: new Date(now).toISOString() })
      .catch(() => {})
      .finally(() => this.seenInFlight.delete(remote));
  }
  accept(peer: Peer) {
    const old = this.peers.get(peer.remote);
    this.peers.set(peer.remote, peer);
    this.settings.log?.(`Worker connected: ${peer.remote}, protocol ${WORKER_PROTOCOL_VERSION}.`);
    if (old && old !== peer) old.end();
  }
  closed(peer: Peer) {
    if (this.peers.get(peer.remote) === peer) this.peers.delete(peer.remote);
    if (this.client === peer) {
      this.client = undefined;
      this.defer();
    }
    if (!this.peers.has(peer.remote) && this.client?.remote !== peer.remote) {
      this.peerOffers.delete(peer.remote);
    }
    if (peer.role === 'worker') {
      const cleanup = this.settings.adapter.close(peer.remote, peer.session).catch(() => {
        this.settings.log?.('Worker session cleanup unavailable.');
      });
      this.cleanup.add(cleanup);
      void cleanup.finally(() => this.cleanup.delete(cleanup));
    }
  }
  connected(base: string): boolean {
    return (this.peers.get(base)?.ready ?? false) || (this.client?.remote === base && this.client.ready);
  }
  async infer(
    targetBaseId: string,
    req: Omit<WorkerInferRequest, 'callerBaseId' | 'targetBaseId'> & { callerBaseId?: string; targetBaseId?: string },
    timeoutMs = this.requestMs,
  ): Promise<WorkerInferReply> {
    const validated = validateWorkerInferRequest({
      ...req,
      callerBaseId: req.callerBaseId ?? this.settings.id,
      targetBaseId,
    });
    if (validated.callerBaseId !== this.settings.id) {
      throw new ModelError('Remote inference callerBaseId must match this base.');
    }
    if (validated.targetBaseId === this.settings.id) {
      throw new ModelError('Remote inference targetBaseId must name another enrolled base.');
    }
    const bases = await this.settings.registry.bases();
    const self = bases.find((b) => b.baseId === this.settings.id && b.status === 'enrolled');
    const target = bases.find((b) => b.baseId === targetBaseId && b.status === 'enrolled');
    if (!self || !isTailscaleAddress(self.address) || !target || !isTailscaleAddress(target.address)) {
      throw new ModelError(
        `Remote inference requires mutual Tailscale enrolment for ${this.settings.id} and ${targetBaseId}.`,
      );
    }
    const direct = this.peers.get(targetBaseId);
    const peer = direct?.ready ? direct : this.client?.ready ? this.client : undefined;
    if (!peer) {
      throw new ModelError(`No negotiated worker session to reach ${targetBaseId}.`);
    }
    const knownOffers = this.offersOf(targetBaseId);
    if (peer.remote === targetBaseId) {
      if (!knownOffers?.includes('model.infer')) {
        throw new ModelError(`Base ${targetBaseId} does not offer 'model.infer'.`);
      }
    } else {
      const relay = bases.find((b) => b.baseId === peer.remote && b.status === 'enrolled');
      if (!relay || !isTailscaleAddress(relay.address)) {
        throw new ModelError(`Coordinator ${peer.remote} is not an enrolled Tailscale relay.`);
      }
      if (knownOffers && !knownOffers.includes('model.infer')) {
        throw new ModelError(`Base ${targetBaseId} does not offer 'model.infer'.`);
      }
    }
    try {
      const raw = await peer.request('worker.infer', validated as unknown as Record<string, unknown>, timeoutMs);
      return verifyRemoteInferenceReply(validated.model, raw);
    } catch (err) {
      if (err instanceof ModelError) throw err;
      throw new ModelError(err instanceof Error ? err.message : 'Remote inference request failed.');
    }
  }
  async forwardInfer(validated: WorkerInferRequest): Promise<WorkerInferReply> {
    const bases = await this.settings.registry.bases();
    const caller = bases.find((b) => b.baseId === validated.callerBaseId && b.status === 'enrolled');
    const target = bases.find((b) => b.baseId === validated.targetBaseId && b.status === 'enrolled');
    if (!caller || !isTailscaleAddress(caller.address) || !target || !isTailscaleAddress(target.address)) {
      throw new ModelError(
        `Remote inference forwarding requires mutual Tailscale enrolment for ${validated.callerBaseId} and ${validated.targetBaseId}.`,
      );
    }
    if (!this.offersOf(validated.targetBaseId)?.includes('model.infer')) {
      throw new ModelError(`Base ${validated.targetBaseId} does not offer 'model.infer'.`);
    }
    const peer = this.peers.get(validated.targetBaseId);
    if (!peer?.ready) {
      throw new ModelError(`Inference endpoint ${validated.targetBaseId} is not connected.`);
    }
    try {
      const raw = await peer.request(
        'worker.infer',
        validated as unknown as Record<string, unknown>,
        validated.timeoutMs ?? this.requestMs,
      );
      return verifyRemoteInferenceReply(validated.model, raw);
    } catch (err) {
      if (err instanceof ModelError) throw err;
      throw new ModelError(err instanceof Error ? err.message : 'Forwarded remote inference failed.');
    }
  }
  async run(base: string, item: WorkerItem, timeoutMs: number): Promise<unknown> {
    const peer = this.peers.get(base);
    if (!peer?.ready) throw Error('No outbound worker session.');
    if (!item.sequence) throw Error('Durable worker stream sequence required.');
    return peer.request(
      'worker.run',
      {
        item,
        epoch: peer.epoch,
        expires: Math.min(item.deadline ?? Number.MAX_SAFE_INTEGER, Date.now() + WORKER_LEASE_MS),
      },
      timeoutMs,
    );
  }
  async cancel(base: string, id: string, reason: string): Promise<{ status: string; result?: unknown }> {
    const peer = this.peers.get(base);
    if (!peer?.ready) throw Error('No outbound worker session.');
    const result = await peer.request('worker.cancel', { id, reason }, 2000);
    if (!object(result) || !['requested', 'completed', 'cancelled'].includes(String(result.status)))
      throw Error('Invalid worker cancellation result.');
    return result as { status: string; result?: unknown };
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.unwatchRegistry ??= this.settings.registry.onChange?.(() => this.refreshAuthority(true).then(() => undefined));
    this.timer = setInterval(() => {
      void this.connect();
    }, this.reconnectMs);
    this.authorityTimer = setInterval(
      () => {
        void this.refreshAuthority().catch(() => {});
      },
      Math.max(this.heartbeatMs * 4, 2000),
    );
    void this.refreshAuthority().catch(() => {});
    void this.connect();
  }
  private defer() {
    this.failures = Math.min(this.failures + 1, 5);
    this.nextAttempt =
      Date.now() + Math.min(30000, this.reconnectMs * 2 ** this.failures) * (0.8 + Math.random() * 0.2);
  }
  private connect(): Promise<void> {
    if (this.stopped || this.client || Date.now() < this.nextAttempt) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = this.connectOnce()
      .catch(() => this.defer())
      .finally(() => {
        this.connecting = undefined;
      });
    return this.connecting;
  }
  private async connectOnce() {
    const { bases, main: owner } = await this.refreshAuthority();
    if (!owner || owner === this.settings.id) return;
    const target = bases.find((b) => b.baseId === owner && b.status === 'enrolled');
    if (!target || !bases.some((b) => b.baseId === this.settings.id && b.status === 'enrolled')) return;
    const session = randomUUID(),
      state = await this.settings.adapter.open(
        owner,
        session,
        createPublicKey(this.settings.key).export({ type: 'spki', format: 'der' }).toString('base64'),
        target.publicKey,
      );
    let peer: Peer | undefined;
    try {
      if (this.stopped) throw Error('Stopped.');
      const socket = new WebSocket(this.settings.address(target.address) + PATH, {
        headers: signedHeaders(
          this.settings.id,
          this.settings.key,
          'req',
          'GET',
          PATH,
          '',
          undefined,
          this.settings.trust?.required ? this.settings.trust.root : undefined,
        ),
        maxPayload: MAX_FRAME_BYTES,
        perMessageDeflate: false,
        handshakeTimeout: 5000,
      });
      this.connectingSocket = socket;
      await new Promise<void>((resolve, reject) => {
        socket.once('error', reject);
        socket.once('open', () => {
          this.connectingSocket = undefined;
          if (this.hasConnectedOnce.has(owner)) this.linkLoad.recordReconnect(owner);
          else this.hasConnectedOnce.add(owner);
          peer = new Peer(this, socket, owner, 'worker', target.publicKey, session);
          peer.epoch = state.epoch;
          this.client = peer;
          resolve();
        });
      });
      if (this.stopped) {
        peer!.end();
        return;
      }
      await peer!.negotiate(state.epoch, state.cursor);
      this.failures = 0;
      this.nextAttempt = 0;
    } catch (e) {
      this.connectingSocket = undefined;
      if (peer) peer.end();
      else await this.settings.adapter.close(owner, session);
      throw e;
    }
  }
  dropIncoming() {
    for (const socket of this.upgradeSockets) socket.destroy();
    for (const ws of this.server.clients) ws.terminate();
    for (const peer of this.peers.values()) peer.end();
    for (const base of this.peers.keys()) {
      if (this.client?.remote !== base) this.peerOffers.delete(base);
    }
    this.peers.clear();
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.authorityTimer) clearInterval(this.authorityTimer);
    this.unwatchRegistry?.();
    this.unwatchRegistry = undefined;
    this.connectingSocket?.terminate();
    this.client?.end();
    this.dropIncoming();
    // B-118: what is still in flight (a connection attempt waiting on the store, session cleanups) gets a bounded
    // grace period; it settles on its own afterwards. An unbounded wait here held every later close behind it.
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([this.connecting, ...this.cleanup]),
      new Promise<void>((done) => (grace = setTimeout(done, WORKER_STOP_GRACE_MS))),
    ]);
    clearTimeout(grace);
  }
}
