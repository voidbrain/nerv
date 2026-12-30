import { signal } from '@angular/core';
import type { FileInPlace } from '../../src/files-view.ts';
import { isAway, keptData, savesView, tooOld, type ViewStore } from '../../src/offline-views.ts';
import { deviceLabel, forgetDevice, isPairingCode, keepDevice, keptDevice, pairDevice } from './device-pairing.ts';
import { forgetRecent } from './recent-folders.ts';

/**
 * F-130-T01: one sign-in for both workspace layouts, Home and the full dashboard, with the rules
 * Nodo already had (frontend area notes):
 * - `nerv open` lands with `#code=…`; main.ts takes it from the address before Angular starts and it is swapped once
 *   for a dashboard session (12 h). B-195: the dashboard session rides this tab's sessionStorage — a refresh keeps
 *   the sign-in, closing the tab ends it, and 12 h is the outer bound.
 * - A typed pairing code pairs only in the installed app, which keeps the device credential (localStorage `nerv.device`).
 * - A pasted admin token stays in memory only, never stored.
 * - Each caller decides what a 401 means (`end()`): the dashboard shows the sign-in box; Nodo ends only a pairing.
 * Plain class (no decorator) so node tests construct it with fakes; app.ts provides it.
 */
/** F-004-T01: API calls go straight to the service; the service worker never sees or holds them. */
export const SW_BYPASS = { 'ngsw-bypass': '1' };

/** B-195: the dashboard session of this tab, and its 12 h bound (the server ends the session on its own clock too). */
export const SESSION_KEY = 'nerv.session';
const SESSION_MS = 12 * 3600 * 1000;

type KeptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface SessionDeps {
  fetch: typeof fetch;
  /** localStorage, or undefined where the browser blocks it. */
  appStorage(): KeptStorage | undefined;
  /** sessionStorage of this tab (B-195), or undefined where the browser blocks it. */
  tabStorage(): KeptStorage | undefined;
  installed: boolean;
  userAgent: string;
  /** B-436-T06: the pause before a waiting read tries again; tests give their own. */
  pause?(ms: number): Promise<void>;
  /** B-436-T06: resolves once the page is shown; without it the page counts as shown. */
  shown?(): Promise<void>;
  /** B-607-T02: the owner pressed something just now; without it every change counts as pressed. */
  pressed?(): boolean;
  /** F-254-T02: where the last good answer of each listed view is saved on the phone; without it nothing is saved. */
  views?: ViewStore;
  /** F-254-T02: the clock for saved views; tests give their own. */
  now?(): number;
}

/** Why a sign-in failed; the page turns it into its own words. */
export type SignInFailure = 'installed-only' | 'limit' | 'full' | 'offline' | 'pair' | 'code';
export type Ended = '' | 'session' | 'device';

/** A failed call: `status` 0 when the service was not reached, otherwise the HTTP status with the server's message. */
export class RequestError extends Error {
  readonly status: number;
  /** B-436-T06: the service's queue was full and nothing was started: the same call can be made again. */
  readonly waits: boolean;
  /** B-436-T07: it waits because the service did not answer in time, not because its queue was full. */
  readonly late: boolean;
  /** The base's own word for a refusal, where it gives one (src/database.ts). */
  readonly code: string | undefined;
  /** What a program the base ran said about it (src/git-panel.ts). */
  readonly detail: string | undefined;
  /** F-174-T67: the existing file's version when an upload asks before replacing. */
  readonly version: string | undefined;
  readonly inPlace: FileInPlace;
  constructor(
    status: number,
    message: string,
    waits = false,
    late = false,
    code?: string,
    detail?: string,
    version?: string,
    inPlace: FileInPlace = {},
  ) {
    super(message);
    this.detail = detail;
    this.version = version;
    this.inPlace = inPlace;
    this.code = code;
    this.status = status;
    this.waits = waits;
    this.late = late;
  }
}

/** F-267-T03: NERV itself did not answer: no connection, or a proxy in front of it says so. */
export const notReached = (status: number): boolean => [0, 502, 504].includes(status);

/** B-436-T06: up to a quarter longer, so that open tabs do not all ask at the same moment. */
export const spread = (ms: number, random = Math.random()): number => ms * (1 + random / 4);

/** B-436-T06, B-546-T01: growing pause between retrying reads (1 s, doubling up to 15 s). */
const RETRY_START_MS = 1000;
const RETRY_MAX_MS = 15_000;
/** B-436-T07: tries once a read was late: about a minute (5 s each and the pauses), 90 s where the service asks twice. */
const MAX_LATE_READS = 5;
/** B-609: how long each further try of a read that has a time limit may take. */
const RETRY_LIMIT_MS = 2 * 60_000;

