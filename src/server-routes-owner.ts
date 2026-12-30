import { QR_PAIRING_CODE_TTL_MS } from './device-book.ts';
import { isLoopbackBase, pairingBase, pairingLink, phoneBaseHint, qrEncoder, qrRows } from './pairing-qr.ts';
import { toolListing } from './tool-listing.ts';
import { randomBytes } from 'node:crypto';
import { MODEL_TIMEOUT_MS } from './model.ts';
import { endBrowser, handleBrowserRoutes, listBrowsers } from './browser-sign-in.ts';
import type { RouteContext } from './server-route-context.ts';

const MAX_LOGIN_CODES = 5;

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleOwnerRoutes(c: RouteContext): Promise<boolean> {
  const {
    store,
    options,
    req,
    res,
    path,
    reply,
    body,
    root,
    bearer,
    sessions,
    devices,
    pairing,
    loginCodes,
    dropExpired,
    codeTtl,
  } = c;
  if (await handleBrowserRoutes(c)) return true;
  // Stops this service the way Ctrl+C does (F-037: `service stop` on Windows, where ending the task leaves Node running). Admin token only.
  if (!options.native && root && req.method === 'POST' && path === '/api/stop') {
    if (!options.onStop) {
      reply(503, { error: 'Stop unavailable.' });
      return true;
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
        return true;
      }
      base = pairingBase(value.base);
      if (Object.keys(value).some((k) => k !== 'base') || (value.base !== undefined && !base)) {
        reply(400, { error: 'Send { base }: the http(s) address the phone opens.' });
        return true;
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
    reply(200, { devices: devices.list().map((d) => ({ ...d, current: d.id === self })), browsers: listBrowsers(c) });
  } else if (!options.native && req.method === 'DELETE' && path.startsWith('/api/devices/')) {
    const id = decodeURIComponent(path.slice('/api/devices/'.length));
    if (endBrowser(c, id)) {
      reply(200, { revoked: true });
      return true;
    }
    const revoked = devices.revoke(id);
    // B-170: a revoked device gets no more pushes.
    if (revoked && store.forgetPushDevice) await store.forgetPushDevice(id);
    if (revoked) await options.terminals?.saveLayout(id, { windows: [] });
    reply(revoked ? 200 : 404, { revoked });
  } else if (!options.native && root && req.method === 'POST' && path === '/api/session/revoke') {
    // F-130-T59: a browser that stays signed in would only open the next session.
    for (const b of c.browsers.list()) c.browsers.revoke(b.id);
    reply(200, { revoked: sessions.clear() });
  } else if (!options.native && root && req.method === 'POST' && path === '/api/session/codes') {
    dropExpired();
    if (loginCodes.size >= MAX_LOGIN_CODES) {
      reply(429, { error: 'Too many unused login codes; wait a minute.' });
      return true;
    }
    const code = randomBytes(16).toString('hex');
    loginCodes.set(code, Date.now() + codeTtl);
    reply(201, { code, expiresInMs: codeTtl });
  } else if (path === '/api/memory' || (path.startsWith('/api/memory/') && path !== '/api/memory/consolidate')) {
    // Lilith for the owner: admin only (read-only clients stop above); facts are personal.
    const m = store.lilith;
    if (!m) {
      reply(503, { error: 'Memory unavailable.' });
      return true;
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
      return true;
    }
    reply(200, await store.bases());
  } else if (req.method === 'GET' && /^\/api\/bases\/[A-Za-z0-9-]{2,16}\/sorties\/[a-f0-9-]+$/.test(path)) {
    if (!store.remoteSortie) {
      reply(503, { error: 'Kaji unavailable.' });
      return true;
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
      return true;
    }
    reply(200, await store.operators());
  } else if (req.method === 'POST' && path === '/api/memory/consolidate') {
    if (!store.consolidate) {
      reply(503, { error: 'Instrumentality unavailable.' });
      return true;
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
  } else {
    return false;
  }
  return true;
}
