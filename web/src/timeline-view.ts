import { Component, computed, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import {
  BxCalendar,
  BxGantt,
  type CalendarNightSlot,
  type CalendarSession,
  type CalendarView,
  type GanttItem,
  type GanttMarker,
  type GanttZoom,
} from '@voidbrain/bricks/components';
import { PROVIDERS, type Provider } from '../../src/provider-allowance.ts';
import {
  allowanceText,
  forecast,
  forecastSettings,
  goalLanding,
  isoDay,
  ownerSessions,
  SESSION_HOUR,
  type ForecastSettings,
} from '../../src/forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import { planVersusActual, type Baseline, type BaselineSummary, type GroupDrift } from '../../src/forecast-baseline.ts';
import { BxDataTable, type TableCellActionEvent, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Session } from './session.ts';
import { formatDate } from '../../src/dates.ts';
import { basisText, ForecastStore, plannedText } from './forecast-store.ts';
import { Language } from './language.ts';
import { calendarMarks } from '../../src/availability.ts';
import { FastestOrderPanel } from './fastest-order-panel.ts';
import { GroupPanel } from './group-panel.ts';
import { QueueForm } from './queue-form.ts';
import { groupItems, nightGroup, sessionGroup, type StepGroup } from '../../src/step-groups.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { workingMarker, type WorkingMarker } from '../../src/working-marker.ts';

/**
 * F-170-T02: the Timeline view of the Workshop's Steps tab: the forecast of every shown open step as a bar (bx-gantt),
 * rows grouped by area in the solution order with the Now lane first, each landing as a range. Queues and agent hours
 * per day are editable as a what-if: the new last landing shows beside the current one and nothing changes until
 * Save. Settings are kept on this device.
 */
/** F-170-T30: a session's start and end (HH:MM) from its start and its minutes. */
function sessionTime(start: string, minutes: number): { start: string; end: string } {
  const [h, m] = start.split(':').map(Number);
  const end = (h! * 60 + m! + minutes) % 1440;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { start, end: `${pad(Math.floor(end / 60))}:${pad(end % 60)}` };
}

@Component({
  selector: 'nerv-timeline',
  imports: [BxGantt, BxCalendar, BxDataTable, FastestOrderPanel, GroupPanel, QueueForm],
  template: `
    <div class="tl" data-testid="wg-timeline">
      <p class="tl-bar tl-settings">
        <label
          >{{ t().tlQueues }}
          <select data-testid="tl-queues" [value]="'' + draft().queues" (change)="set('queues', $event)">
            @for (q of queueChoices(); track q) {
              <option [value]="'' + q" [selected]="q === draft().queues">{{ q }}</option>
            }
          </select></label
        >
        <nerv-queue-form [today]="today" />
        <label
          >{{ t().tlHours }}
          <input
            data-testid="tl-hours"
            type="number"
            min="0.5"
            max="24"
            step="0.5"
            [value]="draft().hoursPerDay"
            (change)="set('hoursPerDay', $event)"
        /></label>
        @for (q of queueList(); track q) {
          <label
            >{{ t().tlProvider.replace('{n}', '' + q) }}
            <select [attr.data-testid]="'tl-provider-' + q" (change)="setProvider(q, $event)">
              <option value="" [selected]="!providerOf(q)">{{ t().tlProviderNone }}</option>
              @for (p of providers; track p) {
                <option [value]="p" [selected]="providerOf(q) === p">{{ p }}</option>
              }
            </select></label
          >
        }
        <label
          ><input type="checkbox" data-testid="tl-upgrade" [checked]="!!draft().upgrade" (change)="toggleUpgrade($event)" />
          {{ t().tlUpgrade }}</label
        >
        @if (draft().upgrade; as u) {
          <label
            >{{ t().tlUpgradeProvider }}
            <select data-testid="tl-upgrade-provider" (change)="setUpgrade('provider', $event)">
              @for (p of providers; track p) {
                <option [value]="p" [selected]="u.provider === p">{{ p }}</option>
              }
            </select></label
          >
          <label
            >{{ t().tlUpgradeFactor }}
            <input
              data-testid="tl-upgrade-factor"
              type="number"
              min="1.1"
              max="20"
              step="0.5"
              [value]="u.factor"
              (change)="setUpgrade('factor', $event)"
          /></label>
          <label
            >{{ t().tlUpgradeFrom }}
            <input data-testid="tl-upgrade-from" type="date" [value]="u.from" (change)="setUpgrade('from', $event)"
          /></label>
          <label
            >{{ t().tlUpgradeWeeks }}
            <input
              data-testid="tl-upgrade-weeks"
              type="number"
              min="1"
              max="52"
              step="1"
              [value]="u.weeks"
              (change)="setUpgrade('weeks', $event)"
          /></label>
        }
        <label
          >{{ t().wgMatrixRows }}
          <select data-testid="tl-rows" [value]="rowsBy()" (change)="onRows($event)">
            <option value="area">{{ t().wgByArea }}</option>
            <option value="queue">{{ t().wgFilterQueue }}</option>
          </select></label
        >
        <span class="meta" data-testid="tl-speed">{{ speedText() }}</span>
        <span class="meta" data-testid="tl-planned">{{ planned() }}</span>
        @if (allowance()) {
          <span class="meta" data-testid="tl-allowance">{{ allowance() }}</span>
        }
      </p>
      <p class="tl-sum" role="status" data-testid="tl-summary">
        {{ t().tlLast }} <b>{{ day(current().last) }}</b>
        @if (changed()) {
          · {{ t().tlWhatIf }} <b data-testid="tl-whatif">{{ day(whatIf().last) }}</b>
          <button type="button" class="btn" data-testid="tl-save" (click)="save()">{{ t().tlSave }}</button>
          <button type="button" class="btn" (click)="reset()">{{ t().tlReset }}</button>
        }
        @if (store.unsaved()) {
          · <span data-testid="tl-unsaved">{{ t().tlUnsaved }}</span>
        }
      </p>
      <details class="tl-sec" data-testid="tl-sec-forecast" open>
        <summary class="tl-h">{{ t().tlLabel }}</summary>
        <!-- The section's title once (the Gantt draws none), every forecast control in the Gantt's bar, and the
             page the only vertical scroll (the Gantt scrolls sideways). -->
        <bx-gantt
          [label]="t().tlLabel"
          [showTitle]="false"
          [items]="items()"
          [markers]="markers()"
          [emptyText]="t().tlEmpty"
          [endLabel]="t().tlEnds"
          [locale]="locale()"
          [(zoom)]="zoom"
        >
          <nerv-fastest-order
            bx-gantt-actions
            [nodes]="allNodes()"
            [settings]="settings()"
            [speed]="speed()"
            [goal]="goal()"
          />
        </bx-gantt>
      </details>
      <details class="tl-sec" data-testid="tl-sec-calendar" open>
      <summary class="tl-h">{{ t().tlCalendar }}</summary>
      <p class="tl-bar">
        <label
          ><input type="checkbox" data-testid="tl-night" [checked]="!!draft().night" (change)="toggleNight($event)" />
          {{ t().tlNight }}</label
        >
        @if (draft().night; as n) {
          <label
            >{{ t().tlNightHours }}
            <input
              data-testid="tl-night-hours"
              type="number"
              min="0.5"
              max="10"
              step="0.5"
              [value]="n.hours"
              (change)="setNight('hours', $event)"
          /></label>
          <label
            >{{ t().tlNightModel }}
            <input data-testid="tl-night-model" class="wide" [value]="n.model" (change)="setNight('model', $event)"
          /></label>
        }
      </p>
      <fieldset class="tl-week" data-testid="tl-weekly-off">
        <legend>{{ t().tlWeeklyOff }}</legend>
        @for (d of weekdays(); track d.day) {
          <label
            ><input type="checkbox" [checked]="d.off" (change)="toggleWeekday(d.day)" />
            {{ d.name }}</label
          >
        }
      </fieldset>
      <label class="tl-planner"
        ><input type="checkbox" data-testid="tl-planner" [checked]="planner()" (change)="planner.set(!planner())" />
        {{ t().tlPlanner }}</label
      >
      <bx-calendar
        [label]="t().tlCalendarLabel"
        [anchorDate]="today"
        [(view)]="calView"
        [planner]="planner()"
        [sessions]="calSessions()"
        [nightSlots]="calNights()"
        [marks]="calMarks()"
        [markLabels]="markLabels()"
        [weekdayNames]="weekdayNames()"
        [moveHint]="t().tlMoveHint"
        (sessionMove)="move($event)"
        (sessionSelect)="groupId.set($event.id)"
        (nightSelect)="groupId.set($event.id)"
        (itemSelect)="stepOpen.emit($event)"
        (dayToggle)="store.toggleDay($event.date, $event.kind)"
      />
      @if (openGroup(); as g) {
        <nerv-group-panel
          class="tl-group"
          [group]="g"
          [repos]="repos()"
          [working]="working()"
          (stepOpen)="stepOpen.emit($event)"
          (closed)="groupId.set(null)"
        />
      }
      <p class="meta" data-testid="tl-cal-hint">{{ t().tlMoveHint }}</p>
      <p class="meta" data-testid="tl-cal-basis">{{ basisText() }}</p>
      @if (sessionPaste().length) {
        <section class="tl-paste" data-testid="tl-cal-paste" [attr.aria-label]="t().tlPasteHeading">
          <h3 class="tl-h">{{ t().tlPasteHeading }}</h3>
          @for (s of sessionPaste(); track s.day + s.time) {
            <p class="tl-bar"><strong>{{ s.when }}</strong></p>
            @for (step of s.steps; track step.id) {
              <p class="meta">{{ step.line }} · {{ t().agPaste }}</p>
              @for (p of step.paste; track p) {
                <code class="tl-paste-code">{{ p }}</code>
              }
            }
          }
        </section>
      }
      </details>
      <details class="tl-sec" data-testid="tl-sec-unscheduled" open>
      <summary class="tl-h">{{ t().tlUnscheduled }} ({{ unscheduled().length }})</summary>
      @if (unscheduled().length) {
        <p class="tl-bar">
          <label
            >{{ t().tlKeepTime }}
            <input
              type="time"
              data-testid="tl-keep-time"
              [value]="keepTime()"
              (change)="keepTime.set($any($event.target).value || defaultTime)"
          /></label>
        </p>
        <bx-data-table
          data-testid="tl-unscheduled"
          [label]="t().tlUnscheduled"
          [columns]="unscheduledColumns()"
          [rows]="unscheduledRows()"
          [rowPanel]="narrow() ? unscheduledPanel : null"
          [(panelOpen)]="unscheduledOpen"
          (cellAction)="unscheduledAction($event)"
        />
      } @else {
        <p class="meta" data-testid="tl-unscheduled">{{ t().tlAllScheduled }}</p>
      }
      <ng-template #unscheduledPanel let-row>
        @if (unscheduledById().get(row.id); as u) {
          <p class="tl-bar">
            <span>{{ t().tlPvaRepo }}: {{ u.project }}</span>
            <span>{{ t().tlColHours }}: {{ u.hours }}</span>
            <button type="button" class="btn" (click)="confirm([u.id], u.day)">{{ t().tlKeep }}</button>
          </p>
        }
      </ng-template>
      </details>
      <details class="tl-sec" data-testid="tl-sec-baseline" open>
        <summary class="tl-h">{{ t().tlPva }}</summary>
        <p class="tl-bar">
          <button type="button" class="btn" data-testid="tl-save-baseline" (click)="saveBaseline()">
            {{ t().tlSaveBaseline }}
          </button>
          @if (baselines().length) {
            <label
              >{{ t().tlBaseline }}
              <select data-testid="tl-baseline" [value]="'' + (chosen() ?? '')" (change)="choose($event)">
                @for (b of baselines(); track b.id) {
                  <option [value]="'' + b.id">{{ baselineName(b) }}</option>
                }
              </select></label
            >
          }
          <span class="meta" role="status" data-testid="tl-baseline-note">{{ baselineNote() }}</span>
        </p>
        @if (pva(); as p) {
          <bx-data-table data-testid="tl-pva-goal" [label]="t().tlPvaByGoal" [columns]="groupColumns(t().tlPvaGoal)" [rows]="groupRows(p.byGoal, true)" />
          <bx-data-table data-testid="tl-pva-repo" [label]="t().tlPvaByRepo" [columns]="groupColumns(t().tlPvaRepo)" [rows]="groupRows(p.byRepo, false)" />
          <bx-data-table data-testid="tl-pva-steps" [label]="t().tlPvaBySteps" [columns]="stepColumns()" [rows]="stepRows()" />
        } @else if (!baselines().length) {
          <p class="meta">{{ t().tlNoBaseline }}</p>
        }
      </details>
      <p class="meta small">{{ t().tlLegend }}</p>
    </div>
  `,
  styles: `
    /* bx-gantt reads the Bricks tokens: map them to the workspace's (as the Summary's charts do). */
    .tl {
      padding: 8px;
      font-size: 0.85rem;
      color: var(--text);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      /* text on the ok, warn and danger bars: dark on the dark themes' bright status colours, light on the light theme's */
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
    }
    .tl-group {
      max-block-size: 60vh;
      margin-block: 8px;
    }
    .tl-paste-code {
      display: block;
      margin-block-end: 4px;
      overflow-wrap: anywhere;
    }
    .tl-bar,
    .tl-sum {
      display: flex;
      gap: 12px;
      align-items: center;
      flex-wrap: wrap;
      margin: 0 0 8px;
    }
    /* The settings as one row of labelled fields, each label over its field, token gaps. */
    .tl-settings {
      gap: var(--bx-space-2) var(--bx-space-4);
      align-items: end;
    }
    .tl-settings label {
      display: grid;
      gap: var(--bx-space-1);
      color: var(--muted);
    }
    .tl-settings label :is(select, input) {
      margin-left: 0;
    }
    .meta {
      color: var(--muted);
    }
    .small {
      font-size: 0.8rem;
    }
    select,
    input {
      margin-left: 6px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 4px;
    }
    input {
      width: 4.5em;
    }
    input.wide {
      width: 9em;
    }
    input[type='checkbox'] {
      width: auto;
    }
    .tl-week {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      margin: 0 0 8px;
      padding: 4px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
    }
    .tl-week legend {
      color: var(--muted);
    }
    .tl-h {
      font-size: 0.9rem;
      font-weight: 600;
      margin: 16px 0 8px;
      cursor: pointer;
    }
    bx-gantt {
      --bx-gantt-max-height: none;
    }
    .btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .btn:hover,
    .btn:focus-visible {
      border-color: var(--accent);
    }
    /* Plan versus actual on the workspace tokens, as the Summary's tables. */
    bx-data-table {
      display: block;
      position: relative;
      margin-bottom: 8px;
      --bx-data-table-bg: var(--panel2);
      --bx-data-table-fg: var(--text);
      --bx-data-table-border: var(--border);
      --bx-data-table-header-fg: var(--muted);
      --bx-data-table-sort: var(--accent);
      --bx-data-table-padding: 4px 8px;
    }
  `,
})
export class TimelineView {
  /** The steps the Workshop shows (its search and filters applied). */
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  /** Every node of the graph: the speed is measured on all of them. */
  readonly allNodes = input.required<readonly WorkGraphNode[]>();
  /** F-170-T04: the graph's goal, so a baseline and plan versus actual can group by it. */
  readonly goal = input<WorkGraphGoal | null>(null);
  /** F-170-T21: the projects' icons and names, for Not scheduled's Project column. */
  readonly repos = input<readonly RepoName[]>([]);
  /** F-181-T10: the coding jobs, so the group panel says what runs on each step (F-164-T05). */
  readonly jobs = input<readonly CodingJobSummary[]>([]);
  /** F-170-T21: a step's ID was pressed in Not scheduled: the Workshop opens its task panel. */
  readonly stepOpen = output<string>();
  /** F-170-T21: a phone keeps three columns of Not scheduled and folds the rest into the row's panel. */
  protected readonly narrow = signal(typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches);
  private readonly narrowWatch = (() => {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const onChange = () => this.narrow.set(media.matches);
    media.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));
  })();
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  /** F-170-T09: the locale bx-gantt writes a folded area's end date in. */
  protected readonly locale = computed(() => (this.lang.lang() === 'it' ? 'it-IT' : 'en-GB'));
  protected readonly zoom = signal<GanttZoom>('month');
  private readonly now = Date.now();

  protected readonly speed = computed(() => this.store.speed(this.allNodes(), this.now));
  /** F-170-T17: the saved settings, shared with Your turn. */
  protected readonly store = inject(ForecastStore);
  protected readonly settings = computed(() => forecastSettings(this.speed(), this.store.saved()));
  private readonly edits = signal<Partial<ForecastSettings>>({});
  /** The settings with the unsaved what-if edits. */
  protected readonly draft = computed<ForecastSettings>(() => ({ ...this.settings(), ...this.edits() }));
  /** F-185-T10: the queues in parallel to pick from, at least four, more when + Queue added them. */
  protected readonly queueChoices = computed(() =>
    Array.from({ length: Math.max(4, this.draft().queues) }, (_, i) => i + 1),
  );
  protected readonly changed = computed(() => Object.keys(this.edits()).length > 0);

  protected readonly current = computed(() => forecast(this.nodes(), this.settings(), this.speed(), this.now));
  protected readonly whatIf = computed(() => forecast(this.nodes(), this.draft(), this.speed(), this.now));

  protected readonly items = computed<GanttItem[]>(() => {
    const t = this.t();
    const f = this.changed() ? this.whatIf() : this.current();
    // F-185-T06: by queue, a row per queue the forecast runs, the owner's sessions first and the night last.
    const byQueue = this.rowsBy() === 'queue';
    const groupOf = (i: (typeof f.items)[number]) =>
      byQueue
        ? i.lane === 'owner'
          ? t.tlRowYou
          : i.queue === -1
            ? t.rvNight
            : t.rvQueue.replace('{n}', String(i.queue))
        : i.pinned
          ? t.tlNow
          : i.area;
    const rank = (i: (typeof f.items)[number]) =>
      byQueue ? (i.lane === 'owner' ? 0 : i.queue === -1 ? 1e6 : i.queue) : i.pinned ? -1 : (i.areaRank ?? 1e6);
    return [...f.items]
      .sort((a, b) => rank(a) - rank(b) || a.start - b.start)
      .map((i) => {
        const lo = this.day(i.end);
        const hi = this.day(i.endHigh);
        const lands = (i.atLeast ? t.tlAtLeast + ' ' : '') + (lo === hi ? lo : `${lo}–${hi}`);
        const who = i.lane === 'owner' ? t.tlYou : i.queue === -1 ? t.tlNightQ : `Q${i.queue}`;
        return {
          id: i.id,
          label: `${i.id} · ${i.title} · ${who} · ${lands}`,
          group: groupOf(i),
          start: isoDay(i.start),
          end: isoDay(i.endHigh),
          tone: i.lane === 'owner' ? 'warn' : i.critical ? 'danger' : i.atLeast ? 'neutral' : 'accent',
        };
      });
  });

  /** F-185-T06: the forecast's rows by area (the default) or by queue. */
  protected readonly rowsBy = signal<'area' | 'queue'>('area');
  protected onRows(e: Event): void {
    this.rowsBy.set((e.target as HTMLSelectElement).value === 'queue' ? 'queue' : 'area');
  }

  /** F-170-T09: the goal as a marker at its forecast landing. */
  protected readonly markers = computed<GanttMarker[]>(() => {
    const g = this.goal();
    const at = goalLanding(this.changed() ? this.whatIf() : this.current(), g);
    return g && at !== null
      ? [{ id: 'goal', label: `${this.t().tlGoal}: ${g.title}`, date: isoDay(at), kind: 'goal' }]
      : [];
  });

  /** B-283: the queues and hours a day the forecast uses, and where the hours come from (Timeline and Calendar). */
  protected readonly basisText = computed(() => basisText(this.speed(), this.draft(), this.t()));
  protected readonly planned = computed(() => plannedText(this.draft().queues, this.t()));
  /** F-170-T25: each named queue's provider allowance, or that it is unknown and the queue keeps hours a day. */
  protected readonly allowance = computed(() => allowanceText(this.speed(), this.draft(), this.now, this.t()));
  protected readonly providers = PROVIDERS;
  protected readonly queueList = computed(() => Array.from({ length: this.draft().queues }, (_, i) => i + 1));
  protected providerOf(q: number): Provider | null {
    return this.draft().providers?.[q - 1] ?? null;
  }

  protected readonly speedText = computed(() => {
    const s = this.speed();
    const t = this.t();
    const ratios =
      s.samples >= 5
        ? `${t.tlRatio} ×${s.medianRatio.toFixed(2)}–×${s.highRatio.toFixed(2)} (${s.samples})`
        : `${t.tlRatio} ×1–×1.5 (${t.tlFewSamples})`;
    return `${this.basisText()} · ${ratios}`;
  });

  protected day(t: number | null): string {
    return t === null ? '—' : formatDate(isoDay(t), this.lang.lang() === 'it' ? 'it' : 'en').short;
  }

  protected readonly today = isoDay(Date.now());
  protected readonly calView = signal<CalendarView>('week');
  /** F-181-T13: the calendar keeps its hour grid; this switches it to the day-cell look the river's plan uses. */
  protected readonly planner = signal(false);
  private readonly shownForecast = computed(() => (this.changed() ? this.whatIf() : this.current()));
  private readonly titles = computed(() => new Map(this.nodes().map((n) => [n.id, n.title])));
  private readonly line = (id: string) => `${id} · ${this.titles().get(id) ?? ''}`;
  /** The owner's sessions: proposed by the forecast until the owner keeps or moves them. */
  protected readonly calSessions = computed<CalendarSession[]>(() =>
    this.shownForecast().sessions.map((s) => ({
      id: 'session-' + s.day + (s.time ? 'T' + s.time : ''),
      date: s.day,
      // F-170-T16: the session is a container card (its kind, time and length); each step is a card of its own,
      // named by its own button. F-170-T30: a session kept at another time than 19:00 says it.
      label: `${s.confirmed ? this.t().tlSession : this.t().tlProposedSession}${s.time ? ' ' + s.time : ''} · ${s.minutes} min`,
      items: groupItems(s.items, this.allNodes(), this.repos()),
      // F-170-T30: drawn at its start, 19:00 or the kept time, for its minutes.
      time: sessionTime(s.time ?? this.defaultTime, s.minutes),
    })),
  );
  protected readonly calNights = computed<CalendarNightSlot[]>(() =>
    this.shownForecast().nights.map((n) => ({
      id: 'night-' + n.day,
      date: n.day,
      items: groupItems(n.items, this.allNodes(), this.repos()),
      hours: n.hours,
      model: this.draft().night?.model ?? '',
    })),
  );
  /** F-181-T10: the session or night picked on the calendar, by the calendar's id; its group panel opens under it. */
  protected readonly groupId = signal<string | null>(null);
  protected readonly openGroup = computed<StepGroup | null>(() => {
    const id = this.groupId();
    if (!id) return null;
    const f = this.shownForecast();
    const nodes = this.allNodes();
    return (
      [...f.sessions.map((s) => sessionGroup(s, nodes)), ...f.nights.map((n) => nightGroup(n, nodes))].find(
        (g) => g.id === id,
      ) ?? null
    );
  });
  /** F-164-T05: what runs on each step, from evidence only. */
  protected readonly working = computed(() => {
    const now = new Date(this.now);
    const out = new Map<string, WorkingMarker>();
    for (const n of this.allNodes()) {
      const w = workingMarker(n, this.jobs(), now);
      if (w) out.set(n.id, w);
    }
    return out;
  });
  /** The owner's steps with no session the owner kept: the forecast only proposes one (F-170-T17: Your turn's list). */
  protected readonly unscheduled = computed(() => {
    const sessions = ownerSessions(this.shownForecast(), this.settings().confirmed);
    const repoOf = new Map(this.allNodes().map((n) => [n.id, n.repo]));
    return this.shownForecast()
      .items.filter((i) => i.lane === 'owner' && !sessions.get(i.id)?.kept)
      .map((i) => {
        const r = this.repos().find((x) => x.id === repoOf.get(i.id));
        const minutes = Math.max(1, Math.round((i.end - i.start) / 60_000));
        return {
          id: i.id,
          title: i.title,
          day: sessions.get(i.id)?.day ?? isoDay(i.start),
          missed: sessions.get(i.id)?.missed ?? null,
          project: r?.emoji ? `${r.emoji} ${r.label}` : repoMark(this.repos(), repoOf.get(i.id) ?? '').name,
          hours: `${Math.round((minutes / 60) * 100) / 100} h`,
        };
      });
  });

  /**
   * F-170-T21: Not scheduled as a table, one row per step: Project, Step (opens the task panel), Title, Hours, Proposed
   * and Keep; on a phone Title (it opens the row's panel with the rest), Step and Proposed.
   */
  protected readonly unscheduledColumns = computed((): TableColumn[] => {
    const t = this.t();
    const step = { id: 'step', label: t.tlPvaStep };
    const title = { id: 'title', label: t.tlColTitle, wrap: true };
    // F-170-T26: Proposed sorts by the ISO day (the row's sort value), not by its words.
    const proposed = { id: 'proposed', label: t.tlColProposed, sortable: true };
    return this.narrow()
      ? [title, step, proposed]
      : [
          { id: 'project', label: t.tlPvaRepo },
          step,
          title,
          { id: 'hours', label: t.tlColHours, sortable: true, align: 'end' },
          proposed,
          { id: 'keep', label: t.tlColSession },
        ];
  });
  protected readonly unscheduledRows = computed((): TableRow[] =>
    this.unscheduled().map((u) => ({
      id: u.id,
      expandable: this.narrow(),
      sort: { proposed: u.day },
      cells: {
        project: u.project,
        step: { kind: 'actions', actions: [{ id: 'open', label: u.id.slice(u.id.indexOf(':') + 1) }] },
        title: u.title,
        hours: u.hours,
        // B-269: a kept session that passed with the step open reads Missed, with an icon, before the new day.
        proposed: u.missed
          ? `⚠ ${this.t().wgTurnMissed} ${this.dayText(u.missed)} · ${this.dayText(u.day)}`
          : this.dayText(u.day),
        keep: { kind: 'actions', actions: [{ id: 'keep', label: this.t().tlKeep, tone: 'accent' }] },
      },
    })),
  );
  protected readonly unscheduledById = computed(() => new Map(this.unscheduled().map((u) => [u.id, u])));
  protected readonly unscheduledOpen = signal<{ rowId: string; columnId: string | null } | null>(null);
  protected unscheduledAction(e: TableCellActionEvent): void {
    if (e.actionId === 'open') this.stepOpen.emit(e.rowId);
    const u = this.unscheduledById().get(e.rowId);
    if (e.actionId === 'keep' && u) this.confirm([u.id], u.day);
  }

  protected dayText(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return this.day(new Date(y!, m! - 1, d!).getTime());
  }

  /** A session moved on the calendar: each of its steps is placed on that day (kept at once, not a what-if). */
  /** A session moved on the calendar: its steps are kept on that day, and the evening it left stays empty (F-186-T02). */
  protected move(e: { id: string; date: string }): void {
    const [from, time] = e.id.replace(/^session-/, '').split('T');
    const session = this.shownForecast().sessions.find((s) => s.day === from && s.time === time);
    // F-170-T30: a session kept at its own time keeps it, and leaves no evening empty.
    if (session) this.store.confirm(session.items, e.date, time ? undefined : from, time);
  }

  /** F-186-T02: days off and holidays on the calendar, from a week before this month to six weeks on. */
  protected readonly calMarks = computed(() => {
    const first = new Date(this.today.slice(0, 8) + '01T00:00:00Z').getTime();
    const day = (t: number) => new Date(t).toISOString().slice(0, 10);
    return calendarMarks(
      this.store.saved(),
      day(first - 7 * 86_400_000),
      day(first + 42 * 86_400_000),
      this.lang.lang() === 'it' ? 'it' : 'en',
    );
  });
  protected readonly markLabels = computed(() => ({
    off: this.t().tlOff,
    holiday: this.t().tlHoliday,
    mark: this.t().tlMark,
  }));
  /** F-186-T02: the weekly pattern, Monday first, each weekday with its name and whether its evening is off. */
  protected readonly weekdays = computed(() => {
    const off = this.store.saved().weeklyOff ?? [];
    return [1, 2, 3, 4, 5, 6, 0].map((day) => ({
      day,
      name: this.t().tlWeekdays.split(',')[(day + 6) % 7]!,
      off: off.includes(day),
    }));
  });
  protected toggleWeekday(day: number): void {
    const off = this.store.saved().weeklyOff ?? [];
    const next = off.includes(day) ? off.filter((d) => d !== day) : [...off, day];
    if (next.length <= 6) this.store.setWeeklyOff(next);
  }

  /** F-170-T30: the time of day Keep gives the step's session; the evening session by default. */
  protected readonly defaultTime = `${String(SESSION_HOUR).padStart(2, '0')}:00`;
  protected readonly keepTime = signal(this.defaultTime);

  protected confirm(ids: readonly string[], day: string): void {
    this.store.confirm(ids, day, undefined, this.keepTime());
  }

  protected toggleNight(e: Event): void {
    const on = (e.target as HTMLInputElement).checked;
    this.edit({ night: on ? { hours: 6, model: 'local' } : null });
  }

  protected setNight(key: 'hours' | 'model', e: Event): void {
    const night = this.draft().night;
    if (!night) return;
    const raw = (e.target as HTMLInputElement).value;
    if (key === 'hours') {
      const v = Number(raw);
      if (!Number.isFinite(v) || v <= 0) return;
      this.edit({ night: { ...night, hours: v } });
    } else this.edit({ night: { ...night, model: raw.trim().slice(0, 60) || 'local' } });
  }

  private edit(part: Partial<ForecastSettings>): void {
    const next = { ...this.edits(), ...part };
    for (const k of Object.keys(part) as (keyof ForecastSettings)[])
      if (JSON.stringify(next[k] ?? null) === JSON.stringify(this.settings()[k] ?? null)) delete next[k];
    this.edits.set(next);
  }

  /** F-170-T25: a queue names its provider (or none): a what-if until Save, like the other settings. */
  protected setProvider(q: number, e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    const next = Array.from({ length: Math.max(q, this.draft().providers?.length ?? 0) }, (_, i) =>
      i === q - 1 ? (PROVIDERS.find((p) => p === v) ?? null) : (this.draft().providers?.[i] ?? null),
    );
    while (next.length && next[next.length - 1] === null) next.pop();
    this.edit({ providers: next });
  }

  /** F-170-T25: a plan upgrade: twice the first named provider's allowance for 4 weeks from today, to adjust. */
  protected toggleUpgrade(e: Event): void {
    const on = (e.target as HTMLInputElement).checked;
    const provider = this.draft().providers?.find((p) => p !== null) ?? 'claude';
    this.edit({ upgrade: on ? { provider, factor: 2, from: this.today, weeks: 4 } : null });
  }

  protected setUpgrade(key: 'provider' | 'factor' | 'from' | 'weeks', e: Event): void {
    const u = this.draft().upgrade;
    if (!u) return;
    const raw = (e.target as HTMLInputElement | HTMLSelectElement).value;
    if (key === 'provider') {
      const p = PROVIDERS.find((x) => x === raw);
      if (p) this.edit({ upgrade: { ...u, provider: p } });
    } else if (key === 'from') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) this.edit({ upgrade: { ...u, from: raw } });
    } else {
      const v = Number(raw);
      const ok = key === 'factor' ? v >= 1.1 && v <= 20 : Number.isInteger(v) && v >= 1 && v <= 52;
      if (ok) this.edit({ upgrade: { ...u, [key]: v } });
    }
  }

  protected set(key: 'queues' | 'hoursPerDay', e: Event): void {
    const v = Number((e.target as HTMLInputElement | HTMLSelectElement).value);
    if (Number.isFinite(v) && v > 0) this.edit({ [key]: v });
  }

  protected save(): void {
    this.store.keep({ ...this.store.saved(), ...this.edits() });
    this.edits.set({});
  }

  protected reset(): void {
    this.edits.set({});
  }

  /** F-170-T04: the saved baselines, newest first, the chosen one (the newest by default) and its comparison. */
  private readonly session = inject(Session);
  /** F-170-T10: each owner step's text to paste (its acceptance's code spans), from the agenda's to-dos. */
  private readonly pasteById = signal(new Map<string, readonly string[]>());
  protected readonly weekdayNames = computed(() => this.t().tlWeekdays.split(','));
  /** F-170-T10: the shown sessions that have something to paste, each step with its text. */
  protected readonly sessionPaste = computed(() =>
    this.shownForecast()
      .sessions.map((s) => ({
        day: s.day,
        time: s.time ?? '',
        when: `${this.dayText(s.day)}${s.time ? ' ' + s.time : ''}`,
        steps: s.items
          .map((id) => ({ id, line: this.line(id), paste: this.pasteById().get(id) ?? [] }))
          .filter((x) => x.paste.length),
      }))
      .filter((s) => s.steps.length),
  );
  protected readonly baselines = signal<BaselineSummary[]>([]);
  protected readonly chosen = signal<number | null>(null);
  private readonly baseline = signal<Baseline | null>(null);
  protected readonly baselineNote = signal('');
  protected readonly pva = computed(() => {
    const b = this.baseline();
    return b ? planVersusActual(b, this.allNodes()) : null;
  });

  constructor() {
    effect(() => {
      this.store.baselinesSaved();
      void this.readBaselines();
    });
    void this.readPaste();
  }

  /** F-170-T10: the agenda's owner to-dos with their text to paste; nothing shown when it cannot be read. */
  private async readPaste(): Promise<void> {
    try {
      const r = (await this.session.request('agenda')) as { agenda?: { todo?: { id: string; paste: string[] }[] } };
      this.pasteById.set(new Map((r.agenda?.todo ?? []).map((s) => [s.id, s.paste])));
    } catch {
      /* not read: the sessions show no text to paste */
    }
  }

  private async readBaselines(): Promise<void> {
    try {
      const r = (await this.session.request('live-index/baselines')) as { baselines: BaselineSummary[] };
      this.baselines.set(r.baselines);
      const keep = r.baselines.some((b) => b.id === this.chosen());
      await this.readBaseline(keep ? this.chosen() : (r.baselines[0]?.id ?? null));
    } catch {
      this.baselineNote.set(this.t().tlBaselineUnread);
    }
  }

  private async readBaseline(id: number | null): Promise<void> {
    this.chosen.set(id);
    if (id === null) return this.baseline.set(null);
    const r = (await this.session.request(`live-index/baselines?id=${id}`)) as { baseline: Baseline | null };
    if (this.chosen() === id) this.baseline.set(r.baseline);
  }

  protected choose(e: Event): void {
    void this.readBaseline(Number((e.target as HTMLSelectElement).value)).catch(() =>
      this.baselineNote.set(this.t().tlBaselineUnread),
    );
  }

  protected async saveBaseline(): Promise<void> {
    this.baselineNote.set('');
    try {
      this.chosen.set(null);
      await this.store.saveBaseline(this.allNodes(), this.goal(), 'manual');
      this.baselineNote.set(this.t().tlBaselineSaved);
    } catch {
      this.baselineNote.set(this.t().tlBaselineFailed);
    }
  }

  protected baselineName(b: BaselineSummary): string {
    const when = formatDate(b.saved, this.lang.lang() === 'it' ? 'it' : 'en');
    return `${when.short} ${when.time} · ${b.reason === 'reorder' ? this.t().tlBaselineReorder : this.t().tlBaselineManual}`;
  }

  protected groupColumns(first: string): TableColumn[] {
    const t = this.t();
    return [
      { id: 'key', label: first },
      { id: 'steps', label: t.tlPvaSteps },
      { id: 'landed', label: t.tlPvaLanded },
      { id: 'late', label: t.tlPvaLate },
      { id: 'worst', label: t.tlPvaWorst },
      { id: 'planned', label: t.tlPvaPlannedH },
      { id: 'actual', label: t.tlPvaActualH },
    ];
  }

  protected groupRows(groups: readonly GroupDrift[], goal: boolean): TableRow[] {
    return groups.map((g) => ({
      id: g.key || '-',
      cells: {
        key: g.key || (goal ? this.t().tlPvaOutside : '–'),
        steps: String(g.steps),
        landed: String(g.landed),
        late: String(g.late),
        worst: this.drift(g.worstDays),
        planned: String(Math.round(g.plannedHours * 10) / 10),
        actual: String(Math.round(g.actualHours * 10) / 10),
      },
    }));
  }

  protected readonly stepColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'id', label: t.tlPvaStep },
      { id: 'planned', label: t.tlPvaPlanned },
      { id: 'actual', label: t.tlPvaActual },
      { id: 'drift', label: t.tlPvaDrift },
      { id: 'plannedH', label: t.tlPvaPlannedH },
      { id: 'actualH', label: t.tlPvaActualH },
    ];
  });

  protected readonly stepRows = computed((): TableRow[] =>
    (this.pva()?.steps ?? []).map((s) => ({
      id: s.id,
      cells: {
        id: s.id,
        planned: this.dayText(s.planned),
        actual: s.actual ? this.dayText(s.actual) : this.t().tlPvaNotYet,
        drift: this.drift(s.driftDays),
        plannedH: s.plannedHours === null ? '–' : String(s.plannedHours),
        actualH: s.actualHours === null ? '–' : String(s.actualHours),
      },
    })),
  );

  /** Days late or early in words, never a colour alone. */
  private drift(days: number | null): string {
    const t = this.t();
    if (days === null) return '–';
    return days > 0 ? `${days} ${t.tlPvaLateDays}` : days < 0 ? `${-days} ${t.tlPvaEarlyDays}` : t.tlPvaOnTime;
  }
}
