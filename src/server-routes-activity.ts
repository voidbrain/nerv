import { explainActionFailure } from './action-failure.ts';
import { MODEL_TIMEOUT_MS } from './model.ts';
import { readConfig } from './config.ts';
import { COMMAND_CATALOG } from './chat-command.ts';
import { QUICK_RUN_TIMEOUT_MS, UnknownQuickCommand } from './quick-command-run.ts';
import { builtinPackRegistry } from './packs.ts';
import { PLACEMENT_PROBE_BODY_BYTES, placementProbe } from './placement-campaign.ts';
import { gateCallTimeoutMs } from './executors.ts';
import { onThisMac } from './terminal-routes.ts';
import type { RouteContext } from './server-route-context.ts';

const QUICK_RUN_PATH = /^\/api\/quick-commands\/[a-z0-9][a-z0-9-]{0,39}\/run$/;

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleActivityRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, res, url, path, reply, body, root, admin, bearer, sessions, devices, feed } = c;
  if (req.method === 'GET' && ['/api/reminders/page', '/api/inbox/history'].includes(path)) {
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
      return true;
    }
    // B-300-T02: an optional `since` (the history page's) asks for refreshes that name the changed parts.
    const since = url.searchParams.get('since') ?? undefined;
    if (
      [...url.searchParams.keys()].some((k) => k !== 'since') ||
      (since !== undefined && !Number.isFinite(Date.parse(since)))
    ) {
      reply(400, { error: 'Dashboard stream takes only a valid since.' });
      return true;
    }
    if (!feed.connect(res, () => root || sessions.has(bearer) || devices.has(bearer), since))
      reply(503, { error: 'Dashboard stream capacity reached.' });
  } else if (req.method === 'GET' && path === '/api/commands') {
    reply(200, { commands: COMMAND_CATALOG });
  } else if (req.method === 'POST' && path === '/api/placement/plan') {
    if (options.native || !root) {
      reply(403, { error: 'Placement commands require the local admin token.' });
      return true;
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
      return true;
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
      return true;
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
      return true;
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
      return true;
    }
    try {
      reply(200, await store.regrantTools());
    } catch (e) {
      reply(400, { error: e instanceof Error ? e.message : 'Could not regrant tools.' });
    }
  } else if (admin && options.apps && /^\/api\/apps(?:\/|$)/.test(path)) {
    const who = c.ownSignIn();
    // A paired device may hold the same Mac, but it is no sign-in of the owner there.
    const here = who?.deviceId === 'dashboard' && onThisMac(req);
    const page = here ? { session: who.bearer, still: () => !!c.ownSignIn() && !req.socket.destroyed } : undefined;
    const { status, body: answer } = await options.apps(req, url, page);
    reply(status, answer);
  } else if (req.method === 'GET' && path === '/api/modules') {
    // F-159: one switch per MCP server and built-in pack; off keeps grants and data.
    if (url.search) throw new Error('Unknown modules query.');
    reply(200, { modules: store.modules ? await store.modules() : [] });
  } else if (req.method === 'PUT' && /^\/api\/modules\/[a-z][a-z0-9-]{0,39}$/i.test(path) && store.setModule) {
    const b = await body(req);
    if (Object.keys(b).length !== 1 || typeof b.on !== 'boolean') {
      reply(400, { error: 'Send {"on": true} or {"on": false}.' });
      return true;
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
      return true;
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
  } else {
    return false;
  }
  return true;
}
