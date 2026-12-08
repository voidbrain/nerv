import { Service, signal } from '@angular/core';
import type { ForecastSettings } from '../../src/forecast.ts';

const KEY = 'nerv.workshop.forecast';

function saved(): Partial<ForecastSettings> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ForecastSettings>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * F-170-T17: the forecast settings the owner saved, kept on this device and shared by the Timeline and Your turn, so
 * a session kept or moved in one shows in the other at once. They move to the service's store with F-170-T10.
 */
@Service()
export class ForecastStore {
  readonly saved = signal(saved());

  keep(next: Partial<ForecastSettings>): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* a private window keeps it for this page only */
    }
    this.saved.set(next);
  }

  /** The owner places these steps' session on a day (YYYY-MM-DD). */
  confirm(ids: readonly string[], day: string): void {
    const confirmed = { ...(this.saved().confirmed ?? {}) };
    for (const id of ids) confirmed[id] = day;
    this.keep({ ...this.saved(), confirmed });
  }
}
