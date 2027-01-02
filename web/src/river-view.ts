import { NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';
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
  model,
  output,
  type TemplateRef,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  BxAlert,
  BxButton,
  BxDialog,
  BxIconButton,
  BxLandingBoard,
  BxRiver,
  BxToolbar,
  BxToolbarOverflow,
  BxToolbarGroup,
  BxTrainPanel,
  workGraphAreaStyle,
  type LandingBoardLabels,
  type LandingLander,
  type RiverBatch,
  type RiverChange,
  type RiverGroupBy,
  type RiverPoolView,
  type RiverQueue,
  type RiverReturn,
  type RiverTrain,
  type RiverWhatIf,
  type RiverWhatIfView,
} from '@voidbrain/bricks/components';
import {
  openMilestones,
  riverBlocks,
  riverCarries,
  riverFind,
  riverPast,
  riverPlan,
  riverPool,
  riverTimes,
  knownWaitEnds,
  unknownWaitQueues,
  repoLanding,
  heldElsewhere,
  heldSkipSteps,
  noEndSteps,
  laneStatus,
  idleOverQueues,
  laneRuns,
  heldSteps,
  landingPrs,
  overNumberText,
  servedLanes,
  APPROVAL_NEXT,
  NEEDS_SAVE,
  STOPS_AFTER,
  JOBS_USED,
  pastLimit,
  servedLimits,
  waitReason,
  tickState,
  type CarryBatch,
  type ClosedLane,
  type KeptStep,
  type ServedLane,
  type PastBatchInput,
  type RiverStepTime,
  type RiverFound,
  type RiverPlanBatch,
} from '../../src/batch-river.ts';
import { bandCounts, draftBands, draftNote, stateWords } from '../../src/river-draft.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { clockWhen, dayLabel, formatDate, monthLabel, nearWhen } from '../../src/dates.ts';
import { noDateText } from './measured-words.ts';
import { forecast, isoDay, landsAt, startDays, type Forecast, type ForecastSettings } from '../../src/forecast.ts';
import { slotMoves, whatIfMoves, type WhatIfMove, type WhatIfSide } from '../../src/river-what-if.ts';
import type { LandingTrainView, LandingZoneView } from '../../src/landing-zone.ts';
import { landingBoard, needWork, opensStep, prQueues, prStep } from '../../src/landing-board.ts';
import { riverReturns } from '../../src/river-returns.ts';
import {
  backReason,
  failedWhy,
  joinNote,
  landerReasons,
  needReasons,
  startReason,
  waitsNote,
  waitsThrough,
} from '../../src/river-reasons.ts';
import { batchLanding, landingParts, riverCardLands, stepPrLine, type BatchLanding } from '../../src/batch-landing.ts';
import type { PrLanding, StepLanding } from '../../src/step-landing.ts';
import type { QueueAgent } from '../../src/queue-store.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { stepCategoryWords } from '../../src/live-index-charts.ts';
import { batchGroup } from '../../src/step-groups.ts';
import { workingMarker, type WorkingMarker } from '../../src/working-marker.ts';
import { areaOrder, refLabel, refName, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';
import { blockText } from './runway-panel.ts';
import { RequestError, Session } from './session.ts';
import { GroupPanel } from './group-panel.ts';
import { AssignMenu } from './assign-menu.ts';
import { DOCK_WORDS } from './dock-words.ts';
import { PlanColumn, type OpenedPanel } from './plan-column.ts';
import { PositionsDraft } from './positions-draft.ts';
import { runErrorText } from './queue-length.ts';
import { QueueSaveLines } from './queue-save-lines.ts';
import { QueueStop } from './queue-stop.ts';
import { QueueMenu, type MenuControls, type QueueChoice } from './queue-menu.ts';
import { QueueForm } from './queue-form.ts';
import { onlyProjects } from './queue-projects.ts';
import { onQueuesMoved, QueueHealthReading } from './queue-health.ts';
import { jobText } from './queue-rows.ts';
import { RunBlock } from './run-block.ts';
import { OPEN_GROUPS_KEY, saveOpenCards, storedOpenCards, storedOpenGroups, storedStackAll } from './river-kept.ts';
import { RiverTools } from './river-tools.ts';
import { WorkshopViewsStore } from './workshop-views.ts';
import {
  changeQueueAgent,
  changeQueueLength,
  changeQueueModel,
  changeQueueProjects,
} from '../../src/queue-run-change.ts';
import {
  batchRunner,
  laterRuns,
  queueControls,
  queueName,
  removeLaterRun,
  runLine,
  runRows,
  controlAfter,
  type QueueControlAction,
  type QueueControlState,
} from '../../src/queue-runs.ts';
import { ownerFaceWord, ownerKindWord, ownerMark } from '../../src/owner-kind.ts';
import { cardWords, tierLevel, withTier, type ServedTiers } from './step-tier-words.ts';
import { saveKey, saveLines } from '../../src/queue-save-line.ts';
import type { PressedSave } from '../../src/queue-setting.ts';
import { prWaitText } from '../../src/queue-page-words.ts';
import type { PrWait } from '../../src/queues.ts';
import { queueHealthHead, queueHealthTone, queueHealthWait, type QueueHealth } from '../../src/queue-idle.ts';
import { limitName, SUBSCRIPTION_NAME, SUBSCRIPTIONS, type Subscription } from '../../src/window-hold.ts';
import { expectedMerge, laneName, pastBand, riverTrain, trainId, trainPanelLabels } from './river-trains.ts';

/** B-368-T02: how often the River reads its queues, their agents and the landers again. */
const LIVE_EVERY_MS = 30_000;
/** F-238-T04: how long the River waits for its first landing read, so that the landers have their place from the start. */
const FIRST_READ_MS = 1000;
/** The same for a later read, before the River says that its landers are old. */
const SLOW_READ_MS = 5000;
/** F-181-T07: a queue's latest batch as GET /api/live-index/queue-batches serves it. */
interface ServedBatch extends ServedLane {
  /** F-185-T07: the freeze's note. */
  note?: string;
  /** F-185-T12: the open PR wait before its next step. */
  prWait?: PrWait | null;
  /** F-185-T25: its card's tier and model, and whether its Save covers a tier's. */
  tiers?: ServedTiers;
  /** B-368-T02: the agent outside NERV's runner on it. */
  agent?: QueueAgent | null;
  /** B-602: what its queue still needs from the owner (ownerApproval). */
  approval?: 'waits' | 'next' | 'save';
  /** B-602: the same for the batch after it, once this one, started on its own card, is over. */
  approvalAfter?: 'waits' | 'next' | 'save';
  /** B-602: the jobs its queue's limit leaves and the steps it started (QueueGrants.jobLimit); null with no limit. */
  limit?: { left: number; started: string[] } | null;
  /** B-602: the batch runs whole on its own card or an outside agent while it is on its lane. */
  whole?: boolean;
}

/**
 * F-181-T03: the batch river, a Workshop Steps view (layout A, F-181-T04), drawn by 🧱 Bricks bx-river: one column per
 * queue (the saved queue count, F-164-T12), each queue's closed batch running now and the batches its refill makes
 * after it (src/batch-river.ts), each labelled with its forecast start; and the blocks open steps reach across the
 * river. Bricks 0.23.0 took the future zone's days, nights and owner marks out of the river (river v2: they move to a
 * calendar beside it, F-181-T13). A batch click opens its steps beside the river; a step opens the task
 * panel. Past batches wait on the batch reports (F-185-T05). F-181-T07: a queue's batch kept in NERV's queue state
 * runs as it is, its done steps counted; each band's genes take their step's area colour, a waiting one hatched; in the
 * side panel each step says what runs on it (F-164-T05), the one an agent or a claim runs marked running now.
 * B-352: the Now button sits on the River's toolbar; bx-river's own tools row is left out with its
 * `tools` input (🧱 Bricks:B-054, B-352-T02) and Now calls its toNow(). B-353: the Find field drops the page's base label margins.
 * B-435-T03: until 🧱 Bricks:B-076 fixes its pool (B-435-T05 drops this), the River passes no milestone of a collapsed group and wraps a time label
 * longer than the pool's time column.
 */
@Component({
  selector: 'nerv-river',
  imports: [
    AssignMenu,
    BxAlert,
    BxButton,
    BxDialog,
    BxIconButton,
    BxLandingBoard,
    BxRiver,
    NgTemplateOutlet,
    BxToolbar,
    BxToolbarOverflow,
    BxToolbarGroup,
    BxTrainPanel,
    GroupPanel,
    PlanColumn,
    QueueForm,
    QueueMenu,
    QueueSaveLines,
    QueueStop,
    RunBlock,
  ],
  host: {
    '(document:pointerdown)': 'pressAt($event)',
    '(document:pointercancel)': 'pressAt(null)',
    '(document:click)': 'clickOutside($event)',
    '(document:keydown.escape)': 'escape($event)',
  },
  template: `
    <!-- The toolbar row; the Workshop page draws it in its panel head (RiverTools), else it is drawn here. -->
    <ng-template #tools>
      <div class="rv-tools" data-bx-host>
        <bx-toolbar data-testid="rv-tools" [label]="t().rvTools">
          <bx-toolbar-group>
            <form class="rv-find" role="search" [attr.aria-label]="t().rvSearch" (submit)="find($event)">
              <input
                class="rv-input"
                data-testid="rv-search"
                type="search"
                name="q"
                [placeholder]="t().rvSearchHint"
                [attr.aria-label]="t().rvSearch"
                autocomplete="off"
              />
            </form>
          </bx-toolbar-group>
          <!-- The mock's one row: Find a step, Stack all, Now (bx-river's own row is left out), + Queue; no Zoom. -->
          <bx-toolbar-group>
            @if (wide()) {
              <ng-container [ngTemplateOutlet]="stackAll" />
            }
            <!-- The mock: Now always on the row; it brings the now line back into view. -->
            <button type="button" class="rv-btn rv-now" data-testid="rv-now" (click)="toNow()">
              {{ t().rvToNow }}
            </button>
            @if (!wide()) {
              <button type="button" class="rv-btn rv-plan-open" data-testid="rv-plan-open" (click)="planOpen.set(true)">
                {{ t().rpPlan }}
              </button>
            }
          </bx-toolbar-group>
          @if (wide()) {
            <bx-toolbar-group>
              <ng-container [ngTemplateOutlet]="lines" />
            </bx-toolbar-group>
          } @else {
            <!-- On a phone (mock2-390.png) the row is Find, Now, Plan and ⋯: Stack all, the lines switch and
                 + Queue wait behind ⋯ (🧱 Bricks bx-toolbar-overflow). -->
            <bx-toolbar-group>
              <bx-toolbar-overflow data-testid="rv-more" [label]="t().rvMore">
                <ng-container [ngTemplateOutlet]="stackAll" />
                <ng-container [ngTemplateOutlet]="lines" />
                <nerv-queue-form [today]="today" />
              </bx-toolbar-overflow>
            </bx-toolbar-group>
          }
        </bx-toolbar>
        @if (wide()) {
          <!-- + Queue ends the toolbar row (the mock), outside the toolbar so its dialog keeps its own keys. -->
          <nerv-queue-form [today]="today" />
        }
      </div>
    </ng-template>
    <ng-template #stackAll>
      <button
        type="button"
        class="rv-btn"
        data-testid="rv-stack-all"
        [attr.aria-pressed]="allOpen()"
        (click)="showAll(!allOpen())"
      >
        {{ t().rvStackAll }}
      </button>
    </ng-template>
    <!-- The Workshop switches the River uses: the dependency lines and Show done (the Workshop's one saved
         value: off, a running batch's done step cards leave its stacked band; the ticks stay). -->
    <ng-template #lines>
      <bx-icon-button
        kind="switch"
        size="sm"
        data-testid="rv-show-done"
        icon="show-done"
        [label]="t().wgShowDone"
        [on]="showDone()"
        (pressed)="viewsStore.set({ showDone: !showDone() })"
      />
      <bx-icon-button
        kind="switch"
        size="sm"
        data-testid="wg-lines-deps"
        icon="dependency-lines"
        [label]="t().wgLines + ': ' + t().wgLinesDependency"
        [on]="dependencyLines()"
        (pressed)="dependencyLines.set(!dependencyLines())"
      />
    </ng-template>
    <!-- What a click opens, a panel of the dock beside the River. -->
    <ng-template #trainBody>
      @if (trainPanel(); as tp) {
        <bx-train-panel
          data-testid="rv-train-panel"
          [docked]="wide()" [train]="tp.train"
          [project]="tp.project"
          [batches]="tp.batches"
          [labels]="trainLabels()"
          (closed)="closeTrain()"
        />
      }
    </ng-template>
    <ng-template #batchBody>
      @if (picked(); as g) {
        <div class="rv-panel">
          <!-- A batch whose steps are done says so apart from where its PRs stand, and opens their train's panel; a train
               the River does not draw is a link to GitHub. -->
          @if (pickedLanding(); as l) {
            <div class="rv-landing" data-testid="rv-landing">
              <p>{{ t().rvStepsFinished }}</p>
              <p>
                {{ l.line }}
                @if (l.drawn; as train) {
                  · <button type="button" class="rv-train-open" (click)="openTrain(train, selected())">{{ l.train?.label }}</button>
                } @else if (l.train; as tr) {
                  ·
                  <a [href]="tr.href" target="_blank" rel="noopener"
                    >{{ tr.label }} <span class="bx-sr-only">({{ t().rvNewTab }})</span></a
                  >
                }
              </p>
            </div>
          }
          <nerv-group-panel
            data-testid="rv-panel"
            [docked]="wide()" [group]="g"
            [repos]="repos()"
            [nodes]="nodes()"
            [working]="working()"
            [active]="activeStep().get(g.id) ?? null"
            [jobs]="stepJobs()"
            (stepOpen)="openStep($event)"
            (closed)="closePanel()"
          />
        </div>
      }
    </ng-template>
    <ng-template #runBlock>
      <nerv-run-block
        [docked]="!planOpen()"
        [queues]="settings().queues"
        [last]="lastLane()"
        [work]="runWork()"
        [running]="running()"
        [today]="today"
        [now]="now"
        [previewing]="extra() > 0"
        (whatIf)="extra.set(1)"
        (bringBack)="control($event, 'resume')"
      />
    </ng-template>
    <div class="rv-wrap" data-testid="wg-river" data-bx-host>
      @if (!riverTools.hosted()) {
        <ng-container [ngTemplateOutlet]="tools" />
      }
      <nerv-assign-menu [forecast]="forecast()" [nodes]="nodes()" [repos]="repos()" [today]="today" />
      <nerv-queue-menu [today]="today" (chosen)="queueAction($event)" />
      <nerv-queue-stop (stopped)="control($event.queue, 'stop')" />
      <p class="rv-found" data-testid="rv-found" aria-live="polite">{{ foundLine() }}</p>
      <p class="rv-unread" data-testid="rv-unread" role="status">{{ unreadWords() }}</p>
      <!-- What a queue's Pause, Stop or Resume does now, for a screen reader; its head shows it. -->
      <p class="bx-sr-only" data-testid="rv-control-said" role="status">{{ controlSaid() }}</p>
      @if (store.controlsRead() === false || failedControls().length || waitForSave().length || store.queuesRefused() || windowLines().length || goOnRefused() || phoneStates()) {
        <div class="rv-alerts" [class.rv-alerts-under]="unreadWords()">
          @if (store.controlsRead() === false) {
            <bx-alert tone="warn" announce="polite" data-testid="rv-controls-unread">{{ t().rvControlsUnread }}</bx-alert>
          }
          @for (f of failedControls(); track f.queue) {
            <bx-alert tone="danger" announce="assertive" data-testid="rv-control-failed">
              {{ f.words }}
              <span bx-alert-actions>
                <bx-button size="sm" data-testid="rv-control-again" (pressed)="control(f.queue, f.action)">{{
                  t().rvTryAgain
                }}</bx-button>
                <bx-button size="sm" variant="ghost" data-testid="rv-control-dismiss" (pressed)="store.dismissFailed(f.queue)">{{
                  t().rvDismiss
                }}</bx-button>
              </span>
            </bx-alert>
          }
          <nerv-queue-save-lines [lines]="waitForSave()" [saving]="saving()" [drafts]="drafts().length > 0" (show)="showDraft()" (save)="saveQueues($event)" />
          @if (store.queuesRefused(); as refused) {
            <bx-alert tone="danger" announce="assertive" data-testid="rv-queues-refused">
              {{ refused.changed ? t().rvQueuesChanged : t().rvQueuesRefused.replace('{why}', refused.words) }}
              <span bx-alert-actions>
                <bx-button size="sm" variant="ghost" (pressed)="store.queuesRefused.set(null)">{{ t().rvDismiss }}</bx-button>
              </span>
            </bx-alert>
          }
          @for (w of windowLines(); track w.provider) {
            <bx-alert tone="warn" announce="polite" data-testid="rv-window">
              {{ w.words }}
              <span bx-alert-actions>
                @for (b of w.buttons; track b.words) {
                  <bx-button size="sm" [disabled]="goingOn()" (pressed)="goOn(b.queue, w.provider, b.on)">{{ b.words }}</bx-button>
                }
              </span>
            </bx-alert>
          }
          @if (goOnRefused(); as refused) {
            <bx-alert tone="danger" announce="assertive" data-testid="rv-window-refused">
              {{ refused }}
              <span bx-alert-actions>
                <bx-button size="sm" variant="ghost" (pressed)="goOnRefused.set(null)">{{ t().rvDismiss }}</bx-button>
              </span>
            </bx-alert>
          }
          @if (phoneStates(); as states) {
            <p class="rv-phone-states" data-testid="rv-phone-states">{{ states }}</p>
          }
        </div>
      }
      @if (!opened()) {
        <p class="rv-river rv-reading" data-testid="rv-reading" aria-busy="true">{{ t().rvReading }}</p>
      } @else {
      <bx-river
        class="rv-river"
        [class.rv-lines-on]="dependencyLines()"
        [style.--bx-river-max-height]="room() === null ? null : room() + 'px'"
        [queues]="riverQueues()"
        [batches]="batches()"
        [trains]="trains()"
        [nowLabel]="nowLabel()"
        [nowTime]="nowTime()"
        [next]="t().rvNextBand"
        [(poolView)]="poolView"
        [poolRowLimit]="5"
        [blockers]="blockers()"
        [pool]="pool().groups"
        [milestones]="milestones()"
        [parked]="pool().parked"
        [labels]="labels()"
        [stacked]="stackedBatches()"
        [stackedNote]="true"
        [openGroups]="openGroups()"
        [(groupBy)]="groupBy"
        [allLines]="dependencyLines()"
        [waitsWords]="!onPhone()"
        [returns]="returns()"
        [tools]="false"
        (openGroupsChange)="keepOpenGroups($event)"
        [changes]="whatIfView().changes"
        [whatIf]="whatIfView().whatIf"
        [(whatIfView)]="whatIfLayout"
        (apply)="applyWhatIf()"
        (discard)="discardWhatIf()"
        [(selected)]="selected"
        (stackToggle)="bandStackToggle($event)"
        [queueMenus]="true"
        (queueMenu)="openQueueMenu($event.id, $event.x, $event.y)"
        (contextmenu)="queueHeadMenu($event, $event.clientX, $event.clientY)"
        (keydown)="queueHeadKey($event)"
        (stepOpen)="openPoolStep($event)"
        (stepMenu)="assign()?.openAt($event.id, $event.x, $event.y)"
        (trainOpen)="openTrain($event)"
      >
        <!-- Above the now line, in place of bx-river's Landing zone. -->
        <bx-landing-board
          bx-river-landing
          data-testid="rv-board"
          [headingLevel]="3"
          [landers]="board()"
          [labels]="boardLabels()"
          [trainDetails]="true"
          [stackable]="true"
          [stacked]="stackedCards()"
          (stackToggle)="cardStackToggle($event)"
          (waitingOpen)="openPr($event.lander.id, $event.waiting.label)"
          (trainOpen)="openTrain($event)"
        />
      </bx-river>
      }
      @if (planOpen() || wide()) {
        <div
          class="rv-plan"
          [class.rv-plan-full]="planOpen()"
          data-testid="rv-plan"
          [attr.role]="planOpen() ? 'dialog' : null"
          [attr.aria-modal]="planOpen() ? 'true' : null"
          [attr.aria-label]="t().rpPlan"
        >
          @if (planOpen()) {
            <button
              #planClose
              type="button"
              class="rv-btn rv-plan-close"
              data-testid="rv-plan-close"
              (click)="planOpen.set(false)"
            >
              {{ t().rpClosePlan }}
            </button>
          }
          <nerv-plan-column
            [forecast]="whatIfPlan()?.fc ?? forecast()"
            [moves]="slotMoves()"
            [nodes]="nodes()"
            [repos]="repos()"
            [working]="working()"
            [today]="today"
            [docked]="!planOpen()"
            [run]="runBlock"
            [runSummary]="runSummary()"
            [opened]="panels()"
            (stepOpen)="openStep($event)"
            (assignMenu)="assign()?.openAt($event.id, $event.x, $event.y)"
            (assignDrop)="assign()?.drop($event)"
          />
        </div>
      } @else {
        <!-- On a phone a batch or a landing is full screen, as a step is (🧱 Bricks' side sheet, full width under 480 px). -->
        @for (p of panels(); track p.id) {
          <bx-dialog side [open]="true" [label]="p.heading + ' ' + p.summary" (closed)="p.close()">
            <ng-container [ngTemplateOutlet]="p.body" />
          </bx-dialog>
        }
      }
    </div>
  `,
  styles: `
    .rv-wrap {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1rem;
    }
    /* The toolbar may sit in the Workshop panel's head, outside the wrapper: it maps the tokens too. */
    .rv-wrap,
    .rv-tools {
      font-size: 0.85rem;
      color: var(--text);
    }
    @media (min-width: 900px) {
      /* 320 px, as drawn, and 2 px less between: at 1440 px the River keeps four queues with every line on. The dock
         brings its own room, and the reader can drag it wider. */
      .rv-wrap:has(.rv-plan:not(.rv-plan-full)) {
        grid-template-columns: minmax(0, 1fr) auto;
        column-gap: 0;
      }
      /* In a Workshop view of fixed height (else the percentages fall back to auto), the river and the
         column beside it share the last row, the room left under the lines above, so neither can make the view scroll
         whatever the language or font: the river clips at that row (its own scroll area is sized to fit it, room) and
         the column is never taller, its steps or sections scrolling inside it. */
      :host {
        display: block;
        block-size: 100%;
      }
      .rv-wrap {
        block-size: 100%;
        grid-template-rows: auto auto minmax(0, 1fr);
      }
      .rv-wrap:has(> .rv-found:empty) {
        grid-template-rows: auto minmax(0, 1fr);
      }
      .rv-river,
      .rv-plan:not(.rv-plan-full) {
        grid-row: -2 / -1;
      }
      .rv-river {
        min-block-size: 0;
        overflow: clip;
      }
      .rv-plan:not(.rv-plan-full),
      .rv-plan:not(.rv-plan-full) nerv-plan-column {
        block-size: 100%;
      }
    }
    /* Full screen, the four Bricks cards; Run, Planned and Unplanned are quiet cards. */
    .rv-plan-full {
      --bx-card-padding: var(--bx-space-3);
      --bx-card-header-padding: var(--bx-space-2) var(--bx-space-3) 0;
      --bx-card-gap: var(--bx-space-2);
      /* The mock draws these titles a step larger than a quiet card's 12 px. */
      --bx-card-title-size: var(--bx-font-size-md);
    }
    .rv-plan nerv-plan-column {
      flex: 1 1 auto;
      min-block-size: 0;
    }
    /* The full-screen plan covers the River: what lies behind it is hidden too, so nothing under it is read or
       measured (its queue tabs sit right behind the plan's rows now that the River has the panel's top). */
    .rv-wrap:has(> .rv-plan-full) > :not(.rv-plan) {
      visibility: hidden;
    }
    .rv-plan-full {
      position: fixed;
      inset: 0;
      z-index: 30;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      gap: 0.75rem;
      box-sizing: border-box;
      padding: 1rem;
      background: var(--bg);
    }
    .rv-plan-close {
      align-self: flex-end;
    }
    .rv-river {
      min-inline-size: 0;
      /* As drawn, a batch's status leaves its count and hours whole in a narrow column. */
      --bx-badge-padding: 2px var(--bx-space-1);
      container-type: inline-size;
      --rv-gap-least: 0.75rem;
      --rv-gap-room: var(--bx-river-gap-return);
    }
    /* Every dependency's line: room for three beside each other, 10px apart, at any number of queues; with less
       some lines were left out, and with five queues all of them. */
    .rv-river.rv-lines-on ::ng-deep .bx-rv[data-needs] {
      --rv-gap-room: calc(var(--bx-river-gap-needs) + 10px);
      --rv-gap-least: var(--rv-gap-room);
    }
    /* What a batch waits on, and through which batch, has two lines on its card; waitsNote counts what they do not hold. */
    .rv-river.rv-lines-on ::ng-deep :is([data-zone='queued'], [data-zone='future']) .bx-bb-note-text {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      margin-block-end: var(--bx-space-2);
      padding-block-end: 0;
      white-space: normal;
    }
    /* The switch off: where the queues do not fit and the River scrolls sideways anyway, the gaps have room for the lines
       of the card looked at. Where they fit, all stays as it is. */
    .rv-river ::ng-deep .bx-rv {
      --bx-river-gap-min: clamp(
        var(--rv-gap-least),
        (
            var(--bx-rv-rail, 0px) + var(--bx-rv-columns, 1) * var(--bx-rv-column-min) + (var(--bx-rv-columns, 1) - 1) *
              var(--rv-gap-least) - 100cqi
          ) * 999,
        var(--rv-gap-room)
      );
    }
    /* The unbatched list's time column is 6rem in Bricks and cut "tomorrow ~02:05" at its start: a longer
       label wraps inside the column instead (see the class comment). */
    .rv-river ::ng-deep .bx-rv-flow-label {
      white-space: normal;
      text-wrap: balance;
      text-align: end;
    }
    /* The page's own paragraph size is not the board's: a lander's and a train's name are the size of their card. */
    .rv-river ::ng-deep bx-landing-board p {
      font-size: inherit;
    }
    /* A stacked card's second line is one line: what the step is gives way, its finish never. */
    .rv-river ::ng-deep bx-batch-band .bx-sc-two .bx-sc-row-state {
      flex: 0 1 auto;
    }
    .rv-river ::ng-deep bx-batch-band .bx-sc-two .bx-sc-meta-text {
      flex: none;
    }
    /* The arrow is drawn, not read: the button's name stays its word. */
    .rv-now::before {
      content: '↓ ';
    }
    .rv-now {
      border-color: var(--accent);
      color: var(--accent);
      font-weight: 600;
    }
    .rv-tools,
    .rv-found {
      grid-column: 1 / -1;
      margin: 0;
    }
    .rv-found {
      color: var(--muted);
    }
    /* Its line is always kept free over the River, so that saying it moves nothing. */
    .rv-wrap {
      position: relative;
      padding-block-start: 1.5rem;
    }
    /* From 900 px the grid's own gap gives most of that room, unless a search answer has its line there. */
    @media (min-width: 900px) {
      .rv-wrap:has(> .rv-found:empty) {
        padding-block-start: 0.5rem;
      }
    }
    .rv-alerts {
      display: grid;
      gap: var(--bx-space-2);
    }
    .rv-alerts [bx-alert-actions] {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
    /* The landers' line lies over the wrapper's top: the alerts start under it. */
    .rv-alerts-under {
      margin-block-start: 1rem;
    }
    .rv-unread {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      margin: 0;
      color: var(--warn);
      line-height: 1.5rem;
      white-space: nowrap;
    }
    .rv-phone-states {
      margin: 0 0 var(--bx-space-2);
      font-size: var(--bx-font-size-sm);
    }
    .rv-reading {
      margin: 0;
      color: var(--muted);
    }
    .rv-found:empty {
      display: none;
    }
    /* The River's controls are one Bricks toolbar, each label beside its control on one line; the assign
       menu's note follows it (outside it, so its menu keeps its own keys). */
    /* Above the river in the stacking order: + Queue's dialog opens from this row (axe reads the order from the DOM). */
    .rv-tools {
      position: relative;
      z-index: 1;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2) var(--bx-space-4);
    }
    .rv-find,
    .rv-field {
      display: inline-flex;
      align-items: center;
      gap: var(--bx-space-2);
    }
    /* The page's base label and input margins (20 px and 9 px) made the toolbar row 81 px tall. */
    .rv-field {
      margin: 0;
      color: var(--muted);
    }
    .rv-input,
    .rv-btn {
      min-block-size: 32px;
      padding: 0 0.5rem;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
    }
    /* The mock's Find field, about 150 px (mock2-1440.png). */
    .rv-input {
      margin: 0;
      inline-size: 9.5rem;
      max-inline-size: 100%;
    }
    /* From 900 px the Find field gives up its width first (to 5rem) and only then does the row wrap: every
       box sizes for Find at 5rem, then grows; the room left widens Find to the mock's width. */
    @media (min-width: 900px) {
      .rv-tools {
        flex-grow: 1;
        justify-content: flex-end;
      }
      .rv-tools bx-toolbar {
        flex-grow: 1;
        justify-content: flex-end;
      }
      .rv-tools bx-toolbar-group:first-child {
        flex: 1 1 auto;
        inline-size: 5rem;
        max-inline-size: 9.5rem;
      }
      .rv-find,
      .rv-input {
        inline-size: 100%;
      }
    }
    .rv-btn[aria-pressed='true'] {
      border-color: var(--accent);
    }
    .rv-btn {
      cursor: pointer;
    }
    .rv-input:focus-visible,
    .rv-btn:hover,
    .rv-btn:focus-visible {
      border-color: var(--accent);
    }
    @media (max-width: 640px) {
      .rv-input {
        font-size: 16px;
      }
    }
    .rv-tools {
      letter-spacing: normal;
    }
    /* On a phone the mock's one row: Find, Now, Plan and ⋯, close together with no separators. */
    @media (max-width: 899px) {
      .rv-tools {
        --bx-toolbar-gap: var(--bx-space-1);
      }
      .rv-tools bx-toolbar,
      .rv-tools bx-toolbar-group {
        flex-wrap: nowrap;
      }
      /* Find a step takes the room the other controls leave (the Italian words are longer). */
      .rv-tools bx-toolbar-group:first-child {
        flex: 1 1 0;
        min-inline-size: 3.5rem;
      }
      .rv-find,
      .rv-input {
        inline-size: 100%;
      }
    }
    .rv-panel {
      display: grid;
      gap: var(--bx-space-2);
    }
    /* The finished steps over where their PRs stand, each line whole (it wraps), the train a link. */
    .rv-landing {
      padding: var(--bx-space-2) var(--bx-space-3);
      border: 1px solid var(--border);
      border-radius: var(--bx-radius);
      background: var(--panel);
    }
    .rv-landing p {
      margin: 0;
    }
    .rv-landing p + p {
      color: var(--muted);
    }
    .rv-landing a,
    .rv-train-open {
      color: var(--accent);
    }
    .rv-train-open {
      min-block-size: 24px;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
  `,
})
export class RiverView {
  /** Every node of the graph: the queues freeze from all of them, as F-164-T12 does. */
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  /** B-445-T04: the done prerequisites the open part names only by a met edge (metPrerequisites), for held skips. */
  readonly metDone = input<ReadonlyMap<string, unknown>>(new Map());
  /** B-295: the projects' icons and names, so a step reads "🚦 Coordinator:B-020-T01". */
  readonly repos = input<readonly RepoName[]>([]);
  /** F-181-T07: the coding jobs, so a step a job runs on says which agent and since when (F-164-T05). */
  readonly jobs = input<readonly CodingJobSummary[]>([]);
  /**
   * F-181-T29: whether every dependency and order line is drawn; off (the approved drawing), only those of the card
   * picked, focused or under the pointer.
   */
  readonly dependencyLines = model(false);
  /** F-216-T05: the job that NERV runs on a step now, by step; an agent outside NERV has none to open. */
  protected readonly stepJobs = computed(
    () =>
      new Map(
        this.jobs()
          .filter((j) => j.state === 'running' && !j.external && j.stepId)
          .map((j) => [`${j.repoId}:${j.stepId}`, j] as const),
      ),
  );
  protected readonly refLabel = refLabel;
  /** A step in the side panel was picked: the card opens its task panel. */
  readonly stepOpen = output<string>();
  /** F-261-T02: the open step, drawn in the column beside the River; null: none, or the page shows it. */
  readonly step = input<{ name: string; body: TemplateRef<unknown> } | null>(null);
  readonly stepClose = output<void>();
  /** F-191-T13: scroll the landing board into view once, as soon as a train in flight is drawn. */
  readonly atLanding = input(false);

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly store = inject(ForecastStore);
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  protected readonly now = Date.now();
  /** F-181-T07: each queue's latest batch as NERV's queue state keeps it; empty until the service answers. */
  private readonly served = signal<readonly ServedBatch[]>([]);
  /** B-602: the queues whose batch has nothing left to do and nobody on it, though its sweep has not closed it. */
  private readonly over = computed(() => idleOverQueues(this.served(), this.nodes(), this.working(), this.jobs()));
  /** B-435-T02: each queue's batch number; a batch that is closed or over leaves its lane for the past. */
  private readonly split = computed(() => servedLanes(this.served(), this.pastKept(), this.over()));
  /** What each open batch has of `pick`, by queue. */
  private byQueue<V>(pick: (b: ServedBatch) => V | null | undefined): Map<number, V> {
    return new Map(
      this.split().open.flatMap((b) => {
        const v = pick(b);
        return v ? [[b.queue, v] as const] : [];
      }),
    );
  }
  private readonly tiers = computed(() => this.byQueue((b) => b.tiers));
  /** F-181-T07: the steps of each batch on its lane, by queue. */
  private readonly kept = computed((): ReadonlyMap<number, readonly KeptStep[]> => this.byQueue((b) => b.steps));
  /** F-241-T08: whether the last read of the queue state answered. */
  private readonly keptRead = signal(false);
  /** F-185-T19: each queue's store batch with its number and its steps' notes, for the carried steps' links. */
  private readonly storeBatches = computed((): (CarryBatch & { runner: string | null })[] => {
    const open = new Set(this.split().open.map((b) => b.queue));
    return this.served().map((b) => ({
      id: open.has(b.queue) ? `q${b.queue}-b1` : `q${b.queue}-p${b.batch}`,
      queue: b.queue,
      batch: b.batch,
      steps: b.steps,
      runner: b.agent?.runner ?? null,
    }));
  });
  /** F-181-T31: the store's batches before each queue's latest that ended in the last day. */
  private readonly pastKept = signal<readonly PastBatchInput[]>([]);
  /** B-435-T02: each queue's latest store batch once its sweep closed it: drawn in the past, never on its lane. */
  private readonly closedKept = computed((): readonly PastBatchInput[] => this.split().past);
  /** B-435-T02: each queue's closed latest store batch, as the river plans from it. */
  private readonly closedLanes = computed((): ReadonlyMap<number, ClosedLane> => this.split().closed);
  /** B-445-T04: each step's latest skip with the mark it was made under; the forecast leaves out those that still hold. */
  private readonly skipMarks = signal<readonly { step: string; mark: string }[]>([]);
  /** B-435-T02: each queue's latest store batch number, open or closed. */
  private readonly numbers = computed((): ReadonlyMap<number, number> => this.split().numbers);
  /** B-330: each store batch's frozen time (ms), by queue. */
  private readonly frozenAt = computed((): ReadonlyMap<number, number> => this.byQueue((b) => Date.parse(b.frozen)));
  /** F-185-T07: each store batch's note and its steps' briefs from the freeze, by queue and by step. */
  private readonly batchNotes = computed((): ReadonlyMap<number, string> => this.byQueue((b) => b.note));
  private readonly briefs = computed(
    (): ReadonlyMap<string, string> =>
      new Map(this.split().open.flatMap((b) => b.steps.flatMap((s) => (s.brief ? [[s.step, s.brief] as const] : [])))),
  );
  /** F-185-T12: each queue's open PR wait before its next step, from the same read. */
  private readonly prWaits = computed((): ReadonlyMap<number, PrWait> => this.byQueue((b) => b.prWait));
  private readonly reading = inject(QueueHealthReading);
  /** B-441-T06: each queue's health from GET /api/queues/health, by queue; empty until read or when it cannot be. */
  private readonly health = computed((): ReadonlyMap<number, QueueHealth> => this.reading.health() ?? new Map());
  /** B-368-T02: the agent outside NERV's runner on each store batch (`nerv queue N start`), by queue. */
  private readonly agents = computed((): ReadonlyMap<number, QueueAgent> => this.byQueue((b) => b.agent));

  /**
   * F-181-T11: the room left in the area that scrolls the river (the Workshop view, else the window) below the river's own
   * scroll area's top: that area is at most that tall, so it fills the room below the header and scrolls inside.
   */
  protected readonly room = signal<number | null>(null);
  private readonly destroyRef = inject(DestroyRef);
  /** F-181-T13: a window wide enough for the plan column beside the river; narrower, a Plan button opens it. */
  readonly wide = signal(false);
  /** The area that scrolls the river (the Workshop view, else none: the window). */
  private readonly scrollBox = signal<HTMLElement | null>(null);
  /** F-181-T13: the plan column open full screen (a phone's Plan button). */
  protected readonly planOpen = signal(false);
  private readonly planClose = viewChild<ElementRef<HTMLButtonElement>>('planClose');
  /** F-181-T35: the toolbar row, given to the Workshop panel's head. */
  protected readonly riverTools = inject(RiverTools);
  /** F-166-T37: the Workshop's one saved Show done, switched here, in the Workshop, the Summary and Settings. */
  protected readonly viewsStore = inject(WorkshopViewsStore);
  protected readonly showDone = computed(() => this.viewsStore.views().showDone);
  private readonly toolsTemplate = viewChild.required<TemplateRef<unknown>>('tools');
  /** F-181-T15: Assign to… for the pool's chips and the plan column. */
  protected readonly assign = viewChild(AssignMenu);
  protected readonly today = isoDay(this.now);

  constructor() {
    effect(() => this.riverTools.template.set(this.toolsTemplate()));
    // B-356-T01: a batch picked takes the place of a train's panel.
    effect(() => {
      if (this.selected() === null) return;
      this.openedTrain.set(null);
      // All of it untracked: the dock reads and writes its own folds, which would run this again without end.
      untracked(() => this.column()?.show('batch'));
    });
    void this.viewsStore.read();
    // F-191-T13: the agenda's train line: once a train in flight is drawn, the landing board scrolls into view.
    let landed = false;
    // Once the reader has scrolled or pressed a key, the view is theirs: a late read never moves it.
    const acted = () => (landed = true);
    const left = new AbortController();
    this.destroyRef.onDestroy(() => left.abort());
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown'])
      document.addEventListener(type, acted, { capture: true, once: true, signal: left.signal });
    effect(() => {
      if (landed || !this.atLanding() || !this.opened() || !this.trains().some((x) => !x.landed)) return;
      landed = true;
      afterNextRender(
        () => this.host.nativeElement.querySelector('[data-testid="rv-board"]')?.scrollIntoView({ block: 'start' }),
        { injector: this.injector },
      );
    });
    inject(DestroyRef).onDestroy(() => this.riverTools.template.set(null));
    const media = matchMedia('(min-width: 900px)');
    afterNextRender(() => {
      const widen = () => this.wide.set(media.matches);
      media.addEventListener('change', widen);
      widen();
      this.destroyRef.onDestroy(() => media.removeEventListener('change', widen));
    });
    const measure = () => {
      let box = this.host.nativeElement.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      this.scrollBox.set(box);
      // F-181-T23: the river's scroll area gets the room left below its own top, which the max height bounds: bx-river's
      // tools (and its queue tabs on a narrower window) sit above it and its tab panel's padding below it, so the area
      // around the river never scrolls as well; its floor only keeps a sliver usable on a very short window. The column
      // beside it starts at the river's top and keeps its own floor, so its head and meta always show.
      // B-355: beside the column (900 px and wider) the grid row stretches the river, so its bottom minus the area's is
      // empty stretch, not content: what bx-river draws under its scroll area (a tab panel's padding) is read from the
      // boxes between them, and the area ends at the row's end. Narrower, the river follows its content: what lies under
      // the area is the river's bottom minus the area's, and the area ends above the bottom of the area that scrolls.
      const padding = (area: Element, river: Element) => {
        let sum = 0;
        for (let e = area.parentElement; e && e !== river; e = e.parentElement) {
          const s = getComputedStyle(e);
          sum += parseFloat(s.paddingBottom) + parseFloat(s.borderBottomWidth) + parseFloat(s.marginBottom);
        }
        return sum + parseFloat(getComputedStyle(area).marginBottom);
      };
      const fit = () => {
        const river = this.host.nativeElement.querySelector('bx-river');
        const area = river?.querySelector('.bx-rv-scroll') ?? river;
        // B-361: on a phone the area that scrolls the river follows its content up to its max height (the window
        // below its top): that max, not its height now, is the room, else a short river keeps itself short.
        const max = box ? parseFloat(getComputedStyle(box).maxHeight) : NaN;
        const height = box ? Math.max(box.clientHeight, Number.isFinite(max) ? max : 0) : window.innerHeight;
        const top = (e: Element | null | undefined) =>
          e ? e.getBoundingClientRect().top - (box?.getBoundingClientRect().top ?? 0) + (box?.scrollTop ?? 0) : 0;
        const room =
          river && area && media.matches
            ? river.getBoundingClientRect().bottom -
              area.getBoundingClientRect().top -
              (area === river ? 0 : padding(area, river))
            : height -
              top(area) -
              (river && area ? river.getBoundingClientRect().bottom - area.getBoundingClientRect().bottom : 0) -
              16;
        this.room.set(Math.max(96, Math.floor(room)));
      };
      const sizes = new ResizeObserver(fit);
      sizes.observe(box ?? document.documentElement);
      addEventListener('resize', fit);
      // The host is inline, so a ResizeObserver never sees it change: watch the river's wrapper, whose height moves
      // with the lines above the river (the tools wrapping, a search answer), and bx-river, whose own tools and queue
      // tabs come and go with its width while the column beside it may keep the wrapper's height.
      for (const e of this.host.nativeElement.querySelectorAll('.rv-wrap, bx-river')) sizes.observe(e);
      // B-355: bx-river swaps what sits above its scroll area (its queue tabs below its phone width, the what-if line)
      // without changing its own size, which beside the column the grid row holds: the area moves, so measure again.
      const swaps = new MutationObserver(fit);
      const river = this.host.nativeElement.querySelector('bx-river');
      if (river) swaps.observe(river, { childList: true });
      // On a phone the box's max height is written after the river's tabs moved, and changes no size by itself.
      if (box) swaps.observe(box, { attributeFilter: ['style'] });
      fit();
      this.destroyRef.onDestroy(() => {
        sizes.disconnect();
        removeEventListener('resize', fit);
        swaps.disconnect();
        if (box) box.style.overflow = '';
      });
    };
    // Measured once the River is drawn, after its first landing read.
    let measured = false;
    effect(() => {
      if (measured || !this.river()) return;
      measured = true;
      afterNextRender(measure, { injector: this.injector });
    });
    const waited = setTimeout(() => this.opened.set(true), FIRST_READ_MS);
    this.destroyRef.onDestroy(() => clearTimeout(waited));
    // The full-screen plan is modal: the view behind it does not scroll while it is open.
    effect(() => {
      const box = this.scrollBox();
      if (box) box.style.overflow = this.planOpen() ? 'hidden' : '';
    });
    // The full-screen plan takes the focus when it opens.
    effect(() => this.planClose()?.nativeElement.focus());
    this.readLive();
    // B-368-T02: the queues, their agents and the landers change while the page is open: read again every 30 s.
    const live = setInterval(() => this.readLive(), LIVE_EVERY_MS);
    onQueuesMoved(() => this.readQueues());
    this.destroyRef.onDestroy(() => clearInterval(live));
  }

  /** The queues' batches and controls; the health of each has its own reading. */
  private readQueues(): void {
    void this.session
      .request('live-index/queue-batches')
      .then((r) => {
        this.served.set((r as { batches?: ServedBatch[] }).batches ?? []);
        this.pastKept.set((r as { past?: PastBatchInput[] }).past ?? []);
        this.keptRead.set(true);
        this.skipMarks.set((r as { skipMarks?: { step: string; mark: string }[] }).skipMarks ?? []);
      })
      .catch(() => {
        this.keptRead.set(false);
        /* not read: every queue's batch is frozen from the order, as before */
      });
    void this.store.readControls();
  }

  private readLive(): void {
    this.readQueues();
    void this.reading.read();
    // F-238-T02: where each done step's PR stands, for the finished batches' landing lines.
    void this.session
      .request('live-index/step-landings')
      .then((r) => {
        const a = r as { state?: string; steps?: StepLanding[] };
        this.prLandings.set(
          a.state === 'ready'
            ? (a.steps ?? []).flatMap((x) => (x.landing.status === 'unknown' ? [] : [x.landing as PrLanding]))
            : null,
        );
      })
      .catch(() => this.prLandings.set(null));
    // A read that fails, or is slow, keeps the last good landers and trains, and the line over the River says so.
    const slow = setTimeout(() => this.unread.set(true), this.opened() ? SLOW_READ_MS : FIRST_READ_MS);
    void this.session
      .request('landing-zone')
      .then((r) => {
        const view = r as LandingZoneView;
        this.unread.set(view.state !== 'ready');
        if (view.state !== 'ready') return this.trainsRead.update((s) => (s === 'read' ? s : 'failed'));
        this.trainsRead.set('read');
        this.zone.set(view);
        this.landing.set(view.trains);
        this.landersReadAt.set(Date.now());
      })
      .catch(() => {
        this.unread.set(true);
        this.trainsRead.update((s) => (s === 'read' ? s : 'failed'));
      })
      .finally(() => {
        clearTimeout(slow);
        this.opened.set(true);
      });
  }

  /**
   * F-238-T04 (owner 2026-12-22): the River is drawn with its landers in place: after the first landing read, or
   * FIRST_READ_MS. From then on nothing that arrives moves the now line (🧱 Bricks:B-096-T01).
   */
  protected readonly opened = signal(false);
  /** F-191-T03: the merge trains from gh, for the landing board (open) and the past (landed in the last day). */
  private readonly landing = signal<readonly LandingTrainView[]>([]);
  /** F-238-T04: whether the last landing read failed or is late, and when one last answered. */
  private readonly unread = signal(false);
  private readonly landersReadAt = signal<number | null>(null);
  /** B-528: whether the trains were ever read; until they are, a past batch is not "in no train", it is not known. */
  private readonly trainsRead = signal<'pending' | 'read' | 'failed'>('pending');
  protected readonly unreadWords = computed(() => {
    const at = this.landersReadAt();
    if (!this.unread()) return '';
    return at === null ? this.t().rvUnread : this.t().rvUnreadKept.replace('{time}', this.clock(at));
  });
  private readonly zone = signal<Extract<LandingZoneView, { state: 'ready' }> | null>(null);
  /** F-238-T04: the landing board: each repository's lander with what it waits on, its queues and its trains. */
  protected readonly board = computed((): LandingLander[] => {
    const zone = this.zone();
    if (!zone) return [];
    const t = this.t();
    const check = (c: { name: string; url: string }) => (c.url ? { name: c.name, href: c.url } : c.name);
    const failed = new Map(
      zone.prs.map((p) => {
        const runs = new Map(p.runs?.map((r) => [r.name, r.url]));
        return [`${p.repo}#${p.number}`, p.failed.map((name) => check({ name, url: runs.get(name) ?? '' }))];
      }),
    );
    return landingBoard(zone, this.storeSteps(), t).map((l) => {
      const { mark, name } = repoMark(this.repos(), l.repo);
      const link = (pr: number) => ({
        label: `#${pr}`,
        href: `https://github.com/voidbrain/${l.repo}/pull/${pr}`,
        from: from(pr),
        failedChecks: failed.get(`${l.repo}#${pr}`) ?? [],
      });
      const reasons = landerReasons(l, t);
      const from = (pr: number) => (l.queuesOf.get(pr) ?? []).map((q) => this.queueName(q)).join(', ');
      return {
        id: l.repo,
        // On a phone it is its tab's name too, "🧱 Bricks" as drawn, so that the tabs keep to one row.
        repository: this.river()?.narrow() ? name : t.rvLbName.replace('{project}', name),
        ...(mark === name ? {} : { mark }),
        queues: l.queues.map((q) => this.queueName(q)),
        waiting: l.waiting.map((w) => ({ ...link(w.number), ...opensStep(l, w, this.storeSteps(), this.nodes()) })),
        ...needWork(l, t),
        trains: l.trains.map((x) => ({
          ...this.drawnTrain(x, false),
          // The card is its repository's and each PR says its own state: no project, check or count is said twice.
          label: t.rvTrain.replace('{project}', '').replace('{n}', String(x.number)),
          expectedMerge: this.mergesAt(x),
          failedChecks: x.failed.map(check),
          prs: x.prs.map((p) => ({ ...link(p.number), state: p.checks ?? x.checks, merged: p.merged })),
        })),
        noTrain: t.rvLbNoTrain,
        noTrainReason: l.noTrainReason,
        queueReasons: Object.fromEntries([...reasons.queues].map(([q, why]) => [this.queueName(q), why])),
        ...(reasons.train ? { trainReason: reasons.train } : {}),
      };
    });
  });
  protected readonly boardLabels = computed((): Partial<LandingBoardLabels> => {
    const t = this.t();
    return {
      board: t.rvLbBoard,
      landers: t.rvLbLander,
      trains: t.rvLbTrains,
      fedBy: t.rvLbFedBy,
      waitingOn: t.rvLbWaitingOn,
      waitingCount: t.rvLbCount,
      states: { passed: t.rvJobPassed, running: t.rvJobRunning, failed: t.rvJobFailed, waiting: t.rvPrWaiting },
      checksOf: t.rvLbChecks,
      failedChecks: t.rvLbFailed,
      checkFailed: t.rvLbFailedOne,
      checksFailed: t.rvLbFailedMany,
      newTab: t.rvNewTab,
      details: t.rvLbDetails,
      more: t.rvLbMore,
      less: t.rvLbLess,
      needsWork: t.rvLbNeedsWork,
      needWork: t.rvLbNeedWork,
      prCount: t.rvLbPr,
      prsCount: t.rvLbPrs,
      from: t.rvLbFedBy,
      stack: t.rvStack,
      // F-238-T08: a return line in words, on the card it leaves.
      fixedIn: t.rvReturnFixedIn,
      nobody: t.rvReturnNobody,
      outside: t.rvReturnOutside,
    };
  });
  /** F-238-T02: the PRs of the done queue steps as GitHub has them; null until read, or when they cannot be. */
  private readonly prLandings = signal<readonly PrLanding[] | null>(null);
  /**
   * F-238-T02: each batch whose steps are all done or skipped (a running band Finished, a past one) with a PR read, by
   * its River id: where its PRs stand. Finished only when every PR read merged; an unread PR never makes it wait.
   */
  private readonly landings = computed(() => {
    const prs = this.prLandings();
    const kept = this.kept();
    const out = new Map<string, BatchLanding>();
    const add = (id: string, steps: readonly { step: string; state: string; pr?: number | null }[]) => {
      const l = batchLanding(steps, prs);
      if (l) out.set(id, l);
    };
    for (const b of this.plan()) if (b.zone === 'running' && b.status === 'done') add(b.id, kept.get(b.queue) ?? []);
    for (const b of [...this.pastKept(), ...this.closedKept()]) add(`q${b.queue}-p${b.batch}`, b.steps);
    return out;
  });
  /** F-238-T03: each done step's PR and its state in words, by its batch's River id and its own, for its tick. */
  private readonly tickDetails = computed(() => {
    const t = this.t();
    const byKey = new Map((this.prLandings() ?? []).map((p) => [`${p.repo}#${p.number}`, p]));
    const out = new Map<string, string>();
    const add = (id: string, steps: readonly { step: string; state: string; pr?: number | null }[]) => {
      for (const s of steps)
        if (s.state === 'done' && typeof s.pr === 'number')
          out.set(`${id} ${s.step}`, stepPrLine(s.pr, byKey.get(`${s.step.split(':')[0]}#${s.pr}`), t));
    };
    for (const [queue, steps] of this.kept()) add(`q${queue}-b1`, steps);
    for (const b of [...this.pastKept(), ...this.closedKept()]) add(`q${b.queue}-p${b.batch}`, b.steps);
    return out;
  });
  /** F-238-T02: a batch's landing line ("1 waiting for review · 1 PR checks 9/14 ⏳ · 1 sent back ✋") and its train. */
  private landingLine(l: BatchLanding): { line: string; train: { label: string; href: string } | null } {
    const t = this.t();
    const line = landingParts(l, {
      review: t.rvLandReview,
      approved: t.rvLandApproved,
      outdated: t.rvLandOutdated,
      checks: t.rvLandChecks,
      sentBack: t.rvLandSentBack,
      failed: t.rvLandFailed,
      conflict: t.rvLandConflict,
      behind: t.rvLandBehind,
      closed: t.rvLandClosed,
      merged: t.rvLandMerged,
    }).join(' · ');
    const train = l.train && {
      label: t.rvTrain.replace('{project}', '').replace('{n}', String(l.train.number)).trim(),
      href: `https://github.com/voidbrain/${l.train.repo}/pull/${l.train.number}`,
    };
    return { line, train };
  }
  /** F-238-T02: "Steps finished" on a line of its own while a PR waits, then the landing line and its train. */
  private landingNote(l: BatchLanding, state: string | null = null): { noteLead?: string; note: string } {
    const { line, train } = this.landingLine(l);
    return {
      ...(l.finished ? {} : { noteLead: this.t().rvStepsFinished }),
      note: [...(state ? [state] : []), line, ...(train ? [train.label] : [])].join(' · '),
    };
  }
  protected readonly pickedLanding = computed(() => {
    const id = this.selected();
    const l = id === null ? undefined : this.landings().get(id);
    if (!l) return null;
    const drawn = l.train && this.landing().find((x) => x.repo === l.train!.repo && x.number === l.train!.number);
    return { ...this.landingLine(l), drawn: drawn ? this.drawnTrain(drawn, this.several()) : null };
  });
  protected readonly trains = computed((): RiverTrain[] => {
    // The past goes down to now, whatever its repository; the reader's lists come one repository at a time.
    const landed = this.landing()
      .filter((x) => x.landed)
      .sort((a, b) => (a.mergedAt ?? '').localeCompare(b.mergedAt ?? ''));
    // A lander with no train PR yet is its card on the landing board, not a train.
    const open = this.landing().filter((x) => !x.landed && x.number !== null);
    return [...landed, ...open].map((x) => this.drawnTrain(x, this.several()));
  });
  /** A train names its project only when trains of more than one project are drawn; each PR cell always does. */
  private readonly several = computed(() => new Set(this.landing().map((x) => x.repo)).size > 1);
  /** "~11:20" on a train's card, the day too when it is not today; none for a failed train, or one later than that. */
  private mergesAt(x: LandingTrainView): string | undefined {
    const at = x.checks === 'failed' ? null : expectedMerge(x, this.repoHours(x.repo));
    if (at === null || at < Date.now()) return undefined;
    const lang = this.language();
    const today = isoDay(at) === this.today;
    return `~${today ? formatDate(new Date(at).toISOString(), lang).time : nearWhen(at, this.now, lang)}`;
  }
  private drawnTrain(x: LandingTrainView, several: boolean, panel = false): RiverTrain {
    const { mark, name } = repoMark(this.repos(), x.repo);
    const train = riverTrain(x, {
      t: this.t(),
      lang: this.language(),
      repos: this.repos(),
      hours: this.repoHours(x.repo),
      now: this.now,
      several,
      panel,
    });
    // F-238-T04 (owner 2026-12-22): every train shows its project's icon, its name for the hover and a screen reader.
    const marked = { ...train, ...(mark === name ? {} : { mark, project: name }) };
    if (!x.landed) return marked;
    // The past's line (matrix-1440.png): ✓, the queues its batches came from, and its day only when it is not today.
    const t = this.t();
    const from = prQueues(this.storeSteps(), x.repo, x.members).map((q) => this.queueName(q));
    return {
      ...marked,
      label: [
        '✓ ' +
          t.rvTrainLanded
            .replace(
              '{train}',
              t.rvTrain
                .replace('{project}', mark === name ? name : '')
                .replace('{n}', String(x.number))
                .trim(),
            )
            .replace('{time}', formatDate(x.mergedAt!, this.language()).time),
        ...(from.length ? [`${t.rvLbFedBy} ${from.join(', ')}`] : []),
      ].join(' · '),
      ...(isoDay(Date.parse(x.mergedAt!)) === this.today ? { day: undefined } : {}),
    };
  }
  /** F-238-T08: the lines of work that goes back down the River, only where both ends are known (src/river-returns.ts). */
  protected readonly returns = computed((): RiverReturn[] => {
    const repos = this.repos();
    const kept = new Map([...this.kept()].map(([q, steps]) => [q, new Map(steps.map((s) => [s.step, s]))]));
    const plan = [...(this.whatIfPlan()?.plan ?? this.plan())].sort((a, b) => a.round - b.round);
    const end = (id: string) => {
      const b = plan.find((x) => x.id === id);
      return { id, label: b ? this.label(b) : id };
    };
    const batches = plan.map((b) => ({
      id: b.id,
      planned: b.zone !== 'running',
      steps: b.steps.map((s) => {
        const of =
          b.zone === 'running' ? (kept.get(b.queue)?.get(s.id) as { pr?: number | null } | undefined) : undefined;
        return { id: s.id, done: s.done, skipped: s.skipped, pr: of?.pr ?? null };
      }),
    }));
    // F-241-T08: the steps with an open PR and whether something is on them; null while the queues or jobs are unread.
    const now = new Date(this.now);
    const steps =
      this.keptRead() && this.store.jobsRead()
        ? this.nodes().map((n) => ({
            id: n.id,
            prs: n.prs.flatMap((p) => (p.state === 'open' ? [p.number] : [])),
            busy: (workingMarker(n, this.jobs(), now)?.source ?? 'pr') !== 'pr',
          }))
        : null;
    const why = (
      ...[kind, what, reason]: [Parameters<typeof backReason>[0], string, Parameters<typeof backReason>[2]]
    ) => {
      const said = backReason(kind, what, reason, this.t());
      return said ? { reason: said } : {};
    };
    return riverReturns(this.landing(), this.zone()?.prs ?? [], batches, this.jobs(), steps).map((r): RiverReturn => {
      const repo = r.kind === 'carry' ? r.step.slice(0, r.step.indexOf(':')) : r.repo;
      const { mark, name } = repoMark(repos, repo);
      const marked = mark === name ? {} : { mark };
      if (r.kind === 'carry')
        return {
          kind: 'carry',
          what: this.cardIds().get(r.step) ?? refName(repos, r.step),
          ...marked,
          from: end(r.from),
          to: end(r.to),
          ...why(
            'moved',
            this.cardIds().get(r.step) ?? refName(repos, r.step),
            r.reason ?? plan.find((b) => b.id === r.from)?.steps.find((s) => s.id === r.step)?.reason,
          ),
        };
      if (r.kind === 'sent-back')
        return {
          kind: 'fix',
          what: `#${r.pr}`,
          ...marked,
          from: { id: r.repo, label: this.t().rvLbName.replace('{project}', name) },
          ...(r.to ? { to: end(r.to) } : r.outside ? { outside: true } : {}),
          ...why('sent-back', `#${r.pr}`, r.reason),
        };
      const label = this.t().rvTrain.replace('{project}', '').replace('{n}', String(r.train)).trim();
      const failed = this.landing().find((x) => x.repo === r.repo && x.number === r.train)?.failed ?? [];
      const what = r.pr === null ? label : `#${r.pr}`;
      return {
        kind: 'fix',
        what,
        ...marked,
        from: { id: `${r.repo}#${r.train}`, label },
        ...(r.to ? { to: end(r.to) } : { outside: true }),
        ...why('failed', what, r.reason ?? failedWhy(failed, this.t())),
      };
    });
  });
  /** The store's batches with their steps' PRs: the running ones, then the past. */
  private readonly storeSteps = computed(() => [
    ...[...this.kept()].map(([queue, steps]) => ({ queue, steps })),
    ...this.pastKept(),
    ...this.closedKept(),
  ]);
  /** B-356-T01: the train whose panel is open (a head's press), by its River id; null when none. */
  /** F-238-T02: the batch whose panel opened the train's; null when its own head did. */
  private trainFrom: string | null = null;
  private readonly openedTrain = signal<string | null>(null);
  private readonly river = viewChild(BxRiver);
  /** One queue at a time, so no line across the queues: none is missing there. */
  protected readonly onPhone = computed(() => !!this.river()?.narrow());
  /** B-356-T01: the open train with its project and the batches it carried. */
  protected readonly trainPanel = computed(() => {
    const id = this.openedTrain();
    const x = this.landing().find((l) => trainId(l) === id);
    if (!x) return null;
    const train = this.drawnTrain(x, this.several(), true);
    const { mark, name } = repoMark(this.repos(), x.repo);
    return {
      train,
      project: mark === name ? name : `${mark} ${name}`,
      batches: this.batches().filter((b) => b.train === train.id),
    };
  });
  private readonly trainBody = viewChild.required<TemplateRef<unknown>>('trainBody');
  private readonly batchBody = viewChild.required<TemplateRef<unknown>>('batchBody');
  private readonly column = viewChild(PlanColumn);
  /** F-261-T02: the step, the landing and the batch open now. */
  protected readonly panels = computed((): OpenedPanel[] => {
    const step = this.step();
    const train = this.trainPanel();
    const g = this.picked();
    return [
      ...(step
        ? [
            {
              id: 'step' as const,
              heading: this.words().step,
              summary: step.name,
              body: step.body,
              close: () => this.stepClose.emit(),
            },
          ]
        : []),
      ...(train
        ? [
            {
              id: 'train' as const,
              heading: this.words().landing,
              summary: train.train.label,
              body: this.trainBody(),
              close: () => this.closeTrain(),
            },
          ]
        : []),
      ...(g
        ? [
            {
              id: 'batch' as const,
              heading: this.t().gpBatch,
              summary: `${queueName(g.queue)}·${g.number}`,
              body: this.batchBody(),
              close: () => this.closePanel(),
            },
          ]
        : []),
    ];
  });
  private readonly words = computed(() => DOCK_WORDS[this.lang.lang() === 'it' ? 'it' : 'en']);
  protected openStep(id: string): void {
    this.stepOpen.emit(id);
    this.column()?.show('step');
  }
  /** F-191-T30: the step that opened a PR which did not land, its batch closed or not. */
  protected openPr = (repo: string, label: string): void =>
    this.openStep(prStep(this.storeSteps(), this.nodes(), repo, label)!);
  protected readonly trainLabels = computed(() => trainPanelLabels(this.t()));
  /**
   * B-356-T01: a train's head opens its panel (the batch panel makes way) and takes the focus: on its heading
   * (tabindex -1), not its close button, whose tooltip covered the facts below it (review of #1925).
   */
  protected openTrain(train: RiverTrain, from: string | null = null): void {
    this.trainFrom = from;
    this.selected.set(null);
    this.openedTrain.set(train.id);
    // The dock gives its panel the focus itself.
    if (this.wide()) return this.column()?.show('train');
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
  /** B-356-T01: Close and Escape hide the panel and give the focus back to the train's head, or to the batch it was opened from. */
  protected closeTrain(): void {
    const id = this.openedTrain();
    if (id === null) return;
    this.openedTrain.set(null);
    if (this.trainFrom !== null) return this.focusBatch(this.trainFrom);
    const place = this.trains().find((x) => x.id === id)?.landed ? 'bx-river' : 'bx-landing-board';
    this.focusStill(`${place} [data-train-id="${CSS.escape(id)}"] button`);
  }
  protected readonly selected = signal<string | null>(null);
  /** F-181-T32: the runs and the queues in parallel in one line, for the folded Run panel. */
  protected readonly runSummary = computed(() => {
    const t = this.t();
    const lang = this.lang.lang() === 'it' ? 'it' : 'en';
    return runLine(
      runRows({ ...this.store.saved(), queues: this.lanes() }, this.now, this.lastLane()),
      {
        now: t.rvRunNow,
        nowOne: t.rvRunNowOne,
        later: t.rvRunLater,
        queue: t.rvQueue,
        queues: t.rvRunQueues,
        queuesOne: t.rvRunQueuesOne,
      },
      (at) => nearWhen(at, this.now, lang),
      // B-435-T02: a stopped queue is not one in parallel.
      new Set(
        this.store
          .controls()
          .filter((c) => c.control === 'stopped')
          .map((c) => c.queue),
      ),
    );
  });
  /**
   * F-181-T25: Escape and a click outside (not on a batch, which switches it, nor at the end of a pan, nor while the
   * task panel or the chat has the page) close the batch panel; the focus goes back to its batch.
   */
  protected closePanel(): void {
    const id = this.selected();
    if (id === null) return;
    this.selected.set(null);
    this.focusBatch(id);
  }
  private focusBatch(id: string): void {
    this.focusStill(`[data-batch-id="${CSS.escape(id)}"] button`);
  }
  private focusStill(at: string): void {
    this.host.nativeElement.querySelector<HTMLElement>(at)?.focus({ preventScroll: true }); // half out of view too: the River stays
  }
  private press: { x: number; y: number } | null = null;
  /** A press the browser cancels (it took the gesture) leaves no position behind. */
  protected pressAt(e: PointerEvent | null): void {
    this.press = e && { x: e.clientX, y: e.clientY };
  }
  /** F-261-T02: a click in the column, on a batch or on a landing leaves the open step in its panel. */
  inColumn(e: Event): boolean {
    return e
      .composedPath()
      .some((el) => el instanceof Element && el.matches('.rv-plan, bx-batch-band, bx-landing-board'));
  }
  /** The panel is open and the task panel or the chat does not hold the page: a click or Escape is the river's. */
  private ours(e: Event, inside: string): boolean {
    if (this.selected() === null || document.documentElement.classList.contains('wg-sheet-open')) return false;
    return !e.composedPath().some((el) => el instanceof Element && el.matches(inside));
  }
  protected clickOutside(e: MouseEvent): void {
    const p = this.press;
    this.press = null;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) return;
    // The column, and the phone's full-screen panels and their buttons, leave it open.
    if (this.ours(e, 'bx-batch-band, bx-dialog, nerv-workshop-chat, .rv-plan, .rv-plan-open')) this.closePanel();
  }
  protected escape(e: Event): void {
    if (e.defaultPrevented || this.planOpen() || !this.ours(e, 'nerv-workshop-chat')) return;
    e.preventDefault();
    this.closePanel();
  }

  /** F-170-T34: the Timeline's forecast plan: its measured speed, saved settings and provider allowances. */
  private readonly forecastPlan = computed(() => this.store.plan(this.nodes(), this.now));
  protected readonly settings = computed(() => this.forecastPlan().settings);
  /**
   * F-185-T24: the queues in parallel the river draws, a stopped one included (its head offers Resume); the forecast's
   * count (`settings().queues`) leaves the stopped ones out (owner 2026-12-16, "1800 lowers").
   */
  private readonly lanes = computed(() => this.store.saved().queues ?? 1);
  protected readonly forecast = computed(() =>
    forecast(this.nodes(), this.settings(), this.forecastPlan().speed, this.now),
  );
  /** The search's answer, and why no landing is said, on the one line over the River. */
  protected readonly foundLine = computed(() => [this.found(), this.noDate()].filter(Boolean).join(' · '));
  /** F-258-T10: why no landing is said; empty when there is one. */
  protected readonly noDate = computed(() => noDateText(this.forecast(), this.language()));
  // B-434: the plan spans the drawn lanes and drops the stopped queues by number, not the last ones.
  private readonly plan = computed(() => this.planFor(this.lanes(), this.forecast()));
  /** The forecast's items by step, for the cards' and notes' times. */
  private readonly forecastById = computed(() => new Map(this.forecast().items.map((i) => [i.id, i])));
  /** F-185-T61: what a Save would start in the queues whose jobs are used up, beside the plan. */
  protected readonly drafts = computed(() => draftBands(...this.planInput(this.lanes(), this.forecast()), this.plan()));
  private planFor(queues: number, fc: Forecast): RiverPlanBatch[] {
    return riverPlan(...this.planInput(queues, fc));
  }
  private planInput(queues: number, fc: Forecast): Parameters<typeof riverPlan> {
    // F-170-T15: a step on a night queue (its batch or a draft) is in no day queue's planned batch.
    const night = new Set(fc.items.filter((i) => i.night !== undefined).map((i) => i.id));
    const open = new Set(this.split().open.map((b) => b.queue));
    const started = new Set(
      this.served().flatMap((b) => (b.limit && !(b.whole && open.has(b.queue)) ? b.limit.started : [])),
    );
    const options = {
      queues,
      controls: this.store.controls(),
      starts: startDays(fc),
      current: this.kept(),
      frozen: this.frozenAt(),
      numbers: this.numbers(),
      closed: this.closedLanes(),
      landing: new Set(this.landingAbove().keys()),
      limits: this.runLimits(),
      named: this.namedRuns(),
      projects: this.projectRuns(),
      started,
      heldSkips: heldSkipSteps(this.skipMarks(), this.byId(), new Set(this.metDone().keys())),
    };
    return [night.size ? this.nodes().filter((n) => !night.has(n.id)) : this.nodes(), options];
  }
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
  /**
   * F-181-T07: each running batch's step an agent's job or claim runs, else none; B-368-T02: first the step its agent
   * outside NERV said it runs, until it ends.
   */
  protected readonly activeStep = computed(() => {
    const working = this.working();
    const agents = this.agents();
    return new Map(
      this.plan()
        .filter((b) => b.zone === 'running')
        .flatMap((b) => {
          const a = agents.get(b.queue);
          const said = a && !a.ended ? b.steps.find((x) => !x.done && x.id === a.step) : undefined;
          const s = said ?? b.steps.find((x) => !x.done && (working.get(x.id)?.source ?? 'pr') !== 'pr');
          return s ? [[b.id, s.id] as const] : [];
        }),
    );
  });
  /** Review of #1878: the store batches that run now (laneRuns): a step run, its agent not ended, or a NERV job. */
  private readonly runs = computed(() => {
    const active = this.activeStep();
    return new Set(
      this.plan()
        .filter(
          (b) =>
            b.zone === 'running' &&
            laneRuns(
              b.steps.map((x) => x.id),
              { active: active.get(b.id), agent: this.agents().get(b.queue), jobs: this.jobs() },
            ),
        )
        .map((b) => b.id),
    );
  });
  private readonly areas = computed(() => areaOrder(this.nodes()));

  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private when(t: number): string {
    const d = formatDate(new Date(t).toISOString(), this.language());
    return `${d.short} ${d.time}`;
  }

  /**
   * The queue names, which bx-river also uses as its phone tabs' ids: a non-breaking space keeps those ids valid
   * until 🧱 bricks:B-014 is released.
   */
  private namesFor(queues: readonly number[]): string[] {
    return queues.map((q) => this.queueName(q));
  }
  /**
   * B-612: the PRs still landing of each queue above the number, from its latest batch and those of the last day; a night
   * queue has its own place, whatever the number.
   */
  private readonly landingAbove = computed(() => {
    const kept = [...this.kept()].map(([queue, steps]) => ({ queue, steps }));
    const all = landingPrs([...kept, ...this.closedKept(), ...this.pastKept()], this.prLandings(), this.byId());
    const nights = new Set((this.store.saved().nights ?? []).map((n) => n.queue));
    const gone = this.removed();
    return new Map([...all].filter(([queue]) => queue > this.lanes() && !nights.has(queue) && !gone.has(queue)));
  });
  private readonly byId = computed(() => new Map(this.nodes().map((n) => [n.id, n])));
  /** F-185-T43: the queues the owner took off the River. */
  private readonly removed = computed(
    () => new Set(this.store.controls().flatMap((c) => (c.removed ? [c.queue] : []))),
  );
  /** `count` queues without the removed ones, then those above that number that still hold steps or land PRs (B-612). */
  private lanesFor(count: number, plan: readonly RiverPlanBatch[]): number[] {
    const above = new Set([...plan.map((b) => b.queue), ...this.landingAbove().keys()].filter((q) => q > count));
    const gone = this.removed();
    return [...Array.from({ length: count }, (_, i) => i + 1), ...[...above].sort((a, b) => a - b)].filter(
      (q) => !gone.has(q),
    );
  }
  /** F-181-T33 (the mock): "Q-01" (B-448); its runner is muted beside it (🧱 Bricks 0.32.0, F-033-T21). */
  private queueName(queue: number): string {
    return laneName(queue, this.t());
  }
  /**
   * Each queue's runner, from the Run block's first row (src/queue-runs.ts), the queues in parallel; B-368: a running
   * batch names the runner that actually ran it instead, and so does the latest batch of a queue above the number
   * (B-612), which has no run of its own any more. B-520: the saved queues only, so a what-if's
   * added queue moves no runner to another queue.
   */
  private readonly runners = computed(() => {
    const set = new Map(
      runRows({ ...this.store.saved(), queues: this.lanes() }, this.now)[0]!.agents.flatMap((a) =>
        a.run ? [[a.queue, a.run.runner as string] as const] : [],
      ),
    );
    for (const b of this.storeBatches().filter((x) => x.queue > this.lanes())) {
      const steps = b.steps.map((s) => s.step);
      const ran = batchRunner(steps, this.jobs(), b.runner);
      if (ran) set.set(b.queue, ran);
    }
    for (const b of this.plan().filter((x) => x.zone === 'running')) {
      const ran = batchRunner(
        b.steps.map((s) => s.id),
        this.jobs(),
        this.agents().get(b.queue)?.runner ?? null,
      );
      if (ran) set.set(b.queue, ran);
    }
    return set;
  });
  /** The queues of the saved number and those above it that still hold steps or land PRs. */
  private readonly savedLanes = computed(() => this.lanesFor(this.lanes(), this.plan()));
  /** The number of queues drawn: the saved one, and the agents a what-if adds. */
  private readonly drawnCount = computed(() => this.lanes() + this.extra());
  /** The queues the river draws: those, and the agents a what-if adds now (F-181-T21). */
  private readonly drawnLanes = computed(() =>
    this.lanesFor(this.drawnCount(), this.whatIfPlan()?.plan ?? this.plan()),
  );
  /** The highest queue drawn: the queues set for later are numbered after it, on every line that names them (B-612). */
  protected readonly lastLane = computed(() => Math.max(this.lanes(), ...this.drawnLanes()));
  protected readonly queueNames = computed(() => this.namesFor(this.drawnLanes()));
  /** F-185-T10: the queues, then those set for a later time, their heads dashed with when they start. */
  protected readonly riverQueues = computed(() => this.riverQueuesFor(this.drawnLanes()));
  private riverQueuesFor(lanes: readonly number[]): (string | RiverQueue)[] {
    const runners = this.runners();
    const last = Math.max(0, ...lanes);
    return [
      ...lanes.map((queue) => {
        const name = this.queueName(queue);
        // B-520: a queue the what-if adds has no runner yet: its head says new.
        if (!this.savedLanes().includes(queue)) return { name, number: queue, meta: this.t().rvWhatIfNew };
        const quiet = this.quietWords(queue, this.drawnCount());
        const state = this.queueState(queue, this.drawnCount(), { badged: !!quiet });
        const runner = runners.get(queue);
        const meta = runner ? { meta: runner } : {};
        // The colour of the lines that wait for its batches goes by the queue's own number.
        if (!quiet) return { name, number: queue, ...meta, ...this.headStatus(queue, state) };
        // F-181-T62: beside the badge a narrow head has no room for more than the runner: what else it says has a line of
        // its own. On a phone the queue's card says it (phoneState).
        const status = state && !this.onPhone() ? { status: { text: state, tone: 'waiting' as const } } : {};
        return { name, number: queue, ...meta, quiet, ...status };
      }),
      ...laterRuns(this.store.saved(), this.now).map((r, i) => ({
        name: this.queueName(last + i + 1),
        number: last + i + 1,
        // F-185-T26: the steps the owner named for it, before it starts.
        start: [
          this.t().qfStarts.replace('{when}', this.when(r.start as number)),
          ...(r.projects ? [onlyProjects(r.projects, this.repos(), this.t())] : []),
          ...(r.steps ? [this.t().rvRunFirst.replace('{steps}', r.steps.join(', '))] : []),
        ].join(' · '),
      })),
    ];
  }
  /**
   * B-441-T06: the line under a queue's head: its state, else its health, with why it waits and what NERV does one
   * press away. On a phone, where the queue's card says the state, its health alone.
   */
  private headStatus(queue: number, state: string | null): Pick<RiverQueue, 'status'> {
    const changing = queue > this.drawnCount() || this.store.pending().has(queue);
    const h = changing ? undefined : this.health().get(queue);
    if (state && (!h || !this.onPhone())) {
      if (this.onPhone()) return {};
      const why = [h && queueHealthWait(h), h?.tierNote].filter(Boolean).join(' · ');
      return { status: { text: state, tone: h ? queueHealthTone(h) : 'waiting', ...(why ? { detail: why } : {}) } };
    }
    if (!h) return {};
    // F-185-T21: a queue that works says its job; one that starts nothing, why.
    const said = h.job ? jobText(h.job, this.t()) : queueHealthWait(h);
    const detail = [said, h.tierNote].filter(Boolean).join(' · ');
    const day = (iso: string) => {
      const { short } = formatDate(iso, this.language());
      return isoDay(Date.parse(iso)) === this.today ? null : short;
    };
    const text = queueHealthHead(h, this.t(), (iso) => this.clock(Date.parse(iso)), day);
    return { status: { text, tone: queueHealthTone(h), ...(detail ? { detail } : {}) } };
  }
  /**
   * F-181-T62: the words of a queue that starts nothing: paused or stopped, else above the number and holding steps
   * (🧱 Bricks:F-033-T63 mutes its waiting cards and their lines).
   */
  private quietWords(queue: number, count: number): RiverQueue['quiet'] {
    const t = this.t();
    const control = this.store.controls().find((c) => c.queue === queue)?.control;
    if (control === 'paused') return { text: t.rvQuietPaused, card: t.rvQueuePaused };
    if (control === 'stopped') return { text: t.rvQuietStopped, card: t.rvQuietStoppedCard };
    if (queue <= count || !heldSteps(this.kept().get(queue) ?? [], this.byId())) return undefined;
    return { text: t.rvQuietOver, card: t.rvQuietOverCard };
  }
  /** F-181-T17: what each queue runs, for the Run block: its running batch (else its first) and the step run now. */
  protected readonly runWork = computed(() => {
    const active = this.activeStep();
    const out = new Map<number, string>();
    for (const b of this.plan()) {
      if (out.has(b.queue) && b.zone !== 'running') continue;
      const step = active.get(b.id);
      out.set(
        b.queue,
        step
          ? `${this.label(b)}, ${this.t().rvRunStepNow.replace('{step}', refLabel(this.repos(), step))}`
          : this.label(b),
      );
    }
    return out;
  });
  protected label(b: RiverPlanBatch): string {
    return `${queueName(b.queue)}·${b.number}`;
  }
  private clock(at: number): string {
    return formatDate(new Date(at).toISOString(), this.language()).time;
  }
  /** F-181-T40: a time today as its clock, a later one with its day too ("Tue 8 Dec 11:00"). */
  private prWaitWords(w: PrWait): string {
    return prWaitText(w, repoMark(this.repos(), w.repo).name, this.t(), this.language());
  }
  /** B-505-T01: a repository's measured landing hours (F-170-T24/T31), for the trains' expected merge and the times. */
  private repoHours(repo: string): number | null {
    return repoLanding(repo, this.store.landingRepos(), this.store.landingHours());
  }
  private eta(at: number): string {
    const day = isoDay(at);
    return (day === isoDay(this.now) ? '' : dayLabel(day, this.language()) + ' ') + this.clock(at);
  }
  /**
   * F-181-T33 (the mock): a band's line under its steps (🧱 Bricks 0.32.0, F-033-T21): a running batch's step now and
   * its next step with its start ("Alpha:F-001-T04 now · Alpha:F-001-T05 ~00:40"; F-181-T43: the batch's own times);
   * a batch that waits on others names them ("waits on A·1").
   */
  private note(
    b: RiverPlanBatch,
    plan: readonly RiverPlanBatch[],
    times: ReadonlyMap<string, RiverStepTime>,
    through: ReturnType<typeof waitsThrough> | null,
    count: number,
  ): { noteLead?: string; note?: string } {
    const t = this.t();
    const land = this.landings().get(b.id);
    const state = this.phoneState(b, plan, count);
    if (land) return this.landingNote(land, state);
    if (!b.steps.length) return { note: joinNote(draftNote(b, t, STOPS_AFTER[this.language()](0))) };
    if (b.zone === 'running') {
      const now = this.activeStep().get(b.id);
      const open = b.steps.filter((s) => !s.done && !s.skipped && s.id !== now);
      // B-435-T02: a store batch with open work and no job on it says why it waits.
      const reason = waitReason(b, this.runs().has(b.id), {
        paused: this.store.controls().some((c) => c.queue === b.queue && c.control === 'paused'),
        prWait: this.prWaits().get(b.queue)?.passed === undefined && this.prWaits().has(b.queue),
      });
      // B-441-T06: the supervisor's own wait and what NERV does about it, in place of the River's guesses.
      const health = this.health().get(b.queue);
      // B-602: a queue just resumed is read as paused until NERV's next pass.
      // A used-up limit is said once, by STOPS_AFTER.
      const usedUp = b.queue <= count && !!health?.causes.includes('approval-limit');
      const wait = state ?? (health && !usedUp && !this.resumedSince(health) ? queueHealthWait(health) : null);
      const stops = usedUp ? 0 : (b.stopsAfter ?? null);
      // F-181-T62: a paused queue's card says so on its badge.
      const why = reason === 'no-job' && stops !== 0 ? (this.approvalWait(b.queue, count) ?? t.rvNoJob) : null;
      const next = open[0];
      const at =
        next && !this.noEndFor(count).has(b.queue)
          ? (times.get(next.id)?.start ?? this.forecastById().get(next.id)?.start)
          : undefined;
      // F-238-T07 (compact-1440.png): the IDs without their project, which each step's tick names in full.
      const short = (id: string) => id.slice(id.indexOf(':') + 1);
      const parts = [
        // F-185-T12: the queue takes no new step while merging catches up, or while the count cannot be read.
        ...(wait ? [wait] : []),
        ...(!wait && this.prWaits().has(b.queue) ? [this.prWaitWords(this.prWaits().get(b.queue)!)] : []),
        // F-185-T07: the freeze's batch note, which the queue file used to hold.
        ...(this.batchNotes().has(b.queue) ? [this.batchNotes().get(b.queue)!] : []),
        ...(!wait && why ? [why] : []),
        ...(stops === null ? [] : [STOPS_AFTER[this.language()](stops)]),
        ...(now ? [t.rvRunStepNow.replace('{step}', short(now))] : []),
        ...(next && at !== undefined && at !== null
          ? [t.rvNoteNext.replace('{step}', short(next.id)).replace('{time}', this.clock(at))]
          : []),
      ];
      // B-529-T01: the health's wait and the batch note can say the same words; they read once.
      return parts.length ? { note: joinNote(parts) } : {};
    }
    const labels = new Map(plan.map((x) => [x.id, this.label(x)]));
    // With the lines on, also through which batch a wait follows that has no line of its own.
    const waits = waitsNote(b.id, plan, (id) => labels.get(id)!, t, through);
    // B-602: a queue with no batch on its lane says on its first one what it still needs from the owner.
    const first = !plan.some((x) => x.queue === b.queue && x.round < b.round);
    const head = state ?? (first ? this.approvalWait(b.queue, count) : null);
    const say = (on: string | null) => [head, on].filter((x) => x).join(' · ');
    const note = say(waits);
    // F-238-T14: what the card counts, by name on hover and in the popover.
    const noteFull = say(waitsNote(b.id, plan, (id) => labels.get(id)!, t, through, true));
    return note ? { note, ...(noteFull === note ? {} : { noteFull }) } : {};
  }
  protected readonly batches = computed(() => [
    ...this.pastBands(),
    ...this.toBatches(this.whatIfPlan()?.plan ?? [...this.plan(), ...this.drafts()], this.drawnCount()),
  ]);
  /**
   * F-181-T31: the store's finished batches in the past, each under the landed train that carried its PRs (🧱 Bricks
   * RiverBatch train), labelled with its store number ("A·12"), one tick per step; one in no train stays in the past.
   */
  private readonly pastList = computed(() =>
    riverPast([...this.pastKept(), ...this.closedKept()], this.landing(), this.lanes(), this.savedLanes()),
  );
  /**
   * F-185-T19: the links between a skipped step and the next batch of its queue that took it, among the past and
   * running batches the River draws (🧱 Bricks:F-033-T14).
   */
  private readonly carries = computed(() => {
    const shown = new Set([
      ...this.pastList().map((b) => b.id),
      ...this.plan()
        .filter((b) => b.zone === 'running')
        .map((b) => b.id),
    ]);
    const all = riverCarries([
      ...this.pastKept().map((b) => ({
        id: `q${b.queue}-p${b.batch}`,
        queue: b.queue,
        batch: b.batch,
        steps: b.steps,
      })),
      ...this.storeBatches(),
    ]);
    return new Map(
      [...all]
        .filter(([id]) => shown.has(id))
        .map(([id, steps]) => [
          id,
          new Map(
            [...steps].map(([step, c]) => [
              step,
              {
                ...(c.from && shown.has(c.from.batch) ? { from: c.from } : {}),
                ...(c.to && shown.has(c.to) ? { to: c.to } : {}),
              },
            ]),
          ),
        ]),
    );
  });
  /** F-185-T19: a carry link's batch as the band labels it; B-435-T02: by its store number, a running one's too. */
  private carryLabel(id: string): string {
    const b = this.plan().find((x) => x.id === id);
    if (b) return this.label(b);
    const m = /^q(\d+)-p(\d+)$/.exec(id);
    return m ? `${queueName(Number(m[1]))}·${m[2]}` : id;
  }
  private readonly pastBands = computed((): RiverBatch[] => {
    const repos = this.repos();
    const areas = this.areas();
    const byId = this.byId();
    const carries = this.carries();
    const landings = this.landings();
    const details = this.tickDetails();
    return this.pastList().map((b) => ({
      ...pastBand(b, this.t()),
      // F-238-T02: a past batch whose PRs wait says so, as a running one does.
      ...(landings.get(b.id)?.finished === false ? { status: 'waiting' as const } : {}),
      ...(landings.has(b.id) ? this.landingNote(landings.get(b.id)!) : {}),
      day: dayLabel(isoDay(b.ended), this.language()),
      start: b.ended,
      steps: b.steps.map((s) => {
        const n = byId.get(s.id);
        // F-185-T19: a skipped step says why (↷), and where it went when its queue's next batch took it.
        const to = carries.get(b.id)?.get(s.id)?.to;
        return {
          id: refName(repos, s.id),
          area: n ? workGraphAreaStyle(n.area, areas) : null,
          state:
            s.state === 'done' ? ('done' as const) : s.state === 'skipped' ? ('skipped' as const) : ('todo' as const),
          ...(s.reason ? { reason: s.reason } : {}),
          ...(to ? { carriedTo: { id: to, label: this.carryLabel(to) } } : {}),
          ...(details.has(`${b.id} ${s.id}`) ? { detail: details.get(`${b.id} ${s.id}`)! } : {}),
        };
      }),
    }));
  });
  /**
   * F-181-T43: each queue's run end (a run + Queue set until a time), by queue: the River times a queue's steps only
   * within it.
   */
  private readonly runEnds = computed(
    () =>
      new Map(
        runRows({ ...this.store.saved(), queues: this.lanes() }, this.now)[0]!.agents.flatMap((a) =>
          a.run?.until && 'at' in a.run.until ? [[a.queue, a.run.until.at] as const] : [],
        ),
      ),
  );
  /** B-602: the steps the owner named for each queue's run, by queue: its freezes take them first. */
  private readonly namedRuns = computed(
    () =>
      new Map(
        runRows({ ...this.store.saved(), queues: this.lanes() }, this.now)[0]!.agents.flatMap((a) =>
          a.run?.steps ? [[a.queue, a.run.steps] as const] : [],
        ),
      ),
  );
  /** F-185-T78: the only projects each queue takes steps of, by queue. */
  private readonly projectRuns = computed(
    () =>
      new Map(
        runRows({ ...this.store.saved(), queues: this.lanes() }, this.now)[0]!.agents.flatMap((a) =>
          a.run?.projects ? [[a.queue, a.run.projects] as const] : [],
        ),
      ),
  );
  /** B-602: the jobs a limited queue may still start: as NERV counts them, else its setting (+ Queue's "N jobs"). */
  private readonly runLimits = computed(() => {
    const fromRuns = new Map(
      runRows({ ...this.store.saved(), queues: this.lanes() }, this.now)[0]!.agents.flatMap((a) =>
        a.run?.until && 'steps' in a.run.until ? [[a.queue, a.run.until.steps] as const] : [],
      ),
    );
    const open = new Set(this.split().open.map((b) => b.queue));
    return servedLimits(fromRuns, this.served(), open, this.lanes());
  });
  /**
   * B-505-T02: the queues whose wait has no known end: their batches say no time, not even the forecast's. A queue above
   * `count` (B-612) is one, whatever its health says yet: the plan as it is goes by the saved number, a what-if's by its
   * own. F-181-T62: nor does anybody know when a paused queue goes on.
   */
  private noEndFor(count: number): ReadonlySet<number> {
    return new Set([
      ...unknownWaitQueues([...this.health().values()].filter((h) => h.noEnd !== 'drain')),
      ...this.savedLanes().filter((queue) => queue > count),
      ...this.store.controls().map((c) => c.queue),
    ]);
  }
  /** The bands of a plan of `count` queues. */
  private toBatches(plan: readonly RiverPlanBatch[], count: number): RiverBatch[] {
    const noEnd = this.noEndFor(count);
    // F-181-T43: a queue with a running batch is timed from now in its batches' order; the others keep the forecast's.
    // B-505-T01: each batch's PRs land after its steps, by the repository's measured landing hours (F-170-T24/T31); a
    // queue held by the PR limit or a repository lock starts once the first train in flight lands.
    const repoIds = new Set(
      plan.flatMap((b) => b.steps.flatMap((s) => (s.id.includes(':') ? [s.id.split(':')[0]!] : []))),
    );
    const landingHours = new Map(
      [...repoIds].flatMap((r) => {
        const h = this.repoHours(r);
        return h === null ? [] : [[r, h] as const];
      }),
    );
    const holds = knownWaitEnds([...this.health().values()], this.landing(), (r) => this.repoHours(r), this.now);
    const times = riverTimes(plan, this.activeStep(), this.now, this.runEnds(), {
      landing: landingHours,
      holds,
      unknown: noEnd,
    });
    const t = this.t();
    const repos = this.repos();
    const active = this.activeStep();
    const kinds = stepCategoryWords(t);
    const carries = this.carries();
    const details = this.tickDetails();
    const titles = new Map(this.nodes().map((n) => [n.id, n.title]));
    // F-238-T13: which waits have no line of their own, where the lines are drawn.
    const through = this.dependencyLines() && !this.onPhone() ? waitsThrough(plan) : null;
    const stepOf = (id: string) => ({ id: this.cardIds().get(id) ?? refName(repos, id), title: titles.get(id) ?? '' });
    return plan.map((b) => {
      // F-185-T19: a step its queue carried from an earlier batch says from where, and why it was skipped there.
      const from = (id: string) => carries.get(b.id)?.get(id)?.from;
      // B-330, F-181-T33 (the mock): a running batch's start is since when it runs, a planned one's its forecast start;
      // the time rail and the band's head say it (🧱 Bricks 0.32.0, F-033-T20).
      // F-258-T13: a planned batch's start day is a date too: none from too few measured steps.
      const start = b.since ?? (this.noDate() ? null : (times.starts.get(b.id) ?? b.start));
      const note = this.note(b, plan, times.steps, through, count);
      return {
        id: b.id,
        label: this.label(b),
        // F-238-T04 (matrix-1440.png): a running batch's head is its count and hours; its start is in its panel.
        ...(start === null
          ? {}
          : {
              start,
              // B-505-T02: with no known end to its queue's wait, it keeps its place on the rail and says no time or day.
              ...(b.zone === 'running' || noEnd.has(b.queue) ? {} : { time: this.clock(start) }),
              ...(noEnd.has(b.queue) ? {} : { day: dayLabel(isoDay(start), this.language()) }),
            }),
        ...withTier(note, b, this.store.saved(), this.now, this.language(), this.tiers().get(b.queue)),
        queue: this.queueName(b.queue),
        zone: b.zone,
        done: b.done,
        ...bandCounts(b),
        // F-238-T02: Finished only when every PR merged; while one waits, Waiting and its landing line say why.
        // F-181-T62: but in a quiet queue 🧱 Bricks draws each waiting batch as held, and this one still lands: Finished.
        status:
          this.landings().get(b.id)?.finished === false && !this.quietWords(b.queue, count)
            ? 'waiting'
            : laneStatus(b.status, this.runs().has(b.id)),
        // Compact (compact-1440.png), a band draws one icon per step: done, running now, to do, the owner's, a "you" mark
        // on an agent step that waits on one. Open, each step is a full card (B-338): the done ones folded first into
        // "✓ N done" (F-181-T41, also with Show done off, owner 2026-12-19), then every open one in the same list (owner
        // 2026-12-26, "remove the +n more"); B-435-T02: a skipped step is counted skipped.
        // F-185-T61: a draft's band has only the steps that start after Save.
        steps: (b.steps.length ? b.steps : (b.draft ?? [])).map((s) => {
          const draft = !b.steps.length;
          const area = workGraphAreaStyle(s.area, this.areas());
          const repoId = s.id.slice(0, s.id.indexOf(':'));
          // F-181-T40 (the mock): "code · to do · 1 h · ~01:00", the day named when not today; an owner step with no kind
          // is an owner check. F-181-T43: the finish is the batch's own time when its queue runs, else the forecast's.
          const kind = s.category ?? (s.owner ? 'owner-check' : null);
          const face = s.owner ? ownerFaceWord(s.ownerKind, t) : null;
          const end =
            draft || noEnd.has(b.queue) || this.noDate()
              ? undefined
              : riverCardLands(
                  times.steps.get(s.id),
                  this.forecastById().get(s.id),
                  s.owner ? 0 : (this.repoHours(repoId) ?? 0),
                );
          const name = refName(repos, s.id);
          // F-185-T19, B-435-T02: a carried step's card says from where and why it was skipped there.
          const carried = from(s.id);
          // F-166-T37: a done card says done in place of its waits and finish, as the group panel; B-435-T02: a
          // skipped one says skipped and why.
          const words = cardWords(s.tier, this.language(), [
            ...(face ? [face] : kind ? [kinds[kind].toLocaleLowerCase(this.language())] : []),
            ...(carried
              ? [
                  t.rvCarriedFrom.replace('{batch}', this.carryLabel(carried.batch)) +
                    (carried.reason ? `: ${carried.reason}` : ''),
                ]
              : []),
            ...stateWords(s, t, { draft, now: active.get(b.id) === s.id, language: this.language() }),
          ]);
          const finish = s.done || s.skipped || end === undefined ? '' : '~' + this.eta(end);
          // F-185-T07: the step's brief from the freeze, on the running batch's card.
          const brief = b.zone === 'running' && !s.done && !s.skipped ? this.briefs().get(s.id) : undefined;
          return {
            id: name,
            area,
            // bx-batch-band edges a card in its step's category style: the area's colour.
            category: area,
            waiting: s.waiting,
            state: tickState(s, active.get(b.id)),
            ...(s.reason ? { reason: s.reason } : {}),
            owner: ownerMark(s),
            waitsOnOwner: !s.owner && s.waitsOnOwner,
            ...(carried ? { carriedFrom: { id: carried.batch, label: this.carryLabel(carried.batch) } } : {}),
            ...(details.has(`${b.id} ${s.id}`) ? { detail: details.get(`${b.id} ${s.id}`)! } : {}),
            // F-238-T04 (matrix-1440.png): the icon is the project's; below, what the step is, and its finish.
            card: {
              id: this.cardIds().get(s.id) ?? name,
              title: s.title,
              projectMark: repos.find((r) => r.id === repoId)?.emoji ?? undefined,
              projectLabel: repoMark(repos, repoId).name,
              areaStyle: area,
              level: tierLevel(s.tier, this.language()),
              stateWord: words,
              owner: s.owner,
              ...(finish ? { meta: finish } : {}),
              tooltip: [`${name} ${s.title}`, words, brief, s.hours === null ? '' : `${s.hours} h`, finish]
                .filter((w) => w)
                .join(' · '),
            },
          };
        }),
        dependsOn: b.dependsOn,
        // F-238-T11: why each line that ends here is there.
        needReasons: needReasons(b, this.label(b), stepOf, t),
        ...this.startWhy(b, plan, start, count),
      };
    });
  }
  /** F-238-T11: a batch starts when the one before it in its queue ends, or once what holds the queue is over. */
  private startWhy(
    b: RiverPlanBatch,
    plan: readonly RiverPlanBatch[],
    start: number | null,
    count: number,
  ): { startReason?: string } {
    const before = plan.filter((x) => x.queue === b.queue && x.round < b.round).at(-1);
    if (!before) return {};
    const health = this.health().get(b.queue);
    const wait = this.prWaits().get(b.queue);
    const paused = this.store.controls().some((c) => c.queue === b.queue && c.control === 'paused');
    const hold =
      this.queueState(b.queue, count) ??
      (paused ? this.t().rvQueuePaused : null) ??
      (health ? queueHealthWait(health) : null) ??
      (wait && !wait.passed ? this.prWaitWords(wait) : null);
    const time = start === null ? null : this.eta(start);
    return { startReason: startReason(this.label(before), { hold, time }, this.t()) };
  }
  /** F-238-T07: the batches, landers and trains opened (OPEN_CARDS_KEY); a card opens on its own button. */
  private readonly keptCards = signal<readonly string[]>(storedOpenCards());
  /** F-238-T16: Stack all is on until it is pressed again or a card is folded: every card is open, a later one too. */
  protected readonly allOpen = signal(storedStackAll());
  private readonly openCards = computed(() => (this.allOpen() ? this.drawnCards() : this.keptCards()));
  private readonly drawnCards = computed(() => [...this.batches().map((b) => b.label), ...this.boardCards()]);
  protected readonly stackedBatches = computed(() =>
    this.batches()
      .filter((b) => this.openCards().includes(b.label))
      .map((b) => b.id),
  );
  private readonly boardCards = computed(() => this.board().flatMap((l) => [l.id, ...l.trains.map((x) => x.id)]));
  protected readonly stackedCards = computed(() => this.boardCards().filter((id) => this.openCards().includes(id)));
  /** A batch or train that is gone is forgotten; a lander is kept, it comes back with its repository's next PR. */
  private keepOpenCards(ids: readonly string[], all = this.allOpen()): void {
    const drawn = new Set(this.drawnCards());
    const kept = ids.filter((id) => drawn.has(id) || this.repos().some((r) => r.id === id));
    this.keptCards.set(kept);
    this.allOpen.set(all && [...drawn].every((id) => kept.includes(id)));
    saveOpenCards(kept, this.allOpen());
  }
  protected cardStackToggle(id: string): void {
    const now = this.openCards();
    this.keepOpenCards(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  }
  /** B-338: whether a batch of NERV's queue store runs; else the river says why Running is empty. */
  protected readonly running = computed(() => this.plan().some((b) => b.zone === 'running'));
  /** F-181-T28: the pool groups and milestones unfolded, kept on this device (null: bx-river's default). */
  protected readonly openGroups = signal<readonly string[] | null>(storedOpenGroups());
  protected keepOpenGroups(ids: readonly string[] | null): void {
    this.openGroups.set(ids);
    try {
      localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(ids));
    } catch {
      /* Private mode: the choice lasts this page. */
    }
  }
  protected bandStackToggle(batch: string): void {
    const label = this.batches().find((b) => b.id === batch)?.label;
    if (label) this.cardStackToggle(label);
  }
  /** F-181-T39: the queue head's ⋯ menu; a queue past the queues in parallel is set for later. */
  private readonly queueMenu = viewChild(QueueMenu);
  private readonly queueStop = viewChild(QueueStop);
  private readonly chat = inject(MisatoChat);
  /** F-185-T24: a right click on a queue's head opens what its ⋯ opens, where it was made. */
  protected queueHeadMenu(event: Event, x: number, y: number): void {
    const name = (event.target as Element).closest<HTMLElement>('.bx-rv-head[data-queue]')?.dataset['queue'];
    if (name === undefined) return;
    event.preventDefault();
    this.openQueueMenu(name, x, y);
  }
  /** The same with the menu key or Shift+F10 on the ⋯. */
  protected queueHeadKey(event: KeyboardEvent): void {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    const box = (event.target as Element).getBoundingClientRect();
    this.queueHeadMenu(event, box.left, box.bottom);
  }
  protected openQueueMenu(name: string, x: number, y: number): void {
    const later = !this.queueNames().includes(name);
    const queue = this.queueNumber(name);
    const settings = this.runSettings();
    // B-612: a queue above the number that is still here; any other one there is a what-if's preview.
    const above = !later && queue > settings.queues && this.savedLanes().includes(queue);
    const preview = !later && queue > settings.queues && !above;
    const run = above
      ? null
      : (runRows(settings, this.now)
          .flatMap((r) => r.agents)
          .find((a) => a.queue === queue)?.run ?? null);
    this.queueMenu()?.openAt(
      name,
      later,
      x,
      y,
      preview ? null : this.menuControls(settings, queue, above),
      run?.model ?? 'default',
      run?.runner ?? 'claude',
      run?.until,
      run?.projects,
    );
  }
  /**
   * F-185-T24: a queue's number from its head's name; those set for later come after the queues in parallel, numbered as
   * if neither a preview nor a queue above the number (B-612) were drawn.
   */
  private queueNumber(name: string): number {
    const i = this.riverQueues().findIndex((q) => (typeof q === 'string' ? q : q.name) === name);
    const drawn = this.drawnLanes();
    return drawn[i] ?? this.lanes() + i + 1 - drawn.length;
  }
  /** The saved settings with the queues in parallel the river draws (a what-if's extra agents left out). */
  private runSettings() {
    return { ...this.store.saved(), queues: this.lanes() };
  }
  protected queueAction({ queue, action, model, runner, until, projects }: QueueChoice): void {
    const n = this.queueNumber(queue);
    if (action === 'ask') this.chat.open.set(true);
    else if (action === 'model') this.store.keepRun(n, changeQueueModel(this.runSettings(), n, model!, this.now));
    else if (action === 'agent')
      this.store.keepRun(n, changeQueueAgent(this.runSettings(), n, runner!, model!, this.now));
    else if (action === 'length') this.changeRun(n, (s) => changeQueueLength(s, n, until, Date.now()));
    else if (action === 'projects') this.changeRun(n, (s) => changeQueueProjects(s, n, projects, Date.now()));
    else if (action === 'remove' && !this.queueNames().includes(queue))
      this.store.keep(removeLaterRun(this.store.saved(), this.now, n - this.lanes() - 1));
    else if (action === 'card') void this.router.navigate(['/full'], { fragment: 'needs' });
    else if (action === 'stop') this.queueStop()?.ask(n);
    else void this.control(n, action);
  }
  /** F-185-T44: saved, or the menu's dialog says why not. */
  private changeRun(queue: number, change: (settings: Partial<ForecastSettings>) => Partial<ForecastSettings>): void {
    try {
      this.store.keepRun(queue, change(this.runSettings()));
    } catch (e) {
      this.queueMenu()?.error.set(runErrorText(e, this.t()));
    }
  }
  /** F-268-T03, B-604: the queues only the owner's Save starts, with the jobs it gives each (src/queue-save-line.ts). */
  protected readonly waitForSave = computed(() =>
    saveLines(
      this.store.saved(),
      this.health().values(),
      this.now,
      this.language(),
      this.store.credit(),
      this.pressed(),
    ),
  );
  /** B-604: the Saves pressed, so their line goes at once; one that uses up its jobs again has a new approval. */
  private readonly pressed = signal<ReadonlySet<string>>(new Set());
  protected readonly saving = signal(false);
  protected async saveQueues(save: readonly PressedSave[]): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    const told = this.waitForSave().flatMap((l) => l.told.filter((t) => save.some((s) => s.queue === t.queue)));
    if (await this.store.saveQueues(save, told)) this.pressed.update((all) => new Set([...all, ...save.map(saveKey)]));
    this.saving.set(false);
    this.reading.readSoon();
  }
  /**
   * F-268-T08: per subscription, the queues held at 90% of its window and those the owner's Go on anyway moves past it,
   * in one line with one button per queue.
   */
  protected readonly windowLines = computed(() => {
    const t = this.t();
    const health = [...this.health().values()];
    const names = new Intl.ListFormat(this.language());
    const at = (iso: string) => clockWhen(iso, this.language(), { now: new Date(this.now) });
    return SUBSCRIPTIONS.flatMap((provider) => {
      const on = health.flatMap((h) => {
        const g = h.goesOn?.find((x) => x.provider === provider);
        return g ? [{ queue: h.queue, ...g }] : [];
      });
      const held = health.flatMap((h) =>
        h.causes.includes('window') && h.window?.provider === provider && !on.some((x) => x.queue === h.queue)
          ? [{ queue: h.queue, ...h.window }]
          : [],
      );
      if (!held.length && !on.length) return [];
      const say = (words: string, queues: readonly { queue: number; until: string; month?: true; week?: true }[]) =>
        words
          .replace('{queues}', names.format(queues.map((q) => this.queueName(q.queue))))
          .replace('{limit}', limitName(provider, queues[0], this.language()))
          .replace('{time}', at(queues[0]!.until))
          .replace('{date}', formatDate(queues[0]!.until, this.language()).short);
      const first = held[0];
      return [
        {
          provider,
          words: [
            ...(first
              ? [
                  say(held.length > 1 ? t.rvWindowMany : t.rvWindow, held)
                    .replace('{percent}', String(Math.floor(first.percent)))
                    .replace('{read}', at(first.read)),
                ]
              : []),
            ...(on.length ? [say(on.length > 1 ? t.rvGoesOnMany : t.rvGoesOn, on)] : []),
            t.rvGoOnCost.replace('{name}', SUBSCRIPTION_NAME[provider]),
          ].join(' '),
          buttons: [
            ...held.map((h) => ({
              queue: h.queue,
              on: true,
              words: say(h.month || h.week ? t.rvGoOnUntil : t.rvGoOn, [h]),
            })),
            ...on.map(({ queue }) => ({
              queue,
              on: false,
              words: t.rvGoOnEnd.replace('{queue}', this.queueName(queue)),
            })),
          ],
        },
      ];
    });
  });
  protected readonly goingOn = signal(false);
  protected readonly goOnRefused = signal<string | null>(null);
  protected async goOn(queue: number, provider: Subscription, on: boolean): Promise<void> {
    this.goingOn.set(true);
    this.goOnRefused.set(null);
    try {
      await this.session.request('queues/window', { method: 'POST', body: JSON.stringify({ queue, provider, on }) });
    } catch (e) {
      const t = this.t();
      const status = e instanceof RequestError && !e.late ? e.status : 0;
      const words = status === 409 ? t.rvGoOnNotHeld : status ? t.rvGoOnRefused : t.rvControlSilent;
      this.goOnRefused.set(words.replace('{queue}', this.queueName(queue)));
    }
    this.goingOn.set(false);
    this.reading.readSoon();
  }
  /** B-545: the pass that obeys a control goes on after the answer: the queue's health is read as it ends, too. */
  protected async control(queue: number, action: QueueControlAction): Promise<void> {
    await this.store.control(queue, action);
    this.reading.readSoon();
  }
  /** B-545: a queue's controls for its menu, a Pause, Stop or Resume on its way shown as done. */
  private menuControls(settings: ReturnType<RiverView['runSettings']>, queue: number, above: boolean): MenuControls {
    const pending = this.store.pending();
    const controls = [...pending].reduce<readonly QueueControlState[]>((all, [q, action]) => {
      const after = controlAfter(q, action);
      return [...all.filter((c) => c.queue !== q), ...(after ? [after] : [])];
    }, this.store.controls());
    return {
      ...queueControls(settings, queue, this.now, controls, above, this.health().get(queue)?.state === 'working'),
      known: this.store.controlsRead() === true || pending.has(queue),
      card: this.health().get(queue)?.causes.includes('card') ?? false,
      left: this.runLimits().get(queue) ?? null,
    };
  }
  /**
   * B-545: the queue's change on its way, that it is above the number, or that it waits for approval; with no batch
   * drawn (`empty`), also that it is paused or stopped; null when none or for a queue a what-if adds.
   */
  private queueState(
    queue: number,
    count: number,
    { many = false, empty = false, badged = false } = {},
  ): string | null {
    if (!this.savedLanes().includes(queue)) return null;
    const t = this.t();
    const action = this.store.pending().get(queue);
    if (action)
      return many
        ? { pause: t.rvPausingMany, stop: t.rvStoppingMany, resume: t.rvResumingMany, remove: t.rvRemovingMany }[action]
        : this.workingWords(action);
    const over = this.overNumber(queue, count, badged);
    if (over) return over;
    if (empty) {
      const control = this.store.controls().find((c) => c.queue === queue)?.control;
      if (control === 'paused') return many ? t.rvHealthPausedMany : t.rvHealthPaused;
      if (control === 'stopped') return many ? t.rvHealthStoppedMany : t.rvHealthStopped;
    }
    // B-602: with its jobs used up and no batch drawn, no card gives the reason.
    if (
      (this.runLimits().get(queue) === 0 || this.health().get(queue)?.causes.includes('approval-limit')) &&
      !this.plan().some((b) => b.queue === queue)
    )
      return JOBS_USED[this.language()];
    if (!this.health().get(queue)?.causes.includes('card')) return null;
    return many ? t.rvHealthApprovalMany : t.rvHealthApproval;
  }
  /**
   * B-612: why a queue above the number is still here: its job runs, its batch holds open steps, or its PRs land; and
   * whether it is stopped or paused.
   */
  private overNumber(queue: number, count: number, badged: boolean): string | null {
    if (queue <= count) return null;
    const control = this.store.controls().find((c) => c.queue === queue)?.control;
    const steps = heldSteps(this.kept().get(queue) ?? [], this.byId());
    const prs = this.landingAbove().get(queue) ?? 0;
    return overNumberText({ control, runs: this.runs().has(`q${queue}-b1`), steps, prs, badged }, this.t());
  }
  /** B-602: the health still says paused or stopped, though the owner has resumed the queue. */
  private resumedSince(h: QueueHealth): boolean {
    const held = this.store.controls().some((c) => c.queue === h.queue);
    return (h.state === 'paused' || h.state === 'stopped') && !held && this.store.controlsRead() !== false;
  }
  /**
   * B-602: that the queue waits for the owner's Save or start card, or that NERV has yet to make one (opencode-local),
   * while its health names no other cause; a card is said by the queue's head (B-545: no card repeats it) and other
   * causes by its running batch.
   */
  private approvalWait(queue: number, count: number): string | null {
    if (queue > count || this.store.controls().some((c) => c.queue === queue)) return null;
    const b = this.served().find((x) => x.queue === queue);
    const over = !this.split().open.some((x) => x.queue === queue);
    const approval = b?.approval ?? (over ? b?.approvalAfter : undefined);
    if (!approval) return null;
    if (
      this.health()
        .get(queue)
        ?.causes.some((c) => c !== 'other' && c !== 'no-work' && !(c === 'needs-save' && approval === 'save'))
    )
      return null;
    if (approval === 'save') return NEEDS_SAVE[this.language()];
    return approval === 'waits' ? this.t().rvHealthApproval : APPROVAL_NEXT[this.language()];
  }
  /** B-545: a phone has no queue heads, so the queue's running batch, else its first, says the queue's state. */
  private phoneState(b: RiverPlanBatch, plan: readonly RiverPlanBatch[], count: number): string | null {
    if (!this.river()?.narrow()) return null;
    const own = plan.filter((x) => x.queue === b.queue);
    return (own.find((x) => x.zone === 'running') ?? own[0]) === b ? this.queueState(b.queue, count) : null;
  }
  /** B-545-T02, B-545-T03: on a phone, the queues with no batch drawn, whose state no card says. */
  protected readonly phoneStates = computed(() => {
    if (!this.river()?.narrow()) return '';
    const drawn = new Set((this.whatIfPlan()?.plan ?? this.plan()).map((b) => b.queue));
    const count = this.drawnCount();
    const stateOf = (queue: number, many = false) => this.queueState(queue, count, { many, empty: true });
    const same = new Map<string, number[]>();
    for (const queue of this.drawnLanes()) {
      const state = drawn.has(queue) ? null : stateOf(queue);
      if (state) same.set(state, [...(same.get(state) ?? []), queue]);
    }
    return [...same]
      .map(([state, queues]) => {
        const words = queues.length > 1 ? stateOf(queues[0]!, true) : state;
        return `${queues.map((q) => this.queueName(q)).join(', ')}: ${words}`;
      })
      .join(' · ');
  });
  private workingWords(action: QueueControlAction): string {
    const t = this.t();
    return { pause: t.rvPausing, stop: t.rvStopping, resume: t.rvResuming, remove: t.rvRemoving }[action];
  }
  protected readonly controlSaid = computed(() =>
    [...this.store.pending()].map(([q, a]) => `${this.queueName(q)}: ${this.workingWords(a)}`).join('. '),
  );
  protected readonly failedControls = computed(() => {
    const t = this.t();
    const words = { pause: t.rvPauseFailed, stop: t.rvStopFailed, resume: t.rvResumeFailed, remove: t.rvRemoveFailed };
    return [...this.store.failed()].map(([queue, { action, answered }]) => ({
      queue,
      action,
      words: (answered ? words[action] : t.rvControlSilent).replace('{queue}', this.queueName(queue)),
    }));
  });
  protected showAll(on: boolean): void {
    this.keepOpenCards(on ? this.drawnCards() : [], on);
  }
  /** F-181-T09: the last search and where it found the step, null before any. */
  private readonly search = signal<{ query: string; at: RiverFound | null } | null>(null);
  protected readonly found = computed(() => {
    const s = this.search();
    if (!s) return '';
    const t = this.t();
    if (!s.at) return t.rvMissing.replace('{q}', s.query);
    const queue = this.plan().find((b) => b.id === s.at!.batch)?.queue;
    const start =
      queue !== undefined && this.noEndFor(this.lanes()).has(queue)
        ? null
        : (startDays(this.forecast()).get(s.at!.step) ?? null);
    const n = s.at.batches === 1 ? t.rvBatchOne : t.rvBatches.replace('{n}', String(s.at.batches));
    return (start === null ? t.rvFoundNoDay : t.rvFound)
      .replace('{step}', refLabel(this.repos(), s.at.step))
      .replace('{h}', String(Math.round(s.at.hours)))
      .replace('{n}', n)
      .replace('{day}', start === null ? '' : dayLabel(isoDay(start), this.language()));
  });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected find(e: Event): void {
    e.preventDefault();
    const query = String(new FormData(e.target as HTMLFormElement).get('q') ?? '').trim();
    if (!query) return;
    const at = riverFind(this.plan(), query);
    this.search.set({ query, at });
    if (!at) return;
    this.selected.set(at.batch);
    this.scrollTo(at.batch);
  }
  private scrollTo(batch: string, open = false): void {
    setTimeout(() => {
      const card = this.host.nativeElement.querySelector(`[data-batch-id="${CSS.escape(batch)}"]`);
      if (open) card?.querySelector('details')?.setAttribute('open', '');
      card?.scrollIntoView({ block: open ? 'start' : 'nearest' });
    });
  }
  /** F-185-T61: the Save line leads to the steps it would start, opened. */
  protected showDraft(): void {
    this.keepOpenCards([...new Set([...this.openCards(), ...this.drafts().map((b) => this.label(b))])]);
    this.scrollTo(this.drafts()[0]!.id, true);
  }
  /** F-181-T10: the picked batch as a group for the one group panel. */
  private readonly positions = inject(PositionsDraft).positions;
  /**
   * F-181-T14 (river v2): the work in no batch under its estimate labels, with the milestones the forecast places;
   * its chips read with their project's name, as the bands' steps do (B-295), and open the step by its node id.
   */
  private readonly poolPlan = computed(() =>
    riverPool(
      this.nodes(),
      this.plan(),
      this.forecast().items,
      this.now,
      this.positions().parked ?? [],
      this.groupBy(),
      this.noEndIn(this.plan(), this.lanes()),
      this.pastLimitIn(this.plan(), this.lanes()),
    ),
  );
  /** B-505-T04: the steps a queue without a lane holds (one above the count or stopped), each with its queue. */
  private heldFor(queues: number) {
    return heldElsewhere(this.kept(), queues, this.store.controls());
  }
  /** B-505-T03: the steps with no day, for they wait on a queue whose wait has no known end, each with that queue. */
  private noEndIn(plan: readonly RiverPlanBatch[], queues: number) {
    const held = new Map([...this.pastLimitIn(plan, queues), ...this.heldFor(queues)]);
    return noEndSteps(this.nodes(), plan, this.noEndFor(queues), held);
  }
  /** B-602: the steps the drawn queues hold past their limits; one without a lane is said as before (heldFor). */
  private pastLimitIn(plan: readonly RiverPlanBatch[], queues: number) {
    const elsewhere = this.heldFor(queues);
    return new Map([...pastLimit(this.kept(), this.runLimits(), plan)].filter(([id]) => !elsewhere.has(id)));
  }
  /** F-238-T09: how the work in no batch is grouped (src/batch-river.ts), picked on its own head. */
  protected readonly groupBy = signal<RiverGroupBy>('day');
  /** B-352, F-181-T35 (the mock): the toolbar's Now button, always on the row, scrolls the now line into view. */
  protected toNow(): void {
    this.river()?.toNow();
  }
  /** The shown ID of every step (Alpha:F-001-T03, refName) back to its own: pool chips, Parked rows, band cards. */
  private readonly stepIds = computed(
    () =>
      new Map([
        ...this.nodes().map((n) => [refName(this.repos(), n.id), n.id] as const),
        ...[...this.cardIds()].map(([id, shown]) => [shown, id] as const),
      ]),
  );
  /**
   * F-238-T04: the ID on a step's card with no project, which its icon says. A card opens its step by this ID, so two
   * drawn steps with the same one, or a project with no icon, keep the project's name.
   */
  private readonly cardIds = computed(() => {
    const drawn = [...new Set((this.whatIfPlan()?.plan ?? this.plan()).flatMap((b) => b.steps.map((s) => s.id)))];
    const short = (id: string) => id.slice(id.indexOf(':') + 1);
    const count = new Map<string, number>();
    for (const id of drawn) count.set(short(id), (count.get(short(id)) ?? 0) + 1);
    const marked = new Set(this.repos().flatMap((r) => (r.emoji ? [r.id] : [])));
    return new Map(
      drawn
        .filter((id) => count.get(short(id)) === 1 && marked.has(id.slice(0, id.indexOf(':'))))
        .map((id) => [id, short(id)]),
    );
  });
  /** F-181-T24: bx-river's stepOpen, from a pool chip, a Parked row or a stacked band's step card (🧱 Bricks:B-041). */
  protected openPoolStep(id: string): void {
    this.openStep(this.stepIds().get(id) ?? id);
  }
  protected readonly pool = computed(() => this.toPool(this.whatIfPlan()?.pool ?? this.poolPlan(), this.drawnCount()));
  /** B-435-T03: a collapsed group hides its milestones (🧱 Bricks draws them under it; see the class comment). */
  protected readonly milestones = computed(() => {
    const p = this.whatIfPlan()?.pool ?? this.poolPlan();
    const shown = new Set(openMilestones(p.milestones, p.groups, this.openGroups(), this.groupBy()).map((m) => m.id));
    return this.pool().milestones.filter((m) => shown.has(m.id));
  });
  private toPool(p: ReturnType<typeof riverPool>, count: number) {
    const t = this.t();
    const repos = this.repos();
    const lang = this.language();
    const time = (at: number | null) => (at === null ? '' : formatDate(new Date(at).toISOString(), lang).time);
    const label = (g: (typeof p.groups)[number]) =>
      g.bucket === 'today'
        ? t.rvPoolToday.replace('{time}', time(g.at))
        : g.bucket === 'tomorrow'
          ? t.rvPoolTomorrow.replace('{time}', time(g.at))
          : g.bucket === 'day'
            ? dayLabel(g.day!, lang)
            : g.bucket === 'next-week'
              ? t.rvPoolNextWeek
              : g.bucket === 'week'
                ? t.rvPoolWeek.replace('{day}', dayLabel(g.day!, lang))
                : g.bucket === 'month'
                  ? monthLabel(g.day!, lang)
                  : g.bucket === 'all'
                    ? t.rvPoolAll
                    : t.rvPoolLater;
    const byId = this.byId();
    const held = this.heldFor(count);
    // B-505-T03, B-505-T04: why a step or a milestone has no day: its queue holds it or runs it, or it waits on that queue.
    const noDay = (queue: number, step?: string) =>
      (step === undefined || !held.has(step)
        ? t.rvNoDayWaits
        : (this.working().get(step)?.source ?? 'pr') !== 'pr'
          ? t.rvRunsIn
          : t.rvNoDayHeld
      ).replace('{queue}', this.queueName(queue));
    return {
      groups: p.groups.map((g) => ({
        id: g.id,
        label: label(g),
        // B-351: a day line over a day's group only; a week's or month's group names its span itself.
        ...(g.day === null || g.until !== null ? {} : { day: dayLabel(g.day, lang) }),
        ...(g.folded ? { count: g.steps.length } : {}),
        steps: g.steps.map((s) => {
          const repoId = s.id.slice(0, s.id.indexOf(':'));
          // F-178-T10: an owner step says its kind beside its hours. F-178-T12: the chip's own mark draws the face.
          const face = s.owner ? (ownerMark(s) === true ? ownerFaceWord : ownerKindWord)(s.ownerKind, t) : null;
          return {
            id: refName(repos, s.id),
            title: s.title,
            projectMark: repos.find((r) => r.id === repoId)?.emoji ?? undefined,
            projectLabel: repoMark(repos, repoId).name,
            area: s.area,
            areaStyle: workGraphAreaStyle(s.area, this.areas()),
            level: tierLevel(byId.get(s.id)?.tier, lang),
            meta:
              [
                ...(face ? [face] : []),
                ...(s.hours === null ? [] : [s.hours + ' h']),
                ...(s.noEnd === null ? [] : [noDay(s.noEnd, s.id)]),
              ].join(' · ') || undefined,
            owner: ownerMark(s),
            dependsOn: s.dependsOn.map((d) => refName(repos, d)),
            needReasons: needReasons(
              { needs: s.needs.map((n) => ({ ...n, batch: refName(repos, n.batch) })) },
              null,
              (id) => ({ id: this.cardIds().get(id) ?? refName(repos, id), title: byId.get(id)?.title ?? '' }),
              t,
            ),
          };
        }),
      })),
      milestones: p.milestones.map((m) => {
        const when =
          m.at === null ? noDay(m.noEnd!) : this.noDate() ? t.rvNoDayYet : '~' + dayLabel(isoDay(m.at), lang);
        return {
          id: m.id,
          group: m.group,
          steps: m.steps.map((s) => refName(repos, s)),
          label:
            m.kind === 'area'
              ? t.rvMsArea.replace('{when}', when).replace('{name}', m.ref.slice(m.ref.indexOf(':') + 1))
              : t.rvMsFeature.replace('{when}', when).replace('{ref}', refName(repos, m.ref)),
        };
      }),
      parked: p.parked.map((id) => ({
        id: refName(repos, id),
        text: t.rvParkedText,
        title: byId.get(id)?.title,
        kind: 'wait' as const,
      })),
    };
  }
  /** F-181-T21: the agents What if adds now (+1 agent now, from the Run block); 0 with no what-if drawn. */
  protected readonly extra = signal(0);
  /** F-181-T21: in place (the default) or the A/B split, bx-river's toggle. */
  protected readonly whatIfLayout = signal<RiverWhatIfView>('inplace');
  /** F-181-T21: the river as the what-if would make it: its forecast, batches and pool; null with no what-if. */
  protected readonly whatIfPlan = computed(() => {
    if (this.extra() === 0) return null;
    const settings = { ...this.settings(), queues: this.settings().queues + this.extra() };
    const fc = forecast(this.nodes(), settings, this.forecastPlan().speed, this.now);
    const plan = this.planFor(this.drawnCount(), fc);
    const pool = riverPool(
      this.nodes(),
      plan,
      fc.items,
      this.now,
      this.positions().parked ?? [],
      this.groupBy(),
      this.noEndIn(plan, this.drawnCount()),
      this.pastLimitIn(plan, this.drawnCount()),
    );
    return { fc, plan, pool };
  });
  /** F-181-T21: the steps the what-if puts on another day of the plan column. */
  protected readonly slotMoves = computed(() => {
    const w = this.whatIfPlan();
    return w ? slotMoves(this.forecast(), w.fc) : new Map<string, string | null>();
  });
  /**
   * F-181-T21: what the what-if moves (src/river-what-if.ts) as bx-river's change labels in words, its summary line,
   * the batches and queue it adds, and the plan as it is for the A/B split.
   */
  protected readonly whatIfView = computed<{ changes: RiverChange[]; whatIf: RiverWhatIf | null }>(() => {
    const w = this.whatIfPlan();
    if (!w) return { changes: [], whatIf: null };
    const t = this.t();
    const lang = this.language();
    const repos = this.repos();
    // B-520: a batch moves by the start its band shows, which a queue with a running batch counts from now (riverTimes).
    const baseBatches = this.toBatches(this.plan(), this.lanes());
    const side = (
      plan: readonly RiverPlanBatch[],
      bands: readonly RiverBatch[],
      pool: ReturnType<typeof riverPool>,
      fc: Forecast,
      count: number,
    ): WhatIfSide => {
      const ends = new Map(fc.items.map((i) => [i.id, landsAt(i)]));
      // B-505-T03: a queue with no known end has no start to compare, nor has what waits on it.
      const unknown = this.noEndFor(count);
      const starts = new Map(bands.map((b) => [b.id, b.start ?? null]));
      return {
        batches: plan.map((b) => ({
          id: b.id,
          start: unknown.has(b.queue) ? null : (starts.get(b.id) ?? null),
          steps: b.steps.map((s) => s.id),
        })),
        steps: pool.groups.flatMap((g) =>
          g.steps.flatMap((s) => (s.noEnd === null && ends.has(s.id) ? [{ id: s.id, end: ends.get(s.id)! }] : [])),
        ),
        milestones: pool.milestones,
      };
    };
    const moves = whatIfMoves(
      side(this.plan(), baseBatches, this.poolPlan(), this.forecast(), this.lanes()),
      side(w.plan, this.batches(), w.pool, w.fc, this.drawnCount()),
      // F-258-T10: no landing is said from too few measured steps, so none moves.
    ).filter((m) => !this.noDate() || m.kind === 'added' || m.kind === 'batch');
    const shown = this.toPool(w.pool, this.drawnCount());
    const milestone = new Map(shown.milestones.map((m) => [m.id, m.label]));
    const at = (ms: number) => {
      const d = formatDate(new Date(ms).toISOString(), lang);
      return isoDay(ms) === isoDay(this.now) ? d.time : `${dayLabel(isoDay(ms), lang)} ${d.time}`;
    };
    const day = (ms: number) => dayLabel(isoDay(ms), lang);
    const changes = moves.map((m) => {
      if (m.kind === 'added') return { id: m.id, text: t.rvWhatIfNew };
      if (m.kind === 'batch') {
        const h = String(Math.max(1, Math.round(Math.abs(m.by) / 3_600_000)));
        return { id: m.id, text: (m.by < 0 ? t.rvWhatIfEarlier : t.rvWhatIfLater).replace('{h}', h) };
      }
      if (m.kind === 'step')
        return {
          id: refName(repos, m.id),
          text: t.rvWhatIfReady.replace('{when}', at(m.at)).replace('{was}', at(m.was)),
        };
      return { id: m.id, text: t.rvWhatIfWas.replace('{day}', day(m.was)) };
    });
    const moved = moves.filter((m) => m.kind === 'added' || m.kind === 'batch').length;
    const first = moves.find((m): m is Extract<WhatIfMove, { was: number }> => m.kind === 'milestone');
    const summary = [
      t.rvWhatIfOne,
      moved === 0 ? t.rvWhatIfNone : moved === 1 ? t.rvWhatIfMovedOne : t.rvWhatIfMoved.replace('{n}', String(moved)),
      ...(first && milestone.has(first.id)
        ? [`${milestone.get(first.id)}, ${t.rvWhatIfWas.replace('{day}', day(first.was))}`]
        : []),
    ].join(' · ');
    const base = this.namesFor(this.savedLanes());
    const basePool = this.toPool(this.poolPlan(), this.lanes());
    return {
      changes,
      whatIf: {
        summary,
        added: [
          ...this.queueNames().filter((n) => !base.includes(n)),
          ...moves.filter((m) => m.kind === 'added').map((m) => m.id),
        ],
        baseline: {
          queues: base,
          batches: baseBatches,
          pool: basePool.groups,
          milestones: basePool.milestones,
        },
      },
    };
  });
  /** F-181-T21: Apply: the what-if's queues become Queues in parallel, the Timeline's one setting. */
  protected applyWhatIf(): void {
    const queues = this.drawnCount();
    this.discardWhatIf();
    this.store.keep({ ...this.store.saved(), queues });
  }
  /** F-181-T21: Discard: the river and the setting stay as they were. */
  protected discardWhatIf(): void {
    this.extra.set(0);
    this.whatIfLayout.set('inplace');
  }
  protected readonly picked = computed(() => {
    const b = this.plan().find((x) => x.id === this.selected());
    return b ? batchGroup(this.noEndFor(this.lanes()).has(b.queue) ? { ...b, start: null } : b) : null;
  });
  protected readonly nowLabel = computed(() => `${this.t().rvNow} ${this.nowTime()}`);
  /** F-181-T33: the time rail's words beside the running bands (🧱 Bricks 0.32.0, F-033-T20). */
  protected readonly nowTime = computed(() => this.clock(this.now));
  /** F-181-T33 (the mock): the pool as a flow of rows, the owner's pick in the second pass; List stays a click away. */
  protected readonly poolView = signal<RiverPoolView>('flow');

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
      // B-528: "Not in a train" only after the trains were read.
      pastLoose: { pending: t.rvTrainsReading, failed: t.rvTrainsUnread, read: t.rvNotInTrain }[this.trainsRead()],
      // B-535: over the whole past, how many trains landed (🧱 Bricks:B-096-T02 fills `{count}` in).
      pastCount: t.rvPastLanded.split('|')[this.landing().filter((x) => x.landed).length === 1 ? 0 : 1]!,
      // F-238-T08: the return lines in words, on the batches they join.
      fixing: t.rvReturnFixing,
      carriedFrom: t.rvReturnFrom,
      carriedTo: t.rvReturnTo,
      // F-238-T13: on the card that waits, where a dependency's line has no room.
      waitsOnBatch: t.rvLineNoRoom,
      // F-181-T33: the past by train, the pool's flow (🧱 Bricks 0.32.0, F-033-T19, F-033-T22).
      pr: t.rvPr,
      prs: t.rvPrs,
      // A landed train passed its checks: its line starts with ✓.
      trainChecks: '',
      poolView: t.rvPoolView,
      flow: t.rvFlow,
      list: t.rvList,
      about: t.rvAbout,
      clickOpen: t.rvClickOpen,
      moreSteps: t.rvMoreSteps,
      running: t.rvRunning,
      queued: t.rvQueued,
      future: t.rvFuture,
      queues: t.rvQueues,
      blocked: t.rvBlocked,
      planned: t.rvPlanned,
      unplanned: t.rvUnplanned,
      // F-238-T09: over the list it regroups.
      groupBy: t.rvGroupBy,
      groupLevels: { day: t.rvDay, week: t.rvWeek, month: t.rvMonth, all: t.rvAll },
      stack: t.rvStack,
      // F-181-T39: each queue head's ⋯ is named for its queue ("Actions for Q-01").
      more: t.rvQueueMore,
      now: t.rvToNow,
      // F-181-T08: each dependency line's name (🧱 Bricks 0.25.0, B-040).
      noReason: t.rvWhyNone,
      alsoThrough: t.rvWhyAlso,
      lineFrom: t.rvLineFrom,
      lineTo: t.rvLineTo,
      pool: t.rvPool,
      parked: t.rvParked,
      steps: t.rvPoolSteps,
      // F-181-T28: a fold's count of one and its hours (🧱 Bricks 0.30.0, F-033-T15).
      step: t.rvPoolStep,
      hours: t.rvPoolHours,
      owner: t.rvOwnerStep,
      ownerDo: `${t.rvOwnerStep}, ${t.ownerTodo}`,
      ownerDecide: `${t.rvOwnerStep}, ${t.ownerDecide}`,
      milestone: t.rvMilestone,
      band: {
        steps: t.rvBandSteps,
        done: t.rvBandDone,
        running: t.rvBandRunning,
        todo: t.rvBandTodo,
        owner: t.rvBandOwner,
        ownerDo: `${t.rvBandOwner} ${t.ownerTodo}`,
        ownerDecide: `${t.rvBandOwner} ${t.ownerDecide}`,
        waitsOnOwner: t.rvBandWaitsOnOwner,
        you: t.rvBandYou,
        // F-185-T19: a skipped step and its carried twin (🧱 Bricks:F-033-T14).
        skipped: t.rvBandSkipped,
        skippedCount: t.rvBandSkippedCount,
        of: t.rvBandOf,
        from: t.rvBandFrom,
        to: t.rvBandTo,
        // F-181-T41 (🧱 Bricks:F-033-T26): the words of a waiting band's "10 steps · 10 h".
        stepCount: t.rvPoolSteps,
        hours: t.rvPoolHours,
      },
      // B-368: a store batch with every step done or skipped reads Finished until its sweep.
      status: { running: t.rvRunning, waiting: t.rvWaiting, done: t.rvFinished, blocked: t.rvBlocked },
      // The head's "3/10", as drawn; a batch with skipped steps needs the word ("1 done, 3 skipped of 5").
      done: this.plan().some((b) => b.steps.some((s) => s.skipped)) ? t.rvDone : '',
      hoursLeft: t.rvHoursLeftShort,
      landing: t.rvLanding,
      started: t.rvTrainStarted,
      // F-181-T21: the what-if's summary line and the A/B split (🧱 Bricks F-033-T12).
      whatIf: t.rvWhatIf,
      apply: t.rvWhatIfApply,
      discard: t.rvWhatIfDiscard,
      split: t.rvWhatIfSplit,
      plan: t.rpPlan,
      merged: t.rvMergedOf,
      // F-181-T46: bx-river says these after ' · ' in each PR chip (the mock's "passed"); the train head says its
      // own words (trainChecks above, "checks passed").
      checks: {
        passed: t.rvPrPassed,
        running: t.rvPrRunning,
        failed: t.rvPrFailed,
        waiting: t.rvPrWaiting,
      },
      checksOf: t.rvChecksOf,
      // F-181-T50: the train head's CI jobs meter, beside the merged one (🧱 Bricks F-033-T40).
      jobsDone: t.rvJobsDone,
      jobsRunning: t.rvJobsRunning,
      jobsFailed: t.rvJobsFailed,
      // F-191-T13: a train's CI jobs and reruns in words (🧱 Bricks 0.31.0, F-033-T17).
      jobs: {
        queued: t.rvJobQueued,
        running: t.rvJobRunning,
        passed: t.rvJobPassed,
        failed: t.rvJobFailed,
        rerun: t.rvJobRerun,
        cancelled: t.rvJobCancelled,
      },
      reruns: t.rvReruns,
      rerun: t.rvRerun,
      // 🧱 Bricks 0.34.0 (B-055-T01): a train's PR links open in a new tab and say so.
      newTab: t.rvNewTab,
    };
  });
}
