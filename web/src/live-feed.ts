import { signal } from '@angular/core';
import {
  DASHBOARD_PARTS,
  healthGlance,
  keyed,
  readStream,
  sameValue,
  toApproval,
  toSortie,
  type ApprovalRow,
  type DashboardPart,
  type FeedApproval,
  type FeedSortie,
  type HealthGlance,
  type SortieRow,
} from '../../src/dashboard-view.ts';
import { RequestError, SW_BYPASS, type Session } from './session.ts';

/**
 * F-130-T01: the one live data service of the workspace dashboard. GET /api/dashboard/stream says which parts
 * changed (B-300-T02); the feed then re-reads those pages. While the stream is down it polls /api/dashboard/history and the pages on
 * a timer and retries the stream, waiting longer after each failure and nothing while the page is hidden. Every value is a signal that changes only when its content changed: lists are
 * keyed (unchanged rows keep their object, an unchanged list keeps its array), other values compare by structure, so
 * an unchanged poll notifies nothing and leaves the DOM in place (the live-view rule, docs/STYLE-GUIDE.md).
 * Sections (F-130-T02 to F-130-T12) add their pages here. Plain class (no decorator) so node tests construct it.
 */
export interface History {
  delivered: number;
  pending: number;
  brief: { message: string; created: string } | null;
  /** F-130-T05: the coming reminders, earliest first (Coming up on the strip). */
  reminders: { id: string; title: string; due: string }[];
  /** F-130-T09: reminders delivered in the last 24 hours and not done, newest first (Coming up offers Done). */
  recent: { id: string; title: string; due: string }[];
}
export type FeedMode = 'idle' | 'paused' | 'stream' | 'poll';
/** Why the last read failed: the service was not reached, or it answered with an error and its message. */
export type FeedProblem = { kind: 'offline' } | { kind: 'server'; status: number; message: string };

export interface FeedTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** While the stream is open, a slow safety read; without it, the fallback poll. */
export const STREAM_SAFETY_MS = 30_000;
export const FALLBACK_POLL_MS = 5_000;
export const STREAM_RETRY_MS = 3_000;
/** Failed reads and stream connects wait twice as long each time, up to this. */
export const MAX_BACKOFF_MS = 60_000;

const backoff = (base: number, failures: number) => Math.min(base * 2 ** failures, MAX_BACKOFF_MS);

export class LiveFeed {
  readonly sorties = signal<readonly SortieRow[]>([]);
  readonly approvals = signal<readonly ApprovalRow[]>([]);
  readonly health = signal<HealthGlance>('unknown');
  /** F-130-T05: the doctor's degraded reasons, for the strip's health line. */
  readonly degraded = signal<readonly string[]>([], { equal: sameValue });
  readonly history = signal<History | null>(null, { equal: sameValue });
  readonly mode = signal<FeedMode>('idle');
  /** The service's configured language (doctor), for a page that has not settled one. */
  readonly language = signal<string | null>(null);
  /** F-130-T12: the running build (doctor), for the header's version and commit. */
  readonly build = signal<unknown>(null, { equal: sameValue });
  /** The last read failed; the values shown are the last good ones. A 401 instead ends the session. */
  readonly problem = signal<FeedProblem | null>(null, { equal: sameValue });

  private readonly session: Session;
  private readonly fetcher: typeof fetch;
  private readonly timers: FeedTimers;
  /** The last visit (ISO): what happened after it counts as "while you were away". */
  readonly since: string;
  private running = false;
  private paused = false;
  private reading: Promise<void> | null = null;
  /** The parts asked for while a read ran: read once more after it. */
  private again = new Set<DashboardPart>();
  private stream: AbortController | null = null;
  private pollTimer: unknown = null;
  private retryTimer: unknown = null;
  private readFailures = 0;
  /** Review of #1795: the parts whose last read failed; the problem clears only once each is read again. */
  private readonly stale = new Set<DashboardPart>();
  private streamFailures = 0;

  constructor(session: Session, fetcher: typeof fetch, timers: FeedTimers, since: string) {
    this.session = session;
    this.fetcher = fetcher;
    this.timers = timers;
    this.since = since;
  }

