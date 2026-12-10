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

/**
 * The reason of a read that did not reach the index (offline, or marked `failed` by its reader: a timeout, a refused
 * answer), or null for a good answer and for NERV's own setup (off, not set up, switched off, not registered by its
 * URL, a grant that is not a read), which the page says as it is, never with the copy.
 */
export function failedReadReason(answer: unknown): string | null {
  const a = answer as { state?: unknown; reason?: unknown; failed?: unknown } | null;
  if (!a || typeof a !== 'object') return null;
  const reason = typeof a.reason === 'string' ? a.reason : '';
  if (a.state === 'offline') return reason;
  if ((a.state === 'failed' || a.state === 'missing') && a.failed === true) return reason;
  return null;
}

/** A reader's answer for a read that did not reach the index, marked so the service serves its last good copy. */
export function failedRead(reason: string): { state: 'failed'; reason: string; failed: true } {
  return { state: 'failed', reason, failed: true };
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

/** The cheap read that checks whether the index is back, and where its answer is kept. */
export interface IndexProbe {
  route: string;
  key: string;
  read: () => Promise<unknown>;
}

/**
 * Reads the index through the last good copy: a good read is kept, a failed one answers the copy marked stale. While
 * the index is down one probe (a cheap read) retries at 30 s, doubling up to 5 min; a stale key is read again only
 * when someone reads it, so nobody reading means nothing but the probe reaches the index.
 */
export class LastGoodReads {
  private readonly cache: LiveIndexCache;
  private readonly clock: RetryClock;
  private readonly probe: IndexProbe | undefined;
  private downState: { reason: string; since: string } | null = null;
  private probeHandle: unknown = undefined;
  private closed = false;
  /** F-196-T04: how many answers reached the index; a probe answer older than the latest one is ignored. */
  private ups = 0;
  constructor(cache: LiveIndexCache, options: { probe?: IndexProbe; clock?: RetryClock } = {}) {
    this.cache = cache;
    this.clock = options.clock ?? realClock;
    this.probe = options.probe;
  }

  private now(): number {
    const n = this.clock.now;
    return typeof n === 'function' ? n() : n;
  }

  /** Why the index could not be read and since when (ISO), while it is down; null once a read reached it. */
  down(): { reason: string; since: string } | null {
    return this.downState;
  }

  async read<T>(route: string, key: string, read: () => Promise<T>): Promise<T> {
    const answer = await read();
    const reason = failedReadReason(answer);
    if (reason === null) {
      this.keep(route, key, answer);
      return answer;
    }
    await this.fail(reason, answer);
    const copy = this.cache.get(route, key);
    if (!copy) return answer;
    const stale: IndexStale = { reason, readAt: copy.readAt, snapshot: copy.snapshot, commit: copy.commit };
    return { ...(copy.answer as object), stale } as T;
  }

  /** Cancels the probe for good (the server is closing). */
  close(): void {
    this.closed = true;
    this.cancelProbe();
  }

  private cancelProbe(): void {
    if (this.probeHandle !== undefined) this.clock.cancel(this.probeHandle);
    this.probeHandle = undefined;
  }

  /** An answer that reached the index (or NERV's own setup): kept when good, and the index is no longer down. */
  private keep(route: string, key: string, answer: unknown): void {
    if ((answer as { state?: unknown }).state === 'ready')
      this.cache.put(route, key, answer, new Date(this.now()).toISOString());
    this.ups++;
    this.downState = null;
    this.cancelProbe();
  }

  /**
   * F-196-T04: a route that fails on its own while the index answers the probe (a broken tool) serves its copy without
   * marking the whole index down; an unreachable index (offline) or no probe marks it down at once.
   */
  private async fail(reason: string, answer: unknown): Promise<void> {
    const probe = this.probe;
    if (!this.downState && probe && (answer as { state?: unknown }).state !== 'offline') {
      const sent = this.ups;
      const probed = await probe
        .read()
        .catch((e: unknown) => failedRead(e instanceof Error ? e.message : 'read failed'));
      if (failedReadReason(probed) === null) return this.keep(probe.route, probe.key, probed);
      if (sent !== this.ups) return;
    }
    this.downState = { reason, since: this.downState?.since ?? new Date(this.now()).toISOString() };
    if (this.probeHandle === undefined) this.schedule(FIRST_RETRY_MS);
  }

  private schedule(delay: number): void {
    const probe = this.probe;
    if (!probe || this.closed) return;
    this.probeHandle = this.clock.later(() => {
      this.probeHandle = undefined;
      const sent = this.ups;
      void probe
        .read()
        .catch((e: unknown) => failedRead(e instanceof Error ? e.message : 'read failed'))
        .then((answer) => {
          const reason = failedReadReason(answer);
          if (reason === null) return this.keep(probe.route, probe.key, answer);
          if (sent !== this.ups) return;
          this.downState = { reason, since: this.downState?.since ?? new Date(this.now()).toISOString() };
          this.schedule(Math.min(delay * 2, MAX_RETRY_MS));
        });
    }, delay);
  }
}
