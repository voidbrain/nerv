import { SessionBook } from './session-book.ts';
import { DEVICE_IDLE_MS, DeviceBook, deviceName, PairingCodes } from './device-book.ts';
import { plainHttpsOrigin } from './pairing-address.ts';
import { DashboardFeed } from './dashboard-feed.ts';
import { createServer, type IncomingMessage, type RequestListener } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { realpath, stat, readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import type { StoreApi } from './runtime.ts';
import { attachRpcSocket } from './socket.ts';
import { handleGitRoute } from './git-routes.ts';
import { attachTerminalSocket, handleTerminalRoute, isTerminalUpgrade } from './terminal-routes.ts';
import { servesHost } from './host-check.ts';
import { buildInfo } from './build.ts';
import { createUpdateHandlers } from './server-update.ts';
import { readUpdaterStatus } from './updater-status.ts';
import { HealthSampleStore, startLocalHealthSampler } from './health-samples.ts';
import { LastLines } from './last-lines.ts';
import { RpcFault } from './rpc.ts';
import { handleConnectionRoute } from './database-connections.ts';
import { handleDatabaseRoute } from './database.ts';
import { FilePages } from './file-page.ts';
import { handleFilesRoute } from './files-route.ts';
import { workUsageStore } from './usage-allowance.ts';
import { LastGoodReads } from './live-index-cache.ts';
import { handleAreaRoutes } from './server-routes.ts';
import { pageLanguage } from './server-routes-status.ts';
import { isOwnMachine, PR_WAIT_PATH, waitForPrEvent } from './pr-wait.ts';
import { answerMergeCheck, MERGE_CHECK_PATH } from './review-gate.ts';
import type { RouteContext, ServerOptions } from './server-route-context.ts';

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
/** A dashboard session lasts 12 hours at most; a restart of the service ends it sooner. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;
const MAX_SESSIONS = 20;
export function makeServer(store: StoreApi, token: string | (() => string), options: ServerOptions = {}) {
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
  const counters = { outputStreams: 0, statusPollCount: 0 };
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
  const filePages = new FilePages();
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
    if (!options.native && filePages.serve(req, res, url)) return;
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
        // B-468: blob: for images only, for a recipe's photo, which the page reads with the sign-in.
        res.setHeader(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'${others.map((o) => ' ' + o).join('')}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
        );
        // B-633: the page's first words are in NERV's language. In a header: the service worker checks the page's bytes.
        const language =
          extname(file) === '.html' && (await pageLanguage(store, options.language).catch(() => undefined));
        if (language === 'it' || language === 'en') res.setHeader('Server-Timing', `language;desc="${language}"`);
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
      (path === '/api/session/exchange' ||
        path === '/api/device/pair' ||
        path === '/api/push/opened' ||
        path === PR_WAIT_PATH ||
        path === MERGE_CHECK_PATH) &&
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
    // F-173-T07: the lander (Harness `landing.waitService`) waits here on PR events. It holds no token, so only this
    // machine itself may ask, and the answer is only that something happened.
    if (!options.native && req.method === 'POST' && path === PR_WAIT_PATH) {
      if (!isOwnMachine(req)) {
        reply(403, { error: 'Only this machine itself may wait on PR events.' });
        return;
      }
      try {
        const answer = await waitForPrEvent(store, await body(req, 4096), () => res.destroyed);
        reply(answer.status, answer.value);
      } catch {
        reply(400, { error: 'Invalid request.' });
      }
      return;
    }
    // F-241-T06: a lander outside NERV (Harness `landing.mergeCheck`) asks here just before it merges.
    if (!options.native && req.method === 'POST' && path === MERGE_CHECK_PATH) {
      const answer = await answerMergeCheck(store, req, () => body(req));
      reply(answer.status, answer.value);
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
    const ctx: RouteContext = {
      store,
      options,
      req,
      res,
      url,
      path,
      host,
      reply,
      body,
      filesReady: () => !options.native && !!options.files && ownSignIn() !== undefined && terminalsOn(),
      root,
      admin,
      bearer,
      sessions,
      devices,
      pairing,
      loginCodes,
      ownSignIn,
      dropExpired,
      codeTtl,
      sessionTtl,
      fromIndex,
      waitsForIndex,
      usageStore,
      lastLines,
      feed,
      statusUpdate,
      build,
      counters,
    };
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
      } else if (options.terminals && !options.native && path === '/api/terminals/working') {
        // F-174-T51: what `nerv update` and `nerv service stop` name before they end a working agent.
        if (!root) reply(403, { error: 'Only the CLI (with the admin token) asks which agents work.' });
        else if (req.method !== 'GET') reply(404, { error: 'Unknown operation.' });
        else reply(200, { working: await options.terminals.working() });
      } else if (options.terminals && !options.native && /^\/api\/terminals(\/|$)/.test(path)) {
        await handleTerminalRoute(options.terminals, req, path, ownSignIn, body, reply);
      } else if (!options.native && /^\/api\/ssh-(config|hosts)$/.test(path) && !seesHosts(ownSignIn())) {
        reply(403, { error: 'SSH hosts open only from the dashboard, or from a paired phone while terminals are on.' });
      } else if (!options.native && options.files && /^\/api\/files(\/|$)/.test(path)) {
        // F-174-T13: the same for every sign-in, as the terminals' own page is.
        const who = () => (terminalsOn() ? ownSignIn() : undefined);
        const { terminals, fileSaves } = options;
        await handleFilesRoute(options.files(), req, path, who, body, reply, terminals?.remote, fileSaves, filePages);
      } else if (!options.native && options.connections && path === '/api/databases/connections') {
        const may = () => ownSignIn() !== undefined && terminalsOn();
        await handleConnectionRoute(options.connections(), req, may, body, reply);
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
      else if (await handleAreaRoutes(ctx)) {
        // Answered in server-routes-*.ts.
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
    ? startLocalHealthSampler(sampleStore, () => counters.statusPollCount, options.healthSampleIntervalMs)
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
