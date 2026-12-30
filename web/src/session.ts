import { signal } from '@angular/core';
import { browserHalf, keepBrowserHalf, nextPart, renewBrowser } from '../../src/browser-half.ts';
import type { FileInPlace } from '../../src/files-view.ts';
import { deviceLabel, forgetDevice, isPairingCode, keepDevice, keptDevice, pairDevice } from './device-pairing.ts';
import { forgetRecent } from './recent-folders.ts';

/**
 * F-130-T01: one sign-in for both workspace layouts, Home and the full dashboard, with the rules
 * Nodo already had (frontend area notes):
 * - `nerv open` lands with `#code=…`; main.ts takes it from the address before Angular starts and it is swapped once
 *   for a dashboard session (12 h). B-195: the dashboard session rides this tab's sessionStorage, for a refresh.
 * - F-130-T59 (docs/decisions/browser-sign-in.md): the browser itself stays signed in for 30 days, renewed when it is
 *   used. A new tab, and a tab whose session ended, asks for the next session with the browser's credential: a cookie no
 *   script reads and the half in localStorage `nerv.browser`, replaced each time (src/browser-half.ts). Sign out ends it for every tab.
 * - A typed pairing code pairs only in the installed app, which keeps the device credential (localStorage `nerv.device`).
 * - A pasted admin token stays in memory only, never stored; it signs the browser in, and the tab goes on with a session.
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
}

/** Why a sign-in failed; the page turns it into its own words. */
export type SignInFailure = 'installed-only' | 'limit' | 'full' | 'offline' | 'pair' | 'code';
export type Ended = '' | 'session' | 'device' | 'old';
/** Who ended a sign-in: the service refused it, the owner pressed Sign out here, or did so in another tab. */
export type EndedBy = 'service' | 'owner' | 'elsewhere';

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

/** B-607-T02: how long a change without an answer holds back the same press. */
const HOLD_MS = 30_000;
/** B-607-T02: how long the page still says that a change was sent again, once that one is answered. */
const READ_MS = 10_000;

export class Session {
  readonly token = signal('');
  readonly paired = signal(false);
  /** F-174-T45: true when the active token lives in memory only (pasted admin token or blocked tab storage). */
  readonly memoryOnly = signal(false);
  /** F-130-T59: this tab asks for the session of a browser that is signed in: no box meanwhile. */
  readonly resuming = signal(false);
  /** F-130-T59: the browser could not be signed in, so the pasted token stays in this tab's memory. */
  readonly notRemembered = signal(false);
  private wasOld = false;
  private asking: Promise<'yes' | 'no' | 'later'> | null = null;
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
  private readonly signOutListeners = new Set<(by: EndedBy) => void>();

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  /** Swaps the login code main.ts took from the address, restores this tab's kept dashboard session, or signs the installed app in with its kept device. */
  async start(code: string | null): Promise<SignInFailure | null> {
    if (code) {
      const failure = await this.exchange(code);
      // Also in a browser that is signed in anyway: a code works once, so somebody used this one.
      if (failure) await this.renew();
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
    else if (this.half()) await this.resume();
    return null;
  }

  /** F-130-T59: a new tab of a signed-in browser. While NERV does not answer, the page says so and it asks again. */
  private async resume(): Promise<void> {
    this.resuming.set(true);
    for (let ms = RETRY_START_MS; (await this.renew()) === 'later'; ms = Math.min(ms * 2, RETRY_MAX_MS)) {
      this.startFailure.set('offline');
      this.resuming.set(false);
      await this.waitTurn(ms);
    }
    this.startFailure.set(null);
    if (!this.token() && this.wasOld) this.ended.set('old');
    this.wasOld = false;
    this.resuming.set(false);
  }

  /** The browser's next session: `no` when it is not signed in, `later` when NERV did not say. Asked once at a time. */
  private renew(): Promise<'yes' | 'no' | 'later'> {
    return (this.asking ??= this.askNext().finally(() => (this.asking = null)));
  }

  private async askNext(): Promise<'yes' | 'no' | 'later'> {
    if (this.paired()) return 'no';
    const before = this.token();
    const next = await renewBrowser(this.deps.appStorage, (body) => this.post('session/resume', body, ''));
    // Signed in or out meanwhile, here or in another tab: that counts.
    if (this.token() !== before) return this.token() ? 'yes' : 'no';
    if (next.kind === 'no') this.wasOld = next.old;
    if (next.kind !== 'yes') return next.kind;
    this.goOn(next.token);
    return 'yes';
  }

  /** The tab goes on with this session: nothing it reads or waits for starts anew. */
  private goOn(token: string): void {
    this.memoryOnly.set(!this.keep(token));
    this.ended.set('');
    this.token.set(token);
  }

  /**
   * F-130-T59: after the admin token was pasted: this browser is signed in, and the tab goes on with an ordinary session,
   * so that Sign out and Revoke end it too. Where that fails the token stays in this tab's memory, and the page says so.
   */
  async remember(): Promise<void> {
    const admin = this.token();
    if (!this.memoryOnly() || !admin) return;
    let made: { page?: unknown; token?: unknown } = {};
    let status = 0;
    try {
      const response = await this.post('session/remember', { page: this.half() });
      status = response.status;
      if (response.ok) made = (await response.json()) as typeof made;
    } catch {
      /* said below */
    }
    // Signed out meanwhile: nothing of it is kept.
    if (this.token() !== admin) return;
    if (typeof made.page === 'string') this.keepHalf(made.page);
    if (typeof made.token === 'string') this.goOn(made.token);
    else this.notRemembered.set(status !== 401);
  }

  /** F-130-T59: ends the sign-in of this browser, in every tab. Here at once, also when NERV does not answer. */
  async signOut(): Promise<void> {
    const page = this.half();
    const next = page && nextPart(this.deps.appStorage, page).next;
    const told = this.post('session/end', { page });
    this.keepHalf('');
    this.end('owner');
    try {
      if ((await told).status !== 401 || !page) return;
      // This tab's 12 hours were over: one more session, only to end the browser with.
      const { token } = (await (await this.post('session/resume', { page, next }, '')).json()) as { token?: string };
      if (token) await this.post('session/end', { page }, token);
    } catch {
      /* signed out here all the same */
    }
  }

  private post(path: string, body: unknown, token = this.token()): Promise<Response> {
    const bearer: Record<string, string> = token ? { Authorization: 'Bearer ' + token } : {};
    return this.deps.fetch('/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer, ...SW_BYPASS },
      body: JSON.stringify(body),
    });
  }

