import { NgTemplateOutlet } from '@angular/common';
import { modelLabel } from './model-label.ts';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  BxCalendar,
  BxDisclosure,
  BxGantt,
  BxTrainPanel,
  type CalendarLanding,
  type CalendarNightSlot,
  type CalendarSession,
  type CalendarView,
  type GanttItem,
  type GanttMarker,
  type GanttZoom,
} from '@voidbrain/bricks/components';
import {
  forecast,
  goalLanding,
  isoDay,
  landingReason,
  ownerSessions,
  SESSION_HOUR,
  type ForecastSettings,
} from '../../src/forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import { planVersusActual, type Baseline, type BaselineSummary, type GroupDrift } from '../../src/forecast-baseline.ts';
import { BxDataTable, type TableCellActionEvent, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { ownerFace, ownerKindWord } from '../../src/owner-kind.ts';
import { idleOverQueues, queueOverNumber, riverPast, servedLanes } from '../../src/batch-river.ts';
import { batchBudgetText, prWaitText } from '../../src/queues.ts';
import { areaOrder, areaTokens, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import { readTimelineRows, timelineBars, type TimelineRows } from '../../src/timeline-rows.ts';
import { Session } from './session.ts';
import { dayLabel, formatDate } from '../../src/dates.ts';
import { basisLines, basisText, ForecastStore, perDayText, queuesText, reasonText } from './forecast-store.ts';
import { Language } from './language.ts';
import { calendarMarks } from '../../src/availability.ts';
import { calendarLandings, landingBars, LANDINGS } from '../../src/calendar-landings.ts';
import type { LandingTrainView } from '../../src/landing-zone.ts';
import { pastBand, riverTrain, trainId, trainPanelLabels } from './river-trains.ts';
import { FastestOrderPanel } from './fastest-order-panel.ts';
import { GroupPanel } from './group-panel.ts';
import { QueueForm } from './queue-form.ts';
import { onQueuesMoved, QueueHealthReading } from './queue-health.ts';
import { queueActionLabel, QueueRows, type QueueButton } from './queue-rows.ts';
import { MAX_QUEUES, queueName, RUNNERS, runnerModels, type Runner } from '../../src/queue-runs.ts';
import { controlRows } from '../../src/queue-rows.ts';
import { NIGHT_FROM, NIGHT_TO } from '../../src/night-queue.ts';
import { groupItems, nightGroup, sessionGroup, type StepGroup } from '../../src/step-groups.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { workingMarker, type WorkingMarker } from '../../src/working-marker.ts';
import { withAllowance } from '../../src/forecast-plan.ts';
import { allowanceText, queueRunners, upgradeWith, type PlanUpgrade } from '../../src/provider-allowance.ts';

/** F-185-T12: the queue rows read the open PR wait this often, as the river does. */
const PR_WAIT_EVERY_MS = 30_000;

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

const VIEW_KEY = 'nerv.timeline.view';
const ZOOMS: readonly GanttZoom[] = ['day', 'week', 'month', '3m', '6m', 'all'];
/** F-170-T12: the saved zoom and rows; month and areas when none. */
function readKept(): { zoom: GanttZoom; rows: TimelineRows } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as { zoom?: unknown; rows?: unknown } | null;
    const zoom = ZOOMS.find((z) => z === v?.zoom) ?? 'month';
    return { zoom, rows: readTimelineRows(v?.rows) };
  } catch {
    return { zoom: 'month', rows: 'area' };
  }
}

