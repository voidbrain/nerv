import { signal, type WritableSignal } from '@angular/core';
import {
  DASHBOARD_PARTS,
  healthGlance,
  keyed,
  onlyTheUpdate,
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
import type { ReminderTime } from '../../src/home-view.ts';
import { TRACE_KEEP, type TraceEvent } from '../../src/trace-event.ts';
import { RequestError, SW_BYPASS, type Session } from './session.ts';

/** A coming reminder, with its kind of time (F-043). */
export interface ComingReminder extends ReminderTime {
  id: string;
  title: string;
}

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
  brief: { id?: string; message: string; created: string; read_at?: string | null } | null;
  /** F-130-T05: the coming reminders, earliest first (Coming up on the strip). */
  reminders: ComingReminder[];
  /** F-130-T33: the newest inbox item's id: it changes when a message arrives. */
  newest: string | null;
  /** F-130-T09: reminders delivered in the last 24 hours and not done, newest first (Coming up offers Done). */
  recent: { id: string; title: string; due: string }[];
  /** F-193-T06: the questions that wait for the owner, oldest first. */
  questions: { id: string; message: string; created: string; surface: unknown }[];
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
  /** F-130-T40: each local model's time to its first reply, cold and warm (doctor), for the Models panel. */
  readonly firstToken = signal<unknown>(null, { equal: sameValue });
  /** The last read failed; the values shown are the last good ones. A 401 instead ends the session. */
  readonly problem = signal<FeedProblem | null>(null, { equal: sameValue });
  /** B-405-T03: when a read last left no page behind, in ms. */
  readonly readAt = signal<number | null>(null);
  /** F-130-T26: the loaded sortie events (Comms trace, the away debrief); a new array only when events arrived. */
  readonly trace = signal<readonly TraceEvent[]>([]);

  /** F-267-T03: counts the stream's words that NERV's own update moved; the update banner then reads it. */
  readonly updaterMoved = signal(0);
  /** F-185-T21: counts the stream's words that a queue changed; the queues' views then read them again. */
  readonly queuesMoved = signal(0);

  private readonly session: Session;
  private readonly fetcher: typeof fetch;
  private readonly timers: FeedTimers;
  /** The last visit (ISO): what happened after it counts as "while you were away"; Mark as read moves it. */
  private readonly sinceAt: WritableSignal<string>;
  /** Per sortie, the last event sequence loaded. */
  private readonly traced = new Map<string, number>();
  /** Per sortie, the read of its events under way: a second read of the same sortie waits for it. */
  private readonly tracing = new Map<string, Promise<TraceEvent[]>>();
  /** Sorties whose last read stopped at the page bound: the next read goes on with them. */
  private readonly behind = new Set<string>();
  /** Sorties whose trace stays current besides the open ones (the picked sortie). */
  private readonly followed = new Set<string>();
  private firstTrace = true;
  private running = false;
  private paused = false;
  private reading: Promise<void> | null = null;
  /** The parts asked for while a read ran: read once more after it. */
  private again = new Set<DashboardPart>();
  private stream: AbortController | null = null;
  /** The sign-in the stream was opened with. */
  private streamToken = '';
  private pollTimer: unknown = null;
  private retryTimer: unknown = null;
  private readFailures = 0;
  /** Review of #1795: the parts whose last read failed; the problem clears only once each is read again. */
  private readonly stale = new Set<DashboardPart>();
  private streamFailures = 0;

  private readonly place: (read: () => Promise<void>) => Promise<unknown>;

  constructor(
    session: Session,
    fetcher: typeof fetch,
    timers: FeedTimers,
    since: string,
    /** Runs the stream if this page may hold one now. */
    place: (read: () => Promise<void>) => Promise<unknown> = (read) => read(),
  ) {
    this.place = place;
    this.session = session;
    this.fetcher = fetcher;
    this.timers = timers;
    this.sinceAt = signal(since);
  }

  get since(): string {
    return this.sinceAt();
  }

  /** F-130-T26 (Mark as read): what happens after `at` counts as away from now on; the history is read again. */
  seen(at: string): Promise<void> {
    this.sinceAt.set(at);
    return this.refresh();
  }

  /** F-130-T26: keeps a sortie's trace current (the picked one) and loads it now. */
  async follow(realId: string | null): Promise<void> {
    this.followed.clear();
    if (!realId) return;
    this.followed.add(realId);
    if (this.session.token()) await this.loadTrace([realId]);
  }

  /**
   * Starts reading: one read now, then the stream with the fallback poll. Calling it again does nothing, unless the
   * sign-in is another by now: NERV ends a stream when its sign-in ends, so a stream of the admin token, pasted before
   * the browser had a session of its own, would outlive a Revoke (F-130-T59).
   */
  start(): void {
    if (this.running) {
      if (this.stream && this.streamToken !== this.session.token()) {
        this.halt();
        void this.watch(true);
      }
      return;
    }
    this.running = true;
    if (this.paused) return;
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

  /** B-599: reads these pages (every page by default) and ends once a read that began after this call has ended. */
  async fresh(parts: readonly DashboardPart[] = DASHBOARD_PARTS): Promise<void> {
    const older = this.reading;
    await this.refresh(parts);
    if (older) await this.reading;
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
        if (!onlyTheUpdate(this.session.updating() === 'off', this.health(), doctor)) {
          this.health.set(healthGlance(doctor));
          const reasons = (doctor as { degraded?: unknown } | null)?.degraded;
          this.degraded.set(Array.isArray(reasons) ? reasons.map(String) : []);
        }
        const language = (doctor as { language?: unknown } | null)?.language;
        if (typeof language === 'string') this.language.set(language);
        this.build.set((doctor as { build?: unknown } | null)?.build ?? null);
        this.firstToken.set((doctor as { firstToken?: unknown } | null)?.firstToken ?? null);
      }
      if (history)
        this.history.set({
          delivered: history.delivered,
          pending: history.pending,
          brief: history.brief,
          reminders: (history.reminders ?? []).map((r) => ({
            id: r.id,
            title: r.title,
            due: r.due,
            kind: r.kind ?? 'at',
            end: r.end ?? null,
          })),
          newest: history.newest ?? null,
          recent: (history.recent ?? []).map((r) => ({ id: r.id, title: r.title, due: r.due })),
          questions: history.questions ?? [],
        });
      for (const p of parts) this.stale.delete(p);
      if (!this.stale.size) {
        this.problem.set(null);
        this.readAt.set(Date.now());
        this.readFailures = 0;
      }
      // As live.js: the first read of the sorties page loads the five newest sorties' traces, so Comms is not empty;
      // later reads of it keep the open ones, the followed one and any left behind by the page bound current. The
      // pages above are already set. B-300-T02: a read that leaves the sorties page out leaves the trace as it is, unless it names `trace` (B-427).
      if (sorties) {
        const open = this.firstTrace ? sorties.slice(0, 5) : sorties.filter((s) => s.status === 'open');
        this.firstTrace = false;
        await this.loadTrace([...new Set([...open.map((s) => s.id), ...this.followed, ...this.behind])]);
      } else if (parts.has('trace')) {
        // B-427: a new event on an open sortie changes no page: the stream names `trace`, and only their events are read.
        const open = this.sorties().filter((s) => s.status === 'active' || s.status === 'waiting');
        await this.loadTrace([...new Set([...open.map((s) => s.realId), ...this.followed, ...this.behind])]);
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

  /** Reads the new events of these sorties side by side; a sortie that fails is skipped. */
  private async loadTrace(ids: readonly string[]): Promise<void> {
    const added = (await Promise.all(ids.map((id) => this.loadSortie(id)))).flat();
    if (added.length) this.trace.set([...this.trace(), ...added].slice(-2 * TRACE_KEEP));
  }

  /** One sortie's new events, after any read of it under way. */
  private loadSortie(id: string): Promise<TraceEvent[]> {
    const next = (this.tracing.get(id) ?? Promise.resolve([])).then(() => this.readEvents(id));
    this.tracing.set(id, next);
    void next.finally(() => this.tracing.get(id) === next && this.tracing.delete(id));
    return next;
  }

  /** Pages of 50 after the last event loaded, at most TRACE_KEEP events a read: the next read goes on from there. */
  private async readEvents(id: string): Promise<TraceEvent[]> {
    const added: TraceEvent[] = [];
    let after = this.traced.get(id) ?? 0;
    this.behind.delete(id);
    try {
      for (let pages = 0; ; pages++) {
        if (pages === TRACE_KEEP / 50) {
          this.behind.add(id);
          break;
        }
        const page = (await this.session.request(`sorties/${id}/events?after=${after}`)) as Omit<
          TraceEvent,
          'sortieId'
        >[];
        if (!Array.isArray(page) || !page.length) break;
        added.push(
          ...page.map((e) => ({
            sortieId: id,
            sequence: e.sequence,
            kind: e.kind,
            created: e.created,
            payload: e.payload,
          })),
        );
        after = page[page.length - 1]!.sequence;
        if (page.length < 50) break;
      }
    } catch {
      /* the next read tries again from the last event loaded */
    }
    this.traced.set(id, after);
    return added;
  }

  /** The next safety or fallback read, by whether the stream is open, later after each failure. */
  private schedule() {
    this.timers.clear(this.pollTimer);
    this.pollTimer = null;
    if (!this.active()) return;
    const base = this.mode() === 'stream' ? STREAM_SAFETY_MS : FALLBACK_POLL_MS;
    this.pollTimer = this.timers.set(() => void this.refresh(), backoff(base, this.readFailures));
  }

  /** B-300-T01: `withRead` also reads every page once NERV has answered this connect (B-669), or failed to: the
   * stream's first refresh (it always sends one, the client has no revision yet) then reads nothing more, unless that
   * read failed. B-641: not before the stream has its place, or a change in between is missed. */
  private async watch(withRead = false): Promise<void> {
    if (!this.active() || this.stream) return;
    const token = this.session.token();
    if (!token) return;
    const controller = new AbortController();
    this.stream = controller;
    this.streamToken = token;
    let first = withRead;
    const readFirst = () => {
      if (first && !controller.signal.aborted) void this.refresh();
      first = false;
    };
    try {
      // B-641: with every place taken by other NERV pages, this one polls.
      await this.place(async () => {
        // B-300-T02: with the history page's `since`, each refresh names the parts whose page changed.
        const response = await this.fetcher('/api/dashboard/stream?since=' + encodeURIComponent(this.since), {
          headers: { Authorization: 'Bearer ' + token, ...SW_BYPASS },
          signal: controller.signal,
        });
        // B-669: NERV answers once it has the state it compares with, so this read misses nothing: what changes before
        // it is read here, what changes after it is said by the stream.
        readFirst();
        if (response.status === 401) {
          // B-659: a revoked sign-in is refused at the stream too: a read now, not at the next poll. The read asks for
          // the browser's next session first, and ends this one only when there is none.
          void this.refresh();
          return;
        }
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
            if (read.updater) this.updaterMoved.update((n) => n + 1);
            if (read.queues) this.queuesMoved.update((n) => n + 1);
            if (read.parts.length) {
              // Review of #1795: after a failed read every page is read again, so no failed page stays stale.
              if (!withRead || this.readFailures) void this.refresh(this.readFailures ? DASHBOARD_PARTS : read.parts);
              withRead = false;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      });
    } catch {
      /* the fallback poll keeps the values current while the stream is down */
    } finally {
      readFirst();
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
