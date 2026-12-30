import { dropped, type ViewRecord, type ViewStore } from '../../src/offline-views.ts';

/** F-254-T02: IndexedDB `nerv-offline`, store `views` (docs/decisions/pwa-offline.md, section 1): one record per view. */
const DATABASE = 'nerv-offline';
const STORE = 'views';

const wrap = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((done, fail) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error ?? new Error('IndexedDB failed'));
  });

function open(factory: IDBFactory): Promise<IDBDatabase> {
  const request = factory.open(DATABASE, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'view' });
  return wrap(request);
}

/** The phone's saved views, or undefined where the browser has no IndexedDB (then nothing is saved). */
export function browserViews(factory: IDBFactory | undefined): ViewStore | undefined {
  if (!factory) return undefined;
  const db = open(factory);
  // Once at start: records past 14 days, then the oldest while over 20 MB, go.
  void prune(db).catch(() => undefined);
  return {
    async get(view) {
      const store = (await db).transaction(STORE).objectStore(STORE);
      return (await wrap(store.get(view))) as ViewRecord | undefined;
    },
    async put(record) {
      const store = (await db).transaction(STORE, 'readwrite').objectStore(STORE);
      await wrap(store.put(record));
    },
  };
}

async function prune(db: Promise<IDBDatabase>): Promise<void> {
  const all = (await wrap((await db).transaction(STORE).objectStore(STORE).getAll())) as ViewRecord[];
  const drop = dropped(
    all.map((r) => ({ view: r.view, savedAt: r.savedAt, bytes: JSON.stringify(r.data).length * 2 })),
    Date.now(),
  );
  if (!drop.length) return;
  const store = (await db).transaction(STORE, 'readwrite').objectStore(STORE);
  for (const view of drop) store.delete(view);
}