/** F-254-T02: a read that has a saved view and gets no answer in this time shows the saved view. */
const AWAY_MS = 8000;
/** F-254-T02: the pauses before a saved view is asked for again; the last repeats. */
const ASK_AGAIN_MS = [5000, 15_000, 45_000, 120_000];

/** B-607-T02: how long a change without an answer holds back the same press. */
const HOLD_MS = 30_000;
/** B-607-T02: how long the page still says that a change was sent again, once that one is answered. */
const READ_MS = 10_000;

export class Session {
  readonly token = signal('');
  readonly paired = signal(false);
  /** F-174-T45: true when the active token lives in memory only (pasted admin token or blocked tab storage). */
  readonly memoryOnly = signal(false);
  /** Set when a caller ended the credential after a 401: which kind ended. */
  readonly ended = signal<Ended>('');
  /** B-436-T06: a read waits for a place in the service's full queue. */
  readonly waiting = signal(false);
  /**
   * F-267-T03: NERV updates itself. `running`: it is still up, and what fails is a fault as ever. `off`, from the
   * updater's stop on or once NERV did not answer: a read it cannot answer waits until it is back (not a refusal, 401,
   * 403 or 404).
   */
  readonly updating = signal<'' | 'running' | 'off'>('');
  /** F-254-T02: set while a view is shown from the phone's saved copy because the base is away; `savedAt` is that copy's time. */
  readonly offline = signal<{ savedAt: number } | null>(null);
  private readonly servedOffline = new Set<string>();
  private asking = false;
  /** F-267-T03: the writes whose answer has not come. */
  private writes = 0;
  /** B-607: the last change sent, while it is on its way; the same press joins it until `until`. */
  private last: { key: string; answer: Promise<unknown>; until: number } | null = null;
  /** B-607-T02: the last change was sent again, as the first got no answer in time. */
  readonly resent = signal(false);
  private again: Promise<unknown> | null = null;
  /** Why signing in at start failed (the login code was refused), for the page to say. */
  readonly startFailure = signal<SignInFailure | null>(null);
  private readonly deps: SessionDeps;
  /**
   * B-436-T06: the reads waiting for a place, by address: the same read asked again joins the one that waits. A new map
   * for each sign-in; `said`: the page shown now asked for it.
   */
  private waitingReads = new Map<string, { read: Promise<unknown>; said: boolean }>();
  /** B-546-T01: reads asked again after any failure, by address; a new map for each sign-in. */
  private retryingReads = new Map<string, Promise<unknown>>();
  /** F-174-T45: listeners notified when this tab signs out, so own windows close and other tabs re-check their credential. */
  private readonly signOutListeners = new Set<() => void>();

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  /** Swaps the login code main.ts took from the address, restores this tab's kept dashboard session, or signs the installed app in with its kept device. */
  async start(code: string | null): Promise<SignInFailure | null> {
    if (code) {
      const failure = await this.exchange(code);
      this.startFailure.set(failure);
      return failure;
    }
    const kept = this.restore();
    if (kept) {
      this.use(kept, false);
      return null;
    }
    const device = this.deps.installed ? keptDevice(this.deps.appStorage()) : '';
    if (device) this.use(device, true);
    return null;
  }

  /** The sign-in box: a short code pairs this device (installed app only); anything else is the admin token. */
  async signIn(value: string): Promise<SignInFailure | null> {
    const typed = value.trim();
    if (!typed) return null;
    if (!isPairingCode(typed)) {
      this.use(typed, false, true);
      return null;
    }
    // Review of #707: only the installed app pairs; a tab would hold a 90-day device it cannot sign out of.
    if (!this.deps.installed) return 'installed-only';
    const outcome = await pairDevice(
      typed,
      deviceLabel(this.deps.userAgent, 'workspace app'),
      (input, init) => this.deps.fetch(input, init),
      SW_BYPASS,
    );
    if ('error' in outcome)
      return outcome.status === 429
        ? 'limit'
        : outcome.status === 409
          ? 'full'
          : outcome.status === 0
            ? 'offline'
            : 'pair';
    keepDevice(this.deps.appStorage(), outcome.token);
    this.use(outcome.token, true);
    return null;
  }