  /** Starts reading: one read now, then the stream with the fallback poll. Calling it again does nothing. */
  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.paused) return;
    void this.refresh();
    void this.watch(true);
  }

  stop(): void {
    this.running = false;
    this.halt();
    this.mode.set('idle');
  }

  /** The page is hidden: no reads, no stream, no timers until resume(). */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.halt();
    if (this.running) this.mode.set('paused');
  }

  /** The page is visible again: read now and reconnect, with fresh backoff. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (!this.running) return;
    this.readFailures = 0;
    this.streamFailures = 0;
    void this.refresh();
    void this.watch(true);
  }

  /** Re-reads the pages of `parts` (every page by default) once; a refresh asked for while one runs runs once more
   * after it, with the parts of every such ask. B-300-T02: only a read of every page sets the next safety read, so
   * partial reads never push it back. */
  refresh(parts: readonly DashboardPart[] = DASHBOARD_PARTS): Promise<void> {
    if (this.reading) {
      for (const p of parts) this.again.add(p);
      return this.reading;
    }
    const full = DASHBOARD_PARTS.every((p) => parts.includes(p));
    this.reading = this.read(new Set(parts)).finally(() => {
      this.reading = null;
      if (this.again.size && this.active()) {
        const next = [...this.again];
        this.again.clear();
        void this.refresh(next);
      }
      if (full) this.schedule();
    });
    return this.reading;
  }

  private active() {
    return this.running && !this.paused;
  }

  private halt() {
    this.stream?.abort();
    this.stream = null;
    this.timers.clear(this.pollTimer);
    this.timers.clear(this.retryTimer);
    this.pollTimer = this.retryTimer = null;
  }

  private async read(parts: ReadonlySet<DashboardPart>): Promise<void> {
    if (!this.session.token()) return;
    try {
      const page = (part: DashboardPart, path: string) => (parts.has(part) ? this.session.request(path) : null);
      const [sorties, approvals, doctor, history] = await Promise.all([
        page('sorties', 'sorties?limit=20') as Promise<FeedSortie[] | null>,
        page('approvals', 'approvals?limit=20') as Promise<FeedApproval[] | null>,
        page('doctor', 'doctor'),
        page('history', 'dashboard/history?since=' + encodeURIComponent(this.since)) as Promise<History | null>,
      ]);
      if (sorties) this.sorties.set(keyed(this.sorties(), sorties.map(toSortie), (s) => s.realId));
      if (approvals) this.approvals.set(keyed(this.approvals(), approvals.map(toApproval), (a) => a.id));
      if (parts.has('doctor')) {
        this.health.set(healthGlance(doctor));
        const reasons = (doctor as { degraded?: unknown } | null)?.degraded;
        this.degraded.set(Array.isArray(reasons) ? reasons.map(String) : []);
        const language = (doctor as { language?: unknown } | null)?.language;
        if (typeof language === 'string') this.language.set(language);
        this.build.set((doctor as { build?: unknown } | null)?.build ?? null);
      }
      if (history)
        this.history.set({
          delivered: history.delivered,
          pending: history.pending,
          brief: history.brief,
          reminders: (history.reminders ?? []).map((r) => ({ id: r.id, title: r.title, due: r.due })),
          recent: (history.recent ?? []).map((r) => ({ id: r.id, title: r.title, due: r.due })),
        });
      for (const p of parts) this.stale.delete(p);
      if (!this.stale.size) {
        this.problem.set(null);
        this.readFailures = 0;
      }
    } catch (e) {
      const status = e instanceof RequestError ? e.status : 0;
      if (status === 401) {
        // The credential no longer works: back to the sign-in box.
        this.stop();
        this.session.end();
        return;
      }
      this.readFailures++;
      for (const p of parts) this.stale.add(p);
      this.problem.set(
        status === 0
          ? { kind: 'offline' }
          : { kind: 'server', status, message: e instanceof Error ? e.message : 'Request failed' },
      );
    }
  }

  /** The next safety or fallback read, by whether the stream is open, later after each failure. */
  private schedule() {
    this.timers.clear(this.pollTimer);
    this.pollTimer = null;
    if (!this.active()) return;
    const base = this.mode() === 'stream' ? STREAM_SAFETY_MS : FALLBACK_POLL_MS;
    this.pollTimer = this.timers.set(() => void this.refresh(), backoff(base, this.readFailures));
  }

  /** B-300-T01: `withRead` when a read of every page started with this connect: the stream's first refresh (it always
   * sends one, the client has no revision yet) then reads nothing more, unless that read failed. */
  private async watch(withRead = false): Promise<void> {
    if (!this.active() || this.stream) return;
    const token = this.session.token();
    if (!token) return;
    const controller = new AbortController();
    this.stream = controller;
    try {
      // B-300-T02: with the history page's `since`, each refresh names the parts whose page changed.
      const response = await this.fetcher('/api/dashboard/stream?since=' + encodeURIComponent(this.since), {
        headers: { Authorization: 'Bearer ' + token, ...SW_BYPASS },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) return;
      this.streamFailures = 0;
      this.mode.set('stream');
      this.schedule();
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let pending = '';
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          const read = readStream(pending, decoder.decode(next.value, { stream: true }));
          pending = read.pending;
          if (read.parts.length) {
            // Review of #1795: after a failed read every page is read again, so no failed page stays stale.
            if (!withRead || this.readFailures) void this.refresh(this.readFailures ? DASHBOARD_PARTS : read.parts);
            withRead = false;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch {
      /* the fallback poll keeps the values current while the stream is down */
    } finally {
      if (this.stream === controller) this.stream = null;
      if (this.active()) {
        this.mode.set('poll');
        this.schedule();
        this.timers.clear(this.retryTimer);
        this.retryTimer = this.timers.set(() => void this.watch(), backoff(STREAM_RETRY_MS, this.streamFailures++));
      }
    }
  }
}
