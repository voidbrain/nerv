import { readConfig } from './config.ts';
import type { UsageStore } from './model-usage.ts';
import { buildRoutingGraph, readRoutedUsage } from './routing-graph.ts';
import { notHere } from './subscription-config.ts';
import { CommonSettingsRefused } from './common-settings.ts';
import { readGauntletResults } from './gauntlet-results.ts';
import type { Pilot, PilotPatch } from './pilots.ts';
import { handleCompareRoute } from './version-compare-routes.ts';
import type { ModelChange } from './model-setup.ts';
import { validKeepAlive } from './model.ts';
import { readSshConfigApart } from './ssh-config.ts';
import { SshHostRefused } from './ssh-hosts.ts';
import { readHostUsage } from './host-usage.ts';
import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleSettingsRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, url, path, reply, body, root } = c;
  if (await handleCompareRoute(store.compare?.(), req, url, reply)) {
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
      return true;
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
      return true;
    }
    const b = await body(req);
    try {
      const schedule = await store.setScheduleSettings(b);
      reply(200, { ok: true, ...schedule });
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
  } else if (req.method === 'GET' && path === '/api/settings/sync-threshold') {
    // F-110-T08: the threshold the running gate uses.
    const nervous = (store as { nervous?: { call(method: string, params: object): Promise<unknown> } }).nervous;
    if (!nervous) {
      reply(503, { error: 'The Sync Ratio threshold is unavailable.' });
      return true;
    }
    reply(200, await nervous.call('policy.syncThreshold', {}));
  } else if (req.method === 'PUT' && path === '/api/settings/sync-threshold') {
    // F-110-T08 (owner decision F-110-T07, b): a raise is saved now; a lowering waits for the owner's card (202).
    const nervous = (store as { nervous?: { call(method: string, params: object): Promise<unknown> } }).nervous;
    if (!nervous) {
      reply(503, { error: 'The Sync Ratio threshold is unavailable.' });
      return true;
    }
    const b = await body(req);
    if (Object.keys(b).length !== 1 || !('value' in b)) {
      reply(400, { error: 'Give only {"value": a whole number from 0 to 100}.' });
      return true;
    }
    try {
      const saved = (await nervous.call('policy.setSyncThreshold', { value: b.value })) as { pending?: string };
      reply(saved.pending ? 202 : 200, { ok: true, ...saved });
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
  } else if (req.method === 'GET' && path === '/api/settings/common') {
    // F-110-T05: null on a base that is not on the Kaji line.
    reply(200, (await store.commonSettings?.()) ?? null);
  } else if (req.method === 'PUT' && path === '/api/settings/common') {
    if (!store.setCommonSettings) {
      reply(503, { error: 'Common settings unavailable.' });
      return true;
    }
    const b = await body(req);
    try {
      reply(200, { ok: true, ...(await store.setCommonSettings(b.values)) });
    } catch (e) {
      if (!(e instanceof CommonSettingsRefused)) throw e;
      reply(e.status, { error: e.message, code: e.code });
    }
  } else if (req.method === 'DELETE' && path.startsWith('/api/settings/common/overrides/')) {
    if (!store.clearCommonOverride) {
      reply(503, { error: 'Common settings unavailable.' });
      return true;
    }
    if (url.search) {
      reply(400, { error: 'Clearing an override takes no query parameters.' });
      return true;
    }
    let key: string;
    try {
      key = decodeURIComponent(path.slice('/api/settings/common/overrides/'.length));
    } catch {
      reply(400, { error: 'Invalid setting key.', code: 'not_allowed' });
      return true;
    }
    try {
      reply(200, { ok: true, ...(await store.clearCommonOverride(key)) });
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
        return true;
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
      return true;
    }
    reply(200, await store.languageSettings());
  } else if (req.method === 'PUT' && path === '/api/settings/language') {
    if (!store.setLanguage) {
      reply(503, { error: 'Language settings unavailable.' });
      return true;
    }
    const b = await body(req);
    if (Object.keys(b).length !== 1 || !('language' in b)) {
      reply(400, { error: 'Give only {"language": "it" | "en"}.' });
      return true;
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
      return true;
    }
    const b = await body(req);
    reply(201, { pilots: await store.addPilot(b as unknown as Pilot) });
  } else if (req.method === 'PATCH' && /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}\/model$/.test(path)) {
    if (!store.changePilotModel) {
      reply(503, { error: 'Pilot setup unavailable.' });
      return true;
    }
    const b = await body(req);
    if (Object.keys(b).length !== 1 || typeof b.model !== 'string' || !b.model.trim() || b.model.length > 100)
      throw new Error('A pilot model change needs only an installed local model.');
    reply(200, { pilots: await store.changePilotModel(path.split('/')[3]!, b.model) });
  } else if (req.method === 'PATCH' && /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}$/.test(path)) {
    if (!store.updatePilot) {
      reply(503, { error: 'Pilot setup unavailable.' });
      return true;
    }
    const b = await body(req);
    reply(200, { pilots: await store.updatePilot(path.split('/')[3]!, b as unknown as PilotPatch) });
  } else if (req.method === 'POST' && /^\/api\/pilots\/[a-z][a-z0-9-]{1,30}\/(pin|unpin|retire|restore)$/.test(path)) {
    if (!store.setPilotFlag) {
      reply(503, { error: 'Pilot setup unavailable.' });
      return true;
    }
    const [, , , id, action] = path.split('/');
    const flag = action === 'pin' || action === 'unpin' ? 'pinned' : 'retired';
    const on = action === 'pin' || action === 'retire';
    reply(200, { pilots: await store.setPilotFlag(id!, flag, on) });
  } else if (req.method === 'GET' && path === '/api/gauntlet') {
    // F-202-T01: the Gauntlet page: packs, evaluated models and the results matrix from the committed ledger.
    if (url.search) throw new Error('Gauntlet results take no query parameters.');
    reply(200, readGauntletResults().toJSON());
  } else if (req.method === 'GET' && path === '/api/models/routing') {
    if (url.search) throw new Error('Model routing takes no query parameters.');
    const home = (store as { home?: string }).home;
    const config = home ? readConfig(home) : undefined;
    const pilots = config?.pilots ?? (store.pilotRoster ? await store.pilotRoster() : []);
    const usage = (store as { usage?: UsageStore }).usage;
    const pageOf = store.modelUsage
      ? (before?: number, limit?: number) => store.modelUsage!(before, limit)
      : usage
        ? (before?: number, limit?: number) => Promise.resolve(usage.page(before, limit))
        : undefined;
    const records = pageOf ? await readRoutedUsage(pageOf) : [];
    reply(
      200,
      buildRoutingGraph({
        models: config?.models ?? {},
        pilots,
        ...(config?.personas ? { misatoName: config.personas.names.misato } : {}),
        records,
      }),
    );
  } else if (req.method === 'GET' && path === '/api/models/catalogue') {
    if (!store.modelCatalogue) {
      reply(503, { error: 'Model catalogue unavailable.' });
      return true;
    }
    reply(200, await store.modelCatalogue());
  } else if (req.method === 'GET' && path === '/api/models/lists') {
    if (url.search) throw new Error('The model lists take no query parameters.');
    if (!store.modelLists) {
      reply(503, { error: 'Model lists unavailable.' });
      return true;
    }
    reply(200, store.modelLists());
  } else if (req.method === 'GET' && path === '/api/models') {
    if (!store.modelSetup) {
      reply(503, { error: 'Model setup unavailable.' });
      return true;
    }
    reply(200, await store.modelSetup());
  } else if (req.method === 'PUT' && path === '/api/models') {
    // Admin only (a dashboard session is the admin): which model Misato and Casper use, and the cloud route on or off. Never a key.
    if (!store.changeModels) {
      reply(503, { error: 'Model setup unavailable.' });
      return true;
    }
    const b = await body(req);
    const str = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 200;
    const misato = b.misato as Record<string, unknown> | undefined,
      casper = b.casper as Record<string, unknown> | undefined,
      cloud = b.cloud as Record<string, unknown> | undefined;
    const consultant = b.consultant as Record<string, unknown> | null | undefined;
    const warm = b.warm as Record<string, unknown> | undefined;
    const validCloudCategories = (v: unknown) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
      const entries = Object.entries(v as Record<string, unknown>);
      return (
        entries.length === 1 && entries[0]![0] === 'code' && (entries[0]![1] === 'allow' || entries[0]![1] === 'deny')
      );
    };
    const validSwitch = (v: unknown) =>
      typeof v === 'object' &&
      v !== null &&
      Object.keys(v).join() === 'enabled' &&
      typeof (v as { enabled: unknown }).enabled === 'boolean';
    if (
      !Object.keys(b).length ||
      Object.keys(b).some((k) => !['misato', 'casper', 'cloud', 'subscription', 'consultant', 'warm'].includes(k)) ||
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
          !['local', 'cloud', 'subscription'].includes(misato.route as string) ||
          (misato.model !== undefined && !str(misato.model)))) ||
      (b.subscription !== undefined && !validSwitch(b.subscription)) ||
      (casper !== undefined &&
        (typeof casper !== 'object' ||
          !casper ||
          Object.keys(casper).some((k) => k !== 'model') ||
          !str(casper.model))) ||
      (cloud !== undefined &&
        (typeof cloud !== 'object' ||
          !cloud ||
          Array.isArray(cloud) ||
          !Object.keys(cloud).length ||
          Object.keys(cloud).some((k) => !['enabled', 'model', 'categories'].includes(k)) ||
          (cloud.enabled !== undefined && typeof cloud.enabled !== 'boolean') ||
          (cloud.model !== undefined && !str(cloud.model)) ||
          (cloud.categories !== undefined && !validCloudCategories(cloud.categories))))
    )
      throw new Error(
        'Give misato {route, model?}, casper {model}, consultant {route?, model} or null, cloud {enabled?, model?, categories?}, subscription {enabled}, and/or warm {keepAlive (1m to 24h), alwaysLoaded}.',
      );
    const cloudCategories = cloud?.categories as Record<string, unknown> | undefined;
    if (root && cloudCategories?.code === 'allow') {
      reply(403, { error: 'Not allowed: turn Code on from the page or the phone, not with the admin token.' });
      return true;
    }
    const refused = notHere(b as ModelChange);
    if (refused) {
      reply(400, { error: refused });
      return true;
    }
    const result = await store.changeModels(b as ModelChange);
    reply(result.error ? 400 : 200, result);
  } else if (req.method === 'POST' && path === '/api/models/reload') {
    if (!store.reloadModels) {
      reply(503, { error: 'Model routes unavailable.' });
      return true;
    }
    const result = await store.reloadModels();
    reply(result.error ? 400 : 200, result);
  } else {
    return false;
  }
  return true;
}