  private half(): string {
    return browserHalf(this.deps.appStorage);
  }

  private keepHalf(page: string): void {
    keepBrowserHalf(this.deps.appStorage, page);
  }

  /** B-195: a dashboard session rides this tab until it closes or the 12 h pass. False where storage is blocked. */
  private keep(token: string): boolean {
    try {
      const tab = this.deps.tabStorage();
      tab?.setItem(SESSION_KEY, JSON.stringify({ token, expires: Date.now() + SESSION_MS }));
      return !!tab;
    } catch {
      return false;
    }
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
        body: JSON.stringify({ code, page: this.half() }),
      });
      const data = (await response.json()) as { token?: string; page?: string };
      if (!response.ok || !data.token) return 'code';
      if (data.page) this.keepHalf(data.page);
      this.use(data.token, false, !this.keep(data.token));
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

  private async send(path: string, init: RequestInit, again = false): Promise<unknown> {
    const token = this.token();
    let response: Response;
    try {
      response = await this.deps.fetch('/api/' + path, {
        ...init,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...SW_BYPASS },
      });
    } catch (e) {
      throw this.unanswered(e);
    }
    // F-130-T59: the 12 hours are over, the browser's 30 days are not. A refused call did nothing: it is sent again.
    if (response.status === 401 && token && !again) {
      const next = this.token() === token ? await this.renew() : this.token() ? 'yes' : 'no';
      if (next === 'yes') return this.send(path, init, true);
      if (next === 'later') throw this.unanswered(new TypeError('No answer.'));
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
    if (this.token()) this.startFailure.set(null);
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
  onSignOut(listener: (by: EndedBy) => void): () => void {
    this.signOutListeners.add(listener);
    return () => void this.signOutListeners.delete(listener);
  }

  /** The credential stopped working (401): forget a kept device and this tab's session, so the next launch asks again. */
  end(by: EndedBy = 'service'): void {
    const had = !!this.token();
    const device = this.paired();
    if (device) forgetDevice(this.deps.appStorage());
    forgetRecent(this.deps.appStorage());
    this.clearKept();
    if (by !== 'service') this.ended.set('');
    else if (had || !this.ended()) this.ended.set(device ? 'device' : this.wasOld ? 'old' : 'session');
    this.wasOld = false;
    this.notRemembered.set(false);
    this.paired.set(false);
    this.memoryOnly.set(false);
    this.dropWaiting();
    this.token.set('');
    if (had) for (const fn of [...this.signOutListeners]) fn(by);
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
    this.wasOld = false;
    this.notRemembered.set(false);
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
