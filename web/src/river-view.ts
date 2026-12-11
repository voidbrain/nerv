import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { BxRiver, workGraphAreaStyle, type RiverBatch, type RiverDay } from '@voidbrain/bricks/components';
import {
  riverBlocks,
  riverDays,
  riverFind,
  riverPlan,
  type KeptStep,
  type RiverFound,
  type RiverPlanBatch,
} from '../../src/batch-river.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { dayLabel, formatDate } from '../../src/dates.ts';
import { forecast, forecastSettings, isoDay, measuredSpeed, NIGHT_HOUR, SESSION_HOUR } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { workingMarker, type WorkingMarker } from '../../src/working-marker.ts';
import { areaOrder, refLabel, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore, plannedText } from './forecast-store.ts';
import { Language } from './language.ts';
import { blockText } from './runway-panel.ts';
import { Session } from './session.ts';
import { workingFull, workingShort } from './working-words.ts';

/** How many days the future zone shows, from today (F-181-T05). */
const DAYS = 7;

/**
 * F-181-T03: the batch river, a Workshop Steps view (layout A, F-181-T04), drawn by 🧱 Bricks bx-river: one column per
 * queue (the saved queue count, F-164-T12), each queue's closed batch running now and the batches its refill makes
 * after it (src/batch-river.ts), each labelled with its forecast start; the future zone by day (F-181-T05): a date line
 * per day for a week, the future batches that start that day, its night with the hours the night queue still has free,
 * and the owner's session as a mark (proposed until kept); and the blocks open steps reach across the river. A batch click opens its steps beside the river; a step opens the task
 * panel. Past batches wait on the batch reports (F-185-T05). F-181-T07: a queue's batch kept in NERV's queue state
 * runs as it is, its done steps counted; each band's genes take their step's area colour, a waiting one hatched; in the
 * side panel each step says what runs on it (F-164-T05), the one an agent or a claim runs marked running now.
 */
