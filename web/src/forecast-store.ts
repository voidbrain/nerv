import { toldTiers } from '../../src/queue-save-line.ts';
import type { PressedSave, ToldTier } from '../../src/queue-setting.ts';
import { provideModelLists, type ModelLists } from '../../src/runner-models.ts';
import { Service, inject, linkedSignal, signal } from '@angular/core';
import { withDayToggled } from '../../src/availability.ts';
import { baselineItems, type BaselineReason } from '../../src/forecast-baseline.ts';
import {
  ASSUMED_HOURS_PER_DAY,
  forecast,
  forecastBasis,
  landingText,
  SESSION_HOUR,
  type ForecastBasis,
  type ForecastSettings,
  type LandingReason,
  type Speed,
} from '../../src/forecast.ts';
import type { PastBatchInput, ServedLane } from '../../src/batch-river.ts';
import { forecastPlan, type ForecastSources } from '../../src/forecast-plan.ts';
import type { BatchBudget, PrWait } from '../../src/queues.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import type { WorkGraphData, WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import type { NightPlan } from '../../src/night-queue.ts';
import { MAX_QUEUES, controlAfter, type QueueControlAction, type QueueControlState } from '../../src/queue-runs.ts';
import type { UsageProvider, UsageView } from '../../src/usage-allowance.ts';
import { sameValue } from '../../src/dashboard-view.ts';
import type { RepoName } from '../../src/workshop-cards.ts';
import { RequestError, Session } from './session.ts';
import { UsageReading } from './usage-reading.ts';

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

interface StoredQueueBatch extends ServedLane {
  agent?: { ended: string | null } | null;
  prWait?: PrWait | null;
  budget?: BatchBudget;
}

/** B-545: how long a queue control's request may take: a longer wait would hold back the next press. */
const CONTROL_LIMIT_MS = 10_000;

function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

/**
 * F-170-T17, F-170-T10: the forecast settings the owner saved (queues, hours a day, kept sessions),
 * shared by the Timeline and Your turn, so a session kept or moved in one shows in the other at once, and kept in
 * NERV's SQLite (`/api/live-index/forecast-settings`), so every device and the service read one calendar.
 */
