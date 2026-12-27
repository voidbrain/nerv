import { toChecklistSurface } from './lists.ts';
import { RpcFault } from './rpc.ts';
import { MODEL_TIMEOUT_MS } from './model.ts';
import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleListRoutes(c: RouteContext): Promise<boolean> {
  const { store, req, res, url, path, reply, body } = c;
  if (req.method === 'GET' && path === '/api/batteries') {
    if (url.search) throw new Error('Unknown batteries query.');
    reply(200, { items: store.batteryCards ? await store.batteryCards() : [] });
  } else if (req.method === 'POST' && path === '/api/batteries') {
    if (!store.registerBattery) {
      reply(503, { error: 'Battery registration unavailable.' });
      return true;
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
      return true;
    }
    const name = url.searchParams.get('name')?.trim() ?? '';
    if (!name) throw new Error('List name is required.');
    const view = await store.listsShow(name);
    if (!view) {
      reply(404, { error: 'List not found.' });
      return true;
    }
    reply(200, { ...view, surface: toChecklistSurface(view) });
  } else if (req.method === 'POST' && path === '/api/lists/toggle') {
    if (!store.listsToggle) {
      reply(404, { error: 'Lists unavailable.' });
      return true;
    }
    const b = await body(req, 4096);
    if (typeof b.itemId !== 'string' || !b.itemId.trim()) throw new Error('itemId is required.');
    if (b.done !== undefined && typeof b.done !== 'boolean') throw new Error('done must be boolean.');
    const updated = await store.listsToggle(b.itemId, b.done as boolean | undefined);
    if (!updated) {
      reply(404, { error: 'List item not found.' });
      return true;
    }
    reply(200, { ...updated, surface: toChecklistSurface(updated.view) });
  } else if (req.method === 'POST' && path === '/api/ask') {
    // Admin only (read-only clients stop above). Privacy is explicit: local-only unless the caller says any.
    if (!store.ask) {
      reply(503, { error: 'Model routes unavailable.' });
      return true;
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
        throw new Error('Invalid ask: prompt up to 16000 characters, privacy local-only or any, route local or cloud.');
      if (e instanceof RpcFault && e.code === -32010) {
        reply(502, { error: e.message });
        return true;
      }
      throw e;
    }
  } else {
    return false;
  }
  return true;
}
