import { Service, inject, signal } from '@angular/core';
import { withDayToggled } from '../../src/availability.ts';
import { baselineItems, type BaselineReason } from '../../src/forecast-baseline.ts';
import {
  ASSUMED_HOURS_PER_DAY,
  forecast,
  forecastBasis,
  forecastSettings,
  landingText,
  measuredSpeed,
  SESSION_HOUR,
  type ForecastSettings,
  type Speed,
} from '../../src/forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import type { NightBatch, NightQueue } from '../../src/night-queues.ts';
import { Session } from './session.ts';

/** Where the settings lived on this device before F-170-T10: read once, moved to the service, then removed. */
const LEGACY_KEY = 'nerv.workshop.forecast';

function legacy(): Partial<ForecastSettings> {
  try {
    const v = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '{}') as Partial<ForecastSettings>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * F-170-T17, F-170-T10: the forecast settings the owner saved (queues, hours a day, kept sessions),
 * shared by the Timeline and Your turn, so a session kept or moved in one shows in the other at once, and kept in
 * NERV's SQLite (`/api/live-index/forecast-settings`), so every device and the service read one calendar.
 */
@Service()
export class ForecastStore {
  private readonly session = inject(Session);
  readonly saved = signal<Partial<ForecastSettings>>({});
  /** The last save did not reach the service: the change holds on this page only. */
  readonly unsaved = signal(false);
  /** F-170-T04: counts the baselines saved on this page, so the Timeline reads the list again. */
  readonly baselinesSaved = signal(0);
  /** B-283-T02: the average number of queues that ran a day (14 days); one until the service answers. */
  readonly queuesRan = signal(1);
  /** F-170-T24: the median hours a batch takes to land; null when the index does not serve it; undefined until read. */
  readonly landingHours = signal<number | null | undefined>(undefined);
  /** F-170-T31: each repository's own median (null: fewer than 4 weeks, it uses landingHours); undefined until read. */
  readonly landingRepos = signal<Readonly<Record<string, number | null>> | undefined>(undefined);
  /** F-170-T15: the night queues with their confirmed batch and draft, from NERV's queue state. */
  readonly nights = signal<readonly NightBatch[]>([]);
  /** F-170-T15: why the last night queue change was refused, in the service's words; empty when it went through. */
  readonly nightError = signal('');

  constructor() {
    void this.load();
    void this.loadNights();
  }

  private async loadNights(): Promise<void> {
    try {
      this.nights.set(((await this.session.request('queues/nights')) as { nights: NightBatch[] }).nights);
    } catch {
      /* not read: no night is drawn until the service answers */
    }
  }

  /** F-170-T15: a night queue change; the nights are read again after it, and a refusal is kept in `nightError`. */
  private async nightCall(path: string, method: string, body?: unknown): Promise<boolean> {
    try {
      await this.session.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      this.nightError.set('');
      return true;
    } catch (e) {
      this.nightError.set(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      await this.loadNights();
    }
  }

  /** F-170-T15: marks a numbered queue night with its runner, model and hours; null makes it a day queue again. */
  setNight(queue: number, night: Omit<NightQueue, 'queue'> | null): Promise<boolean> {
    return night
      ? this.nightCall(`queues/${queue}/night`, 'PUT', night)
      : this.nightCall(`queues/${queue}/night`, 'DELETE');
  }

  /** F-170-T15: Run at night (add) or Remove: the step joins or leaves the night queue's draft. */
  draftNight(queue: number, step: string, add: boolean): Promise<boolean> {
    return this.nightCall(`queues/${queue}/draft`, 'POST', { step, add });
  }

  /** F-170-T15: Confirm batch: the night queue's draft becomes its next batch, which then runs. */
  confirmNight(queue: number): Promise<boolean> {
    return this.nightCall(`queues/${queue}/confirm`, 'POST');
  }

  private async load(): Promise<void> {
    void this.session
      .request('live-index/queues-ran')
      .then((r) => this.queuesRan.set(Math.max(1, Number((r as { average?: unknown }).average) || 1)))
      .catch(() => {
        /* not read: the measured total stays one queue's speed */
      });
    void this.session
      .request('live-index/landing')
      .then((r) => {
        const v = r as { state?: unknown; hours?: unknown; repos?: Record<string, number | null> };
        this.landingHours.set(v.state === 'ready' && typeof v.hours === 'number' ? v.hours : null);
        if (v.state === 'ready' && v.repos) this.landingRepos.set(v.repos);
      })
      .catch(() => this.landingHours.set(null));
    try {
      const stored = (await this.session.request('live-index/forecast-settings')) as Partial<ForecastSettings>;
      const old = legacy();
      if (!Object.keys(stored).length && Object.keys(old).length) await this.put(old);
      else this.saved.set(stored);
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* not read: the forecast uses its measured defaults until a save */
    }
  }

  private async put(next: Partial<ForecastSettings>): Promise<void> {
    this.saved.set(next);
    try {
      this.saved.set(
        (await this.session.request('live-index/forecast-settings', {
          method: 'PUT',
          body: JSON.stringify(next),
        })) as Partial<ForecastSettings>,
      );
      this.unsaved.set(false);
    } catch {
      this.unsaved.set(true);
    }
  }

  keep(next: Partial<ForecastSettings>): void {
    void this.put(next);
  }

  /**
   * The owner places these steps' session on a day (YYYY-MM-DD). F-186-T02: `emptied` names the evening they left
   * empty, so no other session is proposed there; adding something to an evening makes it free again. F-170-T30: `time`
   * (HH:MM) is when the session starts; 19:00, the evening session, is kept as no time.
   */
  confirm(ids: readonly string[], day: string, emptied?: string, time?: string): void {
    const confirmed = { ...(this.saved().confirmed ?? {}) };
    const times = { ...(this.saved().times ?? {}) };
    for (const id of ids) {
      confirmed[id] = day;
      if (time && time !== `${String(SESSION_HOUR).padStart(2, '0')}:00`) times[id] = time;
      else delete times[id];
    }
    const left = (this.saved().emptied ?? []).filter((d) => d !== day);
    if (emptied && emptied !== day && !left.includes(emptied)) left.push(emptied);
    const next: Partial<ForecastSettings> = { ...this.saved(), confirmed, times, emptied: left };
    if (!Object.keys(times).length) delete next.times;
    this.keep(next);
  }

  /** F-186-T02: a day off or a holiday toggled on the calendar. */
  toggleDay(day: string, kind: 'off' | 'holiday'): void {
    this.keep({ ...this.saved(), ...withDayToggled(this.saved(), day, kind) });
  }

  /** F-186-T02: the weekdays off every week (0 Sunday to 6 Saturday). */
  setWeeklyOff(days: readonly number[]): void {
    this.keep({ ...this.saved(), weeklyOff: [...days].sort() });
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
    const speed = measuredSpeed(nodes, now, this.queuesRan(), this.landingHours(), this.landingRepos());
    const f = forecast(nodes, forecastSettings(speed, this.saved()), speed, now, this.nights());
    await this.session.request('live-index/baselines', {
      method: 'POST',
      body: JSON.stringify({ reason, items: baselineItems(f, nodes, goal) }),
    });
    this.baselinesSaved.update((n) => n + 1);
  }
}

type BasisWords = Record<
  | 'tlQueues'
  | 'tlMeasured'
  | 'tlAssumed'
  | 'tlBasisEach'
  | 'tlBasisSet'
  | 'tlPerDay'
  | 'tlQueuesRan'
  | 'tlLanding'
  | 'tlLandingNone'
  | 'tlLandingRepos'
  | 'tlLandingFew'
  | 'tlLandingOthers',
  string
>;

/**
 * F-170-T22: the queue count is the saved setting, not the agents running: the Timeline and the river say so in words
 * until 𖣂 NERV:F-185-T04 makes the running queues the source.
 */
export function plannedText(queues: number, t: Record<'tlPlanned' | 'tlPlannedOne', string>): string {
  return queues === 1 ? t.tlPlannedOne : t.tlPlanned.replace('{n}', String(queues));
}

/** B-283: the queues and hours a day a forecast uses, and where the hours come from, in words (Timeline, Summary). */
export function basisText(speed: Speed, settings: ForecastSettings, t: BasisWords): string {
  const b = forecastBasis(speed, settings);
  const measured =
    b.measuredTotal === null
      ? `${t.tlAssumed} ${ASSUMED_HOURS_PER_DAY} h`
      : `${t.tlMeasured} ${b.measuredTotal} h ÷ ${b.queuesRan} ${t.tlQueuesRan} = ${speed.hoursPerDay} h`;
  const from =
    b.source === 'measured'
      ? `${measured}, ${t.tlBasisEach}`
      : b.source === 'assumed'
        ? measured
        : `${t.tlBasisSet}; ${measured}`;
  const landing = landingText(speed, t);
  return `${t.tlQueues}: ${b.queues} × ${b.hoursPerDay} h = ${b.totalPerDay} h ${t.tlPerDay} (${from})${landing ? ' · ' + landing : ''}`;
}
