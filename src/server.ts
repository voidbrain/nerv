import { CommonSettingsRefused } from './common-settings.ts';
import { explainActionFailure } from './action-failure.ts';
import { SessionBook } from './session-book.ts';
import { parseLaneNext } from './lane-next.ts';
import { DEVICE_IDLE_MS, DeviceBook, deviceName, PairingCodes, QR_PAIRING_CODE_TTL_MS } from './device-book.ts';
import {
  isLoopbackBase,
  pairingBase,
  pairingLink,
  phoneBaseHint,
  qrEncoder,
  qrRows,
  type PhoneBase,
  type QrEncoder,
} from './pairing-qr.ts';
import { plainHttpsOrigin } from './pairing-address.ts';
import { DashboardFeed } from './dashboard-feed.ts';
import type { AppsApi } from './apps-api.ts';
import { readGauntletResults } from './gauntlet-results.ts';
import { toolListing } from './tool-listing.ts';
import { createServer, type IncomingMessage, type RequestListener } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { NativeAuth } from './native-auth.ts';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { realpath, stat, readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import type { StoreApi } from './runtime.ts';
import { validPage } from './comms-view.ts';
import { ownerApproval } from './batch-river.ts';
import { DEFAULT_QUEUE_RUNNER } from './queue-runs.ts';
import { QueueCancelledError, QueueFullError, validChatConversation } from './request-queue.ts';
import type { Pilot, PilotPatch } from './pilots.ts';
import { attachRpcSocket } from './socket.ts';
import { handleGitRoute, type GitApi } from './git-routes.ts';
import { attachTerminalSocket, handleTerminalRoute, isTerminalUpgrade } from './terminal-routes.ts';
import type { Terminals } from './terminals.ts';
import { servesHost, type HostNames } from './host-check.ts';
import { toChecklistSurface } from './lists.ts';
import { buildInfo, checkRevisionSkew } from './build.ts';
import type { UpdateAvailability } from './update-availability.ts';
import type { ManualUpdateDeps, ManualUpdateResult } from './manual-update.ts';
import type { AutoUpdatePolicy, AutoUpdateSchemaCheck } from './update-policy.ts';
import { createUpdateHandlers, type UpdateControl } from './server-update.ts';
import { handleCompareRoute } from './version-compare-routes.ts';
import { codingRunsQuery } from './coding-job-history.ts';
import { readJobPress } from './job-press.ts';
import { readUpdaterStatus } from './updater-status.ts';
import { validCodingJobId } from './coding-job-view.ts';
import { validatePlacesRequest } from './failure-links.ts';
import { parseRunnerEvents } from './job-events.ts';
import { externalAgentJobs } from './running-agents.ts';
import type { ServiceHost } from './node-lifecycle-execution.ts';
import { HealthSampleStore, startLocalHealthSampler } from './health-samples.ts';
import { LastLines } from './last-lines.ts';
import { queueAgents } from './queue-agents.ts';
import { parseQueueSetting, queueTerms } from './queue-setting.ts';
import { ActionStillRunning, RpcFault, SETTING_CHANGED } from './rpc.ts';
import { confirmPushToTalkDraft, preparePushToTalkDraft, prepareSpokenReply, type VoiceLanguage } from './voice.ts';
import type { ModelChange } from './model-setup.ts';
import { MODEL_TIMEOUT_MS, validKeepAlive } from './model.ts';
import { MAX_STEPS } from './misato.ts';
import type { DocumentStore } from './documents.ts';
import { OpenverseBusyError, type OpenverseClient } from './openverse.ts';
import { MAX_PHOTO_BYTES, type PhotoOwnerKind, type PhotoStore } from './photos.ts';
import { readConfig } from './config.ts';
import { COMMAND_CATALOG } from './chat-command.ts';
import { QUICK_RUN_TIMEOUT_MS, UnknownQuickCommand } from './quick-command-run.ts';
import { builtinPackRegistry, fpvFleetSnapshot } from './packs.ts';
import { PLACEMENT_PROBE_BODY_BYTES, placementProbe } from './placement-campaign.ts';
import { applyGapDecisions } from './gap-decisions.ts';
import { applyFindingDecisions } from './finding-decisions.ts';
import { parseGoOn } from './window-hold.ts';
import { handleDatabaseRoute, type Databases } from './database.ts';
import { handleFilesRoute, type FileRoots } from './files.ts';
import { readSshConfigApart } from './ssh-config.ts';
import { SshHostRefused } from './ssh-hosts.ts';
import { workUsageStore } from './usage-allowance.ts';
import { readUsage } from './usage-read.ts';
import { readReviewTokens } from './review-tokens.ts';
import { LastGoodReads } from './live-index-cache.ts';
import { readHostUsage } from './host-usage.ts';
import { stepLandings } from './step-landing.ts';
import { gateCallTimeoutMs } from './executors.ts';

type PhotoStoreHost = StoreApi & {
  photos?: PhotoStore;
  documents?: DocumentStore;
};

const PHOTO_ROUTE_KINDS: Readonly<Record<string, PhotoOwnerKind>> = {
  recipes: 'recipe',
  crashes: 'crash',
  parts: 'part',
  batteries: 'battery',
};

function resolvePhotoOwner(s: PhotoStoreHost, kind: PhotoOwnerKind, id: string): string | undefined {
  if (kind === 'recipe') return s.documents?.get(id)?.id;
  return builtinPackRegistry.resolvePhotoOwner(s, kind, id);
}
export async function body(req: IncomingMessage, limit = 8192): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > limit) throw new Error('Request too large.');
    chunks.push(bytes);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected JSON object.');
  return value as Record<string, unknown>;
}
/** A login code for `open`: single use, short-lived, so the token itself never appears in a command line or a URL. */
export const LOGIN_CODE_TTL_MS = 60_000;
const MAX_LOGIN_CODES = 5;
const QUICK_RUN_PATH = /^\/api\/quick-commands\/[a-z0-9][a-z0-9-]{0,39}\/run$/;
/** A dashboard session lasts 12 hours at most; a restart of the service ends it sooner. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;
const MAX_SESSIONS = 20;
export function makeServer(
  store: StoreApi,
  token: string | (() => string),
  options: {
    webRoot?: string;
    language?: string;
    timeZone?: string;
    base?: { id: string; name: string };
    tls?: { key: Buffer; cert: Buffer };
    native?: { auth: NativeAuth; fingerprint: string; port: number; webPort: number; panelPort?: number };
    loginCodeTtlMs?: number;
    sessionTtlMs?: number;
    onStop?: () => void;
    updateCheck?: (options: { channel: string; refresh: boolean }) => Promise<UpdateAvailability>;
    lifecycleHost?: () => ServiceHost;
    startUpdater?: ManualUpdateDeps['startUpdater'];
    /** B-123: where the outside updater leaves its status for `GET /api/update/status`. */
    updaterHome?: string;
    manualUpdate?: (input: { channel?: string; revision?: string }) => Promise<ManualUpdateResult>;
    updatePolicy?: AutoUpdatePolicy;
    saveUpdatePolicy?: (policy: AutoUpdatePolicy) => AutoUpdatePolicy | Promise<AutoUpdatePolicy>;
    checkSchemaSafety?: (revision?: string) => Promise<AutoUpdateSchemaCheck> | AutoUpdateSchemaCheck;
    readUpdatePolicy?: () => AutoUpdatePolicy;
    exposeUpdateControl?: (control: UpdateControl) => void;
    /** B-113: where dashboard sessions are kept (hashed) across restarts; memory only when absent. */
    sessionFile?: string;
    /** F-118: where paired devices are kept (hashed); memory only when absent. */
    deviceFile?: string;
    /** F-118: the clock for paired devices and pairing codes; tests move it. */
    clock?: () => number;
    /** F-118-T05: the QR encoder for pairing links; the vendored one by default (tests pass a double). */
    qrEncoder?: QrEncoder;
    /**
     * B-128: the address a phone opens (config phone.url, else this machine's tailnet name), used when Settings asks from
     * a loopback page; none by default (tests inject one; Tailscale never runs in tests).
     */
    phoneBase?: PhoneBase;
    /** Health sampling interval (F-103-T01 default 60 s); tests shorten it. */
    healthSampleIntervalMs?: number;
    /** F-170-T06: the harness work-usage store whose allowance snapshots feed the header's usage rings. */
    usageStore?: string;
    /** B-287: the names this base serves besides loopback and IP literals; none by default (tests inject them). */
    hostNames?: HostNames;
    /** F-172-T03: a refused cross-site request (a browser page's shape, not a stale session) is an attack signal. */
    onAttack?: (detail: string) => void;
    /** F-174-T24: the owner's SSH config, read only when a host is added; none by default, so no test reads it. */
    sshConfig?: string;
    /** F-174-T13: what the Coding page's Files window may show; without it there is none. */
    files?: () => FileRoots;
    /** F-174-T18: the SQLite databases the Coding page may read. */
    databases?: Databases;
    /** F-174-T16: the projects of the Coding page's Git window, and the ledger of what it does there. */
    git?: GitApi;
    /** F-174-T02: the terminals of the Coding page; none by default. The listener that takes them ends them. */
    terminals?: Terminals;
    /** F-265-T03: the Apps page's list; the owner's listener only, never the native companion's. */
    apps?: AppsApi;
  } = {},
) {
  if (options.native && !options.tls) throw new Error('Native pairing requires TLS.');
  // Read now, when the service starts: the dashboard shows the code running, not what the checkout holds later.
  const build = buildInfo();
  /** The harness work-usage store: allowance snapshots (F-170-T06) and review jobs' token counts (F-166-T21). */
  const usageStore = () => options.usageStore ?? workUsageStore();
  const loginCodes = new Map<string, number>();
  const codeTtl = options.loginCodeTtlMs ?? LOGIN_CODE_TTL_MS;
  // Login codes are bound to the admin token that minted them: a rotated token ends the pending ones (review of #700).
  let loginCodesFor = '';
  const dropExpired = () => {
    const now = Date.now();
    const fp = createHash('sha256').update(currentToken()).digest('hex');
    if (fp !== loginCodesFor) {
      loginCodesFor = fp;
      loginCodes.clear();
    }
    for (const [c, expires] of loginCodes) if (expires <= now) loginCodes.delete(c);
    sessions.dropExpired(now);
  };
  // Dashboard sessions (F-039): what a login code is swapped for, instead of the admin token. Random, expiring,
  // revocable; they may do what the admin can except mint login codes, so a session can never renew itself. B-113: with
  // `sessionFile` they survive a restart (an update), stored hashed and bound to the admin token (see SessionBook).
  /** F-090-T10: open job output streams (each polls the job's output every half second). */
  let outputStreams = 0;
  /** F-174-T07: what each queue's agent said last. */
  const lastLines = new LastLines(store);
  // B-300-T02: the pages the feed compares when the revision moves, with the limits the dashboard reads them with.
  const feed = store.dashboardRevision
    ? new DashboardFeed(
        () => store.dashboardRevision!(),
        {
          sorties: () => store.sorties(20),
          approvals: () => store.approvals(20),
          history: (since) => store.dashboardHistory(since),
          events: () => store.openEventCursors?.() ?? [],
        },
        () => (options.updaterHome ? readUpdaterStatus(options.updaterHome) : null),
        () => store.queueHealth?.() ?? null,
      )
    : undefined;
  // F-196-T01: each index read goes through its last good copy, so a failed read answers it marked stale.
  let lastGood: LastGoodReads | undefined;
  const fromIndex = <T>(route: string, key: string, read: () => Promise<T>): Promise<T> => {
    if (!store.indexCache) return read();
    lastGood ??= new LastGoodReads(store.indexCache(), {
      // One cheap probe checks whether the index is back; a stale key is read again only when it is read.
      probe: store.liveIndex ? { route: 'status', key: '', read: () => store.liveIndex!() } : undefined,
    });
    return lastGood.read(route, key, read);
  };
  // Review of #1419: while the index is down, a propose that leads to a PR or a record waits, on the server too.
  const waitsForIndex = (): string | null => {
    const down = lastGood?.down();
    return down ? `Waits for a fresh index: the Coordinator cannot be reached (${down.reason}).` : null;
  };
  let statusPollCount = 0;
  const { statusUpdate, handleUpdateRoute } = createUpdateHandlers({
    store,
    commit: build.commit,
    options,
    readBody: body,
  });
  const sessionTtl = options.sessionTtlMs ?? SESSION_TTL_MS;
  const currentToken = () => (typeof token === 'function' ? token() : token);
  if (currentToken().length < 24) throw new Error('NERV_TOKEN must be at least 24 characters.');
  const sessions = new SessionBook(currentToken, options.sessionFile, sessionTtl, MAX_SESSIONS);
  // F-118: a phone pairs once with a short code and keeps a device credential (90 days unused, revocable, ended by a
  // rotated admin token). It may do what a dashboard session may (see DeviceBook, PairingCodes).
  const devices = new DeviceBook(currentToken, options.deviceFile, { now: options.clock });
  const pairing = new PairingCodes({ now: options.clock, token: currentToken });
  // F-174-T68: a device that lapsed, or ended with a new admin token, leaves no layout. The native listener has no list.
  if (!options.native)
    void store
      .forgetUnpairedLayouts?.(devices.list().map((d) => d.id))
      .catch((e: unknown) =>
        console.error(`Terminal layouts not cleared: ${e instanceof Error ? e.message : String(e)}`),
      );
  const listener: RequestListener = async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (status: number, value: unknown) => {
      res.writeHead(status);
      res.end(JSON.stringify(value));
    };
    // B-287: a Host this listener does not serve (a DNS-rebinding name) is refused before routing.
    const host = req.headers.host;
    if (!servesHost(host, []) && !(host && options.hostNames && servesHost(host, await options.hostNames()))) {
      // F-172-T05: a foreign name pointing at this listener is how a web page probes it (DNS rebinding).
      options.onAttack?.(
        `${req.method} ${(req.url ?? '/').split('?')[0]!.slice(0, 60)} for host ${(host ?? 'none').slice(0, 60)}`,
      );
      reply(421, { error: 'Unknown host.' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (options.native && req.headers.origin) {
      options.onAttack?.(`${req.method} ${path.slice(0, 60)} from ${req.headers.origin.slice(0, 60)}`);
      reply(403, { error: 'Native clients only.' });
      return;
    }
    if (options.native && req.method === 'POST' && path === '/api/pairing/renew') {
      try {
        const value = await body(req);
        if (
          Object.keys(value).length !== 1 ||
          typeof value.ticket !== 'string' ||
          !req.headers.authorization?.startsWith('Bearer ')
        )
          throw new Error('Invalid renewal.');
        reply(201, options.native.auth.renew(value.ticket, req.headers.authorization.slice(7)));
      } catch {
        reply(400, {
          error:
            'Renewal refused or outcome unknown. Inspect paired clients and obtain a new invitation before recovery.',
        });
      }
      return;
    }
    if (options.native && req.method === 'POST' && path === '/api/pairing/claim') {
      try {
        const value = await body(req);
        if (Object.keys(value).length !== 1 || typeof value.ticket !== 'string') throw new Error('Invalid invitation.');
        reply(201, options.native.auth.claim(value.ticket));
      } catch {
        reply(400, { error: 'Invalid, expired or used invitation.' });
      }
      return;
    }
    if (!path.startsWith('/api/') && path !== '/api') {
      if (!options.webRoot || !['GET', 'HEAD'].includes(req.method ?? '')) {
        reply(404, { error: 'Unknown operation.' });
        return;
      }
      try {
        const root = await realpath(options.webRoot);
        const decoded = decodeURIComponent(path);
        if (decoded.split('/').some((part) => part.startsWith('.'))) {
          reply(404, { error: 'Not found.' });
          return;
        }
        const requested = resolve(root, '.' + decoded);
        if (!requested.startsWith(root + sep) && requested !== root) {
          reply(404, { error: 'Not found.' });
          return;
        }
        const requestedStat = await stat(requested).catch(() => null);
        // A folder with its own index.html (the dashboard) is served as that page; any other route is the Angular app.
        const folderIndex = requestedStat?.isDirectory()
          ? await stat(resolve(requested, 'index.html')).then(
              (st) => (st.isFile() ? resolve(requested, 'index.html') : null),
              () => null,
            )
          : null;
        const candidate = requestedStat?.isFile()
          ? requested
          : (folderIndex ?? (extname(path) ? null : resolve(root, 'index.html')));
        if (!candidate) {
          reply(404, { error: 'Not found.' });
          return;
        }
        const file = await realpath(candidate);
        if (!file.startsWith(root + sep)) {
          reply(404, { error: 'Not found.' });
          return;
        }
        const types: Record<string, string> = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.ttf': 'font/ttf',
          '.svg': 'image/svg+xml',
          '.png': 'image/png',
          '.ico': 'image/x-icon',
          '.json': 'application/json',
          '.webmanifest': 'application/manifest+json',
        };
        res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
        // F-163-T01: the page may ask the known bases' /api/alive, nothing else. Each address came from another base, so
        // it is checked again here, where it becomes part of a header.
        const others = (store.dashboards?.().origins ?? []).filter((o) => plainHttpsOrigin(o));
        res.setHeader(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'${others.map((o) => ' ' + o).join('')}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
        );
        // B-310: read before the head, so a file that cannot be read still answers 404 once.
        const content = req.method === 'HEAD' ? undefined : await readFile(file);
        res.writeHead(200);
        res.end(content);
        return;
      } catch {
        reply(404, { error: 'Not found.' });
        return;
      }
    }
    // Review of #700: the unauthenticated code exchanges take JSON only. A page on any origin can send a text/plain POST
    // without a preflight and so spend the failure budget (behind tailscale serve every client is 127.0.0.1); JSON needs a
    // preflight, which this server never answers.
    if (
      !options.native &&
      req.method === 'POST' &&
      (path === '/api/session/exchange' || path === '/api/device/pair' || path === '/api/push/opened') &&
      (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json'
    ) {
      options.onAttack?.(`${req.method} ${path} as ${(req.headers['content-type'] ?? 'no type').slice(0, 40)}`);
      reply(415, { error: 'Send JSON (Content-Type: application/json).' });
      return;
    }
    // The browser half of `open`: a valid code is swapped once for the token; the web page keeps it in memory only.
    if (!options.native && req.method === 'POST' && path === '/api/session/exchange') {
      try {
        const value = await body(req);
        dropExpired();
        const code = value.code;
        if (Object.keys(value).length !== 1 || typeof code !== 'string' || !loginCodes.has(code)) {
          reply(401, { error: 'Login code invalid, used or expired: run open again.' });
          return;
        }
        loginCodes.delete(code);
        const session = randomBytes(32).toString('hex');
        sessions.add(session, Date.now() + sessionTtl, MAX_SESSIONS);
        reply(200, { token: session, expiresInMs: sessionTtl });
      } catch {
        reply(400, { error: 'Invalid request.' });
      }
      return;
    }
    // F-118: the phone half of `open --phone`: a typed pairing code is swapped once for a device credential.
    if (!options.native && req.method === 'POST' && path === '/api/device/pair') {
      try {
        const value = await body(req, 1024);
        const { code, name } = value;
        const clean = deviceName(name);
        if (Object.keys(value).some((k) => k !== 'code' && k !== 'name') || typeof code !== 'string' || !clean) {
          reply(400, { error: 'Send the pairing code and a device name (1 to 40 characters).' });
          return;
        }
        // Review of #707: a full book refuses before the code is taken, so the code stays usable after a revoke.
        if (devices.full()) {
          reply(409, { error: 'Too many paired devices: revoke one first.' });
          return;
        }
        const taken = pairing.take(code.slice(0, 32), req.socket.remoteAddress ?? '');
        if (typeof taken === 'object') {
          res.setHeader('Retry-After', String(Math.ceil(taken.retryAfterMs / 1000)));
          reply(429, { error: 'Too many pairing attempts; wait and try again.' });
          return;
        }
        if (taken === 'invalid') {
          reply(401, { error: 'Pairing code invalid, used or expired: run open --phone again.' });
          return;
        }
        const device = devices.pair(clean);
        if (!device) {
          reply(409, { error: 'Too many paired devices: revoke one first.' });
          return;
        }
        reply(200, {
          token: device.credential,
          device: { id: device.id, name: device.name },
          idleLimitMs: DEVICE_IDLE_MS,
        });
      } catch {
        reply(400, { error: 'Invalid request.' });
      }
      return;
    }
    // F-004-T09: the phone's service worker (B-170: or the page the tap opened) reports a tapped notification. It holds no bearer, so the receipt
    // itself is the credential: a one-off random value that only the push payload (encrypted to that device) carried.
    // It can mark that one push opened and nothing else.
    if (!options.native && req.method === 'POST' && path === '/api/push/opened') {
      try {
        const value = await body(req, 256);
        const { receipt, via = 'worker' } = value;
        // B-170: `via` says which route reported the tap (the worker, or the page it opened); the log shows it at a
        // phone check, without the receipt.
        if (
          Object.keys(value).some((k) => k !== 'receipt' && k !== 'via') ||
          typeof receipt !== 'string' ||
          receipt.length > 64 ||
          (via !== 'worker' && via !== 'page')
        ) {
          reply(400, { error: 'Send the receipt.' });
          return;
        }
        const opened = store.pushOpened ? await store.pushOpened(receipt) : false;
        console.log(`push: opened via ${via}: ${opened ? 'recorded' : 'unknown receipt'}`);
        reply(opened ? 200 : 404, opened ? { ok: true } : { error: 'Unknown receipt.' });
      } catch {
        reply(400, { error: 'Invalid request.' });
      }
      return;
    }
    // F-163-T01 (docs/decisions/base-addresses.md §2): a phone whose own base is off asks another base whether it is up.
    // No credential: the base id only, never cached, readable cross-origin only from the known bases' dashboard origins.
    if (!options.native && req.method === 'GET' && path === '/api/alive') {
      const known = store.dashboards?.();
      if (!known?.self) {
        reply(503, { error: 'Kaji unavailable.' });
        return;
      }
      res.setHeader('Vary', 'Origin');
      const origin = req.headers.origin;
      if (origin && known.origins.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
      reply(200, { ok: true, base: known.self });
      return;
    }
    const supplied = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from(`Bearer ${currentToken()}`);
    const root = supplied.length === expected.length && timingSafeEqual(supplied, expected);
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
    if (!options.native && !root && bearer) dropExpired();
    const admin = root || (!options.native && (sessions.has(bearer) || devices.use(bearer)));
    const client =
      !admin &&
      options.native?.auth.authenticate(
        req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '',
      );
    if (!admin && !client) {
      reply(401, { error: 'Authentication required.' });
      return;
    }
    if (
      !admin &&
      !(
        req.method === 'GET' &&
        ([
          '/api/status',
          '/api/doctor',
          '/api/health/metrics',
          '/api/update',
          '/api/update/policy',
          '/api/update/status',
          '/api/push/key',
          '/api/push/status',
          '/api/reminders',
          '/api/reminders/pending',
          '/api/reminders/page',
          '/api/inbox/history',
          '/api/dashboard/history',
          '/api/inbox',
          '/api/inbox/page',
          '/api/approvals',
          '/api/sorties',
          '/api/queue',
          '/api/lists/show',
          '/api/batteries',
          '/api/fleet',
          '/api/packs',
          '/api/commands',
        ].includes(path) ||
          /^\/api\/sorties\/[a-f0-9-]+(\/events)?$/.test(path) ||
          /^\/api\/bases\/[A-Za-z0-9-]{2,16}\/sorties\/[a-f0-9-]+$/.test(path) ||
          /^\/api\/photos\/[a-f0-9-]+$/.test(path))
      )
    ) {
      reply(403, { error: 'Read-only client.' });
      return;
    }
    // The owner's own sign-ins, the dashboard and a paired device (F-174-T28), never the admin token programs hold.
    const ownSignIn = () => {
      if (root || !admin) return undefined;
      const device = devices.list().find((d) => d.id === devices.idOf(bearer));
      // A device removed while its request was on the way is no dashboard.
      if (!device && !sessions.has(bearer)) return undefined;
      return { bearer, device: device?.name ?? 'dashboard', deviceId: device?.id ?? 'dashboard' };
    };
    const terminalsOn = () => options.terminals?.off() === null;
    // F-174-T24: a phone sees the hosts only where it may open a terminal and could read them there anyway.
    const seesHosts = (who: ReturnType<typeof ownSignIn>) =>
      who !== undefined && (who.deviceId === 'dashboard' || terminalsOn());
    try {
      if (options.terminals && !options.native && path === '/api/terminals/end') {
        // F-174-T72: `nerv service stop` and uninstall, before they stop the service. The admin token only: a page, a
        // phone or a program without it ends terminals one by one.
        if (!root) reply(403, { error: 'Only the CLI (with the admin token) can end every terminal.' });
        else if (req.method !== 'POST') reply(404, { error: 'Unknown operation.' });
        else {
          await options.terminals.end();
          reply(200, { ok: true });
        }
      } else if (options.terminals && !options.native && /^\/api\/terminals(\/|$)/.test(path)) {
        await handleTerminalRoute(options.terminals, req, path, ownSignIn, body, reply);
      } else if (!options.native && /^\/api\/ssh-(config|hosts)$/.test(path) && !seesHosts(ownSignIn())) {
        reply(403, { error: 'SSH hosts open only from the dashboard, or from a paired phone while terminals are on.' });
      } else if (!options.native && options.files && /^\/api\/files(\/|$)/.test(path)) {
        // F-174-T13: the same for every sign-in, as the terminals' own page is.
        const may = () => ownSignIn() !== undefined && terminalsOn();
        await handleFilesRoute(options.files(), req, path, may, body, reply, options.terminals?.remote);
      } else if (!options.native && options.databases && /^\/api\/databases(\/|$)/.test(path)) {
        const who = () => (terminalsOn() ? ownSignIn() : undefined);
        await handleDatabaseRoute(options.databases, req, res, path, who, body, reply);
      } else if (!options.native && options.git && /^\/api\/git(\/|$)/.test(path)) {
        const who = () => (terminalsOn() ? ownSignIn() : undefined);
        await handleGitRoute(options.git, req, path, who, body, reply);
      } else if (options.native && admin && req.method === 'POST' && path === '/api/pairing/tickets') {
        const value = await body(req);
        if (Object.keys(value).length !== 1 || typeof value.label !== 'string')
          throw new Error('Invalid client label.');
        reply(201, {
          version: 1,
          ...options.native.auth.issue(value.label),
          runtimeId: options.native.auth.runtimeId,
          port: options.native.port,
          webPort: options.native.webPort,
          fingerprint: options.native.fingerprint,
        });
      } else if (options.native && admin && req.method === 'POST' && path === '/api/pairing/panel-tickets') {
        const value = await body(req);
        if (Object.keys(value).some((k) => k !== 'label' && k !== 'scopes'))
          throw new Error('Invalid panel invitation.');
        if (!options.native.panelPort) {
          reply(409, { error: 'The panel link is off.' });
          return;
        }
        reply(201, {
          ...options.native.auth.issuePanel(value.label, value.scopes),
          port: options.native.panelPort,
          fingerprint: options.native.fingerprint,
        });
      } else if (options.native && admin && req.method === 'GET' && path === '/api/clients')
        reply(200, options.native.auth.clients());
      else if (options.native && admin && req.method === 'DELETE' && path.startsWith('/api/clients/'))
        reply(options.native.auth.revoke(path.split('/').at(-1)!) ? 200 : 404, { message: 'Revocation processed.' });
      else if (req.method === 'GET' && ['/api/reminders/page', '/api/inbox/history'].includes(path)) {
        if ([...url.searchParams.keys()].some((k) => !['before', 'limit'].includes(k)))
          throw new Error('Unknown history query.');
        const before = Number(url.searchParams.get('before') ?? 0),
          limit = Number(url.searchParams.get('limit') ?? 20);
        reply(
          200,
          path === '/api/reminders/page'
            ? await store.reminderPage(before, limit)
            : await store.inboxHistory(before, limit),
        );
      } else if (req.method === 'GET' && path === '/api/dashboard/stream') {
        if (options.native || !feed) {
          reply(404, { error: 'Dashboard stream unavailable.' });
          return;
        }
        // B-300-T02: an optional `since` (the history page's) asks for refreshes that name the changed parts.
        const since = url.searchParams.get('since') ?? undefined;
        if (
          [...url.searchParams.keys()].some((k) => k !== 'since') ||
          (since !== undefined && !Number.isFinite(Date.parse(since)))
        ) {
          reply(400, { error: 'Dashboard stream takes only a valid since.' });
          return;
        }
        if (!feed.connect(res, () => root || sessions.has(bearer) || devices.has(bearer), since))
          reply(503, { error: 'Dashboard stream capacity reached.' });
      } else if (req.method === 'GET' && path === '/api/commands') {
        reply(200, { commands: COMMAND_CATALOG });
      } else if (req.method === 'POST' && path === '/api/placement/plan') {
        if (options.native || !root) {
          reply(403, { error: 'Placement commands require the local admin token.' });
          return;
        }
        if (!store.selectExecution) throw new Error('Placement planning is unavailable.');
        const probe = placementProbe(await body(req, PLACEMENT_PROBE_BODY_BYTES));
        reply(200, {
          placement: probe.placement,
          selection: await store.selectExecution(probe.orchestration),
          budget: { timeoutMs: probe.timeoutMs, maxOutputTokens: probe.ask.maxTokens },
        });
      } else if (req.method === 'POST' && path === '/api/placement/run') {
        if (options.native || !root) {
          reply(403, { error: 'Placement commands require the local admin token.' });
          return;
        }
        if (!store.runOrchestratedJob) throw new Error('Placement execution is unavailable.');
        const value = await body(req, PLACEMENT_PROBE_BODY_BYTES);
        if (value.confirmExecute !== true) throw new Error('Placement execution needs confirmExecute: true.');
        const { confirmExecute: _confirmExecute, ...input } = value;
        const probe = placementProbe(input);
        // The probe may outlast the server's 15 s idle timeout; hold the socket for its own budget.
        req.setTimeout(probe.requestBudgetMs);
        res.once('finish', () => req.socket.setTimeout(15000));
        const result = await store.runOrchestratedJob({
          orchestration: probe.orchestration,
          ask: probe.ask,
          timeoutMs: probe.timeoutMs,
        });
        reply(200, {
          placement: probe.placement,
          selection: result.selection,
          inference: result.inference,
          provenance: result.provenance,
        });
      } else if (req.method === 'GET' && path === '/api/packs') {
        const home = (store as { home?: string }).home;
        const packsConfig = home ? readConfig(home).packs : undefined;
        reply(200, {
          packs: builtinPackRegistry.status(packsConfig),
          panels: builtinPackRegistry.enabledPanels(packsConfig),
        });
      } else if (req.method === 'GET' && path === '/api/dashboard/history') {
        if ([...url.searchParams.keys()].some((k) => k !== 'since')) throw new Error('Unknown dashboard query.');
        reply(200, await store.dashboardHistory(url.searchParams.get('since') ?? ''));
      } else if (req.method === 'GET' && path === '/api/inbox/page') {
        if ([...url.searchParams.keys()].some((k) => !['after', 'afterId', 'limit'].includes(k)))
          throw new Error('Unknown inbox query.');
        reply(
          200,
          await store.inboxPage(
            Number(url.searchParams.get('after') ?? 0),
            Number(url.searchParams.get('limit') ?? 5),
            url.searchParams.get('afterId') ?? undefined,
          ),
        );
      } else if (req.method === 'GET' && path === '/api/approvals') {
        if ([...url.searchParams.keys()].some((k) => k !== 'limit')) throw new Error('Unknown approvals query.');
        reply(200, await store.approvals(Number(url.searchParams.get('limit') ?? 5)));
      } else if (req.method === 'POST' && /^\/api\/approvals\/[a-f0-9-]+$/.test(path)) {
        const b = await body(req);
        const keys = Object.keys(b);
        if (
          !['approve', 'reject', 'edit'].includes(b.decision as string) ||
          keys.some((k) => k !== 'decision' && k !== 'useSuggestedFix') ||
          ('useSuggestedFix' in b && typeof b.useSuggestedFix !== 'boolean')
        )
          throw new Error('Decision must be approve, reject or edit.');
        // B-436-T03: an approved push and its PR answer after minutes; the idle limit would close this connection first.
        req.setTimeout(gateCallTimeoutMs(undefined)! + 5000);
        res.once('finish', () => req.socket.setTimeout(15000));
        // F-066-T02: the admin token is the API client; a dashboard session is the dashboard.
        const decided = await store.decide(
          path.split('/').at(-1)!,
          b.decision as 'approve' | 'reject' | 'edit',
          root ? 'api' : 'dashboard',
          b.useSuggestedFix === true ? { useSuggestedFix: true } : undefined,
        );
        // B-193: a failed approved action says why in plain words where the owner approved it.
        reply(200, decided.error ? { ...decided, failure: explainActionFailure(decided.error) } : decided);
      } else if (req.method === 'GET' && path === '/api/queue') {
        if (url.search) throw new Error('Queue status takes no query parameters.');
        reply(200, store.queueStatus?.() ?? { maxConcurrent: 1, maxQueued: 16, running: [], queued: [] });
      } else if (req.method === 'DELETE' && /^\/api\/queue\/[a-zA-Z0-9_-]{1,64}$/.test(path)) {
        const id = path.split('/').at(-1)!;
        const ok = store.cancelQueued?.(id) ?? false;
        reply(ok ? 200 : 404, ok ? { cancelled: true } : { error: 'Queued request not found.' });
      } else if (req.method === 'GET' && path === '/api/sorties') {
        if ([...url.searchParams.keys()].some((k) => !['limit', 'before', 'q'].includes(k)))
          throw new Error('Unknown sorties query.');
        reply(
          200,
          await store.sorties(
            Number(url.searchParams.get('limit') ?? 20),
            url.searchParams.get('before') ?? undefined,
            url.searchParams.get('q') ?? undefined,
          ),
        );
      } else if (req.method === 'POST' && /^\/api\/sorties\/[a-f0-9-]+\/spear$/.test(path)) {
        // Admin only (read-only clients stop above): the Spear never approves anything and never undoes executed effects.
        if (!store.spear) {
          reply(503, { error: 'Spear unavailable.' });
          return;
        }
        const b = await body(req);
        if (
          Object.keys(b).some((k) => k !== 'reason') ||
          (b.reason !== undefined && (typeof b.reason !== 'string' || !b.reason.trim() || b.reason.length > 500))
        )
          throw new Error('Spear takes an optional reason up to 500 characters.');
        const result = await store.spear(path.split('/')[3]!, (b.reason as string | undefined)?.trim() ?? 'dashboard');
        if (result) reply(200, result);
        else reply(404, { error: 'No sortie with that ID.' });
      } else if (req.method === 'POST' && /^\/api\/sorties\/[a-f0-9-]+\/retry$/.test(path)) {
        // Admin only (read-only clients stop above): the retry goes through the gate again, like the first attempt.
        if (!store.retrySortie) {
          reply(503, { error: 'Retry unavailable.' });
          return;
        }
        if (Object.keys(await body(req)).length) throw new Error('Retry takes no body.');
        const result = await store.retrySortie(path.split('/')[3]!);
        if (result) reply(200, result);
        else reply(404, { error: 'No sortie with that ID.' });
      } else if (req.method === 'GET' && /^\/api\/sorties\/[a-f0-9-]+$/.test(path)) {
        const found = await store.sortie(path.split('/')[3]!);
        if (found) reply(200, found);
        else reply(404, { error: 'No sortie with that ID.' });
      } else if (req.method === 'GET' && /^\/api\/sorties\/[a-f0-9-]+\/events$/.test(path)) {
        if ([...url.searchParams.keys()].some((k) => !['after', 'limit'].includes(k)))
          throw new Error('Unknown events query.');
        reply(
          200,
          await store.events(
            path.split('/')[3]!,
            Number(url.searchParams.get('after') ?? 0),
            Number(url.searchParams.get('limit') ?? 50),
          ),
        );
      } else if (req.method === 'POST' && path === '/api/tools/regrant') {
        if (!store.regrantTools) {
          reply(404, { error: 'Tool regrant unavailable.' });
          return;
        }
        try {
          reply(200, await store.regrantTools());
        } catch (e) {
          reply(400, { error: e instanceof Error ? e.message : 'Could not regrant tools.' });
        }
      } else if (admin && options.apps && /^\/api\/apps(?:\/|$)/.test(path)) {
        const { status, body: answer } = await options.apps(req, url);
        reply(status, answer);
      } else if (req.method === 'GET' && path === '/api/modules') {
        // F-159: one switch per MCP server and built-in pack; off keeps grants and data.
        if (url.search) throw new Error('Unknown modules query.');
        reply(200, { modules: store.modules ? await store.modules() : [] });
      } else if (req.method === 'PUT' && /^\/api\/modules\/[a-z][a-z0-9-]{0,39}$/i.test(path) && store.setModule) {
        const b = await body(req);
        if (Object.keys(b).length !== 1 || typeof b.on !== 'boolean') {
          reply(400, { error: 'Send {"on": true} or {"on": false}.' });
          return;
        }
        try {
          reply(200, { modules: await store.setModule(path.split('/')[3]!, b.on) });
        } catch (e) {
          const message = (e as Error).message;
          reply(message.startsWith('No module ') ? 404 : 400, { error: message });
        }
      } else if (path === '/api/quick-commands' && store.quickCommands && store.saveQuickCommands) {
        // F-131-T01: any admin (dashboard session or paired phone) may edit the list; it can hold granted reads only.
        if (req.method === 'GET') {
          if (url.search) throw new Error('Unknown quick commands query.');
          reply(200, { commands: await store.quickCommands() });
        } else if (req.method === 'PUT') {
          const b = await body(req, 64 * 1024);
          if (Object.keys(b).length !== 1 || !('commands' in b)) throw new Error('Send {"commands": [...]}.');
          reply(200, { commands: await store.saveQuickCommands(b.commands) });
        } else reply(405, { error: 'Use GET or PUT.' });
      } else if (req.method === 'POST' && QUICK_RUN_PATH.test(path) && store.runQuickCommand) {
        // The run takes the command id only: never a server, tool or arguments, so it cannot call any granted tool.
        if (Object.keys(await body(req)).length) {
          reply(400, { error: 'A run takes only the command id, in its path.' });
          return;
        }
        req.setTimeout(MODEL_TIMEOUT_MS + QUICK_RUN_TIMEOUT_MS + 5000);
        res.once('finish', () => req.socket.setTimeout(15000));
        try {
          const out = await store.runQuickCommand(path.split('/')[3]!);
          reply(out.result ? 200 : out.ran ? 502 : 409, out);
        } catch (e) {
          if (!(e instanceof UnknownQuickCommand)) throw e;
          reply(404, { error: e.message });
        }
      } else if (req.method === 'GET' && path === '/api/live-index') {
        if (url.search) throw new Error('Unknown live index query.');
        if (!store.liveIndex) {
          reply(404, { error: 'Live index unavailable.' });
          return;
        }
        reply(200, await fromIndex('status', '', () => store.liveIndex!()));
      } else if (req.method === 'GET' && path === '/api/live-index/graph') {
        const allowed = new Set(['repo', 'lane', 'area', 'target', 'part']);
        const query: import('./live-index.ts').LiveIndexGraphQuery = {};
        let part: 'open' | 'done' | undefined;
        const label = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
        const ref = /^[a-z][a-z0-9-]*:[A-Z]+-\d+(?:-T\d+)?$/;
        for (const [k, v] of url.searchParams.entries()) {
          if (!allowed.has(k)) {
            reply(400, { error: `Unknown work graph query parameter: ${k}.` });
            return;
          }
          if (!v) continue;
          if (k === 'part') {
            // F-214-T02: the open or the done steps alone; without it, every step.
            if (v !== 'open' && v !== 'done') {
              reply(400, { error: 'part must be open or done.' });
              return;
            }
            part = v;
          } else if (k === 'target') {
            if (!ref.test(v)) {
              reply(400, { error: 'target must be repo:ID.' });
              return;
            }
            query.target = v;
          } else {
            if (!label.test(v) || v.length > 40) {
              reply(400, { error: `${k} must be a lowercase kebab label (up to 40 chars).` });
              return;
            }
            query[k as 'repo' | 'lane' | 'area'] = v;
          }
        }
        if (!store.liveIndexGraph) {
          reply(404, { error: 'Work graph unavailable.' });
          return;
        }
        reply(
          200,
          await fromIndex('graph', JSON.stringify({ ...query, part }, [...Object.keys(query), 'part'].sort()), () =>
            store.liveIndexGraph!(query, part),
          ),
        );
      } else if (req.method === 'GET' && path === '/api/live-index/areas') {
        if (!store.liveIndexAreas) {
          reply(404, { error: 'Areas unavailable.' });
          return;
        }
        reply(200, await fromIndex('areas', '', () => store.liveIndexAreas!()));
      } else if (req.method === 'GET' && path === '/api/live-index/health') {
        // F-166-T02: the Workshop's Summary tab, through the index's project_health read grant.
        if (url.search) throw new Error('Unknown health query.');
        if (!store.liveIndexHealth) {
          reply(404, { error: 'Project health unavailable.' });
          return;
        }
        const view = await fromIndex('health', '', () => store.liveIndexHealth!());
        // F-166-T18: each finding with its key and the owner's decision on it.
        reply(200, store.findingDecisions ? applyFindingDecisions(view, store.findingDecisions().list()) : view);
      } else if (req.method === 'GET' && path === '/api/github/pr') {
        // F-191-T05: one PR's state for its buttons, from gh on a solution repository in the coding allowlist.
        const repo = url.searchParams.get('repo') ?? '';
        const pr = Number(url.searchParams.get('pr'));
        if (
          [...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'pr') ||
          !/^[a-z][a-z0-9-]{0,59}$/.test(repo) ||
          !Number.isSafeInteger(pr) ||
          pr < 1
        )
          throw new Error('Send ?repo=<repository>&pr=<number>.');
        if (!store.githubPr) {
          reply(404, { error: 'PR state unavailable.' });
          return;
        }
        reply(200, await store.githubPr(repo, pr));
      } else if (req.method === 'GET' && path === '/api/landing-zone') {
        // F-191-T03: the merge trains in flight and landed in the last day, for the river's Landing zone.
        if (url.search) throw new Error('Unknown landing zone query.');
        if (!store.landingZone) {
          reply(404, { error: 'Landing zone unavailable.' });
          return;
        }
        reply(200, await store.landingZone());
      } else if (req.method === 'GET' && path === '/api/live-index/merged') {
        // F-149-T06: the Summary's merged PRs, through the index's work_stats read grant.
        if (url.search) throw new Error('Unknown merged PRs query.');
        if (!store.liveIndexMerged) {
          reply(404, { error: 'Merged PRs unavailable.' });
          return;
        }
        reply(200, await fromIndex('merged', '', () => store.liveIndexMerged!()));
      } else if (req.method === 'GET' && path === '/api/live-index/landing') {
        // F-170-T24: the forecast's landing time after each batch, through the index's trend_stats read grant.
        if (url.search) throw new Error('Unknown landing query.');
        if (!store.liveIndexLanding) {
          reply(404, { error: 'Landing time unavailable.' });
          return;
        }
        reply(200, await fromIndex('landing', '', () => store.liveIndexLanding!()));
      } else if (req.method === 'GET' && path === '/api/live-index/gaps') {
        // F-166-T05: the Summary tab's Gap review, through the index's gap_review read grant.
        if (url.search) throw new Error('Unknown gaps query.');
        if (!store.liveIndexGaps) {
          reply(404, { error: 'Gap review unavailable.' });
          return;
        }
        const view = await fromIndex('gaps', '', () => store.liveIndexGaps!());
        // F-166-T17: as the owner left it: declined proposals gone, accepted ones with their PR.
        reply(200, store.gapDecisions ? applyGapDecisions(view, store.gapDecisions().list()) : view);
      } else if (path === '/api/live-index/gap-decisions') {
        // F-166-T17: Decline hides a Gap review proposal while its evidence is unchanged; Accept goes through
        // solution.new_record_pr, which keeps the PR.
        if (url.search) throw new Error('Unknown gap decisions query.');
        if (!store.gapDecisions) {
          reply(404, { error: 'Gap decisions unavailable.' });
          return;
        }
        const decisions = store.gapDecisions();
        if (req.method === 'GET') reply(200, { decisions: decisions.list() });
        else if (req.method === 'PUT') reply(200, { decision: decisions.decline(await body(req, 4000)) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/finding-decisions') {
        // F-166-T18: declined findings are kept at once, with their reasons; accepted ones go through
        // solution.new_record_pr (multi-record form), which keeps the PR.
        if (url.search) throw new Error('Unknown finding decisions query.');
        if (!store.findingDecisions) {
          reply(404, { error: 'Finding decisions unavailable.' });
          return;
        }
        const decisions = store.findingDecisions();
        if (req.method === 'GET') reply(200, { decisions: decisions.list() });
        else if (req.method === 'PUT') reply(200, { decisions: decisions.decline(await body(req, 40000)) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/forecast-settings') {
        // F-170-T10: queues, hours a day, the night queue and kept sessions, shared by every device.
        if (url.search) throw new Error('Unknown forecast settings query.');
        if (!store.forecastSettings) {
          reply(404, { error: 'Forecast settings unavailable.' });
          return;
        }
        if (req.method === 'GET') reply(200, store.forecastSettings().get());
        else if (req.method === 'PUT') {
          // F-268-T03: a whole saved page, maybe an old one, never changes a queue: only queue-setting does.
          reply(200, store.forecastSettings().saveOthers(await body(req, 200000)));
          void store.queuesSaved?.(false).catch(() => console.error('Queue supervisor tick failed.'));
        } else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/queue-setting') {
        // F-268-T03: the owner's Save of the queues is their approval: a page or phone session, never the admin token.
        if (req.method !== 'PUT') {
          reply(405, { error: 'Method not allowed.' });
          return;
        }
        if (root) {
          reply(403, { error: 'Queues are saved on the page or the phone, not with the admin token.' });
          return;
        }
        if (!store.saveQueueSetting) {
          reply(404, { error: 'Queue settings unavailable.' });
          return;
        }
        const setting = parseQueueSetting(await body(req, 40000));
        try {
          const { settings } = await store.saveQueueSetting(setting, sessions.has(bearer) ? 'page' : 'phone');
          reply(200, settings);
        } catch (e) {
          if (!(e instanceof RpcFault) || e.code !== SETTING_CHANGED) throw e;
          reply(409, { error: e.message });
          return;
        }
        // F-185-T04: the supervisor starts or drains at once.
        void store.queuesSaved?.(true).catch(() => console.error('Queue supervisor tick failed.'));
      } else if (req.method === 'GET' && path === '/api/live-index/queues-ran') {
        // B-283-T02: the average number of queues that ran a day, so the forecast splits the measured speed.
        if (url.search) throw new Error('Unknown queues query.');
        if (!store.queuesRan) {
          reply(404, { error: 'Queue history unavailable.' });
          return;
        }
        reply(200, { average: store.queuesRan() });
      } else if (req.method === 'GET' && path === '/api/live-index/queue-batches') {
        // F-181-T07: each queue's latest batch from NERV's queue state, so the batch river counts its done steps;
        // F-181-T31: and the batches before them that ended in the last day, for the River's past.
        if (url.search) throw new Error('Unknown queue batches query.');
        if (!store.queueBatches) {
          reply(404, { error: 'Queue state unavailable.' });
          return;
        }
        // F-185-T12: each batch with the open PR wait before its next step, for the river and the Timeline.
        const now = new Date(options.clock ? options.clock() : Date.now());
        const settings = store.queueHealth ? (store.forecastSettings?.().get() ?? {}) : {};
        const home = (store as { home?: string }).home;
        const config = home ? readConfig(home) : undefined;
        reply(200, {
          // B-602: and, where NERV runs the queues, whether its queue still needs the owner's approval, and the jobs its
          // limit leaves.
          batches: store.queueBatches().map((b) => {
            const grants = store.queueHealth ? store.queues?.().grants : undefined;
            const own = grants?.get(b.queue, b.batch) ?? null;
            const terms = queueTerms(
              settings,
              b.queue,
              now,
              config?.queueRunner ?? DEFAULT_QUEUE_RUNNER,
              config?.models?.local?.model,
            );
            // An opencode-local queue has no approval of its own that counts jobs: each batch asks with a card, and
            // its limit counts the steps started since its Save (B-602-T03).
            const counted = terms.runner !== 'opencode-local';
            const ownLeft = grants && !counted ? grants.runJobsLeft(b.queue, terms.steps) : null;
            const limit = !grants
              ? null
              : counted
                ? grants.jobLimit(b.queue, terms.steps, now)
                : ownLeft === null
                  ? null
                  : { left: ownLeft, started: [] };
            // The limit binds the jobs of the queue's own approval: a batch started on a card of its own, or run by an
            // agent outside NERV, runs whole while it is on its lane.
            const open = b.steps.some((s) => s.state === 'open');
            const whole = open && ((own?.state === 'approved' && !own.cover) || (!!b.agent && !b.agent.ended));
            // Once the limit is used up only a save asks again.
            const used = limit?.left === 0 && !whole;
            const standing = grants?.standing(b.queue) ?? null;
            const standingLive =
              !!grants &&
              grants.standingLive(standing, now) &&
              standing.runner === terms.runner &&
              standing.model === terms.model;
            const ended = terms.until !== null && terms.until <= now.toISOString();
            const off = settings.queues !== undefined && b.queue > settings.queues;
            const needs = (card: typeof own) =>
              grants && !off ? ownerApproval(card, { runner: terms.runner, standingLive, ended }) : null;
            const approval = used ? null : needs(open ? own : null);
            // The River may know that this batch is over (overQueues): its decided card is not the next batch's. One that
            // still waits is said, over or not.
            const after =
              open && ['approved', 'refused'].includes(own?.state ?? '') && limit?.left !== 0 ? needs(null) : null;
            return {
              ...b,
              prWait: store.queuePrWait?.(b) ?? null,
              ...(approval ? { approval } : {}),
              ...(after ? { approvalAfter: after } : {}),
              ...(grants ? { limit } : {}),
              ...(grants && whole ? { whole: true } : {}),
            };
          }),
          past: store.queuePast?.() ?? [],
          // F-185-T19: the steps a queue skipped twice in a row, for Your turn.
          skippedTwice: store.queues?.().skippedTwice() ?? [],
          // B-445-T04: each step's latest skip with its mark, for the River's forecast to leave out the ones that hold.
          skipMarks: store.queues?.().skipMarks() ?? [],
        });
      } else if (req.method === 'GET' && path === '/api/live-index/step-landings') {
        // F-238-T01: each done queue step of the river's batches with its PR's state on GitHub, from the Landing zone.
        if (url.search) throw new Error('Unknown step landings query.');
        if (!store.queueBatches || !store.landingZone) {
          reply(404, { error: 'Step landings unavailable.' });
          return;
        }
        const steps = [...store.queueBatches(), ...(store.queuePast?.() ?? [])].flatMap((b) => b.steps);
        // F-238-T05: a PR a batch names beyond its repository's newest 30 is read on its own.
        const named = stepLandings(steps, []).map((s) => ({ repo: s.landing.repo, pr: s.pr }));
        const zone = await store.landingZone(named);
        if (zone.state !== 'ready') {
          reply(200, { state: 'failed', reason: zone.reason });
          return;
        }
        reply(200, { state: 'ready', steps: stepLandings(steps, zone.prs) });
      } else if (path === '/api/live-index/baselines') {
        // F-170-T04: the forecast's baselines, saved by hand or on a committed reorder; one read with ?id=.
        if (!store.baselines) {
          reply(404, { error: 'Baselines unavailable.' });
          return;
        }
        const baselines = store.baselines();
        const id = url.searchParams.get('id');
        if ([...url.searchParams.keys()].some((k) => k !== 'id')) throw new Error('Unknown baselines query.');
        if (req.method === 'GET' && id !== null) {
          if (!/^\d{1,9}$/.test(id)) throw new Error('id names a baseline.');
          reply(200, { baseline: baselines.get(Number(id)) });
        } else if (req.method === 'GET') reply(200, { baselines: baselines.list() });
        else if (req.method === 'POST' && id === null)
          reply(200, { baseline: baselines.save(await body(req, 400000)) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'GET' && path === '/api/usage') {
        // F-170-T06: each provider's allowance windows for the header's usage rings (project-harness:F-048 snapshots).
        if (url.search) throw new Error('Unknown usage query.');
        reply(200, await readUsage(store, usageStore()));
      } else if (path === '/api/queues/window') {
        // F-268-T07: Go on anyway past 90% of a subscription's window, or its end: the owner's page or phone session.
        if (req.method !== 'POST') {
          reply(405, { error: 'Method not allowed.' });
          return;
        }
        if (root) {
          reply(403, { error: 'Go on anyway is pressed on the page or the phone, not with the admin token.' });
          return;
        }
        if (!store.saveQueueGoOn) {
          reply(404, { error: 'Queue state unavailable.' });
          return;
        }
        const go = parseGoOn(await body(req, 200));
        try {
          await store.saveQueueGoOn(go, sessions.has(bearer) ? 'page' : 'phone');
        } catch (e) {
          if (!(e instanceof RpcFault) || e.code !== SETTING_CHANGED) throw e;
          reply(409, { error: e.message });
          return;
        }
        reply(200, { ok: true });
        void store.queuesSaved?.(false).catch(() => console.error('Queue supervisor tick failed.'));
      } else if (path === '/api/queues/controls') {
        // F-164-T93: Pause, Stop and Resume per queue, Pause all and Resume all (a change: owner session; the admin token
        // only pauses and stops).
        if (url.search) throw new Error('Unknown queue controls query.');
        if (!store.queueControls || !store.queueControl) {
          reply(404, { error: 'Queue state unavailable.' });
          return;
        }
        if (req.method === 'GET')
          reply(200, {
            controls: store.queueControls(),
            spend: store.queueSpend?.() ?? [],
            credit: store.creditLimits?.() ?? null,
          });
        else if (req.method === 'POST') {
          const b = await body(req, 200);
          const action = b.action;
          if (
            Object.keys(b).some((k) => k !== 'queue' && k !== 'action') ||
            (action !== 'pause' && action !== 'stop' && action !== 'resume' && action !== 'remove') ||
            !(b.queue === 'all' || (Number.isInteger(b.queue) && (b.queue as number) >= 1 && (b.queue as number) <= 8))
          )
            throw new Error('Give a queue (a number or "all") and an action: pause, stop, resume or remove.');
          // F-268-T03: a queue's approval outlives Pause and Stop, so Resume starts work with no card, as a Save does.
          // F-185-T43: Remove gives the queue's steps away, so it is the owner's too.
          if (root && action === 'remove') {
            reply(403, { error: 'Not removed: press Remove on the page; the admin token only pauses and stops.' });
            return;
          }
          if (root && action === 'resume') {
            reply(403, {
              error: 'Not resumed: press Resume on the page or the phone; the admin token only pauses and stops.',
            });
            return;
          }
          reply(200, { controls: await store.queueControl(b.queue as number | 'all', action) });
        } else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'POST' && /^\/api\/queues\/\d{1,2}\/next$/.test(path)) {
        // F-185-T14: the queue's next batch once its batch is closed (admin token or owner session: a POST). NERV freezes
        // the same batch by itself, and a paused or unsaved queue still starts nothing, so the token gains nothing here.
        if (url.search) throw new Error('Unknown next batch query.');
        if (!store.queueNext) {
          reply(404, { error: 'Queue state unavailable.' });
          return;
        }
        reply(200, await store.queueNext(Number(path.split('/')[3])));
      } else if (/^\/api\/queues\/(nights|\d{1,2}\/(night|drafts|confirm))$/.test(path)) {
        // F-170-T15: night queues (a numbered queue marked night): its settings, its drafts (Run at night, Remove) and
        // Confirm batch; every change needs an owner session: on a saved queue they choose what starts with no card.
        if (!store.queues) {
          reply(404, { error: 'Queue state unavailable.' });
          return;
        }
        if (root && req.method !== 'GET') {
          reply(403, { error: 'Night queues are changed on the page or the phone, not with the admin token.' });
          return;
        }
        const queues = store.queues();
        const [, , , n, what] = path.split('/');
        const queue = Number(n);
        const step = url.searchParams.get('step');
        if ([...url.searchParams.keys()].some((k) => k !== 'step' || what !== 'drafts' || req.method !== 'DELETE'))
          throw new Error('Unknown night queue query.');
        if (req.method === 'GET' && n === 'nights') reply(200, { nights: queues.nightPlans() });
        else if (req.method === 'PUT' && what === 'night')
          reply(200, { night: queues.setNight(queue, await body(req, 2000)) });
        else if (req.method === 'DELETE' && what === 'night') {
          queues.clearNight(queue);
          reply(200, { nights: queues.nightPlans() });
        } else if (req.method === 'POST' && what === 'drafts') {
          const b = await body(req, 2000);
          if (Object.keys(b).some((k) => k !== 'step')) throw new Error('A draft takes a step.');
          reply(200, { drafts: queues.addDraft(queue, b.step as string) });
        } else if (req.method === 'DELETE' && what === 'drafts' && step !== null)
          reply(200, { drafts: queues.removeDraft(queue, step) });
        else if (req.method === 'POST' && what === 'confirm' && store.queueConfirm)
          reply(200, { batch: await store.queueConfirm(queue) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'GET' && path === '/api/queues/health') {
        // B-441-T01: each queue's health: idle after 10 minutes on with a batch and no job, with its cause and action.
        if (url.search) throw new Error('Unknown queue health query.');
        if (!store.queueHealth) {
          reply(404, { error: 'Queue health unavailable.' });
          return;
        }
        reply(200, { queues: store.queueHealth() });
      } else if (req.method === 'GET' && path === '/api/queues/agents') {
        // F-174-T07: each queue's runner, model, step and last words, for the agents panel while it is open.
        if (url.search) throw new Error('Unknown queue agents query.');
        if (!store.queueHealth) {
          reply(404, { error: 'Queue health unavailable.' });
          return;
        }
        const now = new Date(options.clock ? options.clock() : Date.now());
        const settings = store.forecastSettings?.().get() ?? {};
        const nights = store.queues?.().nightPlans() ?? [];
        const home = (store as { home?: string }).home;
        const config = home ? readConfig(home) : undefined;
        // F-185-T43: a removed queue has no row on the page.
        const removed = new Set(store.queueControls?.().flatMap((c) => (c.removed ? [c.queue] : [])));
        const agents = queueAgents(
          store.queueHealth().filter((h) => !removed.has(h.queue)),
          (await store.codingJobList?.()) ?? [],
          (queue) =>
            nights.find((n) => n.queue === queue) ??
            queueTerms(settings, queue, now, config?.queueRunner ?? DEFAULT_QUEUE_RUNNER, config?.models?.local?.model),
        );
        lastLines.keep(agents.flatMap((a) => (a.jobId ? [a.jobId] : [])));
        const line = async (jobId: string | null) => (jobId ? await lastLines.of(jobId) : null);
        reply(200, { agents: await Promise.all(agents.map(async (a) => ({ ...a, line: await line(a.jobId) }))) });
      } else if (req.method === 'GET' && path === '/api/queues') {
        // F-164-T12: each queue's closed batch and its next step, a preview.
        if ([...url.searchParams.keys()].some((k) => k !== 'count')) throw new Error('Unknown queues query.');
        if (!store.queuePreview) {
          reply(404, { error: 'Queues unavailable.' });
          return;
        }
        reply(200, await store.queuePreview(Number(url.searchParams.get('count') ?? 1)));
      } else if (req.method === 'GET' && path === '/api/stalls') {
        // F-191-T16: the stall notices said (src/stall-watch.ts), for the top of Your turn, in the page's language.
        const language = url.searchParams.get('language');
        if ([...url.searchParams.keys()].some((k) => k !== 'language') || (language !== 'en' && language !== 'it'))
          throw new Error('Give only ?language=en or ?language=it.');
        if (!store.stalls) {
          reply(404, { error: 'Stall notices unavailable.' });
          return;
        }
        reply(200, store.stalls(language));
      } else if (req.method === 'GET' && path === '/api/agenda') {
        // F-171-T01: the agenda of the day.
        if (url.search) throw new Error('Unknown agenda query.');
        if (!store.agenda) {
          reply(404, { error: 'Agenda unavailable.' });
          return;
        }
        reply(200, await store.agenda());
      } else if (req.method === 'GET' && path === '/api/live-index/runway') {
        if (!store.liveIndexRunway) {
          reply(404, { error: 'Runway unavailable.' });
          return;
        }
        reply(200, await fromIndex('runway', '', () => store.liveIndexRunway!()));
      } else if (req.method === 'GET' && path === '/api/live-index/order') {
        // F-150: the solution order the card reorders, read by the coordinator's reorder job (read-only on git).
        if (url.search) throw new Error('Unknown solution order query.');
        if (!store.liveIndexOrder) {
          reply(404, { error: 'Solution order unavailable.' });
          return;
        }
        reply(200, await fromIndex('order', '', () => store.liveIndexOrder!()));
      } else if (req.method === 'POST' && path === '/api/live-index/order/propose') {
        const waits = waitsForIndex();
        if (waits) {
          reply(409, { error: waits });
          return;
        }
        // F-150: validates the proposed order against the base the card loaded; the gated PR re-validates at run.
        if (!store.proposeOrder) {
          reply(404, { error: 'Solution order unavailable.' });
          return;
        }
        reply(200, await store.proposeOrder(await body(req, 40000)));
      } else if (req.method === 'GET' && path === '/api/live-index/record') {
        // F-164-T14: the task panel's record, from any repository, through the index's record_document read grant.
        if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown record query.');
        if (!store.liveIndexRecord) {
          reply(404, { error: 'Records unavailable.' });
          return;
        }
        const ref = url.searchParams.get('ref');
        reply(200, await fromIndex('record', ref ?? '', () => store.liveIndexRecord!(ref)));
      } else if (req.method === 'GET' && path === '/api/live-index/proposals') {
        // F-164-T11: a step's open proposals, through the index's record_lookup read grant.
        if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown proposals query.');
        if (!store.liveIndexProposals) {
          reply(404, { error: 'Proposals unavailable.' });
          return;
        }
        const ref = url.searchParams.get('ref');
        reply(200, await fromIndex('proposals', ref ?? '', () => store.liveIndexProposals!(ref)));
      } else if (req.method === 'GET' && path === '/api/live-index/search') {
        // F-169-T01: the Work across projects search box, through the index's search read grant.
        if ([...url.searchParams.keys()].some((k) => !['q', 'kinds', 'fields'].includes(k)))
          throw new Error('Unknown search query.');
        if (!store.liveIndexSearch) {
          reply(404, { error: 'Search unavailable.' });
          return;
        }
        // F-169-T05: the scope chips, comma lists the search reads on
        const list = (k: string) => url.searchParams.get(k)?.split(',');
        const q = url.searchParams.get('q');
        const scope = { kinds: list('kinds'), fields: list('fields') };
        reply(200, await fromIndex('search', JSON.stringify([q, scope]), () => store.liveIndexSearch!(q, scope)));
      } else if (req.method === 'GET' && path === '/api/live-index/doc') {
        // F-164: the task panel's Markdown, read only from a configured repository, rendered and sanitised.
        if ([...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'file'))
          throw new Error('Unknown document query.');
        if (!store.workshopDoc) {
          reply(404, { error: 'Documents unavailable.' });
          return;
        }
        reply(200, store.workshopDoc(url.searchParams.get('repo'), url.searchParams.get('file')));
      } else if (req.method === 'GET' && path === '/api/live-index/mock') {
        // F-181-T34: a feature's approved mock and its latest side-by-side screenshot, from a configured repository.
        if ([...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'record'))
          throw new Error('Unknown mock query.');
        if (!store.featureMock) {
          reply(404, { error: 'Mocks unavailable.' });
          return;
        }
        reply(200, store.featureMock(url.searchParams.get('repo'), url.searchParams.get('record')));
      } else if (path === '/api/live-index/views') {
        // F-164: show done and expanded, kept server-side so the Mac and the phone share them.
        if (url.search) throw new Error('Unknown views query.');
        if (!store.workshopViews) {
          reply(404, { error: 'Workshop views unavailable.' });
          return;
        }
        if (req.method === 'GET') reply(200, store.workshopViews().get());
        else if (req.method === 'PUT') reply(200, store.workshopViews().save(await body(req)));
        else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/order/draft') {
        // F-164: the Workshop's order draft: saved at once, kept across reloads and devices, dropped after commit.
        if (url.search) throw new Error('Unknown order draft query.');
        if (!store.orderDrafts) {
          reply(404, { error: 'Order draft unavailable.' });
          return;
        }
        const drafts = store.orderDrafts();
        if (req.method === 'GET') reply(200, { draft: drafts.get() });
        else if (req.method === 'PUT') reply(200, { draft: drafts.save(await body(req, 40000)) });
        else if (req.method === 'DELETE') {
          drafts.drop();
          reply(200, { draft: null });
        } else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'POST' && path === '/api/live-index/areas/propose') {
        const waits = waitsForIndex();
        if (waits) {
          reply(409, { error: waits });
          return;
        }
        // F-164-T27: checks an area edit with the coordinator's area-edit job; the gated PRs re-validate at run.
        if (!store.proposeAreaEdit) {
          reply(404, { error: 'Area edits unavailable.' });
          return;
        }
        reply(200, await store.proposeAreaEdit(await body(req, 8000)));
      } else if (req.method === 'POST' && path === '/api/live-index/explain') {
        // F-169-T06: Explain on a step that waits on the owner, from the local model; it never decides or writes.
        if (!store.explainStep) {
          reply(404, { error: 'Explain unavailable.' });
          return;
        }
        reply(200, await store.explainStep(await body(req, 2000)));
      } else if (req.method === 'POST' && path === '/api/live-index/gap-explain') {
        if (!store.explainGap) {
          reply(404, { error: 'Explain unavailable.' });
          return;
        }
        reply(200, await store.explainGap(await body(req, 2000)));
      } else if (req.method === 'POST' && path === '/api/live-index/notes/propose') {
        const waits = waitsForIndex();
        if (waits) {
          reply(409, { error: waits });
          return;
        }
        // F-169-T04: checks the notes against each repository's origin; the gated PRs write them.
        if (!store.proposeNotes) {
          reply(404, { error: 'Notes PRs unavailable.' });
          return;
        }
        reply(200, await store.proposeNotes(await body(req, 120000)));
      } else if (req.method === 'POST' && path === '/api/live-index/runners/suggest') {
        // F-185-T03: a runner proposed from the Gauntlet coding pack; it writes nothing, the owner's card does.
        if (!store.suggestRunners) {
          reply(404, { error: 'Runner suggestions unavailable.' });
          return;
        }
        reply(200, await store.suggestRunners(await body(req, 8000)));
      } else if (req.method === 'POST' && path === '/api/live-index/records/propose') {
        const waits = waitsForIndex();
        if (waits) {
          reply(409, { error: waits });
          return;
        }
        // F-169-T07: checks the picked project against its origin; the gated PR writes the record.
        if (!store.proposeNewRecord) {
          reply(404, { error: 'New records unavailable.' });
          return;
        }
        // F-166-T18: one panel's findings fit too.
        reply(200, await store.proposeNewRecord(await body(req, 200000)));
      } else if (req.method === 'GET' && path === '/api/live-index/positions') {
        // F-164-T26: Now pins, area positions and area order, read by the coordinator's reorder job (read-only on git).
        if (url.search) throw new Error('Unknown positions query.');
        if (!store.liveIndexPositions) {
          reply(404, { error: 'Solution positions unavailable.' });
          return;
        }
        reply(200, await store.liveIndexPositions());
      } else if (req.method === 'POST' && path === '/api/live-index/positions/propose') {
        const waits = waitsForIndex();
        if (waits) {
          reply(409, { error: waits });
          return;
        }
        // F-164-T26: checks a positions change against origin; the gated PR re-validates at run.
        if (!store.proposePositions) {
          reply(404, { error: 'Solution positions unavailable.' });
          return;
        }
        reply(200, await store.proposePositions(await body(req, 80000)));
      } else if (path === '/api/live-index/notes') {
        // F-169-T02: the owner's notes on steps: saved at once, shown on the cards.
        if (!store.stepNotes) {
          reply(404, { error: 'Notes unavailable.' });
          return;
        }
        const notes = store.stepNotes();
        if (req.method === 'DELETE') {
          if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown notes query.');
          notes.drop(url.searchParams.get('ref'));
          reply(200, { notes: notes.list() });
        } else if (url.search) throw new Error('Unknown notes query.');
        else if (req.method === 'GET') reply(200, { notes: notes.list() });
        else if (req.method === 'PUT') reply(200, { note: notes.save(await body(req, 8000)) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/review-marks') {
        // F-166-T10: the owner's mark on a review result (F-166-T36: Evaluated), kept per result document and run day.
        if (url.search) throw new Error('Unknown review marks query.');
        if (!store.reviewMarks) {
          reply(404, { error: 'Review marks unavailable.' });
          return;
        }
        const marks = store.reviewMarks();
        // F-166-T21: with the counted review jobs of the private work-usage store, for the tokens measure; F-166-T36:
        // and the accepted findings' measures.
        if (req.method === 'GET')
          reply(200, {
            marks: marks.list(),
            tokens: readReviewTokens(usageStore()),
            measures: store.findingDecisions?.().measures() ?? [],
          });
        else if (req.method === 'PUT') reply(200, { mark: marks.save(await body(req, 4000)) });
        else reply(405, { error: 'Method not allowed.' });
      } else if (path === '/api/live-index/positions/draft') {
        // F-164-T26: the positions draft: saved at once, kept across reloads and devices, dropped after commit.
        if (url.search) throw new Error('Unknown positions draft query.');
        if (!store.positionsDrafts) {
          reply(404, { error: 'Positions draft unavailable.' });
          return;
        }
        const drafts = store.positionsDrafts();
        if (req.method === 'GET') reply(200, { draft: drafts.get() });
        else if (req.method === 'PUT') reply(200, { draft: drafts.save(await body(req, 80000)) });
        else if (req.method === 'DELETE') {
          drafts.drop();
          reply(200, { draft: null });
        } else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'GET' && path === '/api/batteries') {
        if (url.search) throw new Error('Unknown batteries query.');
        reply(200, { items: store.batteryCards ? await store.batteryCards() : [] });
      } else if (req.method === 'POST' && path === '/api/batteries') {
        if (!store.registerBattery) {
          reply(503, { error: 'Battery registration unavailable.' });
          return;
        }
        const b = await body(req);
        const allowPendingResistance =
          b.initialResistanceMohm === undefined ||
          (Array.isArray(b.initialResistanceMohm) && b.initialResistanceMohm.length === 0);
        const created = await store.registerBattery({
          packNumber: Number(b.packNumber),
          ...(typeof b.series === 'string' && b.series.trim()
            ? { series: b.series.trim(), seriesColor: b.series.trim() }
            : {}),
          brand: typeof b.brand === 'string' && b.brand.trim() ? b.brand.trim() : 'Generic',
          batteryType: typeof b.batteryType === 'string' ? b.batteryType.trim() : '',
          cellCount: Number(b.cellCount),
          capacityMah: Number(b.capacityMah),
          purchaseDate:
            typeof b.purchaseDate === 'string' && b.purchaseDate.trim()
              ? b.purchaseDate.trim()
              : new Date().toISOString().slice(0, 10),
          ...(Array.isArray(b.initialResistanceMohm) && b.initialResistanceMohm.length > 0
            ? { initialResistanceMohm: b.initialResistanceMohm.map(Number) }
            : {}),
          ...(allowPendingResistance ? { allowPendingResistance: true } : {}),
        });
        reply(201, created);
      } else if (req.method === 'GET' && path === '/api/lists/show') {
        if (!store.listsShow) {
          reply(404, { error: 'Lists unavailable.' });
          return;
        }
        const name = url.searchParams.get('name')?.trim() ?? '';
        if (!name) throw new Error('List name is required.');
        const view = await store.listsShow(name);
        if (!view) {
          reply(404, { error: 'List not found.' });
          return;
        }
        reply(200, { ...view, surface: toChecklistSurface(view) });
      } else if (req.method === 'POST' && path === '/api/lists/toggle') {
        if (!store.listsToggle) {
          reply(404, { error: 'Lists unavailable.' });
          return;
        }
        const b = await body(req, 4096);
        if (typeof b.itemId !== 'string' || !b.itemId.trim()) throw new Error('itemId is required.');
        if (b.done !== undefined && typeof b.done !== 'boolean') throw new Error('done must be boolean.');
        const updated = await store.listsToggle(b.itemId, b.done as boolean | undefined);
        if (!updated) {
          reply(404, { error: 'List item not found.' });
          return;
        }
        reply(200, { ...updated, surface: toChecklistSurface(updated.view) });
      } else if (req.method === 'POST' && path === '/api/ask') {
        // Admin only (read-only clients stop above). Privacy is explicit: local-only unless the caller says any.
        if (!store.ask) {
          reply(503, { error: 'Model routes unavailable.' });
          return;
        }
        const b = await body(req, 40000);
        if (
          Object.keys(b).some((k) => !['prompt', 'system', 'privacy', 'route'].includes(k)) ||
          typeof b.prompt !== 'string'
        )
          throw new Error('Prompt is required.');
        req.setTimeout(MODEL_TIMEOUT_MS + 5000);
        res.once('finish', () => req.socket.setTimeout(15000));
        try {
          reply(
            200,
            await store.ask({
              prompt: b.prompt,
              privacy: (b.privacy ?? 'local-only') as 'local-only' | 'any',
              ...(b.system !== undefined ? { system: b.system as string } : {}),
              ...(b.route !== undefined ? { route: b.route as 'local' | 'cloud' } : {}),
            }),
          );
        } catch (e) {
          if (e instanceof RpcFault && e.code === -32602)
            throw new Error(
              'Invalid ask: prompt up to 16000 characters, privacy local-only or any, route local or cloud.',
            );
          if (e instanceof RpcFault && e.code === -32010) {
            reply(502, { error: e.message });
            return;
          }
          throw e;
        }
      }
      // Stops this service the way Ctrl+C does (F-037: `service stop` on Windows, where ending the task leaves Node running). Admin token only.
      else if (!options.native && root && req.method === 'POST' && path === '/api/stop') {
        if (!options.onStop) {
          reply(503, { error: 'Stop unavailable.' });
          return;
        }
        reply(202, { message: 'Stopping.' });
        setImmediate(options.onStop);
      } else if (
        !options.native &&
        !root &&
        (path === '/api/session/codes' || path === '/api/session/revoke' || path === '/api/stop')
      )
        reply(403, {
          error:
            'Only the CLI (with the admin token) can mint login or pairing codes, revoke sessions or stop the service.',
        });
      else if (!options.native && !root && !sessions.has(bearer) && path === '/api/device/codes')
        // F-118-T05: Settings (a dashboard session) may show a pairing QR too; a paired device never mints, so a
        // stolen phone cannot pair others.
        reply(403, { error: 'Only the CLI or a dashboard session can mint pairing codes, not a paired device.' });
      else if (!options.native && req.method === 'POST' && path === '/api/device/codes') {
        // F-118-T05: with { base } (the address the phone opens) the code lasts 10 minutes and comes with the dashboard
        // link carrying it in the fragment, and the link's QR as rows of 1 (dark) and 0 (light).
        let base: string | undefined;
        if (req.headers['content-length'] !== '0' && (req.headers['content-type'] ?? '').includes('json')) {
          let value: Record<string, unknown>;
          try {
            value = await body(req, 1024);
          } catch {
            reply(400, { error: 'Invalid request.' });
            return;
          }
          base = pairingBase(value.base);
          if (Object.keys(value).some((k) => k !== 'base') || (value.base !== undefined && !base)) {
            reply(400, { error: 'Send { base }: the http(s) address the phone opens.' });
            return;
          }
        }
        // B-128: a page opened at 127.0.0.1 (nerv open dashboard) sends an address a phone cannot open; the server
        // puts its own phone address in its place, never one the client names. Without one, the link stays, with a hint.
        let phoneHint: string | undefined;
        if (base && isLoopbackBase(base)) {
          const phone = pairingBase(await (options.phoneBase?.() ?? Promise.resolve(undefined)).catch(() => undefined));
          if (phone && !isLoopbackBase(phone)) base = phone;
          else phoneHint = phoneBaseHint(req.socket.localPort ?? 4317);
        }
        const minted = pairing.mint(base ? QR_PAIRING_CODE_TTL_MS : undefined);
        if (!minted) reply(429, { error: 'Too many unused pairing codes; wait a few minutes.' });
        else if (!base) reply(201, minted);
        else {
          const link = pairingLink(base, minted.code, minted.expiresAt);
          const extra = phoneHint ? { phoneHint } : {};
          try {
            reply(201, { ...minted, link, ...extra, qr: qrRows((options.qrEncoder ?? qrEncoder)(link)) });
          } catch (e) {
            reply(201, { ...minted, link, ...extra, qrError: e instanceof Error ? e.message : 'No QR.' });
          }
        }
      } else if (!options.native && req.method === 'GET' && path === '/api/devices') {
        // F-118-T03: Settings lists the paired devices for the owner (admin token, dashboard session or a paired
        // device) and marks the one asking; a device revoked here is refused (401) on its next request.
        const self = root ? undefined : devices.idOf(bearer);
        reply(200, { devices: devices.list().map((d) => ({ ...d, current: d.id === self })) });
      } else if (!options.native && req.method === 'DELETE' && path.startsWith('/api/devices/')) {
        const id = decodeURIComponent(path.slice('/api/devices/'.length));
        const revoked = devices.revoke(id);
        // B-170: a revoked device gets no more pushes.
        if (revoked && store.forgetPushDevice) await store.forgetPushDevice(id);
        if (revoked) await options.terminals?.saveLayout(id, { windows: [] });
        reply(revoked ? 200 : 404, { revoked });
      } else if (!options.native && root && req.method === 'POST' && path === '/api/session/revoke') {
        reply(200, { revoked: sessions.clear() });
      } else if (!options.native && root && req.method === 'POST' && path === '/api/session/codes') {
        dropExpired();
        if (loginCodes.size >= MAX_LOGIN_CODES) {
          reply(429, { error: 'Too many unused login codes; wait a minute.' });
          return;
        }
        const code = randomBytes(16).toString('hex');
        loginCodes.set(code, Date.now() + codeTtl);
        reply(201, { code, expiresInMs: codeTtl });
      } else if (path === '/api/memory' || (path.startsWith('/api/memory/') && path !== '/api/memory/consolidate')) {
        // Lilith for the owner: admin only (read-only clients stop above); facts are personal.
        const m = store.lilith;
        if (!m) {
          reply(503, { error: 'Memory unavailable.' });
          return;
        }
        const id = /^\/api\/memory\/([a-f0-9-]{36})(\/(history|forget|share))?$/.exec(path);
        const text = (b: Record<string, unknown>) => {
          if (
            Object.keys(b).some((k) => k !== 'text') ||
            typeof b.text !== 'string' ||
            !b.text.trim() ||
            b.text.length > 500
          )
            throw new Error('A fact is 1–500 characters.');
          return b.text;
        };
        if (req.method === 'GET' && path === '/api/memory') reply(200, await m.list());
        else if (req.method === 'GET' && path === '/api/memory/episodes') reply(200, await m.episodes());
        else if (req.method === 'POST' && path === '/api/memory') reply(201, await m.add(text(await body(req))));
        else if (id && req.method === 'GET' && id[3] === 'history') reply(200, await m.history(id[1]!));
        else if (id && req.method === 'PUT' && !id[3]) {
          const f = await m.edit(id[1]!, text(await body(req)));
          if (f) reply(200, f);
          else reply(404, { error: 'No active fact with that ID.' });
        } else if (id && req.method === 'POST' && id[3] === 'forget')
          reply((await m.forget(id[1]!)) ? 200 : 404, { message: 'Forget processed.' });
        else if (id && req.method === 'POST' && id[3] === 'share') {
          const b = await body(req);
          if (Object.keys(b).some((k) => k !== 'shareable') || typeof b.shareable !== 'boolean')
            throw new Error('shareable must be true or false.');
          const f = await m.share(id[1]!, b.shareable);
          if (f) reply(200, f);
          else reply(404, { error: 'No active fact with that ID.' });
        } else reply(404, { error: 'Unknown operation.' });
      } else if (req.method === 'GET' && path === '/api/bases') {
        if (!store.bases) {
          reply(503, { error: 'Kaji unavailable.' });
          return;
        }
        reply(200, await store.bases());
      } else if (req.method === 'GET' && /^\/api\/bases\/[A-Za-z0-9-]{2,16}\/sorties\/[a-f0-9-]+$/.test(path)) {
        if (!store.remoteSortie) {
          reply(503, { error: 'Kaji unavailable.' });
          return;
        }
        const [, , , baseId, , sortieId] = path.split('/');
        try {
          const found = await store.remoteSortie(baseId!, sortieId!);
          if (found) reply(200, found);
          else reply(404, { error: 'No sortie with that ID on that base.' });
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Remote inspection failed.';
          if (/Kaji unavailable|not enrolled|revoked|not running/i.test(msg)) reply(503, { error: msg });
          else reply(502, { error: msg });
        }
      } else if (req.method === 'GET' && path === '/api/operators') {
        if (!store.operators) {
          reply(503, { error: 'Operator directory unavailable.' });
          return;
        }
        reply(200, await store.operators());
      } else if (req.method === 'POST' && path === '/api/memory/consolidate') {
        if (!store.consolidate) {
          reply(503, { error: 'Instrumentality unavailable.' });
          return;
        }
        req.setTimeout(MODEL_TIMEOUT_MS * 7 + 5000);
        res.once('finish', () => req.socket.setTimeout(15000));
        const r = await store.consolidate();
        reply(r.error ? 502 : 200, r);
      } else if (req.method === 'GET' && path === '/api/tools') {
        // F-021-T05: NERV's tools and the MCP tools granted now, with versions; a failed MCP listing shows NERV's alone.
        reply(200, toolListing(store.externalTools ? await store.externalTools().catch(() => undefined) : undefined));
      } else if (req.method === 'GET' && path === '/api/pilots') {
        reply(200, {
          pilots: store.pilotRoster ? await store.pilotRoster() : [],
          ...(store.genericPilot ? { generic: await store.genericPilot() } : {}),
        });
      } else if (req.method === 'GET' && path === '/api/thinking') {
        // F-148-T03: read-only; the same clients as the pilots it names. Elapsed time is counted by the browser.
        reply(200, { thinking: store.thinking ? await store.thinking() : [] });
      } else if (req.method === 'GET' && path === '/api/skills') {
        reply(200, { skills: store.skills ? store.skills() : [] });
      } else if (req.method === 'GET' && path === '/api/coding/jobs') {
        // F-090-T10: the newest coding jobs this service ran, for the live output on the dashboard.
        // B-368-T03: and the agents outside NERV's runner that said they run, read-only, until `nerv queue N end`.
        reply(200, {
          jobs: [
            ...(store.codingJobList ? await store.codingJobList() : []),
            ...externalAgentJobs(store.queueBatches?.() ?? []),
            // B-368-T04: and any agent that registered itself with `nerv agent start`, until it ends or goes silent.
            ...(store.outsideAgentJobs?.() ?? []),
          ],
        });
      } else if (req.method === 'POST' && path === '/api/coding/press') {
        // F-216-T11: the owner's own press starts a coding job without a card: from the page or a paired phone, never
        // with the admin token that commands on this computer use, nor from another web page.
        if (options.native || root) {
          reply(403, { error: 'Only the page or a paired phone can press this: a command makes an approval card.' });
          return;
        }
        const { origin } = req.headers;
        if (origin && URL.parse(origin)?.host !== host) {
          options.onAttack?.(`${req.method} ${path} from ${origin.slice(0, 60)}`);
          reply(403, { error: 'Not from this page.' });
          return;
        }
        if ((req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
          reply(415, { error: 'Send JSON (Content-Type: application/json).' });
          return;
        }
        if (!store.pressJob) {
          reply(503, { error: 'Coding jobs unavailable.' });
          return;
        }
        const press = readJobPress(await body(req, 16_384), sessions.has(bearer) ? 'dashboard' : 'phone');
        reply(200, await store.pressJob(press));
      } else if (req.method === 'GET' && path === '/api/coding/runs') {
        // F-216-T08: every run NERV keeps, a page at a time, newest first, with search and filters.
        let query: ReturnType<typeof codingRunsQuery> | undefined;
        try {
          query = codingRunsQuery(url.searchParams);
        } catch (e) {
          reply(400, { error: (e as Error).message });
        }
        if (query) {
          if (store.codingRuns) reply(200, await store.codingRuns(query));
          else reply(503, { error: 'Coding jobs unavailable.' });
        }
      } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+\/output$/.test(path)) {
        // F-090-T10: a job's live output as server-sent events, redacted and bounded, from `after` (a reload resumes).
        // F-216-T02: and its actions, all that are kept on connect, then each new or changed one.
        const jobId = decodeURIComponent(path.split('/')[4]!);
        const after = Number(url.searchParams.get('after') ?? 0);
        if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
        else if ([...url.searchParams.keys()].some((k) => k !== 'after') || !Number.isSafeInteger(after) || after < 0)
          reply(400, { error: 'after must be a whole number of characters.' });
        else if (!store.codingJobOutput) reply(503, { error: 'Coding jobs unavailable.' });
        else if (!(await store.codingJobOutput(jobId, after))) reply(404, { error: 'No such coding job.' });
        else if (outputStreams >= 8) reply(503, { error: 'Job output stream capacity reached.' });
        else {
          const authorized = () => root || sessions.has(bearer) || devices.has(bearer);
          outputStreams++;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
          });
          res.setTimeout(0);
          res.write(': connected\n\n');
          let offset = after;
          let seen = 0;
          let told = false;
          let misses = 0;
          let quiet = Date.now();
          let busy = false;
          const timer = setInterval(async () => {
            if (busy) return;
            busy = true;
            try {
              if (!authorized() || res.writableLength > 262144) return void res.destroy();
              const read = await store.codingJobOutput!(jobId, offset);
              if (!read) return void res.end();
              let more = false;
              // Actions that cannot be read now are asked for again next time, five times at most once the job has
              // ended: the words go on, and the end comes.
              try {
                do {
                  more = false;
                  const part = await store.codingJobActions?.(jobId, seen);
                  misses = 0;
                  if (!part || (told && !part.actions.length)) break;
                  more = part.more;
                  told = true;
                  seen = part.cursor;
                  quiet = Date.now();
                  res.write(`event: actions\ndata: ${JSON.stringify(part)}\n\n`);
                } while (more && res.writableLength < 131072);
              } catch {
                more = ++misses < 5;
              }
              if (read.text || read.offset !== offset) {
                offset = read.offset;
                quiet = Date.now();
                res.write(`event: output\ndata: ${JSON.stringify(read)}\n\n`);
              } else if (Date.now() - quiet >= 10000) {
                quiet = Date.now();
                res.write(': heartbeat\n\n');
              }
              if (read.done && !more) {
                res.write('event: end\ndata: {}\n\n');
                res.end();
              }
            } catch {
              res.destroy();
            } finally {
              busy = false;
            }
          }, 500);
          res.once('close', () => {
            clearInterval(timer);
            outputStreams--;
          });
        }
      } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+\/changes(\/\d{1,6})?$/.test(path)) {
        // F-216-T04: a job's changed files, then one of them, by its place in that list, as its two texts.
        const [, , , , id, , n] = path.split('/');
        const jobId = decodeURIComponent(id!);
        const head = url.searchParams.get('head') ?? '';
        if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
        else if (!store.codingJobChanges || !store.codingJobFile) reply(503, { error: 'Coding jobs unavailable.' });
        else if (n === undefined) {
          const changes = await store.codingJobChanges(jobId);
          reply(changes ? 200 : 404, changes ?? { error: 'No such coding job.' });
        } else if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) reply(400, { error: 'head must be a full commit.' });
        else {
          const file = await store.codingJobFile(jobId, head, Number(n));
          if (file === 'moved') reply(409, { error: 'The job has a newer commit: read its changes again.' });
          else reply(file ? 200 : 404, file ?? { error: 'No such changed file.' });
        }
      } else if (req.method === 'POST' && /^\/api\/coding\/jobs\/[^/]+\/explain$/.test(path)) {
        // F-216-T13: what a job's change does, in plain words from a local model; it reads only.
        const jobId = decodeURIComponent(path.split('/')[4]!);
        if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
        else if (!store.explainCodingJob) reply(503, { error: 'Coding jobs unavailable.' });
        else {
          const answer = await store.explainCodingJob(jobId, await body(req, 2000));
          if (answer === 'moved') reply(409, { error: 'The job has a newer commit: read its changes again.' });
          else reply(answer ? 200 : 404, answer ?? { error: 'No such coding job.' });
        }
      } else if (req.method === 'POST' && /^\/api\/coding\/jobs\/[^/]+\/places$/.test(path)) {
        // F-216-T15: resolves untrusted failure paths against the job's own commit into safe link targets.
        const jobId = decodeURIComponent(path.split('/')[4]!);
        if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
        else if (!store.codingJobPlaces) reply(503, { error: 'Coding jobs unavailable.' });
        else {
          const paths = validatePlacesRequest(await body(req, 32_768));
          const filesReady = !options.native && !!options.files && ownSignIn() !== undefined && terminalsOn();
          const filePlaces = filesReady ? options.files!().projects.map((p) => `project:${p.id}`) : [];
          const resolved = await store.codingJobPlaces(jobId, paths, { filesReady, filePlaces });
          reply(resolved ? 200 : 404, resolved ?? { error: 'No such coding job.' });
        }
      } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+$/.test(path)) {
        // F-090-T11: read-only job view data (PR, checks, comments, diff, rendered docs, file tree).
        const jobId = decodeURIComponent(path.slice('/api/coding/jobs/'.length));
        if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
        else if (!store.codingJobView) reply(503, { error: 'Coding jobs unavailable.' });
        else {
          const view = await store.codingJobView(jobId);
          if (view) {
            const job = (await store.codingJobList?.())?.find((j) => j.jobId === jobId || j.worktreeJob === jobId);
            const reason = job && parseRunnerEvents(job.agent, []).reason;
            const actions = reason ? { parsed: false, reason } : { parsed: true };
            reply(200, { ...view, ...(job ? { actions } : {}) });
          } else reply(404, { error: 'No such coding job.' });
        }
      } else if (await handleCompareRoute(store.compare?.(), req, url, reply)) {
        // F-174-T32: answered there.
      } else if (req.method === 'GET' && path === '/api/eva/instances') {
        reply(200, store.evaInstances ? await store.evaInstances() : { machines: [] });
      } else if (req.method === 'GET' && path === '/api/host-usage') {
        reply(200, await readHostUsage());
      } else if (req.method === 'GET' && path === '/api/health/metrics') {
        reply(
          200,
          store.healthMetrics
            ? await store.healthMetrics()
            : { latestSample: null, recentSamples: [], links: [], thresholds: null, warnings: [] },
        );
      } else if (req.method === 'PUT' && path === '/api/health/thresholds') {
        if (!store.setHealthThresholds) {
          reply(503, { error: 'Health threshold settings unavailable.' });
          return;
        }
        const b = await body(req);
        const thresholds = await store.setHealthThresholds(b);
        const metrics = store.healthMetrics ? await store.healthMetrics() : undefined;
        reply(200, { ok: true, thresholds, warnings: metrics?.warnings ?? [] });
      } else if (req.method === 'GET' && path === '/api/settings/schedule') {
        reply(
          200,
          store.scheduleSettings
            ? await store.scheduleSettings()
            : { brief: '08:00', timeZone: 'Europe/Rome', channelFreshSeconds: 90 },
        );
      } else if (req.method === 'PUT' && path === '/api/settings/schedule') {
        if (!store.setScheduleSettings) {
          reply(503, { error: 'Schedule settings unavailable.' });
          return;
        }
        const b = await body(req);
        try {
          const schedule = await store.setScheduleSettings(b);
          reply(200, { ok: true, ...schedule });
        } catch (e) {
          reply(400, { error: (e as Error).message });
        }
      } else if (req.method === 'GET' && path === '/api/settings/common') {
        // F-110-T05: null on a base that is not on the Kaji line.
        reply(200, (await store.commonSettings?.()) ?? null);
      } else if (req.method === 'PUT' && path === '/api/settings/common') {
        if (!store.setCommonSettings) {
          reply(503, { error: 'Common settings unavailable.' });
          return;
        }
        const b = await body(req);
        try {
          reply(200, { ok: true, ...(await store.setCommonSettings(b.values)) });
        } catch (e) {
          if (!(e instanceof CommonSettingsRefused)) throw e;
          reply(e.status, { error: e.message, code: e.code });
        }
      } else if (!options.native && options.sshConfig && req.method === 'GET' && path === '/api/ssh-config') {
        // F-174-T24: the hosts of the owner's SSH config, with their addresses: for the signed-in owner's page only, never logged.
        if (url.search) throw new Error('Unknown SSH config query.');
        reply(200, await readSshConfigApart(options.sshConfig));
      } else if (!options.native && store.sshHosts && path === '/api/ssh-hosts') {
        const hosts = store.sshHosts();
        if (req.method === 'GET') reply(200, { hosts: hosts.list() });
        else if (req.method === 'POST') {
          if (!options.sshConfig) {
            reply(404, { error: 'SSH config unavailable.' });
            return;
          }
          const b = await body(req);
          const offered = (await readSshConfigApart(options.sshConfig)).hosts.map((h) => h.alias);
          try {
            reply(200, { hosts: hosts.save(b, offered) });
          } catch (e) {
            if (!(e instanceof SshHostRefused)) throw e;
            reply(400, { error: e.message, code: e.code });
          }
        } else if (req.method === 'DELETE') {
          // The name comes in the body: a refused request's address goes into the attack signal.
          const { alias } = await body(req);
          const removed = typeof alias === 'string' && hosts.remove(alias);
          reply(removed ? 200 : 404, removed ? { hosts: hosts.list() } : { error: 'That host is not saved.' });
        } else reply(405, { error: 'Method not allowed.' });
      } else if (req.method === 'GET' && path === '/api/settings/language') {
        if (!store.languageSettings) {
          reply(503, { error: 'Language settings unavailable.' });
          return;
        }
        reply(200, await store.languageSettings());
      } else if (req.method === 'PUT' && path === '/api/settings/language') {
        if (!store.setLanguage) {
          reply(503, { error: 'Language settings unavailable.' });
          return;
        }
        const b = await body(req);
        if (Object.keys(b).length !== 1 || !('language' in b)) {
          reply(400, { error: 'Give only {"language": "it" | "en"}.' });
          return;
        }
        try {
          const res = await store.setLanguage(b.language);
          reply(200, { ok: true, ...res });
        } catch (e) {
          reply(400, { error: (e as Error).message });
        }
      } else if (req.method === 'POST' && path === '/api/pilots') {
        if (!store.addPilot) {
          reply(503, { error: 'Pilot setup unavailable.' });
          return;
        }
        const b = await body(req);
        reply(201, { pilots: await store.addPilot(b as unknown as Pilot) });
      } else if (req.method === 'PATCH' && /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}\/model$/.test(path)) {
        if (!store.changePilotModel) {
          reply(503, { error: 'Pilot setup unavailable.' });
          return;
        }
        const b = await body(req);
        if (Object.keys(b).length !== 1 || typeof b.model !== 'string' || !b.model.trim() || b.model.length > 100)
          throw new Error('A pilot model change needs only an installed local model.');
        reply(200, { pilots: await store.changePilotModel(path.split('/')[3]!, b.model) });
      } else if (req.method === 'PATCH' && /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}$/.test(path)) {
        if (!store.updatePilot) {
          reply(503, { error: 'Pilot setup unavailable.' });
          return;
        }
        const b = await body(req);
        reply(200, { pilots: await store.updatePilot(path.split('/')[3]!, b as unknown as PilotPatch) });
      } else if (
        req.method === 'POST' &&
        /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}\/(pin|unpin|retire|restore)$/.test(path)
      ) {
        if (!store.setPilotFlag) {
          reply(503, { error: 'Pilot setup unavailable.' });
          return;
        }
        const [, , , id, action] = path.split('/');
        const flag = action === 'pin' || action === 'unpin' ? 'pinned' : 'retired';
        const on = action === 'pin' || action === 'retire';
        reply(200, { pilots: await store.setPilotFlag(id!, flag, on) });
      } else if (req.method === 'GET' && path === '/api/gauntlet') {
        // F-202-T01: the Gauntlet page: packs, evaluated models and the results matrix from the committed ledger.
        if (url.search) throw new Error('Gauntlet results take no query parameters.');
        reply(200, readGauntletResults().toJSON());
      } else if (req.method === 'GET' && path === '/api/models/catalogue') {
        if (!store.modelCatalogue) {
          reply(503, { error: 'Model catalogue unavailable.' });
          return;
        }
        reply(200, await store.modelCatalogue());
      } else if (req.method === 'GET' && path === '/api/models/lists') {
        if (url.search) throw new Error('The model lists take no query parameters.');
        if (!store.modelLists) {
          reply(503, { error: 'Model lists unavailable.' });
          return;
        }
        reply(200, store.modelLists());
      } else if (req.method === 'GET' && path === '/api/models') {
        if (!store.modelSetup) {
          reply(503, { error: 'Model setup unavailable.' });
          return;
        }
        reply(200, await store.modelSetup());
      } else if (req.method === 'PUT' && path === '/api/models') {
        // Admin only (a dashboard session is the admin): which model Misato and Casper use, and the cloud route on or off. Never a key.
        if (!store.changeModels) {
          reply(503, { error: 'Model setup unavailable.' });
          return;
        }
        const b = await body(req);
        const str = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 200;
        const misato = b.misato as Record<string, unknown> | undefined,
          casper = b.casper as Record<string, unknown> | undefined,
          cloud = b.cloud as Record<string, unknown> | undefined;
        const consultant = b.consultant as Record<string, unknown> | null | undefined;
        const warm = b.warm as Record<string, unknown> | undefined;
        if (
          !Object.keys(b).length ||
          Object.keys(b).some((k) => !['misato', 'casper', 'cloud', 'consultant', 'warm'].includes(k)) ||
          (warm !== undefined &&
            (typeof warm !== 'object' ||
              !warm ||
              !Object.keys(warm).length ||
              Object.keys(warm).some((k) => !['keepAlive', 'alwaysLoaded'].includes(k)) ||
              (warm.keepAlive !== undefined && !validKeepAlive(warm.keepAlive)) ||
              (warm.alwaysLoaded !== undefined && typeof warm.alwaysLoaded !== 'boolean'))) ||
          (consultant !== undefined &&
            consultant !== null &&
            (typeof consultant !== 'object' ||
              Object.keys(consultant).some((k) => !['route', 'model'].includes(k)) ||
              (consultant.route !== undefined && !['local', 'cloud'].includes(consultant.route as string)) ||
              !str(consultant.model))) ||
          (misato !== undefined &&
            (typeof misato !== 'object' ||
              !misato ||
              Object.keys(misato).some((k) => !['route', 'model'].includes(k)) ||
              !['local', 'cloud'].includes(misato.route as string) ||
              (misato.model !== undefined && !str(misato.model)))) ||
          (casper !== undefined &&
            (typeof casper !== 'object' ||
              !casper ||
              Object.keys(casper).some((k) => k !== 'model') ||
              !str(casper.model))) ||
          (cloud !== undefined &&
            (typeof cloud !== 'object' ||
              !cloud ||
              Object.keys(cloud).some((k) => !['enabled', 'model'].includes(k)) ||
              typeof cloud.enabled !== 'boolean' ||
              (cloud.model !== undefined && !str(cloud.model))))
        )
          throw new Error(
            'Give misato {route, model?}, casper {model}, consultant {route?, model} or null, cloud {enabled, model?}, and/or warm {keepAlive (1m to 24h), alwaysLoaded}.',
          );
        const result = await store.changeModels(b as ModelChange);
        reply(result.error ? 400 : 200, result);
      } else if (req.method === 'POST' && path === '/api/models/reload') {
        if (!store.reloadModels) {
          reply(503, { error: 'Model routes unavailable.' });
          return;
        }
        const result = await store.reloadModels();
        reply(result.error ? 400 : 200, result);
      } else if (req.method === 'GET' && path === '/api/chat') {
        // F-250-T01: admin only, as the POST: what Misato still sees of a chat's own conversation.
        const conversation = url.searchParams.get('conversation');
        if ([...url.searchParams.keys()].length !== 1 || !validChatConversation(conversation))
          throw new Error('Conversation is required: a short lowercase name or dashboard:<id>.');
        reply(200, { exchanges: (await store.chatHistory?.(conversation)) ?? [] });
      } else if (req.method === 'POST' && path === '/api/chat') {
        // Admin only: a request to Misato, who plans and proposes actions through the gate.
        if (!store.chat) {
          reply(503, { error: 'Agent loop unavailable.' });
          return;
        }
        const b = await body(req, 20000);
        if (
          Object.keys(b).some((k) => !['message', 'conversation', 'requestId', 'about'].includes(k)) ||
          typeof b.message !== 'string' ||
          !b.message.trim() ||
          b.message.length > 4000 ||
          (b.about !== undefined && !validPage(b.about)) ||
          (b.conversation !== undefined && !validChatConversation(b.conversation)) ||
          (b.requestId !== undefined && (typeof b.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(b.requestId)))
        )
          throw new Error(
            'Message is required: up to 4000 characters; conversation is a short lowercase name or dashboard:<id>; about is one line, up to 300 characters.',
          );
        // Each step may wait for Misato and Casper.
        const budget = MODEL_TIMEOUT_MS * MAX_STEPS * 2 + 5000;
        req.setTimeout(budget);
        res.once('finish', () => req.socket.setTimeout(15000));
        const ac = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) ac.abort();
        };
        res.once('close', onClose);
        try {
          reply(
            200,
            await store.chat(b.message.trim(), b.conversation as string | undefined, {
              ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
              ...(typeof b.about === 'string' ? { about: b.about } : {}),
              signal: ac.signal,
            }),
          );
        } catch (e) {
          if (e instanceof QueueFullError) reply(429, { error: e.message });
          else if (e instanceof QueueCancelledError) {
            if (!res.writableEnded) reply(499, { error: e.message });
          } else throw e;
        } finally {
          res.off('close', onClose);
        }
      } else if (req.method === 'POST' && path === '/api/voice/draft') {
        const b = await body(req, 20000);
        if (
          Object.keys(b).some((k) => !['transcript', 'language', 'conversation'].includes(k)) ||
          typeof b.transcript !== 'string' ||
          (b.language !== undefined && b.language !== 'it' && b.language !== 'en') ||
          (b.conversation !== undefined && !validChatConversation(b.conversation))
        ) {
          throw new Error('transcript is required; language must be it or en.');
        }
        reply(200, {
          draft: preparePushToTalkDraft(
            b.transcript,
            b.language as VoiceLanguage | undefined,
            store.handsFree?.(b.transcript.trim(), b.conversation as string | undefined) === true,
          ),
        });
      } else if (req.method === 'POST' && path === '/api/voice/confirm') {
        const b = await body(req, 20000);
        if (
          Object.keys(b).some(
            (k) => !['transcript', 'confirmed', 'language', 'conversation', 'requestId'].includes(k),
          ) ||
          typeof b.transcript !== 'string' ||
          typeof b.confirmed !== 'boolean' ||
          (b.language !== undefined && b.language !== 'it' && b.language !== 'en') ||
          (b.conversation !== undefined && !validChatConversation(b.conversation)) ||
          (b.requestId !== undefined && (typeof b.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(b.requestId)))
        ) {
          throw new Error('transcript and confirmed boolean are required.');
        }
        const check = confirmPushToTalkDraft(
          b.transcript,
          b.confirmed,
          b.language as VoiceLanguage | undefined,
          // Asked again here: the page's word is never enough to skip the yes (B-605).
          store.handsFree?.(b.transcript.trim(), b.conversation as string | undefined) === true,
        );
        if (check.refused) {
          reply(403, { error: check.reason, refused: true, draft: check.draft });
          return;
        }
        if (!check.accepted) {
          reply(400, { error: check.reason, accepted: false, draft: check.draft });
          return;
        }
        if (!store.chat) {
          reply(200, { accepted: true, queued: false, draft: check.draft });
          return;
        }
        const result = await store.chat(check.draft.transcript, b.conversation as string | undefined, {
          ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
        });
        reply(200, { accepted: true, queued: true, draft: check.draft, result });
      } else if (req.method === 'POST' && path === '/api/voice/speak') {
        const b = await body(req, 20000);
        if (
          Object.keys(b).some((k) => !['text', 'language'].includes(k)) ||
          typeof b.text !== 'string' ||
          (b.language !== undefined && b.language !== 'it' && b.language !== 'en')
        ) {
          throw new Error('text is required; language must be it or en.');
        }
        reply(200, {
          speech: prepareSpokenReply(b.text, b.language as VoiceLanguage | undefined),
        });
      } else if (req.method === 'POST' && path === '/api/lanes') {
        // F-223-T05: proposes a lane and its one approval card; it never approves (only the owner's tap does).
        if (!store.proposeLane) {
          reply(503, { error: 'Lanes unavailable.' });
          return;
        }
        const b = await body(req);
        if (
          Object.keys(b).some((k) => !['refs', 'next', 'runner', 'model', 'capUsd', 'jobs', 'until'].includes(k)) ||
          (b.runner !== undefined && typeof b.runner !== 'string') ||
          (b.next === undefined ? !Array.isArray(b.refs) : b.refs !== undefined) ||
          (Array.isArray(b.refs) && b.refs.some((r) => typeof r !== 'string')) ||
          typeof b.model !== 'string' ||
          (b.capUsd !== undefined && typeof b.capUsd !== 'number') ||
          (b.jobs !== undefined && typeof b.jobs !== 'number') ||
          (b.until !== undefined && typeof b.until !== 'string')
        )
          throw new Error(
            'A lane needs refs (repo:STEP-ID strings) or next (count, category and optionally repo), never both, model, capUsd (or jobs for an opencode lane) and optionally until.',
          );
        req.setTimeout(MODEL_TIMEOUT_MS + 5000);
        reply(
          200,
          await store.proposeLane({
            ...(b.next !== undefined ? { next: parseLaneNext(b.next) } : { refs: b.refs as string[] }),
            ...(b.runner !== undefined ? { runner: b.runner as string } : {}),
            model: b.model,
            ...(b.capUsd !== undefined ? { capUsd: b.capUsd as number } : {}),
            ...(b.jobs !== undefined ? { jobs: b.jobs as number } : {}),
            ...(b.until !== undefined ? { until: b.until as string } : {}),
          }),
        );
      } else if (req.method === 'POST' && path === '/api/actions') {
        // Admin only: one owner action through the per-action gate (F-017). Grant IDs never appear in the reply.
        if (!store.act) {
          reply(503, { error: 'Action gate unavailable.' });
          return;
        }
        const b = await body(req, 40000);
        if (
          Object.keys(b).some((k) => !['request', 'tool', 'args', 'stage'].includes(k)) ||
          typeof b.request !== 'string' ||
          !b.request.trim() ||
          typeof b.tool !== 'string' ||
          !b.args ||
          typeof b.args !== 'object' ||
          Array.isArray(b.args) ||
          (b.stage !== undefined && !['prototype', 'test', 'production'].includes(b.stage as string))
        )
          throw new Error('Action needs request, tool and args (an object); stage is prototype, test or production.');
        req.setTimeout(MODEL_TIMEOUT_MS + 5000);
        res.once('finish', () => req.socket.setTimeout(15000));
        try {
          reply(
            200,
            await store.act({
              request: b.request,
              tool: b.tool,
              args: b.args as Record<string, unknown>,
              ...(b.stage !== undefined ? { stage: b.stage as 'production' } : {}),
            }),
          );
        } catch (e) {
          if (e instanceof RpcFault && e.code === -32602)
            throw new Error('Invalid action: request up to 4000 characters, tool up to 100, at most 50 arguments.');
          // B-424: still deciding or running; the caller follows the sortie's events for the outcome.
          if (e instanceof ActionStillRunning) {
            reply(202, { outcome: 'running', sortieId: e.sortieId });
            return;
          }
          throw e;
        }
      } else if (req.method === 'GET' && path === '/api/reminders/pending') reply(200, await store.pendingReminders());
      else if (req.method === 'GET' && path === '/api/reminders') {
        const p = await store.reminderPage(0, 50);
        if (p.next) throw new Error('History requires /api/reminders/page.');
        reply(
          200,
          p.items.sort((a, b) => a.due.localeCompare(b.due)),
        );
      } else if (req.method === 'POST' && path === '/api/reminders') {
        const b = await body(req);
        if (
          typeof b.title !== 'string' ||
          typeof b.due !== 'string' ||
          Object.keys(b).some((k) => !['title', 'due', 'kind', 'end'].includes(k)) ||
          (b.kind !== undefined && typeof b.kind !== 'string') ||
          (b.end !== undefined && b.end !== null && typeof b.end !== 'string')
        )
          throw new Error('Title and due are required.');
        reply(
          201,
          await store.add(b.title, b.due, new Date(), {
            ...(b.kind !== undefined ? { kind: b.kind as string } : {}),
            ...(b.end !== undefined ? { end: b.end as string | null } : {}),
          }),
        );
      } else if (req.method === 'PATCH' && /^\/api\/reminders\/[a-f0-9-]+$/.test(path)) {
        const b = await body(req);
        if (
          !Object.keys(b).length ||
          Object.keys(b).some((k) => !['title', 'due', 'kind', 'end'].includes(k)) ||
          (b.title !== undefined && typeof b.title !== 'string') ||
          (b.due !== undefined && typeof b.due !== 'string') ||
          (b.kind !== undefined && typeof b.kind !== 'string') ||
          (b.end !== undefined && b.end !== null && typeof b.end !== 'string')
        )
          throw new Error('Give a new title and/or a new due time.');
        const r = await store.update(path.split('/').at(-1)!, {
          ...(b.title !== undefined ? { title: b.title as string } : {}),
          ...(b.due !== undefined ? { due: b.due as string } : {}),
          ...(b.kind !== undefined ? { kind: b.kind as string } : {}),
          ...(b.end !== undefined ? { end: b.end as string | null } : {}),
        });
        if (r) reply(200, r);
        else reply(404, { error: 'No pending reminder with that ID.' });
      } else if (req.method === 'POST' && /^\/api\/reminders\/[a-f0-9-]+\/done$/.test(path)) {
        // B-170: the owner marked a delivered reminder done (Coming up); it also counts as read, so no Telegram fallback.
        const done = store.reminderDone ? await store.reminderDone(path.split('/')[3]!) : false;
        reply(done ? 200 : 404, done ? { ok: true } : { error: 'No delivered reminder with that ID.' });
      } else if (req.method === 'DELETE' && /^\/api\/reminders\/[a-f0-9-]+$/.test(path)) {
        reply((await store.cancel(path.split('/').at(-1)!)) ? 200 : 404, { message: 'Cancellation processed.' });
      } else if (req.method === 'GET' && path === '/api/push/key') {
        const key = store.pushPublicKey ? await store.pushPublicKey() : '';
        reply(200, { publicKey: key });
      } else if (req.method === 'GET' && path === '/api/push/status') {
        if (store.pushStatus) {
          reply(200, await store.pushStatus());
        } else if (store.listPushSubscriptions) {
          const subs = await store.listPushSubscriptions();
          reply(200, { subscribed: subs.length > 0, count: subs.length });
        } else {
          reply(200, { subscribed: false, count: 0 });
        }
      } else if (req.method === 'POST' && path === '/api/push/subscribe') {
        const b = await body(req);
        if (
          !b ||
          typeof b.endpoint !== 'string' ||
          !b.keys ||
          typeof b.keys !== 'object' ||
          typeof (b.keys as Record<string, unknown>).p256dh !== 'string' ||
          typeof (b.keys as Record<string, unknown>).auth !== 'string'
        ) {
          throw new Error('endpoint and keys (p256dh, auth) are required.');
        }
        const deviceId = root ? undefined : devices.idOf(bearer);
        if (store.savePushSubscription) {
          await store.savePushSubscription({
            endpoint: b.endpoint,
            p256dh: (b.keys as Record<string, unknown>).p256dh as string,
            auth: (b.keys as Record<string, unknown>).auth as string,
            ...(typeof b.userAgent === 'string' ? { userAgent: b.userAgent } : {}),
            // B-170: a paired device keeps one subscription: its next one replaces this, a revoke removes it.
            ...(deviceId ? { deviceId } : {}),
          });
        }
        reply(201, { ok: true });
      } else if (req.method === 'POST' && path === '/api/push/unsubscribe') {
        const b = await body(req);
        if (!b || typeof b.endpoint !== 'string') {
          throw new Error('endpoint is required.');
        }
        const removed = store.deletePushSubscription ? await store.deletePushSubscription(b.endpoint) : false;
        reply(200, { ok: true, removed });
      } else if (req.method === 'POST' && /^\/api\/inbox\/[A-Za-z0-9_-]{1,64}\/read$/.test(path)) {
        // B-149: the dashboard or workspace showed this item to the owner in a visible page; the Telegram fallback
        // skips a read item. The first read is kept; an unknown item is refused without detail.
        const read = store.inboxRead ? await store.inboxRead(path.split('/')[3]!) : false;
        reply(read ? 200 : 404, read ? { ok: true } : { error: 'Not found.' });
      } else if (req.method === 'POST' && /^\/api\/inbox\/[A-Za-z0-9_-]{1,64}\/answer$/.test(path)) {
        // F-004-T11: the owner's answer to an inbox question, checked against its input surface and stored as data;
        // it runs nothing (an action it leads to goes through the approval cards). The first answer is kept.
        const b = await body(req);
        if (Object.keys(b).some((k) => k !== 'answer') || !('answer' in b)) throw new Error('answer is required.');
        const result = store.inboxAnswer
          ? await store.inboxAnswer(path.split('/')[3]!, b.answer)
          : ({ ok: false, error: 'not-found', reason: 'Not found.' } as const);
        if (result.ok) reply(200, { answer: result.answer, answered: result.answered });
        else reply({ 'not-found': 404, answered: 409, invalid: 400 }[result.error], { error: result.reason });
      } else if (req.method === 'GET' && path === '/api/inbox') {
        const p = await store.inboxHistory(0, 50);
        if (p.next) throw new Error('History requires /api/inbox/history.');
        reply(200, p.items);
      } else if (req.method === 'GET' && path === '/api/model-usage' && store.modelUsage) {
        const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : undefined;
        const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined;
        if (
          (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) ||
          (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 20))
        ) {
          reply(400, { error: 'Invalid usage page.' });
          return;
        }
        reply(200, await store.modelUsage(before, limit));
      } else if (req.method === 'GET' && path === '/api/status') {
        statusPollCount += 1;
        const language = store.languageSettings
          ? (await store.languageSettings()).language
          : (options.language ?? 'en');
        reply(200, {
          name: 'NERV Agency',
          mode: 'local-core',
          ...(options.base ? { base: options.base } : {}),
          ...(await store.health()),
          update: await statusUpdate(),
          language,
          timeZone: options.timeZone ?? 'Europe/Rome',
          ...(options.native ? { runtimeId: options.native.auth.runtimeId, home: options.native.auth.home } : {}),
        });
      } else if (req.method === 'GET' && path === '/api/doctor') {
        const language = store.languageSettings
          ? (await store.languageSettings()).language
          : (options.language ?? 'en');
        reply(200, {
          name: 'NERV Agency',
          mode: 'local-core',
          build,
          revisionSkew: checkRevisionSkew(build),
          ...(options.base ? { base: options.base } : {}),
          ...(await store.doctor()),
          update: await statusUpdate(),
          remoteWorkers: 'not implemented',
          language,
          timeZone: options.timeZone ?? 'Europe/Rome',
          ...(options.native ? { runtimeId: options.native.auth.runtimeId, home: options.native.auth.home } : {}),
        });
      } else if (req.method === 'GET' && /^\/api\/photos\/([a-f0-9-]+)$/.test(path)) {
        const photoId = /^\/api\/photos\/([a-f0-9-]+)$/.exec(path)![1]!;
        const photos = (store as StoreApi & { photos?: PhotoStore }).photos;
        const found = photos?.get(photoId);
        if (!found) {
          reply(404, { error: 'Photo not found.' });
          return;
        }
        res.writeHead(200, {
          'content-type': found.photo.mimeType,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(found.bytes);
      } else if (req.method === 'GET' && /^\/api\/openverse\/thumbnails\/[\w-]{1,64}$/.test(path)) {
        // F-143-T02: Openverse previews are served same-origin, so a surface never carries a third-party URL.
        const openverse = (store as StoreApi & { openverse?: OpenverseClient }).openverse;
        let thumb: Awaited<ReturnType<OpenverseClient['thumbnail']>>;
        try {
          if (!openverse) throw new Error('No Openverse client.');
          thumb = await openverse.thumbnail(path.split('/').at(-1)!);
        } catch (err) {
          if (err instanceof OpenverseBusyError) reply(503, { error: err.message });
          else reply(404, { error: 'Thumbnail not found.' });
          return;
        }
        res.writeHead(200, {
          'content-type': thumb.mime,
          'cache-control': 'private, max-age=1800',
          'x-content-type-options': 'nosniff',
        });
        res.end(thumb.bytes);
      } else if (req.method === 'GET' && path === '/api/fleet') {
        reply(200, fpvFleetSnapshot(store));
      } else if (/^\/api\/(recipes|crashes|parts|batteries)\/([^/]+)\/photos$/.test(path)) {
        const m = /^\/api\/(recipes|crashes|parts|batteries)\/([^/]+)\/photos$/.exec(path)!;
        const ownerKind = PHOTO_ROUTE_KINDS[m[1]!]!;
        const rawId = decodeURIComponent(m[2]!);
        const s = store as PhotoStoreHost;
        const ownerId = resolvePhotoOwner(s, ownerKind, rawId);
        if (!ownerId) {
          reply(404, { error: 'Target record not found.' });
          return;
        }
        if (req.method === 'GET') {
          reply(200, s.photos?.list(ownerKind, ownerId) ?? []);
          return;
        }
        if (req.method !== 'POST') {
          reply(405, { error: 'Method not allowed.' });
          return;
        }
        if (!s.photos) {
          reply(400, { error: 'Photo storage is not available.' });
          return;
        }
        const b = await body(req, Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 16_384);
        if (
          typeof b.dataBase64 !== 'string' ||
          Object.keys(b).some((k) => !['dataBase64', 'mimeType', 'stepIndex', 'caption'].includes(k)) ||
          (b.mimeType !== undefined && typeof b.mimeType !== 'string') ||
          (b.stepIndex !== undefined &&
            b.stepIndex !== null &&
            (!Number.isInteger(b.stepIndex) || (b.stepIndex as number) < 0)) ||
          (b.caption !== undefined && typeof b.caption !== 'string')
        ) {
          throw new Error('Expected dataBase64 and optional mimeType, stepIndex, caption.');
        }
        const bytes = Buffer.from(b.dataBase64, 'base64');
        const saved = s.photos.attach({
          ownerKind,
          ownerId,
          stepIndex: ownerKind === 'recipe' ? ((b.stepIndex as number | null | undefined) ?? null) : null,
          bytes,
          ...(b.mimeType !== undefined ? { mimeType: b.mimeType as string } : {}),
          ...(b.caption !== undefined ? { caption: b.caption as string } : {}),
        });
        reply(201, saved);
      } else if (await handleUpdateRoute(req, path, url, reply)) {
        // Handled by server-update.ts
      } else reply(404, { error: 'Unknown operation.' });
    } catch (e) {
      // B-436-T06, B-436-T07: the queue was full, or no answer came in time (`late`): the page waits and asks again.
      // Only a read: a write may have done part of its work, or its outcome is not known.
      if (req.method === 'GET' && e instanceof RpcFault && (e.code === -32004 || e.code === -32001))
        reply(503, { error: e.message, waiting: true, ...(e.code === -32001 ? { late: true } : {}) });
      else reply(400, { error: e instanceof Error ? e.message : 'Invalid request.' });
    }
  };
  const server = options.tls
    ? createHttpsServer({ ...options.tls, minVersion: 'TLSv1.3' }, listener)
    : createServer(listener);
  const { terminals } = options;
  const sockets = attachRpcSocket(server, store, token, options, terminals && isTerminalUpgrade);
  const terminalSockets = terminals
    ? attachTerminalSocket(server, terminals, {
        signedIn: (bearer) => sessions.has(bearer) || devices.has(bearer),
        hostNames: options.hostNames,
        onAttack: options.onAttack,
      })
    : undefined;
  const storeWithDb = store as StoreApi & { db?: import('node:sqlite').DatabaseSync };
  // B-111: `serve` passes a Runtime, whose store lives in the nervous process; it opens its own connection for samples.
  const sampleStore = storeWithDb.db ? new HealthSampleStore(storeWithDb.db) : store.healthSampleStore?.();
  const healthSampler = sampleStore
    ? startLocalHealthSampler(sampleStore, () => statusPollCount, options.healthSampleIntervalMs)
    : undefined;
  const close = server.close.bind(server);
  server.close = (callback) => {
    healthSampler?.stop();
    feed?.close();
    lastGood?.close();
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    for (const client of terminalSockets?.clients ?? []) client.terminate();
    terminalSockets?.close();
    return close(callback);
  };
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.timeout = 15000;
  return server;
}
