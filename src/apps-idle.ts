import type { AppHealth } from './apps-state.ts';
import type { AppRunner } from './apps-launchd.ts';
import { appPort, idleMinutes, logApp, readApps } from './apps.ts';

const LOOK_EVERY_MS = 60_000;
/** A longer gap between two looks: the Mac slept, or its clock was moved. */
const GAP_MS = 90_000;

/** The Mac was awake from `then` to `now`, so a visible page could report its use. */
export const awakeSince = (then: number, now: number): boolean => now >= then && now - then <= GAP_MS;

/** Unused for `minutes`, by the app's own word. A time to come, or something unsaved, is no idleness. */
export function isIdle(health: Pick<AppHealth, 'busy' | 'lastUse'>, minutes: number, now: number): boolean {
  return !health.busy && now - Date.parse(health.lastUse) >= minutes * 60_000;
}

/**
 * F-265-T06: once a minute, stops the on-demand apps that nobody used for their time (docs/decisions/app-contract.md,
 * "Idle stop"). It only asks each app's health; `AppRunner.stop` proves the rest again under the app's lock.
 */
export class IdleWatch {
  readonly #runner: AppRunner;
  #looked: number | undefined;
  #looking = false;
  /** Per app, the last trouble written to the log: the same one is not written every minute. */
  readonly #trouble = new Map<string, string>();

  constructor(runner: AppRunner) {
    this.#runner = runner;
  }

  async check(): Promise<void> {
    if (this.#looking) return; // a stop can take longer than a minute
    this.#looking = true;
    try {
      const { place, probes } = this.#runner;
      const at = probes.now();
      const first = this.#looked === undefined || !awakeSince(this.#looked, at);
      this.#looked = at;
      if (first) return;
      for (const entry of readApps(place.home).values()) {
        if (entry.kind !== 'mac' || entry.app.runs !== 'on-demand') continue;
        const minutes = idleMinutes(entry);
        if (minutes === null) continue;
        const health = await probes.health(appPort(entry.app.address), entry.id);
        if (health && isIdle(health, minutes, probes.now())) await this.#stop(entry.id, at);
        else this.#trouble.delete(entry.id);
      }
    } catch {
      // apps.json cannot be read: the page and `nerv apps` say so; nothing is stopped.
    } finally {
      this.#looking = false;
    }
  }

  /** What fails is tried again the next minute. */
  async #stop(id: string, lookedAt: number): Promise<void> {
    let trouble: string | undefined;
    try {
      const { status, row } = await this.#runner.stop(id, { by: 'idle', lookedAt });
      if (status === 409) return; // in use again, or its lock is held
      if (status !== 200) trouble = `did not stop after its time without use: ${row?.state}`;
    } catch (e) {
      trouble = `not stopped after its time without use: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (trouble === undefined) this.#trouble.delete(id);
    else if (this.#trouble.get(id) !== trouble) {
      this.#trouble.set(id, trouble);
      logApp(this.#runner.place.home, id, trouble, this.#runner.probes.now());
    }
  }

  /** Looks every minute until the returned function is called. */
  start(): () => void {
    const timer = setInterval(() => void this.check(), LOOK_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
  }
}
