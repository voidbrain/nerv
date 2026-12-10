/**
 * F-196-T01 (owner 2026-12-09: "caching (and telling so) so if sync fails ... can still see? but not execute/change?"):
 * the last good answer of each index read route, kept in NERV's SQLite with when NERV read it and the snapshot and commit
 * it holds. A failed read answers that copy marked stale with the reason, retries in the background (30 s, doubling up
 * to 5 min) and the next good read replaces it. Before it, one hiccup of the Coordinator blanked the Workshop. Operational
 * state, not git; plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';

/** What a stale answer carries: why the index could not be read, and the copy it shows instead. */
export interface IndexStale {
  reason: string;
  /** When NERV last read this answer from the index (ISO). */
  readAt: string;
  /** The index's own snapshot time in that answer, or null. */
  snapshot: string | null;
  /** The commit the answer was read at, when it names one (the order's base), else null. */
  commit: string | null;
}

/** The reason of a read that did not reach the index, or null for a good answer or one about NERV's own setup. */
export function failedReadReason(answer: unknown): string | null {
  const a = answer as { state?: unknown; reason?: unknown; failed?: unknown } | null;
  if (!a || typeof a !== 'object') return null;
  const reason = typeof a.reason === 'string' ? a.reason : '';
  if (a.state === 'failed' || a.state === 'offline') return reason;
  if (a.state === 'missing' && a.failed === true) return reason;
  return null;
}

/** The stale mark of an answer the service served from its copy, or null for a fresh one. */
export function staleOf(answer: unknown): IndexStale | null {
  const s = (answer as { stale?: IndexStale } | null)?.stale;
  return s && typeof s === 'object' && typeof s.readAt === 'string' ? s : null;
}

/** F-196-T02: of the answers a page shows, the stale one read longest ago, which its one line on top names; else null. */
export function oldestStale(answers: readonly unknown[]): IndexStale | null {
  let oldest: IndexStale | null = null;
  for (const a of answers) {
    const s = staleOf(a);
    if (s && (!oldest || Date.parse(s.readAt) < Date.parse(oldest.readAt))) oldest = s;
  }
  return oldest;
}

const MAX_KEYS = 200;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;

const textOrNull = (v: unknown, pattern: RegExp) => (typeof v === 'string' && pattern.test(v) ? v : null);

export class LiveIndexCache {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS live_index_cache(route TEXT NOT NULL, key TEXT NOT NULL, answer TEXT NOT NULL, ' +
        'snapshot TEXT, commit_sha TEXT, read_at TEXT NOT NULL, PRIMARY KEY(route, key))',
    );
  }

  get(
    route: string,
    key: string,
  ): { answer: unknown; readAt: string; snapshot: string | null; commit: string | null } | undefined {
    const row = this.db
      .prepare('SELECT answer, snapshot, commit_sha, read_at FROM live_index_cache WHERE route = ? AND key = ?')
      .get(route, key) as
      { answer: string; snapshot: string | null; commit_sha: string | null; read_at: string } | undefined;
    return row
      ? { answer: JSON.parse(row.answer), readAt: row.read_at, snapshot: row.snapshot, commit: row.commit_sha }
      : undefined;
  }

  /** Keeps a good answer, replacing the route's copy for that key; a route keeps its newest 200 keys. */
  put(route: string, key: string, answer: unknown, readAt: string): void {
    const a = answer as { snapshot?: unknown; base?: unknown };
    this.db
      .prepare(
        'INSERT INTO live_index_cache(route, key, answer, snapshot, commit_sha, read_at) VALUES(?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(route, key) DO UPDATE SET answer = excluded.answer, snapshot = excluded.snapshot, ' +
          'commit_sha = excluded.commit_sha, read_at = excluded.read_at',
      )
      .run(
        route,
        key,
        JSON.stringify(answer),
        textOrNull(a.snapshot, /^\d{4}-\d{2}-\d{2}T/),
        textOrNull(a.base, /^[a-f0-9]{40,64}$/),
        readAt,
      );
    this.db
      .prepare(
        'DELETE FROM live_index_cache WHERE route = ? AND key NOT IN ' +
          '(SELECT key FROM live_index_cache WHERE route = ? ORDER BY read_at DESC LIMIT ?)',
      )
      .run(route, route, MAX_KEYS);
  }
}

/** The clock the reader schedules its retries on; tests give a fake one. */
export interface RetryClock {
  now: number | (() => number);
  later(run: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const realClock: RetryClock = {
  now: () => Date.now(),
  later: (run, ms) => setTimeout(run, ms).unref(),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Reads the index through the last good copy: a good read is kept, a failed one answers the copy marked stale. */
export class LastGoodReads {
  private readonly cache: LiveIndexCache;
  private readonly clock: RetryClock;
  private readonly retries = new Map<string, unknown>();
  constructor(cache: LiveIndexCache, clock: RetryClock = realClock) {
    this.cache = cache;
    this.clock = clock;
  }

  private now(): number {
    const n = this.clock.now;
    return typeof n === 'function' ? n() : n;
  }

  async read<T>(route: string, key: string, read: () => Promise<T>): Promise<T> {
    const answer = await read();
    const reason = failedReadReason(answer);
    if (reason === null) {
      this.stopRetry(route, key);
      if ((answer as { state?: unknown }).state === 'ready')
        this.cache.put(route, key, answer, new Date(this.now()).toISOString());
      return answer;
    }
    const copy = this.cache.get(route, key);
    if (!copy) return answer;
    this.retry(route, key, read, FIRST_RETRY_MS);
    const stale: IndexStale = { reason, readAt: copy.readAt, snapshot: copy.snapshot, commit: copy.commit };
    return { ...(copy.answer as object), stale } as T;
  }

  /** Cancels every background retry (the server is closing). */
  close(): void {
    for (const handle of this.retries.values()) this.clock.cancel(handle);
    this.retries.clear();
  }

  private stopRetry(route: string, key: string): void {
    const id = `${route}\u0000${key}`;
    const handle = this.retries.get(id);
    if (handle === undefined) return;
    this.clock.cancel(handle);
    this.retries.delete(id);
  }

  private retry(route: string, key: string, read: () => Promise<unknown>, delay: number): void {
    const id = `${route}\u0000${key}`;
    if (this.retries.has(id)) return;
    const handle = this.clock.later(() => {
      this.retries.delete(id);
      void read()
        .catch((e: unknown) => ({ state: 'failed', reason: e instanceof Error ? e.message : 'read failed' }))
        .then((answer) => {
          if (failedReadReason(answer) === null) {
            if ((answer as { state?: unknown }).state === 'ready')
              this.cache.put(route, key, answer, new Date(this.now()).toISOString());
            return;
          }
          this.retry(route, key, read, Math.min(delay * 2, MAX_RETRY_MS));
        });
    }, delay);
    this.retries.set(id, handle);
  }
}
