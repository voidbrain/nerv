import { Service, inject, signal } from '@angular/core';
import { baselineItems, type BaselineReason } from '../../src/forecast-baseline.ts';
import { forecast, forecastSettings, measuredSpeed, type ForecastSettings } from '../../src/forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import { Session } from './session.ts';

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
  private readonly session = inject(Session);
  readonly saved = signal(saved());
  /** F-170-T04: counts the baselines saved on this page, so the Timeline reads the list again. */
  readonly baselinesSaved = signal(0);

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

  /**
   * F-170-T04: saves today's forecast of every open step as a baseline in NERV's SQLite, by hand or on a committed
   * reorder (one automatic baseline a day).
   */
  async saveBaseline(
    nodes: readonly WorkGraphNode[],
    goal: WorkGraphGoal | null,
    reason: BaselineReason,
  ): Promise<void> {
    const now = Date.now();
    const speed = measuredSpeed(nodes, now);
    const f = forecast(nodes, forecastSettings(speed, this.saved()), speed, now);
    await this.session.request('live-index/baselines', {
      method: 'POST',
      body: JSON.stringify({ reason, items: baselineItems(f, nodes, goal) }),
    });
    this.baselinesSaved.update((n) => n + 1);
  }
}
