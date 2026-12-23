import { computed, signal } from '@angular/core';
import { sameValue } from '../../src/dashboard-view.ts';
import type { UpdateSeen, UpdateShown } from '../../src/update-banner.ts';
import { oneAtATime } from './one-at-a-time.ts';
import { RequestError, notReached, type Session } from './session.ts';

/** The running update this browser last read, so that a page opened while NERV is off still knows why. */
const KEPT_KEY = 'nerv.update';
/** In this tab: the update it last reloaded for, so that no other tab's kept status makes it reload again. */
const RELOADED_KEY = 'nerv.update.reloaded';
/** As the server's own bound for a silent update: a kept one older than this says nothing. */
const KEPT_MS = 15 * 60_000;
/** As the Health section and its wait after Update now: no page asks more often than before. */
const IDLE_MS = 30_000;
const UPDATING_MS = 5_000;
const ANSWER_MS = 10_000;

type KeptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface UpdateWatchDeps {
  storage(): KeptStorage | undefined;
  tab(): KeptStorage | undefined;
  now(): number;
  /** The page holds something unfinished, typed or on its way: a reload would lose it. */
  writing(): boolean;
  /** Gets the new web build ready, so that one reload is enough. */
  prepare(): Promise<void>;
  reload(): void;
}

/**
 * F-267-T03: follows NERV's own update from any open page (GET /api/update/status), whoever started it. While it runs
 * the session's reads wait instead of failing; when it completed after this page was opened, the page reloads once.
 * Plain class (no decorator) so node tests construct it; app.ts provides it.
 */
export class UpdateWatch {
  private readonly status = signal<UpdateShown | null>(null, { equal: sameValue });
  private readonly offSince = signal<number | null>(null);
  private readonly offer = signal(false);
  readonly seen = computed<UpdateSeen>(() => ({
    status: this.status(),
    offSince: this.offSince(),
    offer: this.offer(),
  }));
  readonly shown = computed(() => this.status() !== null);
  readonly off = computed(() => this.offSince() !== null);
  /** The pause before the next look. */
  readonly every = computed(() => (this.status()?.state === 'running' ? UPDATING_MS : IDLE_MS));
  /** The outcome this page already knows ('' for none), undefined before its first answer. */
  private known: string | undefined;
  private readonly session: Session;
  private readonly deps: UpdateWatchDeps;

  constructor(session: Session, deps: UpdateWatchDeps) {
    this.session = session;
    this.deps = deps;
  }

  /** Reads the status once; a look asked for while one is open is left out. */
  readonly look = oneAtATime(async () => {
    const token = this.session.token();
    if (!token) return this.leave();
    const kept = this.known === undefined ? this.kept() : null;
    if (kept) {
      this.known = '';
      this.follow(kept);
    }
    let updater: UpdateShown | null;
    try {
      // `method` given: this read never waits with the others, it is what ends their wait.
      const init = { method: 'GET', signal: AbortSignal.timeout(ANSWER_MS) };
      updater = ((await this.session.request('update/status', init)) as { updater: UpdateShown | null }).updater;
    } catch (e) {
      if (this.session.token() !== token) return this.leave();
      if (this.status()?.state !== 'running') return;
      if (e instanceof RequestError && notReached(e.status)) {
        this.offSince.update((at) => at ?? this.deps.now());
        this.session.updating.set('off');
      } else if (e instanceof RequestError && e.status === 401) this.clear();
      return;
    }
    if (this.session.token() !== token) return this.leave();
    this.offSince.set(null);
    if (updater?.state === 'running') {
      this.known ??= '';
      return this.follow(updater);
    }
    const outcome = updater ? updater.at : '',
      isNew = this.known !== undefined && outcome !== '' && outcome !== this.known && outcome !== this.reloaded();
    this.known = outcome;
    if (isNew) {
      this.clear();
      this.status.set(updater);
      if (updater!.state === 'completed') await this.reload(true);
    } else if (!this.offer() && (!updater || this.status()?.state === 'running')) this.clear();
  });

  /** Reloads the page; `asks`: by itself, so never over what the owner is writing. */
  async reload(asks = false): Promise<void> {
    this.offer.set(false);
    await this.deps.prepare().catch(() => undefined);
    if (asks && this.deps.writing()) return this.offer.set(true);
    try {
      this.deps.tab()?.setItem(RELOADED_KEY, this.known ?? '');
    } catch {
      /* storage blocked */
    }
    this.deps.reload();
  }

  /** The owner closes the line about an update that did not complete. */
  close(): void {
    this.clear();
  }

  private follow(status: UpdateShown): void {
    this.status.set(status);
    this.session.updating.set(status.down ? 'off' : 'running');
    try {
      this.deps.storage()?.setItem(KEPT_KEY, JSON.stringify(status));
    } catch {
      /* storage blocked: only this page knows */
    }
  }

  /** Signed out: this page says and knows nothing more; what the browser keeps may be another tab's. */
  private leave(): void {
    this.known = undefined;
    this.forget();
  }

  private forget(): void {
    this.status.set(null);
    this.offSince.set(null);
    this.offer.set(false);
    this.session.updating.set('');
  }

  private clear(): void {
    this.forget();
    try {
      this.deps.storage()?.removeItem(KEPT_KEY);
    } catch {
      /* storage blocked */
    }
  }

  private reloaded(): string | null {
    try {
      return this.deps.tab()?.getItem(RELOADED_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private kept(): UpdateShown | null {
    try {
      const s = JSON.parse(this.deps.storage()?.getItem(KEPT_KEY) ?? 'null') as UpdateShown | null;
      return s?.state === 'running' && this.deps.now() - Date.parse(s.at) < KEPT_MS ? s : null;
    } catch {
      return null;
    }
  }
}

/** Whether the page still holds something the owner typed or chose: a sent message empties its field, so it counts no more. */
export function writingIn(page: Document): () => boolean {
  const touched = new Set<HTMLElement>();
  page.addEventListener('input', (e) => void (e.target instanceof HTMLElement && touched.add(e.target)), true);
  return () =>
    [...touched].some((el) => el.isConnected && !!('value' in el ? String(el.value) : (el.textContent ?? '')).trim());
}