@Component({
  selector: 'nerv-timeline',
  imports: [
    BxGantt,
    BxCalendar,
    BxTrainPanel,
    BxDataTable,
    BxDisclosure,
    FastestOrderPanel,
    GroupPanel,
    NgTemplateOutlet,
    QueueForm,
    QueueRows,
  ],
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
        <label
          >{{ t().wgMatrixRows }}
          <select data-testid="tl-rows" [value]="rowsBy()" (change)="onRows($event)">
            <option value="step" [selected]="rowsBy() === 'step'">{{ t().tlRowsStep }}</option>
            <option value="queue" [selected]="rowsBy() === 'queue'">{{ t().tlRowsQueue }}</option>
            <option value="area" [selected]="rowsBy() === 'area'">{{ t().tlRowsArea }}</option>
          </select></label
        >
      </p>
      <!-- The result only (hours a day, the last landing and what sets it); the basis behind the info. -->
      <p class="tl-sum" role="status" data-testid="tl-summary">
        <span data-testid="tl-per-day">{{ perDay() }}</span> · {{ t().tlLast }} <b>{{ day(current().last) }}</b>
        @if (reason(); as r) {
          · <span class="meta" data-testid="tl-reason">{{ r }}</span>
        }
        @if (changed()) {
          · {{ t().tlWhatIf }} <b data-testid="tl-whatif">{{ day(whatIf().last) }}</b>
          @if (settingsChanged()) {
            <button type="button" class="btn" data-testid="tl-save" (click)="save()">{{ t().tlSave }}</button>
          }
          <button type="button" class="btn" (click)="reset()">{{ t().tlReset }}</button>
        }
        @if (store.unsaved()) {
          · <span data-testid="tl-unsaved">{{ t().tlUnsaved }}</span>
        }
      </p>
      @if (overLines().length) {
        <p class="meta tl-over" data-testid="tl-over">{{ overLines().join(' · ') }}</p>
      }
      <bx-disclosure class="tl-info" data-testid="tl-info" [summary]="t().tlBasisInfo">
        <ul class="meta tl-info-lines" data-testid="tl-speed">
          @for (line of infoLines(); track $index) {
            <li>{{ line }}</li>
          }
          <li data-testid="tl-planned">{{ planned() }}</li>
        </ul>
      </bx-disclosure>
      <!-- Each provider's weekly allowance, and the what-if: each queue's agent and a plan upgrade. -->
      <details class="tl-sec tl-prov" data-testid="tl-sec-providers">
        <summary class="tl-h">{{ t().tlProviders }}</summary>
        <p class="meta tl-allow" data-testid="tl-allowances">
          @for (line of allowanceLines(); track line) {
            <span data-testid="tl-allowance">{{ line }}</span>
          } @empty {
            {{ t().tlAllowanceNone }}
          }
        </p>
        <p class="tl-bar tl-settings">
          @for (q of agentQueues(); track q.queue) {
            <label
              >{{ q.label }}
              <select data-testid="tl-agent" [attr.data-queue]="q.queue" (change)="setAgent(q.queue, $event)">
                @for (r of runners; track r) {
                  <option [value]="r" [selected]="r === q.runner">{{ r }}</option>
                }
              </select></label
            >
          }
        </p>
        <p class="tl-bar tl-settings">
          <label
            >{{ t().tlUpgrade }}
            <select data-testid="tl-upgrade" (change)="setUpgrade({ provider: $any($event.target).value })">
              <option value="" [selected]="!upgrade()">{{ t().tlUpgradeNone }}</option>
              @for (a of upgradable(); track a.provider) {
                <option [value]="a.provider" [selected]="a.provider === upgrade()?.provider">{{ a.provider }}</option>
              }
            </select></label
          >
          @if (upgrade(); as u) {
            <label
              >{{ t().tlUpgradeFactor }}
              <input
                data-testid="tl-upgrade-factor"
                type="number"
                min="1.5"
                max="20"
                step="0.5"
                [value]="u.factor"
                (change)="setUpgrade({ factor: +$any($event.target).value })"
            /></label>
            <label
              >{{ t().tlUpgradeFrom }}
              <select data-testid="tl-upgrade-from" (change)="setUpgrade({ from: +$any($event.target).value })">
                @for (w of upgradeWeeks(); track w.week) {
                  <option [value]="w.week" [selected]="w.week === u.from">{{ w.label }}</option>
                }
              </select></label
            >
            <label
              >{{ t().tlUpgradeWeeks }}
              <input
                data-testid="tl-upgrade-weeks"
                type="number"
                min="1"
                max="12"
                step="1"
                [value]="u.weeks"
                (change)="setUpgrade({ weeks: +$any($event.target).value })"
            /></label>
          }
        </p>
        <p class="meta">{{ t().tlAllowanceHint }}</p>
      </details>
      <details class="tl-sec" data-testid="tl-sec-forecast" open>
        <summary class="tl-h">{{ t().tlLabel }}</summary>
        <!-- The Gantt's group rows take no buttons: each queue's state and controls stand over it. -->
        <nerv-queue-rows class="tl-queues" />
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
          [areaOrder]="areaOrder()"
          [(collapsed)]="collapsed"
          [today]="today"
          [(from)]="from"
          [navLabels]="navLabels()"
          [zoom]="zoom()"
          (zoomChange)="onZoom($event)"
          (itemSelect)="openBar($event)"
        >
          <nerv-fastest-order
            bx-gantt-actions
            [nodes]="allNodes()"
            [settings]="settings()"
            [speed]="speed()"
            [goal]="goal()"
          />
        </bx-gantt>
        @if (landingOnGantt()) {
          <ng-container [ngTemplateOutlet]="landingPanel" />
        }
      </details>
      <details class="tl-sec" data-testid="tl-sec-calendar" open>
      <summary class="tl-h">{{ t().tlCalendar }}</summary>
      <!-- Night queues are numbered queues marked night, each with its runner, model and From/To. -->
      <fieldset class="tl-week" data-testid="tl-nights">
        <legend>{{ t().tlNight }}</legend>
        @for (n of draft().nights ?? []; track n.queue) {
          <p class="tl-bar" data-testid="tl-night-queue">
            <span
              >{{ t().tlNightQueue.replace('{q}', letter(n.queue)) }} · {{ n.runner }} · {{ n.model }} ·
              {{ n.from }}–{{ n.to }}</span
            >
            <button type="button" class="btn" data-testid="tl-night-remove" (click)="store.setNight(n.queue, null)">
              {{ t().tlNightRemove }}
            </button>
          </p>
        }
        <p class="tl-bar">
          <label
            >{{ t().tlNightQueueLabel }}
            <select data-testid="tl-night-q" (change)="nightQueue.set(+$any($event.target).value)">
              @for (q of queueNumbers(); track q) {
                <option [value]="q" [selected]="q === nightQueue()">{{ letter(q) }}</option>
              }
            </select></label
          >
          <label
            >{{ t().tlNightRunner }}
            <select data-testid="tl-night-runner" (change)="pickRunner($any($event.target).value)">
              @for (r of runners; track r) {
                <option [value]="r" [selected]="r === nightRunner()">{{ r }}</option>
              }
            </select></label
          >
          <label
            >{{ t().tlNightModel }}
            <select data-testid="tl-night-model" (change)="nightModel.set($any($event.target).value)">
              @for (m of nightModels(); track m) {
                <option [value]="m" [selected]="m === nightModel()">{{ nightLabel(m) }}</option>
              }
            </select></label
          >
          <label
            >{{ t().tlNightFrom }}
            <input
              data-testid="tl-night-from"
              class="wide"
              type="time"
              [value]="nightFrom()"
              (change)="nightFrom.set($any($event.target).value)"
          /></label>
          <label
            >{{ t().tlNightTo }}
            <input
              data-testid="tl-night-to"
              class="wide"
              type="time"
              [value]="nightTo()"
              (change)="nightTo.set($any($event.target).value)"
          /></label>
          <button type="button" class="btn" data-testid="tl-night-save" (click)="saveNight()">{{ t().tlNightSave }}</button>
        </p>
        @if (store.nightError(); as e) {
          <p class="tl-bar" role="alert" data-testid="tl-night-error">{{ e }}</p>
        }
      </fieldset>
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
        [landings]="calLandings()"
        [landingLabels]="landingLabels()"
        [marks]="calMarks()"
        [markLabels]="markLabels()"
        [weekdayNames]="weekdayNames()"
        [moveHint]="t().tlMoveHint"
        (sessionMove)="move($event)"
        (sessionSelect)="landingId.set(null); groupId.set($event.id)"
        (nightSelect)="landingId.set(null); groupId.set($event.id)"
        (nightAction)="nightAction($event.action, $event.slot)"
        (landingSelect)="openLanding($event.id)"
        (itemSelect)="stepOpen.emit($event)"
        (dayToggle)="store.toggleDay($event.date, $event.kind)"
      />
      @if (openGroup(); as g) {
        <nerv-group-panel
          class="tl-group"
          [group]="g"
          [repos]="repos()"
          [working]="working()"
          [paste]="pasteById()"
          (stepOpen)="stepOpen.emit($event)"
          (closed)="groupId.set(null)"
        />
      }
      @if (!landingOnGantt()) {
        <ng-container [ngTemplateOutlet]="landingPanel" />
      }
      <ng-template #landingPanel>
        @if (trainPanel(); as tp) {
          <bx-train-panel
            class="tl-group"
            data-testid="tl-landing"
            [train]="tp.train"
            [project]="tp.project"
            [batches]="tp.batches"
            [labels]="trainLabels()"
            (closed)="closeLanding()"
          />
        }
      </ng-template>
      <p class="meta" data-testid="tl-cal-hint">{{ t().tlMoveHint }}</p>
      <p class="meta" data-testid="tl-cal-basis">{{ basisText() }}</p>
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
    .tl {
      padding: 8px;
      font-size: 0.85rem;
      color: var(--text);
    }
    .tl-queues {
      margin-block-end: var(--bx-space-2);
    }
    .tl-group {
      max-block-size: 60vh;
      margin-block: 8px;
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
    /* The what-if's fields in rows, each label over its field, without the page's label and input margins. */
    .tl-prov label,
    .tl-prov label :is(select, input) {
      margin: 0;
    }
    /* The forecast's basis, one fact a line, folded under the result. */
    .tl-over,
    .tl-info {
      margin: 0 0 8px;
    }
    .tl-info-lines {
      margin: 4px 0 0;
      padding-inline-start: 16px;
    }
    .tl-allow {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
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
    /* Plan versus actual, as the Summary's tables. */
    bx-data-table {
      display: block;
      position: relative;
      margin-bottom: 8px;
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
  /** F-170-T11: the solution's areas, for their display names. */
  readonly areas = input<readonly WorkshopArea[]>([]);
  /** F-170-T11: the Workshop's Expand all (true) or Collapse all (false). */
  readonly expanded = input(false);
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
  /** F-170-T12: the zoom and the rows, kept on this device like the Workshop's other view settings. */
  private readonly kept = readKept();
  protected readonly zoom = signal<GanttZoom>(this.kept.zoom);
  /** F-170-T12: the Day view opens on today; Previous, Today and Next move it a day. */
  protected readonly from = signal<string | null>(this.kept.zoom === 'day' ? isoDay(Date.now()) : null);
  protected onZoom(z: GanttZoom): void {
    this.zoom.set(z);
    this.from.set(z === 'day' ? isoDay(Date.now()) : null);
    this.keep();
  }
  private keep(): void {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ zoom: this.zoom(), rows: this.rowsBy() }));
    } catch {
      // storage off: the choice holds for this visit
    }
  }
  protected readonly navLabels = computed(() => ({
    previous: this.t().tlNavPrev,
    today: this.t().tlNavToday,
    next: this.t().tlNavNext,
  }));
  private readonly now = Date.now();

  /** F-170-T17: the saved settings, shared with Your turn. */
  protected readonly store = inject(ForecastStore);
  private readonly health = inject(QueueHealthReading);
  /**
   * F-170-T34: the forecast plan every view reads (speed, saved settings, allowances). F-170-T25: each provider's weekly
   * allowance is the agent hours its jobs landed in the last 7 days over the share of its week used; unknown with no
   * landed work or no snapshot.
   */
  private readonly plan = computed(() => this.store.plan(this.allNodes(), this.now));
  protected readonly speed = computed(() => this.plan().speed);
  protected readonly allowances = computed(() => this.plan().allowances);
  protected readonly allowanceLines = computed(() => this.allowances().map((a) => allowanceText(a, this.t())));
  /** F-170-T25: the what-if's agent per queue and plan upgrade; never saved (a queue's agent is its + Queue run's). */
  private readonly agentEdits = signal<Readonly<Record<number, string>>>({});
  protected readonly upgrade = signal<PlanUpgrade | null>(null);
  protected readonly settings = computed<ForecastSettings>(() => this.plan().settings);
  private readonly edits = signal<Partial<ForecastSettings>>({});
  /** The settings with the unsaved what-if edits. */
  protected readonly draft = computed<ForecastSettings>(() =>
    withAllowance(
      { ...this.settings(), ...this.edits() },
      this.allowances(),
      this.now,
      this.agentEdits(),
      this.upgrade(),
    ),
  );
  /** F-170-T25: the day queues and the night queues, each with its agent in the what-if. */
  protected readonly agentQueues = computed(() => {
    const d = this.draft();
    const runners = queueRunners(d, d.nights ?? [], this.now, this.agentEdits());
    const night = new Set((d.nights ?? []).map((n) => n.queue));
    return Object.keys(runners)
      .map(Number)
      .map((queue) => ({
        queue,
        runner: runners[queue]!,
        label: (night.has(queue) ? this.t().tlAgentNight : this.t().tlNightQueue).replace('{q}', queueName(queue)),
      }));
  });
  protected readonly upgradeWeeks = computed(() =>
    Array.from({ length: 8 }, (_, week) => ({
      week,
      label:
        week === 0
          ? this.t().tlWeekThis
          : week === 1
            ? this.t().tlWeekNext
            : this.t().tlWeekIn.replace('{n}', String(week)),
    })),
  );
  protected setAgent(queue: number, e: Event): void {
    const runner = (e.target as HTMLSelectElement).value;
    const { [queue]: _, ...rest } = this.agentEdits();
    const base = queueRunners(this.draft(), this.draft().nights ?? [], this.now, {});
    this.agentEdits.set(base[queue] === runner ? rest : { ...rest, [queue]: runner });
  }
  protected setUpgrade(part: Partial<PlanUpgrade>): void {
    this.upgrade.set(upgradeWith(this.upgrade(), part));
  }
  /** Only a known allowance can be upgraded. */
  protected readonly upgradable = computed(() => this.allowances().filter((a) => a.hours !== null));
  /** F-185-T10: the queues in parallel to pick from, at least four, more when + Queue added them. */
  protected readonly queueChoices = computed(() =>
    Array.from({ length: Math.max(4, this.draft().queues) }, (_, i) => i + 1),
  );
  protected readonly settingsChanged = computed(() => Object.keys(this.edits()).length > 0);
  protected readonly changed = computed(
    () => this.settingsChanged() || Object.keys(this.agentEdits()).length > 0 || this.upgrade() !== null,
  );

  protected readonly current = computed(() => forecast(this.nodes(), this.settings(), this.speed(), this.now));
  protected readonly whatIf = computed(() => forecast(this.nodes(), this.draft(), this.speed(), this.now));

  /** F-170-T11: the bars: project icon and step ID on the left, the title on the bar, the rest in its details. */
  private readonly stepBars = computed<GanttItem[]>(() => {
    const t = this.t();
    const lang = this.lang.lang() === 'it' ? 'it' : 'en';
    const areas = this.areas();
    return timelineBars({
      forecast: this.changed() ? this.whatIf() : this.current(),
      nodes: this.nodes(),
      rows: this.rowsBy(),
      areaTokens: this.areaColours(),
      words: {
        steps: t.tlSteps,
        now: t.tlNow,
        you: t.tlRowYou,
        night: t.rvNight,
        queue: t.rvQueue,
        youShort: t.tlYou,
        nightShort: t.tlNightQ,
        atLeast: t.tlAtLeast,
        toVerify: t.tlToVerifyN,
        closed: t.tlAreaClosed,
        critical: t.wgSlackCritical,
      },
      areaTitle: (repo, area) => areas.find((a) => a.repo === repo && a.id === area)?.title ?? area,
      icon: (repo) => this.repos().find((r) => r.id === repo)?.emoji ?? null,
      when: (at) => {
        const d = formatDate(new Date(at).toISOString(), lang);
        return `${dayLabel(isoDay(at), lang)} ${d.time}`;
      },
      day: (d) => dayLabel(d, lang),
      queueLabel: (q) => this.queueRow(q),
      you: (id) => {
        // F-178-T10: an owner step says its kind with its face (🧑‍🔧 to do, 🤔 to decide).
        const k = this.nodes().find((n) => n.id === id)?.ownerKind;
        const word = ownerKindWord(k, t);
        return word ? `${t.tlYou} ${ownerFace(k)} ${word}` : t.tlYou;
      },
    });
  });
  /** F-191-T20: the landings first, each train or single PR named with its PRs and their checks in words. */
  private readonly landingItems = computed<GanttItem[]>(() => {
    const t = this.t();
    return landingBars(this.trains(), this.landingHoursOf(), {
      group: t.tlLandings,
      icon: (repo) => this.repos().find((r) => r.id === repo)?.emoji ?? null,
      text: (x) => {
        const train = this.drawnTrain(x);
        const checks = trainPanelLabels(t).states!;
        return {
          label: [train.label, ...train.prs.map((p) => p.label)].join(' · '),
          detail: [
            train.label,
            ...train.prs.map((p) => `${p.label} ${checks[p.state]}`),
            ...(train.expectedMerge ? [train.expectedMerge] : []),
          ].join(' · '),
        };
      },
    });
  });
  protected readonly items = computed(() => [...this.landingItems(), ...this.stepBars()]);
  /** F-170-T11: the work graph's area order, so bars and rows take their area's colour and pattern. */
  protected readonly areaOrder = computed(() => areaOrder(this.allNodes()));
  /** F-170-T36: each area's colour as the cards and the areas legend draw it (B-213); bx-gantt keeps the pattern. */
  private readonly areaColours = computed(() => areaTokens(this.allNodes()));

  /** F-170-T11: rows by step, by batch (queue) or by area (the default). */
  protected readonly rowsBy = signal<TimelineRows>(this.kept.rows);
  protected onRows(e: Event): void {
    this.rowsBy.set(readTimelineRows((e.target as HTMLSelectElement).value));
    this.keep();
  }
  /**
   * F-170-T11 (owner 2026-12-07, "compact all areas"): by area every area starts folded to its summary bar; the
   * Workshop's Expand all and Collapse all open and close them all, and an area's arrow opens it alone.
   */
  private readonly foldKey = computed(() =>
    // F-191-T20: the landings always, so a train that comes or goes never folds the areas the owner opened.
    this.rowsBy() === 'area' && !this.expanded() ? this.groupKeys().join('\n') : '',
  );
  private readonly groupKeys = computed(() => [...new Set([LANDINGS, ...this.stepBars().map((i) => i.group)])]);
  protected readonly collapsed = linkedSignal<string, ReadonlySet<string>>({
    source: this.foldKey,
    computation: (key) => new Set(key ? key.split('\n') : []),
  });
  /** F-205-T01: every group, also when one was opened or folded alone since the last press. */
  readonly foldAll = (fold: boolean): void => this.collapsed.set(new Set(fold ? this.groupKeys() : []));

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
  protected readonly planned = computed(() => queuesText(this.draft().queues, this.health.working(), this.t()));

  /** F-170-T18: the hours a day all queues run, then the basis one fact a line behind the info. */
  protected readonly perDay = computed(() => perDayText(this.speed(), this.draft(), this.t()));
  protected readonly infoLines = computed(() => {
    const s = this.speed();
    const t = this.t();
    const ratios =
      s.samples >= 5
        ? `${t.tlRatio} ×${s.medianRatio.toFixed(2)}–×${s.highRatio.toFixed(2)} (${s.samples})`
        : `${t.tlRatio} ×1–×1.5 (${t.tlFewSamples})`;
    // F-185-T17: each queue's batch budget and its basis.
    const budgets = [...this.budgets()].map(([q, b]) => batchBudgetText(b, t.rvQueue.replace('{n}', queueName(q)), t));
    return [...basisLines(s, this.draft(), t), ratios, ...budgets];
  });
  /** F-170-T18: what one more queue does to the last landing shown, and what sets it. */
  protected readonly reason = computed(() => {
    const r = landingReason(this.nodes(), this.changed() ? this.draft() : this.settings(), this.speed(), this.now);
    const steps = new Map(this.nodes().map((n) => [n.id, n.stepId]));
    return (
      r &&
      reasonText(
        r,
        (id) => steps.get(id) ?? id,
        (at) => this.day(at),
        this.t(),
      )
    );
  });

  protected day(t: number | null): string {
    return t === null ? '—' : formatDate(isoDay(t), this.lang.lang() === 'it' ? 'it' : 'en').short;
  }

  protected readonly today = isoDay(Date.now());
  protected readonly calView = signal<CalendarView>('week');
  /** F-181-T13: the calendar keeps its hour grid; this switches it to the day-cell look the river's plan uses. */
  protected readonly planner = signal(false);
  private readonly shownForecast = computed(() => (this.changed() ? this.whatIf() : this.current()));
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
  private readonly queueRows = viewChild.required(QueueRows);
  /** F-221-T03: each night queue's Pause or Resume and Stop, on its next night only: a press holds the queue from now on. */
  private readonly nightRows = computed(() => {
    const rows = new Map(
      controlRows(this.store.saved(), this.store.controlsRead() ? this.store.controls() : null, null).map((r) => [
        r.queue,
        r,
      ]),
    );
    const next = new Map<number, string>();
    for (const n of this.shownForecast().nights) if (!next.has(n.queue)) next.set(n.queue, nightGroup(n, []).id);
    return { rows, next };
  });
  /** F-170-T15: each night queue's nights from its From to its To, the hours left as a slot to fill. */
  protected readonly calNights = computed<CalendarNightSlot[]>(() => {
    const t = this.t();
    const { rows, next } = this.nightRows();
    const controls = this.store.controlsRead() ? this.store.controls() : [];
    return this.shownForecast().nights.map((n) => {
      const id = nightGroup(n, []).id;
      const row = rows.get(n.queue);
      // From the stored control: a removed queue has no row, and its night starts nothing either (F-185-T43).
      const control = controls.find((c) => c.queue === n.queue)?.control;
      const held = control === 'paused' ? t.rvHealthPaused : control === 'stopped' ? t.rvHealthStopped : '';
      const name = (a: QueueButton) => queueActionLabel(t, a, n.queue);
      const actions = [
        ...(row?.hold ? [{ id: 'hold', icon: row.hold === 'pause' ? 'pause' : 'play', label: name(row.hold) }] : []),
        ...(row?.stop ? [{ id: 'stop', icon: 'stop', label: name('stop') }] : []),
      ];
      return {
        id,
        date: n.day,
        items: groupItems(n.items, this.allNodes(), this.repos()),
        hours: n.hours,
        model: held ? `${n.model} · ${held}` : n.model,
        time: { start: n.from, end: n.to },
        free: Math.max(0, Math.round((n.length - n.hours) * 10) / 10),
        ...(next.get(n.queue) === id ? { actions } : {}),
      };
    });
  });
  protected nightAction(action: string, slot: CalendarNightSlot): void {
    const { rows, next } = this.nightRows();
    const row = [...rows.values()].find((r) => next.get(r.queue) === slot.id);
    if (!row?.hold) return;
    this.queueRows().act(row.queue, action === 'stop' ? 'stop' : row.hold, () =>
      this.host.nativeElement.querySelector<HTMLElement>('[data-cal-night-action="hold"] button'),
    );
  }
  /** F-191-T04: the Landing zone's trains, from the same read as the river's. */
  private readonly trains = signal<readonly LandingTrainView[]>([]);
  /** F-191-T04: each train or single PR at its expected merge time (F-170-T24's measured landing time). */
  protected readonly calLandings = computed<CalendarLanding[]>(() =>
    calendarLandings(this.trains(), this.landingHoursOf()),
  );
  private readonly landingHoursOf = computed(() => {
    const repos = this.store.landingRepos();
    const hours = this.store.landingHours();
    return (repo: string) => repos?.[repo] ?? (typeof hours === 'number' ? hours : null);
  });
  /** A train as the River draws it; in the train panel its project stands over it. */
  private drawnTrain(x: LandingTrainView, panel = false) {
    return riverTrain(x, {
      t: this.t(),
      lang: this.lang.lang() === 'it' ? 'it' : 'en',
      repos: this.repos(),
      hours: this.landingHoursOf()(x.repo),
      now: this.now,
      several: panel,
      panel,
    });
  }
  /** F-191-T20: the last day's batches, each with the train that carried its PRs, as the River places them. */
  private readonly pastBatches = computed(() => {
    const served = this.store.batches();
    const past = this.store.pastBatches();
    const over = idleOverQueues(served, this.allNodes(), this.working(), this.jobs());
    // Every queue's: a queue the owner took off the River still had its batch carried.
    return riverPast([...past, ...servedLanes(served, past, over).past], this.trains(), Infinity);
  });
  protected readonly landingLabels = computed(() => {
    const t = this.t();
    return {
      train: t.tlLandTrain,
      pr: t.tlLandPr,
      prs: t.tlLandPrs,
      queued: t.tlLandQueued,
      running: t.tlLandRunning,
      merged: t.tlLandMerged,
      failed: t.tlLandFailed,
    };
  });
  /** F-191-T04: the landing picked on the calendar opens the river's train panel (🧱 Bricks bx-train-panel) under it. */
  protected readonly landingId = signal<string | null>(null);
  /** F-191-T20: the landing was picked on the Gantt: its panel opens under it, not under the calendar. */
  protected readonly landingOnGantt = signal(false);
  /** What had the focus then: the Gantt's table marks no row with its landing. */
  private landingOpener: Element | null = null;
  /** F-191-T20: a bar's press opens its train's panel, or its step's. */
  protected openBar(id: string): void {
    if (this.trains().some((x) => trainId(x) === id)) this.openLanding(id, true);
    else this.stepOpen.emit(id);
  }
  protected readonly trainPanel = computed(() => {
    const x = this.trains().find((l) => trainId(l) === this.landingId());
    if (!x) return null;
    const { mark, name } = repoMark(this.repos(), x.repo);
    return {
      train: this.drawnTrain(x, true),
      project: mark === name ? name : `${mark} ${name}`,
      batches: this.pastBatches()
        .filter((b) => b.train === trainId(x))
        .map((b) => pastBand(b, this.t())),
    };
  });
  protected readonly trainLabels = computed(() => trainPanelLabels(this.t()));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /**
   * F-191-T04 (review of #2288): a landing opens its panel and gives it the focus, on its heading (tabindex -1), as the
   * River does (B-356-T01), so Escape closes it from the keyboard.
   */
  protected openLanding(id: string, onGantt = false): void {
    this.groupId.set(null);
    this.landingOnGantt.set(onGantt);
    this.landingOpener = document.activeElement;
    this.landingId.set(id);
    afterNextRender(
      () => {
        const heading = this.host.nativeElement.querySelector<HTMLElement>('bx-train-panel .bx-tp-title');
        if (!heading) return;
        heading.tabIndex = -1;
        heading.focus();
      },
      { injector: this.injector },
    );
  }
  /** F-191-T04: Close and Escape hide the train panel and give the focus back to its landing on the calendar or the Gantt. */
  protected closeLanding(): void {
    const id = this.landingId();
    this.landingId.set(null);
    if (!id) return;
    const at = this.landingOnGantt()
      ? `[data-gantt-row="${CSS.escape(id)}"] [data-testid="bx-gantt-bar"]`
      : `[data-cal-landing="${CSS.escape(id)}"]`;
    (this.host.nativeElement.querySelector<HTMLElement>(at) ?? (this.landingOpener as HTMLElement | null))?.focus();
  }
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

  /** F-170-T15: the night queue form: which queue, its runner, a model from that runner's list, From and To. */
  // Only queues past the day queues set: a day queue's number never doubles as a night queue's.
  protected readonly queueNumbers = computed(() =>
    Array.from({ length: MAX_QUEUES }, (_, i) => i + 1).filter((q) => q > this.draft().queues),
  );
  protected readonly runners = RUNNERS;
  protected readonly letter = queueName;
  protected readonly nightQueue = signal(MAX_QUEUES);
  protected readonly nightRunner = signal<Runner>('claude');
  protected readonly nightModels = computed(() => runnerModels(this.nightRunner()));
  protected readonly nightModel = signal('default');
  protected nightLabel(model: string): string {
    return model === 'default' ? model : modelLabel(this.nightRunner(), model, this.t());
  }
  protected readonly nightFrom = signal(NIGHT_FROM);
  protected readonly nightTo = signal(NIGHT_TO);

  protected pickRunner(runner: Runner): void {
    this.nightRunner.set(runner);
    this.nightModel.set('default');
  }

  protected saveNight(): void {
    void this.store.setNight(this.nightQueue(), {
      runner: this.nightRunner(),
      model: this.nightModel(),
      from: this.nightFrom(),
      to: this.nightTo(),
    });
  }

  private edit(part: Partial<ForecastSettings>): void {
    const next = { ...this.edits(), ...part };
    for (const k of Object.keys(part) as (keyof ForecastSettings)[])
      if (JSON.stringify(next[k] ?? null) === JSON.stringify(this.settings()[k] ?? null)) delete next[k];
    this.edits.set(next);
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
    this.agentEdits.set({});
    this.upgrade.set(null);
  }

  /** F-170-T04: the saved baselines, newest first, the chosen one (the newest by default) and its comparison. */
  private readonly session = inject(Session);
  /** F-170-T10: each owner step's text to paste (its acceptance's code spans), from the agenda's to-dos. */
  protected readonly pasteById = signal(new Map<string, readonly string[]>());
  protected readonly weekdayNames = computed(() => this.t().tlWeekdays.split(','));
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
    void this.store.readBatches();
    void this.readTrains();
    // F-191-T04: the trains are read again with the waits, as the River does, so a train's state and time stay current.
    const timer = setInterval(() => {
      void this.store.readBatches();
      void this.store.readControls();
      void this.readTrains();
    }, PR_WAIT_EVERY_MS);
    onQueuesMoved(() => {
      void this.store.readBatches();
      void this.store.readControls();
    });
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** F-191-T04: the Landing zone's trains, as the River reads them. */
  private async readTrains(): Promise<void> {
    try {
      const r = (await this.session.request('landing-zone')) as { trains?: LandingTrainView[] };
      this.trains.set(r.trains ?? []);
    } catch {
      /* not read: the calendar keeps the trains it drew */
    }
  }

  /** F-185-T12: each queue's open PR wait before its next step, from the shared batch read. */
  private readonly prWaits = computed(
    () => new Map(this.store.batches().flatMap((b) => (b.prWait ? [[b.queue, b.prWait] as const] : []))),
  );
  /** F-185-T17: each stored queue's batch budget, read with the waits. */
  private readonly budgets = computed(
    () => new Map(this.store.batches().flatMap((b) => (b.budget ? [[b.queue, b.budget] as const] : []))),
  );
  /** B-612-T04: why a queue above the saved (or what-if) number still holds steps here, in the River's words. */
  private overReason(queue: number): string | null {
    const count = this.edits().queues ?? this.store.saved().queues ?? 1;
    const working = this.working();
    return queueOverNumber(
      queue,
      count,
      {
        batches: this.store.batches(),
        byId: new Map(this.allNodes().map((n) => [n.id, n])),
        controls: this.store.controls(),
        active: (id) => (working.get(id)?.source ?? 'pr') !== 'pr',
        jobs: this.jobs(),
      },
      this.t(),
    );
  }
  /** B-612-T04: queues above the number that still hold shown steps, said over the chart as well as on their rows. */
  protected readonly overLines = computed(() => {
    const queues = [
      ...new Set(
        this.shownForecast()
          .items.filter((i) => i.held)
          .map((i) => i.queue),
      ),
    ].sort((a, b) => a - b);
    const t = this.t();
    return queues.flatMap((q) => {
      const why = this.overReason(q);
      return why ? [`${t.rvQueue.replace('{n}', queueName(q))}: ${why}`] : [];
    });
  });
  /** F-185-T12, B-612-T04: a queue's row heading, with its above-number reason and any open PR wait. */
  private queueRow(queue: number): string {
    const t = this.t();
    const name = t.rvQueue.replace('{n}', queueName(queue));
    const over = this.overReason(queue);
    const w = this.prWaits().get(queue);
    const parts = [
      name,
      ...(over ? [over] : []),
      ...(w ? [prWaitText(w, repoMark(this.repos(), w.repo).name, t)] : []),
    ];
    return parts.join(' · ');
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
