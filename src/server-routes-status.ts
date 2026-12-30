import type { MachineView } from './looks-view.ts';
import type { StoreApi } from './runtime.ts';
import { checkRevisionSkew } from './build.ts';
import type { DocumentStore } from './documents.ts';
import { OpenverseBusyError, type OpenverseClient } from './openverse.ts';
import { MAX_PHOTO_BYTES, type PhotoOwnerKind, type PhotoStore } from './photos.ts';
import { builtinPackRegistry, fpvFleetSnapshot } from './packs.ts';
import type { RouteContext } from './server-route-context.ts';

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

/** The language NERV speaks now: the saved one, else the one it started with. */
export const pageLanguage = async (store: StoreApi, started = 'en'): Promise<string> =>
  store.languageSettings ? (await store.languageSettings()).language : started;

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleStatusRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, res, url, path, reply, body, statusUpdate, build, counters } = c;
  if (req.method === 'GET' && path === '/api/status') {
    counters.statusPollCount += 1;
    const language = await pageLanguage(store, options.language);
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
    const language = await pageLanguage(store, options.language);
    const refresh = c.url.searchParams.get('refresh') === '1';
    reply(200, {
      name: 'NERV Agency',
      mode: 'local-core',
      build,
      revisionSkew: checkRevisionSkew(build),
      ...(options.base ? { base: options.base } : {}),
      ...(await store.doctor(refresh ? { refresh: true } : undefined)),
      update: await statusUpdate(),
      remoteWorkers: 'not implemented',
      language,
      timeZone: options.timeZone ?? 'Europe/Rome',
      ...(options.native ? { runtimeId: options.native.auth.runtimeId, home: options.native.auth.home } : {}),
    });
  } else if (req.method === 'GET' && path === '/api/machines') {
    // F-256-T19: what the keeper of the machine last read of each base.
    if (url.search) throw new Error('Unknown machines query.');
    const { machines } = store as { machines?: () => MachineView[] | null };
    reply(200, { machines: machines?.() ?? null });
  } else if (req.method === 'GET' && /^\/api\/photos\/([a-f0-9-]+)$/.test(path)) {
    const photoId = /^\/api\/photos\/([a-f0-9-]+)$/.exec(path)![1]!;
    const photos = (store as StoreApi & { photos?: PhotoStore }).photos;
    const found = photos?.get(photoId);
    if (!found) {
      reply(404, { error: 'Photo not found.' });
      return true;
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
      return true;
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
      return true;
    }
    if (req.method === 'GET') {
      reply(200, s.photos?.list(ownerKind, ownerId) ?? []);
      return true;
    }
    if (req.method !== 'POST') {
      reply(405, { error: 'Method not allowed.' });
      return true;
    }
    if (!s.photos) {
      reply(400, { error: 'Photo storage is not available.' });
      return true;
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
  } else {
    return false;
  }
  return true;
}