@Component({
  selector: 'nerv-river',
  imports: [BxRiver],
  template: `
    <div class="rv-wrap" data-testid="wg-river">
      <p class="rv-planned" data-testid="rv-planned">{{ planned() }}</p>
      <div class="rv-tools">
        <label class="rv-field"
          >{{ t().tlQueues }}
          <select data-testid="rv-queues" [value]="'' + settings().queues" (change)="setQueues($event)">
            @for (q of [1, 2, 3, 4]; track q) {
              <option [value]="'' + q">{{ q }}</option>
            }
          </select></label
        >
        <form class="rv-find" role="search" (submit)="find($event)">
          <label class="rv-field"
            >{{ t().rvSearch }}
            <input data-testid="rv-search" type="search" name="q" [placeholder]="t().rvSearchHint" autocomplete="off"
          /></label>
          <button type="submit" class="rv-btn">{{ t().rvFind }}</button>
        </form>
      </div>
      <p class="rv-found" data-testid="rv-found" aria-live="polite">{{ found() }}</p>
      <bx-river
        class="rv-river"
        [style.--bx-river-max-height]="room() === null ? null : room() + 'px'"
        [queues]="queueNames()"
        [batches]="batches()"
        [nowLabel]="nowLabel()"
        [days]="days()"
        [blockers]="blockers()"
        [labels]="labels()"
        [(selected)]="selected"
      />
      @if (picked(); as b) {
        <aside class="rv-panel" data-testid="rv-panel" [attr.aria-label]="label(b)" [style.max-block-size.px]="room()">
          <p class="rv-panel-head">
            <strong>{{ label(b) }}</strong>
            <button type="button" class="rv-close" [attr.aria-label]="t().rvClose" (click)="selected.set(null)">
              ×
            </button>
          </p>
          <p class="rv-panel-meta">{{ meta(b) }}</p>
          <ul class="rv-steps">
            @for (s of b.steps; track s.id) {
              @let w = working().get(s.id);
              @let active = s.id === activeStep().get(b.id);
              <li>
                <button
                  type="button"
                  class="rv-step"
                  data-testid="rv-step"
                  [class.rv-step-active]="active"
                  [attr.aria-current]="active ? 'step' : null"
                  [attr.title]="w ? workingFull(w) : null"
                  (click)="stepOpen.emit(s.id)"
                >
                  <span class="rv-step-id">{{ refLabel(repos(), s.id) }}</span>
                  <span class="rv-step-title">{{ s.title }}</span>
                  <span class="rv-step-meta"
                    >{{ s.done ? t().rvStepDone : s.hours === null ? '—' : s.hours + ' h'
                    }}{{ s.next && !active ? ' · ' + t().rvNext : '' }}{{ s.verify ? ' · ' + t().rvVerify : ''
                    }}{{ s.waiting ? ' · ' + t().rvWaiting : '' }}</span
                  >
                  @if (active || w) {
                    <span class="rv-step-working">
                      @if (active) {
                        <span aria-hidden="true">▶</span> {{ t().rvActive }}
                      }
                      {{ active && w ? '·' : '' }} {{ w ? workingShort(w) : '' }}
                    </span>
                  }
                </button>
              </li>
            }
          </ul>
        </aside>
      }
    </div>
  `,
  styles: `
    .rv-wrap {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1rem;
      font-size: 0.85rem;
      color: var(--text);
      /* bx-river reads the Bricks tokens: map them to the workspace's, as the Timeline does. */
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
    }
    @media (min-width: 900px) {
      .rv-wrap:has(.rv-panel) {
        grid-template-columns: minmax(0, 1fr) 320px;
      }
    }
    .rv-river {
      min-inline-size: 0;
    }
    .rv-planned,
    .rv-tools,
    .rv-found {
      grid-column: 1 / -1;
      margin: 0;
    }
    .rv-planned,
    .rv-found {
      color: var(--muted);
    }
    .rv-found:empty {
      display: none;
    }
    .rv-tools,
    .rv-find {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      gap: 0.5rem 1rem;
    }
    .rv-field {
      display: grid;
      gap: 0.125rem;
      color: var(--muted);
    }
    .rv-field select,
    .rv-field input,
    .rv-btn {
      min-block-size: 32px;
      padding: 0 0.5rem;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
    }
    .rv-field input {
      inline-size: 12rem;
      max-inline-size: 100%;
    }
    .rv-btn {
      cursor: pointer;
    }
    .rv-field select:focus-visible,
    .rv-field input:focus-visible,
    .rv-btn:hover,
    .rv-btn:focus-visible {
      border-color: var(--accent);
    }
    @media (max-width: 640px) {
      .rv-field select,
      .rv-field input {
        font-size: 16px;
      }
    }
    /* F-181-T11: the panel stays in view beside the river, no taller than the area that scrolls it (panelMax), and its
       steps scroll inside it, the head and meta still; the list's end never scrolls the page. */
    .rv-panel {
      align-self: start;
      position: sticky;
      top: 0;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      padding: 0.75rem;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel);
    }
    .rv-panel-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
    }
    .rv-panel-meta {
      margin: 0.25rem 0 0.5rem;
      color: var(--muted);
    }
    .rv-close {
      min-inline-size: 32px;
      min-block-size: 32px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      cursor: pointer;
    }
    .rv-steps {
      display: grid;
      align-content: start;
      gap: 0.25rem;
      min-block-size: 0;
      margin: 0;
      padding: 0;
      list-style: none;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .rv-step {
      display: grid;
      inline-size: 100%;
      gap: 0.125rem;
      padding: 0.375rem 0.5rem;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .rv-step:hover,
    .rv-step:focus-visible,
    .rv-close:hover,
    .rv-close:focus-visible {
      border-color: var(--accent);
    }
    .rv-step-id {
      font-weight: 600;
    }
    .rv-step-meta {
      color: var(--muted);
    }
    .rv-step-active {
      border-color: var(--accent);
      box-shadow: inset 3px 0 0 var(--accent);
    }
    .rv-step-working {
      color: var(--accent);
    }
  `,
})
export class RiverView {
  /** Every node of the graph: the queues freeze from all of them, as F-164-T12 does. */
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  /** B-295: the projects' icons and names, so a step reads "🚦 Coordinator:B-020-T01". */
  readonly repos = input<readonly RepoName[]>([]);
  /** F-181-T07: the coding jobs, so a step a job runs on says which agent and since when (F-164-T05). */
  readonly jobs = input<readonly CodingJobSummary[]>([]);
  protected readonly refLabel = refLabel;
  /** A step in the side panel was picked: the card opens its task panel. */
  readonly stepOpen = output<string>();

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly store = inject(ForecastStore);
  private readonly session = inject(Session);
  private readonly now = Date.now();
  /** F-181-T07: each queue's batch as NERV's queue state keeps it; empty until the service answers. */
  private readonly kept = signal<ReadonlyMap<number, readonly KeptStep[]>>(new Map());