@Service()
export class ForecastStore {
  private readonly session = inject(Session);
  /** F-170-T15: with the night queues read from NERV's queue state (`nights`), never saved with the settings. */
  readonly saved = signal<Partial<ForecastSettings>>({});
  /** F-170-T15: why the last night queue change was refused, in the service's words; empty when it went through. */
  readonly nightError = signal('');
  /** F-268-T03: why the last Save of the queues did not happen: the service's words, or that they changed meanwhile. */
  readonly queuesRefused = signal<{ changed: boolean; words: string } | null>(null);
  /** The settings as the service last answered them, so an old page's Save of the queues is refused. */
  private served: Partial<ForecastSettings> = {};
  /** The last save did not reach the service: the change holds on this page only. */
  readonly unsaved = signal(false);
  /** F-258-T10: every step the Workshop read, before its filters; null until it reads them. */
  readonly measured = signal<ForecastSources['measured']>(null);
  /** F-185-T78: the projects' names, as the Workshop read them with the steps. */
  readonly repos = signal<readonly RepoName[]>([]);
  /** F-170-T04: counts the baselines saved on this page, so the Timeline reads the list again. */
  readonly baselinesSaved = signal(0);
  /** B-283-T02: the average number of queues that ran a day (14 days); one until the service answers. */
  readonly queuesRan = signal(1);
  /** F-170-T24: the median hours a batch takes to land; null when the index does not serve it; undefined until read. */
  readonly landingHours = signal<number | null | undefined>(undefined);
  /** F-170-T31: each repository's own median (null: fewer than 4 weeks, it uses landingHours); undefined until read. */
  readonly landingRepos = signal<Readonly<Record<string, number | null>> | undefined>(undefined);
  /**
   * F-170-T25: each provider's allowance windows, from the header's one reading (GET /api/usage): none until read or
   * with no snapshot; a read that fails keeps the last ones, and one that says the same changes nothing.
   */
  readonly usage = linkedSignal<UsageView | null, readonly UsageProvider[]>({
    source: inject(UsageReading).view,
    computation: (view, last) => (view?.state === 'ready' ? view.providers : (last?.value ?? [])),
    equal: sameValue,
  }).asReadonly();
  /**
   * F-170-T34: the coding jobs, whose agents say which provider each landed step's hours count against; the Workshop
   * sets them when it reads the job list. None: every landed step counts for Claude.
   */
  readonly jobs = signal<readonly CodingJobSummary[]>([]);
  /** F-241-T08: whether the last read of that list answered: with no list, nobody can be said to be on a step. */
  readonly jobsRead = signal(false);
  /** F-185-T24: each queue's stored Pause or Stop (F-164-T93, /api/queues/controls); none until read. */
  readonly controls = signal<readonly QueueControlState[]>([]);
  /** B-612-T04: each queue's latest store batch, for queues above the saved number, PR waits and budgets. */
  readonly batches = signal<readonly StoredQueueBatch[]>([]);
  /** F-185-T78: whether they were read: until then nobody knows which steps the queues hold. */
  readonly batchesRead = signal(false);
  /** F-191-T20: the batches before them that ended in the last day (F-181-T31), from the same read. */
  readonly pastBatches = signal<readonly PastBatchInput[]>([]);
  /** F-239-T02: how many coding jobs the owner lets run in one repository, from the same read; undefined: no number set. */
  readonly jobsPerRepo = signal<number | undefined>(undefined);
  /** B-545: whether the last read of the controls answered; null until the first one ends. */
  readonly controlsRead = signal<boolean | null>(null);
  /** B-545: the Pause, Stop or Resume each queue waits an answer for, and those that did not happen. */
  readonly pending = signal<ReadonlyMap<number, QueueControlAction>>(new Map());
  readonly failed = signal<ReadonlyMap<number, { action: QueueControlAction; answered: boolean }>>(new Map());
  /** F-221-T03: Pause all or Resume all on its way, and the last one that did not happen. */
  readonly pendingAll = signal<'pause' | 'resume' | null>(null);
  readonly failedAll = signal<{ action: 'pause' | 'resume'; answered: boolean } | null>(null);
  /** F-213-T06: what each queue's claude-sdk runs have spent, against the cap its run set. */
  readonly spend = signal<readonly { queue: number; usd: number }[]>([]);
  /** F-268-T03: the API credit's limits the service holds jobs to; null until read. */
  readonly credit = signal<{ jobUsd: number; dayUsd: number } | null>(null);

  /** F-259-T03: the models each runner's provider lists, as the service answered; none: the names in the code. */
  private readonly modelLists = signal<ModelLists>({});

  constructor() {
    provideModelLists(() => this.modelLists());
    void this.load();
  }

  private async load(): Promise<void> {
    void this.session
      .request('models/lists')
      .then((r) => this.modelLists.set(r as ModelLists))
      .catch(() => {
        /* not read: the forms offer the models named in the code */
      });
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
    void this.loadNights();
    void this.readControls();
    void this.readBatches();
    try {
      const stored = (await this.session.request('live-index/forecast-settings')) as Partial<ForecastSettings>;
      this.served = stored;
      // F-268-T03: a queue only the owner's own Save sets: this device's old copy brings none.
      const { queues: _queues, runs: _runs, ...old } = legacy();
      if (!Object.keys(stored).length && Object.keys(old).length) await this.put(old);
      else this.saved.update((s) => ({ ...stored, ...(s.nights ? { nights: s.nights } : {}) }));
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* not read: the forecast uses its measured defaults until a save */
    }
  }