  async exchange(code: string): Promise<SignInFailure | null> {
    try {
      const response = await this.deps.fetch('/api/session/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...SW_BYPASS },
        body: JSON.stringify({ code }),
      });
      const data = (await response.json()) as { token?: string };
      if (!response.ok || !data.token) return 'code';
      // B-195: a swapped dashboard session rides this tab until it closes or the 12 h pass.
      let stored = false;
      try {
        const tab = this.deps.tabStorage();
        if (tab) {
          tab.setItem(SESSION_KEY, JSON.stringify({ token: data.token, expires: Date.now() + SESSION_MS }));
          stored = true;
        }
      } catch {
        /* storage blocked: this launch only, as before */
      }
      this.use(data.token, false, !stored);
      return null;
    } catch {
      return 'code';
    }
  }

  /**
   * An authenticated JSON call. Throws a RequestError with the status and the server's message. B-436-T06: a read (a
   * call without a method) that meets the service's full queue waits and is asked again until it is answered; a write
   * is never repeated here. `oneUse`: the answer serves one caller only, such as a one-time ticket.
   */
  async request(path: string, init: RequestInit = {}, oneUse = false): Promise<unknown> {
    if ((!init.method || init.method === 'GET') && this.deps.views && savesView(path)) return this.keptRead(path, init);
    return this.plainRequest(path, init, oneUse);
  }

  /**
   * F-254-T02: a read of a view on the allow-list (src/offline-views.ts). A good answer is saved on the phone. With a
   * saved view and the base away (no answer, a busy 503, a timeout of 8 s) the saved view is the answer, the offline
   * mark says so with its age, and the base is asked again by itself. A real answer (401, 404, …) shows as it is.
   */
  private async keptRead(path: string, init: RequestInit): Promise<unknown> {
    const views = this.deps.views!;
    const now = this.deps.now ?? Date.now;
    const saved = await views.get(path).catch(() => undefined);
    const usable = saved && !tooOld(saved, now()) ? saved : undefined;
    try {
      const data = usable
        ? await this.send(path, { ...init, signal: init.signal ?? AbortSignal.timeout(AWAY_MS) })
        : await this.plainRequest(path, init);
      const kept = keptData(path, data);
      if (kept !== undefined)
        await views.put({ view: path, base: '', savedAt: now(), data: kept }).catch(() => undefined);
      this.backAgain();
      return data;
    } catch (e) {
      if (!usable || !(e instanceof RequestError) || !isAway(e.status)) throw e;
      this.offline.set({ savedAt: usable.savedAt });
      this.servedOffline.add(path);
      this.askAgain();
      return usable.data;
    }
  }

  private backAgain(): void {
    this.offline.set(null);
    this.servedOffline.clear();
  }

  /** F-254-T02: asks the base for the views shown from the phone again: 5 s, 15 s, 45 s, then every 2 min. */
  private askAgain(): void {
    if (this.asking) return;
    this.asking = true;
    void (async () => {
      try {
        for (let n = 0; this.servedOffline.size; n++) {
          await this.pauseFor(ASK_AGAIN_MS[Math.min(n, ASK_AGAIN_MS.length - 1)]!);
          await this.recheck();
        }
      } finally {
        this.asking = false;
      }
    })();
  }

  private pauseFor(ms: number): Promise<void> {
    if (this.deps.pause) return this.deps.pause(ms);
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      (timer as { unref?: () => void }).unref?.();
    });
  }

  /** F-254-T02: at once when the browser says it is online or the app comes to the front. */
  async recheck(): Promise<void> {
    for (const path of [...this.servedOffline]) {
      try {
        await this.keptRead(path, {});
      } catch {
        /* a real answer: the page that reads it next shows it */
        this.servedOffline.delete(path);
      }
    }
  }

  private async plainRequest(path: string, init: RequestInit = {}, oneUse = false): Promise<unknown> {
    if (init.method === 'GET') return this.send(path, init);
    if (init.method) {
      // B-607: the same change pressed again gets the answer of the one on its way. Only the last one sent counts, so
      // on, off and on again are three changes.
      const key = JSON.stringify([init.method, path, init.body]);
      const first = !oneUse && this.last?.key === key ? this.last : null;
      if (first && Date.now() < first.until) return first.answer;
      if (first || (this.deps.pressed?.() ?? true)) this.resent.set(!!first);
      this.writes++;
      const answer = this.send(path, init).finally(() => {
        this.writes--;
        if (this.last?.answer === answer) this.last = null;
      });
      this.last = { key, answer, until: Date.now() + HOLD_MS };
      if (first) {
        this.again = answer;
        const read = () => setTimeout(() => this.again === answer && this.resent.set(false), READ_MS);
        answer.then(read, read);
      }
      return answer;
    }
    if (this.waitingReads.has(path)) return this.join(path);
    const reads = this.waitingReads;
    try {
      return await this.send(path, init);
    } catch (e) {
      // Signed out meanwhile: this read belongs to the sign-in that ended.
      if (!(e instanceof RequestError) || !e.waits || reads !== this.waitingReads) throw e;
      if (!reads.has(path)) {
        const read = this.readWhenFree(path, init, e).finally(() => {
          reads.delete(path);
          if (reads === this.waitingReads) this.sayWaiting();
        });
        reads.set(path, { read, said: true });
      }
      return this.join(path);
    }
  }

  /**
   * B-546-T01: a read that asks again after a failure `stop` does not accept, with the same growing pause (1 s up to
   * 15 s, spread), hidden-page wait, sign-in bound and one-request-per-address joining as B-436-T06. A full queue still
   * goes through `request()` so the page says it waits.
   */
  async retryRead(
    path: string,
    stop: (e: RequestError) => boolean = (e) => [401, 403, 404].includes(e.status),
  ): Promise<unknown> {
    const existing = this.retryingReads.get(path);
    if (existing) return existing;
    const reads = this.retryingReads;
    const run = (async () => {
      for (let ms = RETRY_START_MS; ; ms = Math.min(ms * 2, RETRY_MAX_MS)) {
        try {
          return await this.request(path);
        } catch (e) {
          if (!(e instanceof RequestError) || stop(e) || reads !== this.retryingReads) throw e;
          await this.waitTurn(ms);
          if (reads !== this.retryingReads) throw e;
        }
      }
    })().finally(() => {
      if (reads.get(path) === run) reads.delete(path);
    });
    reads.set(path, run);
    return run;
  }

  /** F-267-T03: a write is on its way: a reload now would lose its answer. */
  sending(): boolean {
    return this.writes > 0;
  }

  /** The read of `path` that waits, said on the page that asks for it now. */
  private join(path: string): Promise<unknown> {
    const waiting = this.waitingReads.get(path)!;
    waiting.said = true;
    this.sayWaiting();
    return waiting.read;
  }

  private sayWaiting(): void {
    this.waiting.set([...this.waitingReads.values()].some((w) => w.said));
  }

  /** B-436-T06, B-546-T01: one spread pause of a retrying read, then waits until the page is shown. */
  private async waitTurn(ms: number): Promise<void> {
    const pause = this.deps.pause ?? ((d: number) => new Promise<void>((done) => setTimeout(done, spread(d))));
    await pause(ms);
    await this.deps.shown?.();
  }

  /**
   * Asks again after 1 s, doubling up to 15 s, while the page is shown and for as long as this sign-in lasts. B-436-T07:
   * a service that still does not answer in time after MAX_LATE_READS more reads is said to the page instead.
   */
  private async readWhenFree(path: string, init: RequestInit, refused: RequestError): Promise<unknown> {
    const reads = this.waitingReads;
    let late = 0;
    for (let ms = RETRY_START_MS; ; ms = Math.min(ms * 2, RETRY_MAX_MS)) {
      // The caller marks this read as waiting before the first pause starts.
      await Promise.resolve();
      await this.waitTurn(ms);
      if (reads !== this.waitingReads) throw refused;
      try {
        // A time limit of the caller's was for the first try and has passed: each further one has its own (B-609).
        return await this.send(path, { ...init, signal: init.signal ? AbortSignal.timeout(RETRY_LIMIT_MS) : null });
      } catch (e) {
        if (!(e instanceof RequestError) || !e.waits) throw e;
        // Once one was late the process may be stuck, and its queue full because of it: a full queue counts too.
        // F-267-T03: not while NERV is off for its update, which the page says.
        if (this.updating() !== 'off' && (e.late || refused.late || late) && ++late === MAX_LATE_READS)
          throw new RequestError(503, 'NERV did not answer in time.');
      }
    }
  }

  private async send(path: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.deps.fetch('/api/' + path, {
        ...init,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.token(), ...SW_BYPASS },
      });
    } catch (e) {
      throw this.unanswered(e);
    }
    const data: unknown = await response.json().catch((e: unknown) => {
      // B-639: a good answer that breaks off is none; only a whole one without JSON is empty.
      if (response.ok && !(e instanceof SyntaxError)) throw this.unanswered(e);
      return {};
    });
    if (!response.ok) {
      const message = (data as { error?: unknown }).error;
      if (notReached(response.status)) this.gone();
      throw new RequestError(
        response.status,
        typeof message === 'string' && message ? message : 'Request failed',
        (response.status === 503 && (data as { waiting?: unknown }).waiting === true) ||
          (this.updating() === 'off' && ![401, 403, 404].includes(response.status)),
        (data as { late?: unknown }).late === true,
        (data as { code?: string }).code,
        (data as { detail?: string }).detail,
        (data as { version?: string }).version,
        data as FileInPlace,
      );
    }
    return data;
  }

  /** B-468: a photo's bytes, for an `<img>`, which cannot send the sign-in itself. `path` is a whole /api/photos/<id>. */
  async photo(path: string, signal: AbortSignal): Promise<Blob> {
    const headers = { Authorization: 'Bearer ' + this.token(), ...SW_BYPASS };
    const response = await this.deps.fetch(path, { headers, signal });
    if (!response.ok) throw new RequestError(response.status, 'Request failed');
    return response.blob();
  }

  private unanswered(e: unknown): RequestError {
    // A time limit that passed is a slow answer, and one the page ended itself is none: NERV did not go away.
    if (!['TimeoutError', 'AbortError'].includes((e as Error).name)) this.gone();
    return new RequestError(0, 'Service not reached.', this.updating() === 'off');
  }

  private gone(): void {
    if (this.updating() === 'running') this.updating.set('off');
  }

  /** B-436-T06: the owner leaves this page: its reads that still wait are no longer said. */
  leavePage(): void {
    for (const w of this.waitingReads.values()) w.said = false;
    this.waiting.set(false);
    this.resent.set(false);
  }

  /** B-436-T06: a sign-in or a sign-out starts anew: nothing joins or repeats a call of the one before. */
  private dropWaiting(): void {
    this.waitingReads = new Map();
    this.retryingReads = new Map();
    this.waiting.set(false);
    this.last = null;
    this.resent.set(false);
  }

  /** F-174-T45: adopts an in-memory admin token handed over by postMessage from the opener; never writes storage. */
  adoptMemoryToken(token: string): void {
    if (!token) return;
    this.use(token, false, true);
  }

  /** F-174-T45: registers a callback for sign-outs, so own windows close and other tabs can re-check their credential. */
  onSignOut(listener: () => void): () => void {
    this.signOutListeners.add(listener);
    return () => void this.signOutListeners.delete(listener);
  }

  /** The credential stopped working (401): forget a kept device and this tab's session, so the next launch asks again. */
  end(): void {
    const had = !!this.token();
    const device = this.paired();
    if (device) forgetDevice(this.deps.appStorage());
    forgetRecent(this.deps.appStorage());
    this.clearKept();
    if (had || !this.ended()) this.ended.set(device ? 'device' : 'session');
    this.paired.set(false);
    this.memoryOnly.set(false);
    this.dropWaiting();
    this.token.set('');
    if (had) for (const fn of [...this.signOutListeners]) fn();
  }

  /** B-195: this tab's unexpired dashboard session token, dropping an expired or broken entry. */
  private restore(): string {
    let raw: string | null;
    try {
      raw = this.deps.tabStorage()?.getItem(SESSION_KEY) ?? null;
    } catch {
      return '';
    }
    if (!raw) return '';
    try {
      const v = JSON.parse(raw) as { token?: unknown; expires?: unknown };
      if (typeof v.token === 'string' && typeof v.expires === 'number' && v.expires > Date.now()) return v.token;
    } catch {
      /* broken entry: cleared below */
    }
    this.clearKept();
    return '';
  }

  private clearKept(): void {
    try {
      this.deps.tabStorage()?.removeItem(SESSION_KEY);
    } catch {
      /* storage blocked: the token is gone from memory, which is what ends it */
    }
  }

  private use(token: string, device: boolean, memoryOnly = false) {
    this.ended.set('');
    this.paired.set(device);
    this.memoryOnly.set(memoryOnly);
    this.dropWaiting();
    this.token.set(token);
  }
}

/** The `#code=…` login fragment, removed from the address and history before anything else reads it. */
export function takeLoginCode(win: Pick<Window, 'location' | 'history'>): string | null {
  const match = /^#code=([a-f0-9]{32})$/.exec(win.location.hash);
  if (!match) return null;
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  return match[1]!;
}