  /**
   * F-181-T11: the height of the area that scrolls the river (the Workshop view, else the window): the river's own scroll
   * area and the open batch's panel are at most that tall, so each fills the room below the header and scrolls inside.
   */
  protected readonly room = signal<number | null>(null);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      let box = this.host.nativeElement.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      const fit = () => this.room.set(Math.max(160, (box?.clientHeight ?? window.innerHeight) - 16));
      const sizes = new ResizeObserver(fit);
      sizes.observe(box ?? document.documentElement);
      fit();
      this.destroyRef.onDestroy(() => sizes.disconnect());
    });
    void this.session
      .request('live-index/queue-batches')
      .then((r) => {
        const batches = (r as { batches?: { queue: number; steps: KeptStep[] }[] }).batches ?? [];
        this.kept.set(new Map(batches.map((b) => [b.queue, b.steps])));
      })
      .catch(() => {
        /* not read: every queue's batch is frozen from the order, as before */
      });
  }
  protected readonly selected = signal<string | null>(null);

  protected readonly settings = computed(() =>
    forecastSettings(measuredSpeed(this.nodes(), this.now), this.store.saved()),
  );
  private readonly forecast = computed(() =>
    forecast(this.nodes(), this.settings(), measuredSpeed(this.nodes(), this.now), this.now),
  );
  private readonly plan = computed(() =>
    riverPlan(this.nodes(), {
      queues: this.settings().queues,
      starts: new Map(this.forecast().items.map((i) => [i.id, i.start])),
      current: this.kept(),
    }),
  );
  /** F-164-T05: what runs on each step, from evidence only. */
  protected readonly working = computed(() => {
    const now = new Date(this.now);
    const out = new Map<string, WorkingMarker>();
    for (const n of this.nodes()) {
      const w = workingMarker(n, this.jobs(), now);
      if (w) out.set(n.id, w);
    }
    return out;
  });
  /** F-181-T07: each running batch's step an agent's job or claim runs, else none. */
  protected readonly activeStep = computed(() => {
    const working = this.working();
    return new Map(
      this.plan()
        .filter((b) => b.zone === 'running')
        .flatMap((b) => {
          const s = b.steps.find((x) => !x.done && (working.get(x.id)?.source ?? 'pr') !== 'pr');
          return s ? [[b.id, s.id] as const] : [];
        }),
    );
  });
  protected workingShort(w: WorkingMarker): string {
    return workingShort(w, this.t(), this.lang.lang());
  }
  protected workingFull(w: WorkingMarker): string {
    return workingFull(w, this.t(), this.lang.lang());
  }
  private readonly areas = computed(() => areaOrder(this.nodes()));

  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private when(t: number): string {
    const d = formatDate(new Date(t).toISOString(), this.language());
    return `${d.short} ${d.time}`;
  }
  private atHour(day: string, hour: number): number {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y!, m! - 1, d!, hour).getTime();
  }

  /**
   * The queue names, which bx-river also uses as its phone tabs' ids: a non-breaking space keeps those ids valid
   * until 🧱 bricks:B-014 is released.
   */
  protected readonly queueNames = computed(() =>
    Array.from({ length: this.settings().queues }, (_, i) =>
      this.t()
        .rvQueue.replace('{n}', String(i + 1))
        .replace(/ /g, '\u00a0'),
    ),
  );
  protected readonly planned = computed(() => plannedText(this.settings().queues, this.t()));
  protected label(b: RiverPlanBatch): string {
    return `Q${b.queue}·${b.round}`;
  }
  private readonly dayPlan = computed(() =>
    riverDays(this.plan(), this.forecast(), {
      now: this.now,
      perNight: this.settings().night?.hours ?? null,
      count: DAYS,
    }),
  );
  private readonly dayOf = computed(
    () => new Map(this.dayPlan().flatMap((d) => d.batches.map((id) => [id, d.day] as const))),
  );
  protected readonly batches = computed<RiverBatch[]>(() =>
    this.plan().map((b) => ({
      id: b.id,
      label: b.start === null ? this.label(b) : `${this.label(b)} · ${this.t().rvFrom} ${this.when(b.start)}`,
      queue: this.queueNames()[b.queue - 1]!,
      zone: b.zone,
      done: b.done,
      total: b.steps.length,
      hoursLeft: b.hoursLeft,
      status: b.status,
      steps: b.steps.map((s) => ({ id: s.id, area: workGraphAreaStyle(s.area, this.areas()), waiting: s.waiting })),
      dependsOn: b.dependsOn,
      day: this.dayOf().get(b.id),
    })),
  );
  /** F-181-T09: the last search and where it found the step, null before any. */
  private readonly search = signal<{ query: string; at: RiverFound | null } | null>(null);
  protected readonly found = computed(() => {
    const s = this.search();
    if (!s) return '';
    const t = this.t();
    if (!s.at) return t.rvMissing.replace('{q}', s.query);
    const start = this.forecast().items.find((i) => i.id === s.at!.step)?.start ?? null;
    const n = s.at.batches === 1 ? t.rvBatchOne : t.rvBatches.replace('{n}', String(s.at.batches));
    return (start === null ? t.rvFoundNoDay : t.rvFound)
      .replace('{step}', refLabel(this.repos(), s.at.step))
      .replace('{h}', String(Math.round(s.at.hours)))
      .replace('{n}', n)
      .replace('{day}', start === null ? '' : dayLabel(isoDay(start), this.language()));
  });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected find(e: Event): void {
    e.preventDefault();
    const query = String(new FormData(e.target as HTMLFormElement).get('q') ?? '').trim();
    if (!query) return;
    const at = riverFind(this.plan(), query);
    this.search.set({ query, at });
    if (!at) return;
    this.selected.set(at.batch);
    setTimeout(() =>
      this.host.nativeElement
        .querySelector(`[data-batch-id="${CSS.escape(at.batch)}"]`)
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }
  /** F-181-T09: the what-if queue count is the Timeline's setting: changing it here re-plans both. */
  protected setQueues(e: Event): void {
    const v = Number((e.target as HTMLSelectElement).value);
    if (Number.isFinite(v) && v > 0) this.store.keep({ ...this.store.saved(), queues: v });
  }
  protected readonly picked = computed(() => this.plan().find((b) => b.id === this.selected()) ?? null);
  protected meta(b: RiverPlanBatch): string {
    const t = this.t();
    const parts = [
      this.queueNames()[b.queue - 1]!,
      t.rvSteps.replace('{n}', String(b.steps.length)),
      t.rvDoneOf.replace('{n}', String(b.done)).replace('{total}', String(b.steps.length)),
      `${b.hoursLeft} ${t.rvHoursLeft}`,
    ];
    if (b.start !== null) parts.push(`${t.rvFrom} ${this.when(b.start)}`);
    return parts.join(' · ');
  }

  protected readonly nowLabel = computed(
    () => `${this.t().rvNow} ${formatDate(new Date(this.now).toISOString(), this.language()).time}`,
  );

  protected readonly days = computed<RiverDay[]>(() => {
    const t = this.t();
    const time = (day: string, hour: number) =>
      formatDate(new Date(this.atHour(day, hour)).toISOString(), this.language()).time;
    return this.dayPlan().map((d) => ({
      id: d.day,
      label: dayLabel(d.day, this.language()),
      night: d.night
        ? {
            label: `${t.rvNight} ${time(d.day, NIGHT_HOUR)}`,
            planned: true,
            free: t.rvFree.replace('{n}', String(d.night.free)),
          }
        : undefined,
      marks: d.session
        ? [
            {
              id: 'session-' + d.day,
              label:
                `${t.rvSession} ${time(d.day, SESSION_HOUR)} · ${d.session.minutes} min` +
                (d.session.confirmed ? '' : ` (${t.rvUnplanned})`),
            },
          ]
        : [],
    }));
  });

  protected readonly blockers = computed(() =>
    // B-293-T01: a wait (an owner step, a blocked record) reads in neutral tones; a broken reference is a problem.
    riverBlocks(this.nodes()).map((b) => ({
      id: `${b.kind} ${b.id}`,
      text: blockText(this.t(), b),
      kind: b.kind === 'owner' || b.kind === 'record-blocked' ? ('wait' as const) : ('problem' as const),
    })),
  );

  protected readonly labels = computed(() => {
    const t = this.t();
    return {
      past: t.rvPast,
      running: t.rvRunning,
      queued: t.rvQueued,
      future: t.rvFuture,
      queues: t.rvQueues,
      blocked: t.rvBlocked,
      planned: t.rvPlanned,
      unplanned: t.rvUnplanned,
      zoom: t.rvZoom,
      zoomIn: t.rvZoomIn,
      zoomOut: t.rvZoomOut,
      hours: t.rvHours,
      day: t.rvDay,
      week: t.rvWeek,
      genes: t.rvGenes,
      status: { running: t.rvRunning, waiting: t.rvWaiting, done: t.rvDone, blocked: t.rvBlocked },
      done: t.rvDone,
      hoursLeft: t.rvHoursLeft,
    };
  });
}