  /** F-170-T15: the night queues with their batch and drafts (GET /api/queues/nights), beside the saved settings. */
  private async loadNights(): Promise<void> {
    try {
      const { nights } = (await this.session.request('queues/nights')) as { nights: NightPlan[] };
      this.saved.update((s) => ({ ...s, nights }));
    } catch {
      /* not read: no night queue is drawn */
    }
  }

  /** F-170-T15: marks a queue night with its runner, model and hours, or (null) makes it a day queue again. */
  async setNight(queue: number, night: Pick<NightPlan, 'runner' | 'model' | 'from' | 'to'> | null): Promise<void> {
    try {
      await this.session.request(
        `queues/${queue}/night`,
        night ? { method: 'PUT', body: JSON.stringify(night) } : { method: 'DELETE' },
      );
      this.nightError.set('');
    } catch (e) {
      this.nightError.set(e instanceof Error ? e.message : String(e));
    }
    await this.loadNights();
  }

  /** F-181-T15: adds a step to a night queue's draft (F-170-T15); the service's words when it refuses, else null. */
  async draftNight(queue: number, step: string): Promise<string | null> {
    try {
      await this.session.request(`queues/${queue}/drafts`, { method: 'POST', body: JSON.stringify({ step }) });
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    await this.loadNights();
    return null;
  }

  /** B-453: the saves wait for one another, so the service sees them in order and an older reply never lands last. */
  private saving: Promise<unknown> = Promise.resolve();
  private newest = 0;
  /** Counts the refused Saves of the queues: a save made before one is not sent after it, on settings nobody saw. */
  private refusals = 0;

  private put(
    next: Partial<ForecastSettings>,
    save: readonly PressedSave[] = [],
    told: readonly ToldTier[] = [],
  ): Promise<boolean> {
    this.saved.set(next);
    const mine = ++this.newest;
    const refusals = this.refusals;
    const sent = this.saving.then(() => this.send(next, mine, save, told, refusals));
    this.saving = sent;
    return sent;
  }

  /** F-268-T03: the owner's Save of queues in which nothing changed; from then on they work with no card. False: refused. */
  saveQueues(save: readonly PressedSave[], told: readonly ToldTier[] = []): Promise<boolean> {
    return this.put(this.saved(), save, told);
  }

  /** Whether the service took the queues. */
  private async send(
    next: Partial<ForecastSettings>,
    mine: number,
    save: readonly PressedSave[],
    told: readonly ToldTier[],
    refusals: number,
  ): Promise<boolean> {
    // F-170-T15: the night queues are the queue state's, not the settings'.
    const { nights, queues, runs, ...others } = next;
    if (refusals !== this.refusals || !(await this.sendQueues(queues, runs, save, told))) {
      if (mine === this.newest) this.saved.set({ ...this.served, ...(nights ? { nights } : {}) });
      return false;
    }
    const { queues: _queues, runs: _runs, ...kept } = this.served;
    try {
      if (!sameValue(others, kept))
        this.served = (await this.session.request('live-index/forecast-settings', {
          method: 'PUT',
          body: JSON.stringify(others),
        })) as Partial<ForecastSettings>;
      // A newer save is waiting: its change is on screen already, and its own reply comes after.
      if (mine === this.newest) this.saved.set({ ...this.served, ...(nights ? { nights } : {}) });
      this.unsaved.set(false);
    } catch {
      this.unsaved.set(true);
    }
    return true;
  }

  /**
   * F-268-T03: the queues go by their own Save, which is their approval, and only when one changed or its Save was
   * pressed. Refused or unanswered, the page reads what the service holds, and says so; false then.
   */
  private async sendQueues(
    queues: number | undefined,
    runs: ForecastSettings['runs'],
    save: readonly PressedSave[],
    told: readonly ToldTier[],
  ): Promise<boolean> {
    const seen = { queues: this.served.queues, runs: this.served.runs };
    if (!save.length && !told.length && sameValue({ queues, runs }, seen)) return true;
    try {
      this.served = (await this.session.request('live-index/queue-setting', {
        method: 'PUT',
        body: JSON.stringify({ queues: queues ?? 1, runs: runs ?? [], seen, save, ...(told.length ? { told } : {}) }),
      })) as Partial<ForecastSettings>;
      this.queuesRefused.set(null);
      return true;
    } catch (e) {
      this.refusals++;
      try {
        this.served = (await this.session.request('live-index/forecast-settings')) as Partial<ForecastSettings>;
      } catch {
        this.unsaved.set(true);
      }
      // Said only now: the page shows the current queues, and Save can be pressed again.
      this.queuesRefused.set({
        changed: e instanceof RequestError && e.status === 409,
        words: e instanceof Error ? e.message : String(e),
      });
      return false;
    }
  }

  /**
   * F-258-T10: every step read is what the forecast's speed is measured on, whatever the filters leave; `unread`: why
   * the finished ones are not among them, unless an earlier read has them.
   */
  measure({ nodes, repos }: Pick<WorkGraphData, 'nodes' | 'repos'>, unread?: 'reading' | 'failed'): void {
    this.repos.set(repos);
    const done = (of: readonly WorkGraphNode[]) => of.some((n) => n.state === 'done');
    if (unread && !done(nodes) && done(this.measured()?.nodes ?? [])) return;
    this.measured.set({ nodes, ...(unread && !done(nodes) ? { unread } : {}) });
  }

  /**
   * F-170-T34: the one forecast plan every view reads (src/forecast-plan.ts): the speed and the saved settings with each
   * provider's allowance, measured on every node of the graph. Read inside a computed, it follows every source.
   */
  plan(nodes: readonly WorkGraphNode[], now: number) {
    return forecastPlan(
      nodes,
      {
        saved: this.saved(),
        measured: this.measured(),
        queuesRan: this.queuesRan(),
        landingHours: this.landingHours(),
        landingRepos: this.landingRepos(),
        usage: this.usage(),
        jobs: this.jobs(),
        controls: this.controls(),
        batches: this.batches(),
      },
      now,
    );
  }

  /** B-612-T04: each queue's latest store batch as the service holds it now. */
  async readBatches(): Promise<void> {
    try {
      const r = (await this.session.request('live-index/queue-batches')) as {
        batches?: StoredQueueBatch[];
        past?: PastBatchInput[];
        jobsPerRepo?: number;
      };
      this.jobsPerRepo.set(r.jobsPerRepo);
      this.batches.set(r.batches ?? []);
      this.batchesRead.set(true);
      this.pastBatches.set(r.past ?? []);
    } catch {
      /* not read: the forecast and queue rows use no stored batches */
    }
  }

  /** B-545: counts the changes to the controls, so a read that began before one never lands after it. */
  private controlChanges = 0;

  /** B-545: each queue's control as the service holds it now; read again while the River is open. */
  async readControls(): Promise<void> {
    const before = this.controlChanges;
    try {
      const v = (await this.session.request('queues/controls', {
        signal: AbortSignal.timeout(CONTROL_LIMIT_MS),
      })) as {
        controls: QueueControlState[];
        spend?: { queue: number; usd: number }[];
        credit?: { jobUsd: number; dayUsd: number } | null;
      };
      if (before !== this.controlChanges) return;
      this.controls.set(v.controls);
      this.spend.set(v.spend ?? []);
      this.credit.set(v.credit ?? null);
      this.controlsRead.set(true);
      // A change said to have failed that the service holds after all.
      const happened = (queue: number, action: QueueControlAction) => {
        const held = v.controls.find((c) => c.queue === queue);
        const want = controlAfter(queue, action);
        return held?.control === want?.control && !held?.removed === !want?.removed;
      };
      this.failed.update((m) => new Map([...m].filter(([q, f]) => !happened(q, f.action))));
    } catch {
      if (before === this.controlChanges) this.controlsRead.set(false);
    }
  }

  /** B-545: each queue's last change asked for: the next one waits for it, so the service sees them in order. */
  private readonly asked = new Map<number, Promise<void>>();

  /**
   * F-185-T24: Pause, Stop or Resume a queue through its one stored control (F-164-T93). B-545: `pending` until the
   * service answers or its time is up; a change refused or without an answer goes into `failed`. The controls are read
   * behind it, and that read takes back a failure whose change did happen.
   */
  control(queue: number, action: QueueControlAction): Promise<void> {
    this.failed.update((m) => without(m, queue));
    this.pending.update((m) => new Map(m).set(queue, action));
    const mine: Promise<void> = (this.asked.get(queue) ?? Promise.resolve())
      .then(() => this.sendControl(queue, action))
      .then((outcome) => {
        // A newer change of this queue waits: it says how it ends.
        if (this.asked.get(queue) !== mine) return;
        this.asked.delete(queue);
        if (outcome !== 'done')
          this.failed.update((m) => new Map(m).set(queue, { action, answered: outcome === 'refused' }));
        this.pending.update((m) => without(m, queue));
        void this.readControls();
      });
    this.asked.set(queue, mine);
    return mine;
  }

  /** F-221-T03: Pause or Resume every queue in one change, after the changes on their way and before the next ones. */
  controlAll(action: 'pause' | 'resume'): Promise<void> {
    this.failedAll.set(null);
    this.pendingAll.set(action);
    const queues = Array.from({ length: MAX_QUEUES }, (_, i) => i + 1);
    const mine: Promise<void> = Promise.all(queues.map((q) => this.asked.get(q)))
      .then(() => this.sendControl('all', action))
      .then((outcome) => {
        for (const q of queues) if (this.asked.get(q) === mine) this.asked.delete(q);
        this.failedAll.set(outcome === 'done' ? null : { action, answered: outcome === 'refused' });
        this.pendingAll.set(null);
        void this.readControls();
      });
    for (const q of queues) this.asked.set(q, mine);
    return mine;
  }

  /** B-545: whether the service took the change, refused it or said nothing in time. */
  private async sendControl(queue: number | 'all', action: QueueControlAction): Promise<'done' | 'refused' | 'silent'> {
    const want = queue === 'all' ? null : controlAfter(queue, action);
    this.controlChanges++;
    try {
      const answer = await this.session.request('queues/controls', {
        method: 'POST',
        body: JSON.stringify({ queue, action }),
        signal: AbortSignal.timeout(CONTROL_LIMIT_MS),
      });
      if (queue === 'all') this.controls.set((answer as { controls: QueueControlState[] }).controls);
      else this.controls.update((all) => [...all.filter((c) => c.queue !== queue), ...(want ? [want] : [])]);
      return 'done';
    } catch (e) {
      return e instanceof RequestError && e.status ? 'refused' : 'silent';
    } finally {
      this.controlChanges++;
    }
  }

  /** B-545: the owner closed a queue's failure. */
  dismissFailed(queue: number): void {
    this.failed.update((m) => without(m, queue));
  }

  /** F-185-T25: `told`: the queues whose Save said that a step's tier picks the model; they are saved, changed or not. */
  keep(next: Partial<ForecastSettings>, told: readonly ToldTier[] = []): void {
    void this.put(next, [], told);
  }
  /** A queue's Save from its menu, whose dialog said what a step's tier may pick. */
  keepRun(queue: number, next: Partial<ForecastSettings>): void {
    this.keep(next, toldTiers(next, [queue], Date.now()));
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
   * reorder (one automatic baseline a day). Nothing while the forecast has no dates (F-258-T10).
   */
  async saveBaseline(
    nodes: readonly WorkGraphNode[],
    goal: WorkGraphGoal | null,
    reason: BaselineReason,
  ): Promise<void> {
    const now = Date.now();
    const { speed, settings } = this.plan(nodes, now);
    const f = forecast(nodes, settings, speed, now);
    if (f.tooFew !== undefined) return;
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

/** F-185-T21: "3 queues · 2 running now", in the Timeline and the River's Run block; the queues alone when the health was not read. */
export function queuesText(
  queues: number,
  working: number | null,
  t: Record<'queuesOne' | 'queuesMany' | 'queuesWorking', string>,
): string {
  const set = queues === 1 ? t.queuesOne : t.queuesMany.replace('{n}', String(queues));
  return working === null ? set : `${set} · ${t.queuesWorking.replace('{n}', String(working))}`;
}

/** B-283: the queues and hours a day a forecast uses, and where the hours come from, in words (Timeline, Summary). */
export function basisText(speed: Speed, settings: ForecastSettings, t: BasisWords): string {
  const b = forecastBasis(speed, settings);
  const landing = landingText(speed, t);
  return `${totalText(b, t)} (${basisFrom(speed, b, t).join('; ')})${landing ? ' · ' + landing : ''}`;
}

/** F-170-T18 (owner 2026-12-11, "a lot of text not needed"): the same basis, one fact a line, for the Timeline's info. */
export function basisLines(speed: Speed, settings: ForecastSettings, t: BasisWords): string[] {
  const b = forecastBasis(speed, settings);
  return [totalText(b, t), ...basisFrom(speed, b, t), landingText(speed, t)].filter(Boolean);
}

/** F-170-T18: the agent hours a day all queues run, the result the Timeline's bar shows. */
export function perDayText(speed: Speed, settings: ForecastSettings, t: Pick<BasisWords, 'tlPerDay'>): string {
  return `${forecastBasis(speed, settings).totalPerDay} h ${t.tlPerDay}`;
}

const totalText = (b: ForecastBasis, t: BasisWords) =>
  `${t.tlQueues}: ${b.queues} × ${b.hoursPerDay} h = ${b.totalPerDay} h ${t.tlPerDay}`;

function basisFrom(speed: Speed, b: ForecastBasis, t: BasisWords): string[] {
  const measured =
    b.measuredTotal === null
      ? `${t.tlAssumed} ${ASSUMED_HOURS_PER_DAY} h`
      : `${t.tlMeasured} ${b.measuredTotal} h ÷ ${b.queuesRan} ${t.tlQueuesRan} = ${speed.hoursPerDay} h`;
  return b.source === 'measured'
    ? [`${measured}, ${t.tlBasisEach}`]
    : b.source === 'assumed'
      ? [measured]
      : [t.tlBasisSet, measured];
}

/**
 * F-170-T18 (owner 2026-12-07, "2 queues what if 21 Feb, 3 queues what if 21 Feb?"): what one more queue does to the
 * last landing, and what sets it when it cannot bring it in; `step` names a step, `day` writes a date.
 */
export function reasonText(
  r: LandingReason,
  step: (id: string) => string,
  day: (t: number) => string,
  t: Record<'tlReasonQueues' | 'tlReasonChain' | 'tlReasonSessions' | 'tlReasonSessionsOne', string>,
): string {
  const ids = r.kind === 'chain' ? r.chain.map(step) : [];
  const chain = ids.length > 3 ? `${ids[0]} → … → ${ids.at(-1)} (${ids.length})` : ids.join(' → ');
  const text =
    r.kind === 'queues'
      ? t.tlReasonQueues
      : r.kind === 'sessions'
        ? r.evenings === 1
          ? t.tlReasonSessionsOne
          : t.tlReasonSessions.replace('{e}', String(r.evenings))
        : t.tlReasonChain.replace('{chain}', chain).replace('{h}', String(r.hours));
  return text.replace('{n}', String(r.queues)).replace('{d}', day(r.more));
}
