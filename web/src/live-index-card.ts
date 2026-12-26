import { queueName } from '../../src/queue-runs.ts';
import { NgTemplateOutlet } from '@angular/common';
import {
  BxCombobox,
  BxDisclosure,
  BxDraftBar,
  BxFilterChip,
  BxSkeleton,
  BxSortableList,
  type SortableItem,
  type SortableLabels,
} from '@voidbrain/bricks/components';
import {
  booleanAttribute,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  type OnInit,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { RiverTools } from './river-tools.ts';
import { WorkshopStatus } from './workshop-status.ts';
import { yourTurn } from '../../src/workshop-turn.ts';
import { areaTokens, chainGaps, type ChainGap, refName, repoMark } from '../../src/workshop-cards.ts';
import {
  isOwnersStep,
  inProjects,
  keepDoneNodes,
  liveIndexAgeMinutes,
  matchesFound,
  mergeWorkGraphParts,
  outsideHits,
  recordStep,
  runningStepIds,
  type SearchHit,
  type LiveIndexGraphView,
  type LiveIndexView,
} from '../../src/live-index.ts';
import {
  orderDepsFromGraph,
  reorderOutcome,
  FOLLOW_SORTIE_MS,
  type OrderProposal,
  type SolutionOrderView,
} from '../../src/solution-order.ts';
import {
  draftConflicts,
  itemPrerequisites,
  keepPrerequisites,
  movedItem,
  newlyRanked,
  unrankedRecords,
  placedIds,
  rankNodes,
  reapplyDraft,
  type OrderDraft,
} from '../../src/workshop-order.ts';
import { groupProblems, type ProblemGroup } from '../../src/graph-problems.ts';
import type { ActionFailure } from '../../src/action-failure.ts';
import { Language } from './language.ts';
import { oneAtATime } from './one-at-a-time.ts';
import { Modules } from './modules-panel.ts';
import { Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';
import { WorkGraphView } from './work-graph.ts';
import { AreasPanel } from './areas-panel.ts';
import { QueuesPanel } from './queues-panel.ts';
import { PositionsDraft } from './positions-draft.ts';
import { PositionsArranger } from './positions-arranger.ts';
import { RunwayPanel } from './runway-panel.ts';
import { SummaryPanel } from './summary-panel.ts';
import type { LiveIndexHealthView } from '../../src/workshop-health.ts';
import type { LiveIndexGapsView } from '../../src/workshop-gaps.ts';
import { LiveIndexSearch, LiveIndexSearchOutside, type SearchFound } from './live-index-search.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import type { LiveIndexRunwayView } from '../../src/workshop-runway.ts';
import type { LiveIndexMergedView } from '../../src/workshop-merged.ts';
import { areaHereCounts, doneLane, nowLane, pickAreas, type LiveIndexAreasView } from '../../src/workshop-areas.ts';
import { filterOptions, keepsQueue, narrowGraph, stepQueues } from '../../src/workshop-filters.ts';
import type { QueueBatch } from '../../src/queue-store.ts';
import { MACRO_AREAS, macroAreaWords } from '../../src/live-index-charts.ts';
import { ForecastStore } from './forecast-store.ts';
import { oldestStale, staleOf } from '../../src/live-index-cache.ts';
import { formatDate } from '../../src/dates.ts';

/** The index rebuilds from git every 5 minutes; the card reads it as often, and on Refresh. */
const READ_EVERY_MS = 5 * 60_000;
/** B-609: a read with no answer for this long has failed, so it never holds up the page's next one. */
const ANSWER_LIMIT_MS = 2 * 60_000;
/** F-164: a draft with no change for this long is committed as one reorder PR (still behind the Orange card). */
const QUIET_COMMIT_MS = 15 * 60_000;

/**
 * F-147 & F-160: the coordinator's live index on the dashboard: the owner's turn across every project (List view),
 * and the Workshop dependency graph in swimlanes with critical path, slack, filters, and Eva skill-tree skin
 * (`GET /api/live-index` and `GET /api/live-index/graph`). F-150: the Order view reorders the solution order in the
 * mirrored bricks sortable list; Save proposes it and opens the reorder PR behind the owner's Orange approval card.
 */
const SIDE_KEY = 'nerv.workshop.sideHidden';
function readSideHidden(): boolean {
  try {
    return localStorage.getItem(SIDE_KEY) === 'true';
  } catch {
    return false;
  }
}

@Component({
  selector: 'nerv-live-index-card',
  host: { '[class.page]': 'page()' },
  imports: [
    NgTemplateOutlet,
    BxCombobox,
    RouterLink,
    Panel,
    WorkGraphView,
    AreasPanel,
    QueuesPanel,
    PositionsArranger,
    RunwayPanel,
    SummaryPanel,
    BxDraftBar,
    BxSkeleton,
    LiveIndexSearch,
    LiveIndexSearchOutside,
    BxSortableList,
    BxDisclosure,
    BxFilterChip,
  ],
  template: `
    <nerv-panel [heading]="eva() ? t().liTitleEva : t().liTitle" headingId="dash-live-index">
      @if (page()) {
        <!-- On the Workshop page the tabs sit on the title line; the snapshot line is in the page header. The owner
             (2026-12-14, over the mock's head): they stay while the River shows, its toolbar row beside them. -->
        <div panel-meta class="view-tabs-wrap" [class.river-head]="riverShown()">
          <div class="view-tabs" role="tablist" [attr.aria-label]="t().liTitle">
            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="tab() === 'graph'"
              [attr.aria-selected]="tab() === 'graph'"
              data-testid="li-tab-graph"
              (click)="switchTab('graph')"
            >
              {{ eva() ? t().wgTabGraphEva : t().wgTabGraph }}
            </button>
            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="tab() === 'todo'"
              [attr.aria-selected]="tab() === 'todo'"
              data-testid="li-tab-todo"
              (click)="switchTab('todo')"
            >
              {{ t().liTabTodo }} ({{ todoTotal() }})
            </button>
            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="tab() === 'order'"
              [attr.aria-selected]="tab() === 'order'"
              data-testid="li-tab-order"
              (click)="switchTab('order')"
            >
              {{ t().liTabOrder }}
            </button>
            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="tab() === 'summary'"
              [attr.aria-selected]="tab() === 'summary'"
              data-testid="li-tab-summary"
              (click)="switchTab('summary')"
            >
              {{ t().liTabSummary }}
            </button>
          </div>
          @if (tab() === 'graph' && graphRepos().length) {
            <!-- The one project filter, shown on every Workshop view; the search popover's toggles write the same reposOff. -->
            <bx-filter-chip
              data-testid="li-project-chip"
              [options]="projectOptions()"
              [on]="projectsOn()"
              (onChange)="setProjectsOn($event)"
              [noun]="t().liProjectsNoun"
              [ofWord]="t().liProjectsOf"
              [allText]="t().liProjectsAll"
              [resetLabel]="t().liProjectsReset"
            />
          }
          @if (riverShown()) {
            <ng-container [ngTemplateOutlet]="riverTools.template()" />
          }
        </div>
      } @else {
        <span panel-meta class="meta">
          @if (ready(); as r) {
            {{ age() === null ? t().liNoSnapshot : t().liAge + ': ' + age() + ' ' + t().liMinutes }} ·
            <a [href]="r.screen" target="_blank" rel="noopener">{{ t().liScreen }}</a> ·
          }
          <button type="button" (click)="refresh()">{{ t().refresh }}</button>
          <span role="status">{{ again() ? t().wsRefreshAgain : '' }}</span>
        </span>
      }

      @if (stale(); as s) {
        <!-- The views show the service's last good index; this one line says how old it is and why. -->
        <p class="warn stale" role="status" data-testid="li-stale">
          {{ staleLine() }}
          @if (canRegrant(s.reason)) {
            <button type="button" class="wg-btn" data-testid="li-stale-grant-again" [disabled]="regranting()" (click)="grantAgain()">
              {{ regranting() ? t().liGrantAgainBusy : t().liGrantAgain }}
            </button>
          }
        </p>
      }
      @if (page()) {
      <!-- The search filters Steps and Your turn only; hidden, not removed, elsewhere, so its query is kept. The River
           draws every step whatever the filters (the mock: its toolbar is the one row), so it hides them too. -->
      <div class="li-head" [class.li-head-off]="(tab() !== 'graph' && tab() !== 'todo') || riverShown()">
      <nerv-live-index-search [repos]="graphRepos()" [shownCount]="searchShownCount()" [(reposOff)]="reposOff" (found)="onFound($event)" (opened)="openHit($event)">
      @if ((tab() === 'graph' || tab() === 'todo') && graphReady(); as gr) {
          <div class="wg-filters">
            @let fo = filterOpts();
            <div class="wg-filter"><span class="wg-filter-name" aria-hidden="true">{{ t().wgFilterLane }}</span><bx-combobox data-testid="wg-filter-lane" [ariaLabel]="t().wgFilterLane" [placeholder]="t().wgFilterLane" [options]="fo.lane" [value]="filterLane()" (valueChange)="setFilter('lane', $event)" [sortable]="false" [emptyText]="t().wgNoMatch" /></div>
            <div class="wg-filter"><span class="wg-filter-name" aria-hidden="true">{{ t().wgFilterMacro }}</span><bx-combobox data-testid="wg-filter-macro" [ariaLabel]="t().wgFilterMacro" [placeholder]="t().wgFilterMacro" [options]="macroOpts()" [value]="filterMacro()" (valueChange)="filterMacro.set($event)" [sortable]="false" [emptyText]="t().wgNoMatch" /></div>
            <div class="wg-filter"><span class="wg-filter-name" aria-hidden="true">{{ t().wgFilterQueue }}</span><bx-combobox data-testid="wg-filter-queue" [ariaLabel]="t().wgFilterQueue" [placeholder]="t().wgFilterQueue" [options]="queueOpts()" [value]="filterQueue()" (valueChange)="filterQueue.set($event)" [sortable]="false" [emptyText]="t().wgNoMatch" /></div>
            <div class="wg-filter"><span class="wg-filter-name" aria-hidden="true">{{ t().wgFilterGoal }}</span><bx-combobox data-testid="wg-filter-goal" [ariaLabel]="t().wgFilterGoal" [placeholder]="t().wgFilterGoal" [options]="fo.goal" [value]="filterTarget()" (valueChange)="setFilter('target', $event)" [sortable]="false" [emptyText]="t().wgNoMatch" /></div>
          </div>
      }
      </nerv-live-index-search>
      </div>

      @if (tab() === 'graph' || tab() === 'todo') {
        <div role="status" aria-live="polite" data-testid="wg-status">
          @switch (graphView()?.state) {
            @case (undefined) {
              @if (graphProblem()) {
                <p class="meta">{{ graphProblem() }}</p>
              }
            }
            @case ('offline') {
              <p class="warn">{{ t().liOffline }}</p>
              <p class="meta">{{ graphReason() }}</p>
            }
            @case ('failed') {
              <p class="warn">{{ t().liFailed }} {{ graphReason() }}</p>
              <button type="button" class="wg-btn" data-testid="li-graph-retry" (click)="retryGraph()">
                {{ t().smTryAgain }}
              </button>
              @if (canRegrant(graphReason())) {
                <button
                  type="button"
                  class="wg-btn"
                  data-testid="li-grant-again"
                  [disabled]="regranting()"
                  (click)="grantAgain()"
                >
                  {{ regranting() ? t().liGrantAgainBusy : t().liGrantAgain }}
                </button>
              }
            }
            @case ('not-set-up') {
              <p>{{ t().liNotSetUp }}</p>
              <pre><code>{{ graphCommands() }}</code></pre>
            }
          }
          @if (doneLoading()) {
            <p class="meta" data-testid="wg-done-loading">{{ t().wgDoneLoading }}</p>
          } @else if (doneFailed()) {
            <p class="warn" data-testid="wg-done-failed">{{ t().wgDoneFailed }}</p>
          }
        </div>
        @if (!graphView() && !graphProblem()) {
          <!-- The first load draws the view's shape; its label is the one polite status line. -->
          <bx-skeleton class="li-skeleton" [label]="t().wgLoading" shape="card" [count]="3" />
        }
        @if (shownGraph(); as gr) {
          @if (gr.unknown.length) {
            <p class="warn" data-testid="wg-unknown">
              {{ t().liUnknown }}:
              @for (u of gr.unknown; track u.repo; let last = $last) {
                <strong>{{ repoMark(graphRepos(), u.repo).name }}</strong> ({{ u.reason }}){{ last ? '' : ', ' }}
              }
            </p>
          }
          @if (gr.graph.goal; as goal) {
            <p class="wg-goal-box" data-testid="wg-goal-summary">
              <strong>{{ t().wgGoalTime }} ({{ goal.target }}):</strong>
              {{ goal.openSteps.length }} · {{ goal.agentHours }} {{ t().wgAgentHours }} · {{ goal.ownerHours }}
              {{ t().wgOwnerHours }} · {{ t().wgCriticalPath }}: {{ goal.criticalPathHours }} {{ t().wgHours }}
              @if (goal.partial) {
                , {{ t().wgNotCounting }} {{ t().wgGoalLeftOut }}
              }
            </p>
          }

          @if (gr.graph.problems.length) {
            <!-- Folded by default, one line per cause, each saying who acts. -->
            <bx-disclosure
              class="wg-problems"
              data-testid="wg-problems"
              [summary]="t().wgProblems + ' (' + gr.graph.problems.length + ')'"
            >
              <ul class="wg-problem-list">
                @for (g of problemGroups(); track $index) {
                  <li>{{ problemLine(g) }} <span class="meta">{{ problemWho(g) }}</span></li>
                }
              </ul>
            </bx-disclosure>
          }

          <div class="wg-split" [class.side-hidden]="sideFolded()" [class.side-none]="riverShown()">
            <!-- The mock: the River has the panel's width; Steps in the head brings the side column back. -->
            @if (!riverShown()) {
            <div class="wg-side">
              <button
                type="button"
                class="side-toggle"
                data-testid="wg-side-toggle"
                [attr.aria-expanded]="!sideFolded()"
                [attr.aria-label]="sideFolded() ? t().liSideShow : t().liSideHide"
                [title]="sideFolded() ? t().liSideShow : t().liSideHide"
                (click)="toggleSide()"
              >
                <span aria-hidden="true">{{ sideFolded() ? '»' : '«' }}</span>
              </button>
              @if (!sideFolded()) {
              <nerv-areas-panel
                [view]="shownAreasView()"
                [here]="areaHereCounts()"
                [repos]="gr.graph.repos"
                [now]="now()"
                [selected]="pickedAreas()"
                [colours]="areaColours()"
                [done]="doneSteps()"
                [running]="nowRunning()"
                (pick)="pickArea($event.ref, $event.add)"
                (hover)="hoverArea.set($event)"
                (openStep)="workGraph()?.openKeepingFocus($event)"
                (lightStep)="workGraph()?.light($event)"
              />
              <nerv-queues-panel
                [nodes]="gr.graph.nodes"
                [queues]="stepQueue()"
                [pick]="filterQueue()"
                (pickChange)="filterQueue.set($event)"
              />
              <nerv-positions-arranger
                [nodes]="gr.graph.nodes"
                [projects]="gr.graph.repos"
                [areas]="areaList()"
                [selected]="selectedArea()"
                (pick)="pickArea($event)"
              />
              <nerv-runway-panel
                [view]="runwayView()"
                [repos]="gr.graph.repos"
                [nodes]="gr.graph.nodes"
                [sourceProblems]="gr.graph.sourceProblems"
                (open)="workGraph()?.selectNode($event)"
              />
              }
            </div>
            }
            <div class="wg-main">
              <nerv-work-graph
                [graph]="gr.graph"
                [queues]="stepQueue()"
                [skin]="eva() ? 'eva-skill-tree' : 'plain'"
                [order]="rankedIds()"
                [areas]="pickedAreas()"
                [hoverArea]="hoverArea()"
                [found]="foundRefs()"
                [query]="searchFound()?.query ?? ''"
                [running]="runningSteps()"
                [jobs]="codingJobs()"
                [fill]="true"
                [todo]="tab() === 'todo'"
                [areaList]="areaList()"
                (areaOff)="pickArea($event, true)"
                (viewChange)="viewShown($event)"
              />
              <nerv-live-index-search-outside
                [hits]="outside()"
                [query]="searchFound()?.query ?? ''"
                [repos]="gr.graph.repos"
                [areas]="areaList()"
              />
            </div>
          </div>
        }
      } @else if (tab() === 'summary') {
        <nerv-summary-panel
          [view]="healthView()"
          [gaps]="gapsView()"
          [runway]="runwayView()"
          [nodes]="graphNodes()"
          [repos]="graphRepos()"
          [areas]="areaList()"
          [chartIcons]="chartIcons()"
          [merged]="mergedView()"
          [chain]="chainView()"
          [areaView]="areasView()"
          (openStep)="openFromSummary($event)"
          (openArea)="openAreaFromSummary($event)"
          (retry)="retrySummary($event)"
        />
      } @else {
        <div role="status" aria-live="polite" data-testid="li-order-status">
          @switch (orderView()?.state) {
            @case (undefined) {
              <p class="meta">{{ orderProblem() || t().liOrderLoading }}</p>
            }
            @case ('failed') {
              <p class="warn">{{ t().liOrderFailed }} {{ orderReason() }}</p>
            }
            @case ('not-set-up') {
              <p>{{ t().liOrderNotSetUp }}</p>
              <pre><code>{{ orderCommands() }}</code></pre>
            }
          }
          @if (draftConflict()) {
            <p class="warn" data-testid="li-order-conflict">{{ t().liOrderConflict }}</p>
          } @else if (hasDraft()) {
            <p class="meta" data-testid="li-order-draft">{{ t().liOrderDraft }}</p>
          }
        </div>
        @if (orderReady()) {
          @if (unranked().length) {
            <div class="unranked" data-testid="li-order-unranked">
              <button
                type="button"
                class="stack"
                data-testid="li-order-unranked-toggle"
                [attr.aria-expanded]="unrankedOpen()"
                aria-controls="li-order-unranked-list"
                (click)="unrankedOpen.set(!unrankedOpen())"
              >
                {{ unrankedOpen() ? '▾' : '▸' }} {{ unrankedSummary() }}
              </button>
              @if (unrankedOpen()) {
                <ul class="rows" id="li-order-unranked-list">
                  @for (r of unranked(); track r.ref) {
                    <li [attr.data-ref]="r.ref">
                      <span class="title">{{ refName(graphRepos(), r.ref) }} <span class="repo">· {{ r.steps }} · {{ r.hours }} h</span></span>
                      <button type="button" class="rank" (click)="rank(r.ref)">
                        {{ t().liOrderRankEnd }}<span class="sr-only"> · {{ r.ref }}</span>
                      </button>
                    </li>
                  }
                </ul>
              }
            </div>
          }
          <bx-sortable-list
            [items]="orderItems()"
            [label]="t().liOrderListLabel"
            [labels]="sortableLabels()"
            (orderChange)="onOrderChange($event)"
          />
          <bx-draft-bar
            [hasDraft]="hasDraft()"
            [conflict]="draftConflict()"
            [commitDisabled]="saveDisabled()"
            [state]="saveState()"
            [commitLabel]="t().liOrderSave"
            [reapplyLabel]="t().liOrderReapply"
            [dropLabel]="t().liOrderDrop"
            [savingText]="t().liOrderSaving"
            [waitingText]="following() ? t().liOrderRunning : t().liOrderWaiting"
            [prUrls]="prUrl() ? [prUrl()!] : []"
            [prLabel]="t().liOrderPr"
            [errorText]="
              saveFailure()
                ? t().liOrderSendFailed + ' ' + saveFailure()![lang()].reason + ' ' + saveFailure()![lang()].next
                : saveStale()
                  ? t().liOrderStale
                  : saveMessage()
            "
            [errorAlert]="!!saveFailure()"
            [idleNote]="saveDisabled() ? (stale() ? t().liStaleWaits : t().liOrderNothing) : ''"
            commitTestId="li-order-save"
            reapplyTestId="li-order-reapply"
            dropTestId="li-order-drop"
            noteTestId="li-order-commit-note"
            prTestId="li-order-pr"
            [errorTestId]="saveFailure() ? 'li-order-failed' : null"
            (commit)="saveOrder()"
            (reapply)="reapply()"
            (dropDraft)="dropDraft()"
          />
        }
      }
      } @else {
        <!-- The dashboard keeps a short status; the Workshop is its own page. -->
        <div role="status" aria-live="polite">
          @switch (view()?.state) {
            @case ('offline') {
              <p class="warn">{{ t().liOffline }}</p>
              <p class="meta">{{ viewReason() }}</p>
            }
            @case ('failed') {
              <p class="warn">{{ t().liFailed }} {{ viewReason() }}</p>
              @if (canRegrant(viewReason())) {
                <button
                  type="button"
                  class="wg-btn"
                  data-testid="li-grant-again"
                  [disabled]="regranting()"
                  (click)="grantAgain()"
                >
                  {{ regranting() ? t().liGrantAgainBusy : t().liGrantAgain }}
                </button>
              }
            }
            @case ('not-set-up') {
              <p>{{ t().liNotSetUp }}</p>
              <pre><code>{{ viewCommands() }}</code></pre>
            }
          }
        </div>
        @if (ready(); as r) {
          @if (r.unknown.length) {
            <p class="warn">
              {{ t().liUnknown }}:
              @for (u of r.unknown; track u.repo; let last = $last) {
                <strong>{{ repoMark(graphRepos(), u.repo).name }}</strong> ({{ u.reason }}){{ last ? '' : ', ' }}
              }
            </p>
          }
        }
        <p><a routerLink="/workshop" data-testid="li-open-workshop">{{ t().liOpenWorkshop }}</a></p>
      }
    </nerv-panel>
  `,
  styles: `
    /* On the Workshop page of a wide screen the card fills the height the page leaves; what is not the
       steps view keeps its height, the side column and the steps share the rest and scroll inside themselves, and
       another tab scrolls inside the card. */
    @media (min-width: 641px) {
      :host(.page) nerv-panel {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: auto;
      }
      :host(.page) nerv-panel > * {
        flex: none;
      }
      :host(.page) nerv-panel > .wg-split {
        flex: 1 1 0;
        min-height: 0;
        grid-template-rows: minmax(0, 1fr);
        align-items: stretch;
      }
      :host(.page) .wg-side {
        position: static;
        max-height: none;
        min-height: 0;
      }
      :host(.page) .wg-main {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
      }
      :host(.page) nerv-work-graph {
        flex: 1 1 0;
        min-height: 0;
      }
      :host(.page) nerv-live-index-search-outside {
        flex: 0 0 auto;
        max-height: 35%;
        overflow-y: auto;
      }
    }
    .wg-main {
      min-width: 0;
    }
    /* The areas panel beside the Workshop; above it, as a strip, on the phone. */
    /* While the River shows, the head holds the view tabs, then the River's toolbar row; it wraps under the
       tabs when the line is too short. */
    .river-head {
      flex: 1 1 auto;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--bx-space-2, 8px) var(--bx-space-4, 16px);
      min-width: 0;
    }
    .wg-split {
      display: grid;
      grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr);
      gap: 12px;
      align-items: start;
    }
    /* Hidden, the side column is only its button and the steps take the width. */
    .wg-split.side-hidden {
      grid-template-columns: auto minmax(0, 1fr);
    }
    .wg-split.side-none {
      grid-template-columns: minmax(0, 1fr);
    }
    .side-toggle {
      justify-self: start;
      padding: 4px 10px;
      cursor: pointer;
    }
    /* On a wide screen the side column stays in view as the page scrolls, and scrolls inside itself. */
    .wg-side {
      display: grid;
      gap: 12px;
      min-width: 0;
      position: sticky;
      top: 8px;
      max-height: calc(100vh - 64px);
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    @media (max-width: 640px) {
      .wg-split,
      .wg-split.side-hidden {
        grid-template-columns: minmax(0, 1fr);
      }
      .wg-side {
        position: static;
        max-height: none;
        overflow-y: visible;
      }
    }
    h3 {
      margin: 12px 0 4px;
      font-size: 13px;
      color: var(--title);
    }
    p {
      margin: 0 0 8px;
      font-size: 14px;
    }
    .meta,
    .repo,
    .kind {
      color: var(--muted);
      font-size: 12px;
    }
    /* As wide as its words: on the Workshop page a full-width line under the fixed task panel leaves axe unsure of
       the panel text above it. */
    /* The graph problems, folded; each cause on its own line. */
    .wg-problems {
      display: block;
      margin: 0 0 8px;
      color: var(--text);
      --bx-text: var(--text);
      --bx-disclosure-fg: var(--warn);
      --bx-accent: var(--accent);
    }
    .wg-problem-list {
      margin: 4px 0 0;
      padding-left: 18px;
    }
    .wg-problem-list li {
      margin: 2px 0;
    }
    .warn {
      color: var(--warn);
      width: fit-content;
      max-width: 100%;
    }
    a {
      color: var(--accent);
    }
    button {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 12px;
    }
    /* The search, its chips and the main tabs share one line on a wide window, and wrap on the phone. */
    .li-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-1) var(--bx-space-3);
      margin-bottom: var(--bx-space-2);
    }
    .li-head-off {
      display: none;
    }
    /* The project chip reads the Bricks tokens: map them to the workspace's, as the search does. */
    bx-filter-chip {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      --bx-surface-raised: var(--panel2);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
    }
    .li-head nerv-live-index-search {
      flex: 1 1 32rem;
    }
    .view-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-1);
    }
    .tab-btn {
      padding: 4px 10px;
      cursor: pointer;
    }
    .tab-btn.active {
      background: var(--accent);
      color: var(--brand-fg);
      border-color: var(--accent);
      font-weight: 600;
    }
    .order-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: 8px;
    }
    .order-actions button {
      padding: 4px 12px;
    }
    .commit-note {
      margin-top: 6px;
    }
    .save {
      cursor: pointer;
    }
    .save:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    /* The filters follow the search on its line as compact pickers, each with its name shown inside the box. */
    .wg-filters {
      flex: 0 1 auto;
      display: flex;
      gap: var(--bx-space-1) var(--bx-space-2);
      min-width: 0;
    }
    .wg-filter {
      flex: 0 1 10rem;
      min-width: 7rem;
      display: flex;
      align-items: center;
      gap: var(--bx-space-1);
      padding-inline-start: var(--bx-space-2);
      border: 1px solid var(--border);
      border-radius: var(--bx-radius);
      background: var(--panel2);
    }
    .wg-filter:focus-within {
      border-color: var(--accent);
    }
    /* The global input rule puts 9 px above every field; inside the box the field sits level. */
    .wg-filter bx-combobox ::ng-deep input {
      margin-top: 0;
    }
    .wg-filter-name {
      flex: none;
      color: var(--muted);
      font-size: 0.85em;
      white-space: nowrap;
    }
    .wg-filters bx-combobox {
      flex: 1 1 auto;
      min-width: 0;
      --bx-control-border: transparent;
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--panel2);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-listbox-bg: var(--panel2);
      --bx-listbox-border: var(--border);
      --bx-listbox-active: var(--accent);
      font-size: var(--control-font, 13px);
    }
    .wg-sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    @media (max-width: 640px) {
      .wg-filters {
        flex: 1 1 100%;
        flex-wrap: wrap;
      }
      .wg-filter {
        flex: 1 1 10rem;
      }
    }
    .wg-goal-box {
      padding: 8px 10px;
      background: var(--panel2);
      border: 1px solid var(--accent);
      border-radius: 6px;
      font-size: 13px;
    }
    a:focus-visible,
    button:focus-visible,
    select:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    pre {
      margin: 0;
      padding: 8px;
      overflow-x: auto;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      font-size: 12px;
    }
    .unranked {
      margin: 8px 0;
    }
    .stack {
      width: 100%;
      text-align: left;
      padding: 6px 8px;
      font-size: 13px;
    }
    .rows,
    .blocks {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .rows > li {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 4px 8px;
      padding: 6px 0;
      border-top: 1px solid var(--border);
      font-size: 14px;
    }
    .rows li.empty {
      display: block;
      color: var(--muted);
    }
    .title {
      overflow-wrap: anywhere;
    }
    .blocks {
      grid-column: 2 / -1;
      font-size: 13px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class LiveIndexCard implements OnInit {
  /** F-164-T30: on the Workshop page the card is the whole Workshop; on the dashboard, a short status and a link. */
  readonly page = input(false, { transform: booleanAttribute });
  /** F-171-T02: a step to open in the task panel once the graph holds it (the agenda's links). */
  readonly openStep = input('');
  /** F-191-T13: open the Steps tab's river at its Landing zone (the agenda's train line). */
  readonly openLanding = input(false);
  private readonly session = inject(Session);
  private readonly modules = inject(Modules);
  private readonly theme = inject(ThemeService);
  protected readonly t = inject(Language).t;
  protected readonly sortableLabels = computed<SortableLabels>(() => {
    const t = this.t();
    return {
      reorder: t.soReorder,
      moveUp: t.soMoveUp,
      moveDown: t.soMoveDown,
      instructions: t.soInstructions,
      grabbed: t.soGrabbed,
      moved: t.soMoved,
      dropped: t.soDropped,
      cancelled: t.soCancelled,
    };
  });
  protected readonly lang = inject(Language).lang;
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly tab = signal<'graph' | 'todo' | 'order' | 'summary'>('graph');
  /** F-164-T72: the Workshop side column hidden, remembered on this device (the Timeline view, F-170-T02, shares it). */
  protected readonly sideHidden = signal(readSideHidden());
  /**
   * F-170-T09 (owner 3a): while the Timeline shows, the side column folds by itself and one click brings it back for
   * that visit; the saved choice is untouched and holds again in every other view.
   */
  protected readonly timelineShown = signal(false);
  /**
   * F-181-T19, F-181-T33, F-181-T35 (the mock): while the River shows, the side column and its toggle are not drawn, so
   * the river and its plan column have the panel's width, and the panel head holds the River's toolbar row after the
   * view tabs (B-381).
   */
  protected readonly riverShown = signal(false);
  private readonly autoFold = computed(() => this.timelineShown());
  private readonly sideBack = signal(false);
  protected readonly sideFolded = computed(() => (this.autoFold() ? !this.sideBack() : this.sideHidden()));
  protected viewShown(view: string): void {
    this.timelineShown.set(view === 'timeline');
    this.riverShown.set(view === 'river');
    this.sideBack.set(false);
  }
  protected toggleSide(): void {
    if (this.autoFold()) {
      this.sideBack.update((v) => !v);
      return;
    }
    this.sideHidden.update((v) => !v);
    try {
      localStorage.setItem(SIDE_KEY, JSON.stringify(this.sideHidden()));
    } catch {
      /* Private mode: the choice lasts this page. */
    }
  }
  protected readonly view = signal<LiveIndexView | null>(null);
  protected readonly graphView = signal<LiveIndexGraphView | null>(null);
  /** F-164-T52, F-164-T75: the Your turn tab's count: the owner's steps that can be done now. */
  protected readonly todoTotal = computed(() => {
    const v = this.graphView();
    if (v?.state !== 'ready') return 0;
    const d = new Date();
    const today = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return yourTurn(v.graph.nodes, [], today).now.length;
  });
  protected readonly orderView = signal<SolutionOrderView | null>(null);
  protected readonly orderProblem = signal('');
  protected readonly orderReading = signal(false);
  protected readonly order = signal<readonly string[]>([]);
  /** The order Save compares against: what was loaded, or what the last approved PR carried. */
  protected readonly orderBaseline = signal<readonly string[]>([]);
  protected readonly orderBase = signal('');
  protected readonly saveState = signal<'idle' | 'saving' | 'waiting' | 'done' | 'error'>('idle');
  protected readonly saveMessage = signal('');
  /** B-193: why an approved reorder failed and what to do, in the viewer's language. */
  protected readonly saveFailure = signal<ActionFailure | null>(null);
  protected readonly saveStale = signal(false);
  protected readonly prUrl = signal('');

  /** B-424: the gate's reply never came; the card follows the sortie for the outcome. */
  protected readonly following = signal(false);

  private pending: {
    sortieId: string;
    actionId: string | null;
    approvalId: string | null;
    refs: readonly string[];
    after: number;
    /** B-424: when a follow without the gate's reply gives up. */
    until?: number;
  } | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly filterLane = signal('');
  /** F-164-T25: the solution's areas from the live index, the picked area (F-164-T36) and the Now lane. */
  protected readonly areasView = signal<LiveIndexAreasView | null>(null);
  protected readonly runningSteps = signal<string[]>([]);
  /** F-164-T05: the coding jobs, for the Workshop's "being worked on" markers. */
  protected readonly codingJobs = signal<CodingJobSummary[]>([]);
  /** F-164-T31: the agent runway per project, read when the Workshop opens. */
  protected readonly runwayView = signal<LiveIndexRunwayView | null>(null);
  protected readonly workGraph = viewChild(WorkGraphView);
  private landingOpened = false;
  /** F-164-T39: the picked areas (their steps alone show) and the area under the pointer or focus (the rest dim). */
  protected readonly pickedAreas = signal<string[]>([]);
  protected readonly hoverArea = signal('');
  /** The arranger works on one area: the picked one when exactly one is picked. */
  protected readonly selectedArea = computed(() => (this.pickedAreas().length === 1 ? this.pickedAreas()[0]! : ''));
  /** F-169-T05: what the search box found; it filters the views and the areas in place. */
  protected readonly searchFound = signal<SearchFound | null>(null);
  /** F-169-T14: the projects the search popover's toggles leave out, of the views and the results alike. */
  protected readonly reposOff = signal<readonly string[]>([]);
  /** F-217-T01: the panel-head chip's toggles, the same projects as the search popover's. */
  protected readonly projectOptions = computed(() =>
    this.graphRepos().map((r) => ({ id: r.id, label: r.label, ...(r.emoji ? { icon: r.emoji } : {}) })),
  );
  protected readonly projectsOn = computed(() =>
    this.graphRepos()
      .map((r) => r.id)
      .filter((id) => !this.reposOff().includes(id)),
  );
  protected setProjectsOn(on: readonly string[]): void {
    this.reposOff.set(
      this.graphRepos()
        .map((r) => r.id)
        .filter((id) => !on.includes(id)),
    );
  }
  private readonly searchOutside = viewChild(LiveIndexSearchOutside);
  /**
   * The graph the Workshop views draw: the loaded one without the projects turned off, narrowed by the Queue filter
   * (F-185-T06) and the Macro-area filter (F-198-T01).
   */
  protected readonly shownGraph = computed(() => {
    const gr = this.graphReady();
    const off = this.reposOff();
    const pick = this.filterQueue();
    const macro = this.filterMacro();
    if (!gr || (!off.length && !pick && !macro)) return gr;
    const queues = this.stepQueue();
    const parked = new Set(this.positions().parked ?? []);
    // F-217-T03: the records too, so the Backlog lists none of a project turned off.
    const graph = off.length
      ? { ...gr.graph, nodes: inProjects(gr.graph.nodes, off), records: inProjects(gr.graph.records, off) }
      : gr.graph;
    if (!pick && !macro) return { ...gr, graph };
    return {
      ...gr,
      graph: narrowGraph(
        graph,
        (n) =>
          keepsQueue(pick, queues.get(n.id), parked.has(n.id)) && (!macro || (n.macroArea ?? 'unmapped') === macro),
      ),
    };
  });
  /** F-169-T11: ideas have no card, so they never filter the views; a search that found only ideas leaves them whole. */
  protected readonly foundRefs = computed(() => {
    const f = this.searchFound();
    if (!f) return null;
    const placed = f.hits.filter((h) => h.kind !== 'idea');
    return placed.length || !f.hits.length ? placed.map((h) => h.ref) : null;
  });
  protected readonly searchShownCount = computed(() => {
    const refs = this.foundRefs();
    const g = this.graphView();
    if (!refs || g?.state !== 'ready') return null;
    const found = new Set(refs);
    return g.graph.nodes.filter((n) => n.state !== 'done' && matchesFound(n, found)).length;
  });
  /** Open step counts per area in the current view when subsetted by Your turn or active search. */
  protected readonly areaHereCounts = computed(() => {
    const g = this.graphView();
    if (g?.state !== 'ready') return null;
    const refs = this.foundRefs();
    return areaHereCounts(g.graph.nodes, {
      todo: this.tab() === 'todo',
      found: refs ? new Set(refs) : null,
      matches: matchesFound,
    });
  });
  /** The areas panel while searching: the areas found, and those holding a found open step or record. */
  protected readonly shownAreasView = computed(() => {
    const v = this.areasView();
    const refs = this.foundRefs();
    const g = this.graphView();
    if (v?.state !== 'ready') return v;
    const shown = { ...v, areas: inProjects(v.areas, this.reposOff()) };
    if (!refs) return shown;
    const found = new Set(refs);
    const todo = this.tab() === 'todo';
    const nodes = g?.state === 'ready' ? g.graph.nodes : [];
    const held = new Set(
      nodes
        .filter((n) => n.state !== 'done' && (!todo || isOwnersStep(n)) && matchesFound(n, found))
        .map((n) => `${n.repo}:${n.area}`),
    );
    return { ...shown, areas: shown.areas.filter((a) => found.has(a.ref) || held.has(a.ref)) };
  });
  /** Found items the loaded graph has no card or area for, listed under the views. */
  protected readonly outside = computed(() => {
    const f = this.searchFound();
    const g = this.graphView();
    if (!f) return [];
    const off = this.reposOff();
    return outsideHits(
      f.hits.filter((h) => !off.includes(h.ref.split(':')[0]!)),
      g?.state === 'ready' ? g.graph.nodes : [],
      this.areaList().map((a) => a.ref),
    );
  });
  protected readonly areaList = computed(() => {
    const v = this.areasView();
    return v?.state === 'ready' ? v.areas : [];
  });
  /** F-164-T40: each area's colour token, as the cards' leading edge takes it, for the areas panel's legend. */
  protected readonly areaColours = computed(() => {
    const v = this.graphView();
    return v?.state === 'ready' ? areaTokens(v.graph.nodes) : new Map<string, string>();
  });
  /** F-164-T66: the steps finished in the last 7 days (this device's today), newest first, with their project's mark. */
  protected readonly doneSteps = computed(() => {
    const v = this.graphView();
    if (v?.state !== 'ready') return [];
    const d = new Date();
    const today = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return doneLane(v.graph.nodes, today).map((n) => ({ ...n, mark: repoMark(v.graph.repos, n.repo).mark }));
  });
  protected readonly now = computed(() => {
    const v = this.graphView();
    return v?.state === 'ready' ? nowLane(v.graph.nodes) : [];
  });
  /** F-164-T65: what is being worked on for each Now step, from the graph's evidence (F-164-T05). */
  protected readonly nowRunning = computed(() => {
    const g = this.workGraph();
    const out = new Map<string, { short: string; full: string }>();
    for (const n of this.now()) {
      const w = g?.workingWords(n.id);
      if (w) out.set(n.id, w);
    }
    return out;
  });
  protected readonly filterTarget = signal('');
  /** B-191: the Goal select's options, captured from the last unfiltered graph. The filtered graph shrinks with
   *  each chosen goal, and an option list built from it hides every other goal behind a "None" first. */
  protected readonly goals = signal<{ id: string; title: string }[]>([]);
  /** F-164-T62: the three filters' options, each with its description as the hint the search matches too. */
  protected readonly filterOpts = computed(() => {
    const v = this.graphView();
    const g = v?.state === 'ready' ? v.graph : null;
    return filterOptions({
      all: this.t().wgAll,
      noGoal: this.t().wgNoGoal,
      lanes: g?.facets.lanes ?? [],
      goals: this.goals(),
    });
  });
  /** The service itself could not answer (the card's own request failed). */
  protected readonly graphProblem = signal('');
  protected readonly reading = signal(false);
  protected readonly graphReading = signal(false);
  /** F-214-T02: the closed steps read after the open part was drawn, and whether that read failed. */
  protected readonly doneLoading = signal(false);
  protected readonly doneFailed = signal(false);
  /** F-214-T02: each graph read's number and filters, so a later read wins and a refresh keeps the drawn done steps. */
  private graphRead = 0;
  private graphFilters: string | null = null;
  private readonly readAt = signal(0);
  protected readonly ready = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  });
  protected readonly graphReady = computed(() => {
    const v = this.graphView();
    return v?.state === 'ready' ? v : null;
  });
  /** F-185-T06: each step's queue from NERV's queue state, and the Queue filter's pick ('' all, 'none', a number). */
  protected readonly stepQueue = signal<ReadonlyMap<string, number>>(new Map());
  protected readonly filterQueue = signal('');
  /** F-164-T81: the order file's queues and Parked, for the Parked and Not ranked picks. */
  private readonly positions = inject(PositionsDraft).positions;
  /** F-198-T01: the Macro-area filter's pick ('' all) and its options, the macro-areas the graph's steps carry. */
  protected readonly filterMacro = signal('');
  protected readonly macroOpts = computed(() => {
    const words = macroAreaWords(this.t());
    const used = new Set((this.graphReady()?.graph.nodes ?? []).map((n) => n.macroArea ?? 'unmapped'));
    return [
      { value: '', label: this.t().wgAll },
      ...MACRO_AREAS.filter((m) => used.has(m)).map((m) => ({ value: m, label: words[m].full })),
    ];
  });
  protected readonly queueOpts = computed(() => {
    const t = this.t();
    const queues = [...new Set(this.stepQueue().values())].sort((a, b) => a - b);
    return [
      { value: '', label: t.wgAll },
      ...queues.map((q) => ({ value: String(q), label: t.rvQueue.replace('{n}', queueName(q)) })),
      { value: 'none', label: t.wgQueueNone },
      { value: 'parked', label: t.rvParked },
      { value: 'unranked', label: t.wgQueueUnranked },
    ];
  });
  /** F-164-T64: the kinds of gap the longest chain does not count yet, the one whose list is open, and the words. */
  protected readonly chainGapList = computed(() => {
    const g = this.graphReady()?.graph.gaps;
    return g ? chainGaps(g) : [];
  });
  /** F-169-T10: the longest chain and its gaps, said on the Summary tab. */
  protected readonly chainView = computed(() => {
    const gr = this.graphReady();
    if (!gr) return null;
    const gaps = this.chainGapList().map((g) => ({ ...g, words: this.gapWord(g.kind).toLowerCase() }));
    return { hours: gr.graph.totalHours, gaps };
  });
  protected gapWord(kind: ChainGap['kind']): string {
    const t = this.t();
    return { noSteps: t.wgGapNoSteps, noEstimate: t.wgGapNoEstimate, dangling: t.wgGapDangling, broken: t.wgGapBroken }[
      kind
    ];
  }
  protected readonly leftOut = computed(() => {
    const parts = this.chainGapList().map((g) => `${g.ids.length} ${this.gapWord(g.kind).toLowerCase()}`);
    return parts.length || !this.graphReady()?.graph.partial ? parts.join(', ') : this.t().wgGoalLeftOut;
  });
  /** F-149-T01: records by state (donut) and steps per repository by state (stacked bar), from the work graph read. */
  /** F-149-T05: each project's icon under its chart column, its name on hover; one without an icon keeps its name. */
  protected readonly chartIcons = computed(() => {
    const gr = this.graphReady();
    if (!gr) return null;
    return Object.fromEntries(
      gr.graph.repos.filter((r) => r.emoji).map((r) => [repoMark(gr.graph.repos, r.id).name, r.emoji as string]),
    );
  });
  protected readonly age = computed(() => liveIndexAgeMinutes(this.ready()?.snapshot ?? null, this.readAt()));
  /** F-196-T02: the oldest view shown from the service's last good copy, and the line that says so. */
  protected readonly stale = computed(() =>
    oldestStale([
      this.view(),
      this.graphView(),
      this.areasView(),
      this.runwayView(),
      this.orderView(),
      this.healthView(),
      this.gapsView(),
      this.mergedView(),
    ]),
  );
  protected readonly staleLine = computed(() => {
    const s = this.stale();
    if (!s) return '';
    return this.t()
      .liStale.replace('{time}', formatDate(s.readAt, this.lang()).time)
      .replace('{age}', String(liveIndexAgeMinutes(s.readAt, Math.max(this.readAt(), Date.parse(s.readAt))) ?? 0))
      .replace('{reason}', s.reason);
  });
  protected readonly viewReason = computed(() => {
    const v = this.view();
    return v && 'reason' in v ? v.reason : '';
  });
  protected readonly viewCommands = computed(() => {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly graphReason = computed(() => {
    const v = this.graphView();
    return v && 'reason' in v ? v.reason : '';
  });
  protected readonly regranting = signal(false);
  protected canRegrant(reason: string): boolean {
    return /changed since it was granted/i.test(reason);
  }
  protected async grantAgain(): Promise<void> {
    if (this.regranting()) return;
    this.regranting.set(true);
    try {
      await this.session.request('tools/regrant', { method: 'POST' });
      void this.refresh();
    } finally {
      this.regranting.set(false);
    }
  }
  protected readonly graphCommands = computed(() => {
    const v = this.graphView();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  /** F-187-T01: the graph's problems, one line per cause. */
  protected readonly problemGroups = computed(() => groupProblems(this.graphReady()?.graph.problems ?? []));
  protected problemLine(g: ProblemGroup): string {
    const t = this.t();
    const words: Record<string, string> = {
      'unreadable-repository': t.wgProblemRepo,
      'unknown-reference': t.wgProblemRef,
      'unreadable-record': t.wgProblemRecord,
      cycle: t.wgProblemCycle,
    };
    return (words[g.kind] ?? '{detail}')
      .replace('{subject}', g.subject)
      .replace('{detail}', g.detail)
      .replace('{n}', String(g.count));
  }
  protected problemWho(g: ProblemGroup): string {
    return g.who === 'agent' ? this.t().wgProblemAgent : this.t().wgProblemUnknown;
  }
  protected readonly orderCommands = computed(() => {
    const v = this.orderView();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly orderReady = computed(() => {
    const v = this.orderView();
    return v?.state === 'ready' ? v : null;
  });
  protected readonly orderReason = computed(() => {
    const v = this.orderView();
    return v && 'reason' in v ? v.reason : '';
  });
  /** F-164: the saved, not yet committed order (NERV's SQLite), or null. */
  protected readonly draft = signal<OrderDraft | null>(null);
  protected readonly hasDraft = computed(() => this.draft() !== null);
  protected readonly draftConflict = computed(() => {
    const d = this.draft();
    return !!d && !!this.orderBase() && draftConflicts(d, this.orderBase());
  });
  private readonly rankInput = computed(() => this.graphReady()?.graph.nodes ?? []);
  /** F-164: the old solution order, as the Order tab edits it; the views number by placement (B-209). */
  protected readonly ranked = computed(() => rankNodes(this.rankInput(), this.order()));
  protected readonly rankedIds = computed(() => placedIds(this.rankInput()) ?? this.ranked().map((r) => r.id));
  /** B-197: open work the order does not place yet, one entry per record, folded into one stack by default. */
  protected readonly unranked = computed(() => unrankedRecords(this.rankInput(), this.order()));
  protected readonly unrankedOpen = signal(false);
  protected readonly unrankedSummary = computed(() => {
    const u = this.unranked();
    return this.t()
      .liOrderUnrankedStack.replace('{records}', String(u.length))
      .replace('{steps}', String(u.reduce((a, r) => a + r.steps, 0)))
      .replace('{hours}', String(Math.round(u.reduce((a, r) => a + r.hours, 0))));
  });

  /** B-197: ranking an unranked record adds it to the end of the draft; the owner then drags it into place. */
  protected rank(ref: string): void {
    if (this.order().includes(ref)) return;
    const next = [...this.order(), ref];
    this.order.set(next);
    void this.saveDraft(next, this.draft()?.moved ?? []);
  }
  protected readonly orderItems = computed<SortableItem[]>(() => {
    const t = this.t();
    const notes = new Map((this.orderReady()?.refs ?? []).map((r) => [r.ref, r.note]));
    const title = new Map(this.rankInput().map((n) => [n.id, n.title]));
    const steps = new Map<string, string[]>();
    for (const r of this.ranked())
      if (r.item)
        steps.set(r.item, [
          ...(steps.get(r.item) ?? []),
          `${r.rank}. ${refName(this.graphRepos(), r.id)} ${title.get(r.id) ?? ''}`.trim(),
        ]);
    const order = this.order();
    const moved = new Map((this.draft()?.moved ?? []).map((m) => [m.ref, m.because]));
    return order.map((ref) => {
      const because = moved.get(ref);
      const why = because
        ? (order.indexOf(ref) < order.indexOf(because) ? t.liOrderMovedAhead : t.liOrderMovedAfter).replace(
            '{ref}',
            because,
          )
        : '';
      const detail = [notes.get(ref) ?? '', why, (steps.get(ref) ?? []).join(' · ')].filter(Boolean).join(' — ');
      return { id: ref, label: refName(this.graphRepos(), ref), ...(detail ? { detail } : {}) };
    });
  });
  protected readonly saveDisabled = computed(() => {
    const state = this.saveState();
    return (
      !this.orderReady() ||
      // F-196-T02: a reorder PR waits for a fresh index, never queued; the draft stays.
      !!this.stale() ||
      this.draftConflict() ||
      this.order().join('\u0000') === this.orderBaseline().join('\u0000') ||
      state === 'saving' ||
      state === 'waiting'
    );
  });

  /** F-169-T10: a step picked on the Summary tab opens in the Steps tab's task panel once the graph is drawn. */
  private readonly pendingOpen = signal('');
  private readonly status = inject(WorkshopStatus);
  /** F-181-T35: the River's toolbar row, drawn in the panel head while the River shows. */
  protected readonly riverTools = inject(RiverTools);
  /** F-166-T28: a Summary area row shows that area alone in the Workshop. */
  protected openAreaFromSummary(ref: string): void {
    this.pickedAreas.set([ref]);
    this.switchTab('graph');
  }

  protected openFromSummary(id: string): void {
    this.pendingOpen.set(id);
    this.switchTab('graph');
  }

  constructor() {
    // F-181-T35: the panel head draws the River's toolbar while the River shows on the Workshop page.
    effect(() => this.riverTools.hosted.set(this.page() && this.riverShown()));
    effect(() => {
      const id = this.pendingOpen();
      const graph = this.workGraph();
      // F-171-T02: kept until the graph holds the step, so a link followed before the graph loads still opens it
      if (id && graph?.selectNode(id)) this.pendingOpen.set('');
    });
    effect(() => {
      const id = this.openStep();
      if (id) untracked(() => this.openFromSummary(id));
    });
    effect(() => {
      const graph = this.workGraph();
      if (!this.openLanding() || !graph || this.landingOpened) return;
      this.landingOpened = true;
      untracked(() => {
        this.tab.set('graph');
        graph.showLanding();
      });
    });
    // F-169-T10: on the Workshop page the header shows the snapshot line and Refresh.
    effect(() => {
      const stale = this.stale();
      this.status.stale.set(stale);
    });
    effect(() => {
      const age = this.age();
      const screen = this.ready()?.screen ?? null;
      const busy = this.busy();
      const again = this.again();
      const shown = !!this.graphView();
      if (!this.page()) return;
      this.status.age.set(age);
      this.status.screen.set(screen);
      // F-196-T03: the spinner beside the snapshot time is for a refresh; the first load has its skeleton.
      this.status.refreshing.set(busy && shown);
      this.status.again.set(again);
    });
    effect(() => {
      if (!this.again() || this.busy() || this.orderReading()) return;
      untracked(() => void this.refresh());
    });
    void this.read();
    const timer = setInterval(() => void this.refresh(false), READ_EVERY_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      if (this.quietTimer !== null) clearTimeout(this.quietTimer);
      this.stopPolling();
      this.status.stale.set(null);
      if (this.page()) {
        this.status.age.set(null);
        this.status.screen.set(null);
        this.status.refreshing.set(false);
        this.status.again.set(false);
        this.status.refresh = () => undefined;
        this.riverTools.hosted.set(false);
      }
    });
  }

  /** F-164-T30: the Workshop page opens on the Workshop tab; the dashboard card reads only the index's status. */
  ngOnInit(): void {
    if (!this.page()) return;
    this.switchTab('graph');
    // F-196-T03: the Summary's reads start with the page too, so every tab shows its data at once.
    if (!this.healthView()) void this.readHealth();
    if (!this.gapsView()) void this.readGaps();
    if (!this.mergedView()) void this.readMerged();
    this.status.refresh = () => void this.refresh();
  }

  protected switchTab(next: 'graph' | 'todo' | 'order' | 'summary'): void {
    this.tab.set(next);
    if (next === 'todo') next = 'graph';
    if ((next === 'graph' || next === 'order') && !this.graphView()) void this.readGraph();
    if ((next === 'order' || next === 'graph') && !this.orderView()) void this.readOrder();
    if (next === 'graph' && !this.areasView()) void this.readAreas();
    if (next === 'graph') void this.readRunning();
    if ((next === 'graph' || next === 'summary') && !this.runwayView()) void this.readRunway();
    if (next === 'summary' && !this.graphView()) void this.readGraph();
    if (next === 'summary' && !this.healthView()) void this.readHealth();
    if (next === 'summary' && !this.areasView()) void this.readAreas();
    if (next === 'summary' && !this.gapsView()) void this.readGaps();
    if (next === 'summary' && !this.mergedView()) void this.readMerged();
  }

  /** F-169-T05: a search filters the Workshop views, so an answer shows them. */
  protected onFound(found: SearchFound | null): void {
    this.searchFound.set(found);
    if (found && this.tab() !== 'graph') this.switchTab('graph');
  }

  /** F-164-T39: a click picks an area (the others hide), the same click clears it; Shift adds or takes it out. */
  /** F-169-T14: a result picked in the search popover opens on its page: a step or a record's step in its panel, an
   *  area picked alone, an idea in its dialog. */
  protected openHit(h: SearchHit): void {
    const g = this.shownGraph();
    if (h.kind === 'step') this.workGraph()?.selectNode(h.ref);
    else if (h.kind === 'record') {
      const id = g ? recordStep(g.graph.nodes, h.ref) : null;
      if (id) this.workGraph()?.selectNode(id);
    } else if (h.kind === 'area') this.pickedAreas.set([h.ref]);
    else void this.searchOutside()?.openIdea(h);
  }

  protected pickArea(ref: string, add = false): void {
    this.pickedAreas.update((current) => pickAreas(current, ref, add));
  }

  /** F-166-T02: the Summary tab's project health, read when the tab opens and on Refresh. */
  protected readonly healthView = signal<LiveIndexHealthView | null>(null);
  private readonly forecastStore = inject(ForecastStore);
  protected readonly graphNodes = computed(() => {
    const g = this.graphView();
    return g?.state === 'ready' ? g.graph.nodes : [];
  });
  protected readonly repoMark = repoMark;
  protected readonly refName = refName;
  protected readonly graphRepos = computed(() => {
    const g = this.graphView();
    return g?.state === 'ready' ? g.graph.repos : [];
  });

  /** B-285: Try again on the Steps card whose read failed: shows Loading, then reads it again. */
  protected retryGraph(): void {
    this.graphView.set(null);
    void this.readGraph();
  }

  /** B-243: Try again on a Summary card whose read failed: shows Loading, then reads it again. */
  protected retrySummary(which: 'health' | 'merged' | 'gaps'): void {
    if (which === 'health') {
      this.healthView.set(null);
      void this.readHealth();
    } else if (which === 'merged') {
      this.mergedView.set(null);
      void this.readMerged();
    } else {
      this.gapsView.set(null);
      void this.readGaps();
    }
  }

  private ask(path: string): Promise<unknown> {
    return this.session.request(path, { signal: AbortSignal.timeout(ANSWER_LIMIT_MS) });
  }

  protected async readHealth(): Promise<void> {
    try {
      this.healthView.set((await this.ask('live-index/health')) as LiveIndexHealthView);
    } catch (e) {
      this.healthView.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  /** F-166-T05: the Summary tab's Gap review, read with the project health. */
  protected readonly gapsView = signal<LiveIndexGapsView | null>(null);

  protected async readGaps(): Promise<void> {
    try {
      this.gapsView.set((await this.ask('live-index/gaps')) as LiveIndexGapsView);
    } catch (e) {
      this.gapsView.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  /** F-149-T06: merged PRs per week, read with the Summary. */
  protected readonly mergedView = signal<LiveIndexMergedView | null>(null);

  protected async readMerged(): Promise<void> {
    try {
      this.mergedView.set((await this.ask('live-index/merged')) as LiveIndexMergedView);
    } catch (e) {
      this.mergedView.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  protected async readRunway(): Promise<void> {
    try {
      this.runwayView.set((await this.ask('live-index/runway')) as LiveIndexRunwayView);
    } catch (e) {
      this.runwayView.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  /** F-164-T29: the steps a coding job is running on, In progress in the Kanban preset; read when the Workshop opens. */
  protected async readRunning(): Promise<void> {
    try {
      const r = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      this.runningSteps.set([...runningStepIds(r.jobs)]);
      this.codingJobs.set(r.jobs);
      this.forecastStore.jobs.set(r.jobs);
      this.forecastStore.jobsRead.set(true);
    } catch {
      this.forecastStore.jobsRead.set(false);
      /* No job list: nothing shows In progress. */
    }
  }

  protected async readAreas(): Promise<void> {
    try {
      this.areasView.set((await this.ask('live-index/areas')) as LiveIndexAreasView);
    } catch (e) {
      this.areasView.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  protected setFilter(kind: 'lane' | 'target', val: string): void {
    if (kind === 'lane') this.filterLane.set(val);
    else this.filterTarget.set(val);
    void this.readGraph();
  }

  /** F-196-T03: a refresh running, for the header's spinner. */
  private readonly refreshing = signal(false);
  private readonly busy = computed(() => this.reading() || this.graphReading() || this.refreshing());
  /** B-609: Refresh was pressed while a read ran, whose answer may be older than the press: one more refresh follows. */
  protected readonly again = signal(false);

  /**
   * Refresh reads every tab's data (F-196-T03); the periodic read (force false) never discards unsaved moves or a
   * waiting card, so the order is read on its tab, or when it shows the last good copy (F-196-T02).
   */
  protected async refresh(force = true): Promise<void> {
    if (this.busy() || this.orderReading()) {
      if (force) this.again.set(true);
      return;
    }
    this.again.set(false);
    this.refreshing.set(true);
    try {
      await this.read();
      if (!this.page()) return;
      await Promise.all([
        this.readGraph(),
        this.readAreas(),
        this.readRunway(),
        this.readHealth(),
        this.readGaps(),
        this.readMerged(),
      ]);
      const settled =
        this.saveState() !== 'waiting' && this.order().join('\u0000') === this.orderBaseline().join('\u0000');
      if ((force || settled) && (this.tab() === 'order' || staleOf(this.orderView()))) await this.readOrder();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected async read(): Promise<void> {
    if (this.reading()) return;
    this.reading.set(true);
    try {
      const v = (await this.ask('live-index')) as LiveIndexView;
      // F-159: turned off elsewhere (the CLI, another tab): reread the modules, so the dashboard drops this card.
      if (v.state === 'off') void this.modules.load();
      this.readAt.set(Date.now());
      this.view.set(v);
    } catch (e) {
      this.view.set(null);
    } finally {
      this.reading.set(false);
    }
  }

  protected async readGraph(): Promise<void> {
    if (this.graphReading()) return;
    this.graphReading.set(true);
    const params = this.graphParams();
    const filters = params.toString();
    try {
      const read = ++this.graphRead;
      // F-214-T02: the open steps first; the closed ones follow in the background (readDone).
      params.set('part', 'open');
      const v = (await this.ask(`live-index/graph?${params.toString()}`)) as LiveIndexGraphView;
      if (v.state === 'off') void this.modules.load();
      const drawn = this.graphView();
      const open = v.state === 'ready' && v.part === 'open' ? v : null;
      const shown =
        open && drawn?.state === 'ready' && this.graphFilters === filters
          ? { ...open, graph: keepDoneNodes(open.graph, drawn.graph) }
          : v;
      if (shown.state === 'ready' && !this.filterTarget())
        this.goals.set(shown.graph.nodes.map((n) => ({ id: n.id, title: n.title })));
      this.doneFailed.set(false);
      this.doneLoading.set(!!open);
      void this.session
        .request('live-index/queue-batches')
        .then((r) => this.stepQueue.set(stepQueues((r as { batches?: QueueBatch[] }).batches ?? [])))
        .catch(() => {
          /* not read: no step shows a queue */
        });
      this.graphView.set(shown);
      this.graphFilters = filters;
      this.graphProblem.set('');
      if (open) void this.readDone(filters, read, open);
    } catch (e) {
      this.graphView.set(null);
      this.graphProblem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.graphReading.set(false);
    }
    // B-609: a filter changed while this read ran.
    if (this.graphParams().toString() !== filters) await this.readGraph();
  }

  private graphParams(): URLSearchParams {
    const params = new URLSearchParams();
    if (this.filterLane()) params.set('lane', this.filterLane());
    if (this.filterTarget()) params.set('target', this.filterTarget());
    return params;
  }

  /**
   * F-214-T02: the closed steps after the open part is drawn, merged in place: the drawn steps keep their order and
   * the views that show closed work fill in. A newer graph read discards it; a failure keeps the open part and says so.
   */
  private async readDone(filters: string, read: number, open: Extract<LiveIndexGraphView, { state: 'ready' }>) {
    const params = new URLSearchParams(filters);
    params.set('part', 'done');
    let ok = false;
    try {
      const d = (await this.ask(`live-index/graph?${params.toString()}`)) as LiveIndexGraphView;
      if (read !== this.graphRead || d.state !== 'ready') return;
      const graph = mergeWorkGraphParts([open.graph, d.graph]);
      this.graphView.set({ ...open, graph, part: 'all' });
      if (!this.filterTarget()) this.goals.set(graph.nodes.map((n) => ({ id: n.id, title: n.title })));
      ok = true;
    } catch {
      /* said below: the open part stays */
    } finally {
      if (read === this.graphRead) {
        this.doneLoading.set(false);
        this.doneFailed.set(!ok);
      }
    }
  }

  protected async readOrder(): Promise<void> {
    if (this.orderReading()) return;
    this.orderReading.set(true);
    try {
      const v = (await this.ask('live-index/order')) as SolutionOrderView;
      this.orderView.set(v);
      this.orderProblem.set('');
      if (v.state === 'ready') {
        const ids = v.refs.map((r) => r.ref);
        this.orderBaseline.set(ids);
        this.orderBase.set(v.base);
        const d = await this.readDraft();
        this.order.set(d && !draftConflicts(d, v.base) ? d.refs : ids);
      }
    } catch (e) {
      this.orderView.set(null);
      this.orderProblem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.orderReading.set(false);
    }
  }

  private async readDraft(): Promise<OrderDraft | null> {
    try {
      const r = (await this.ask('live-index/order/draft')) as { draft: OrderDraft | null };
      this.draft.set(r.draft);
      return r.draft;
    } catch {
      return this.draft();
    }
  }

  /** F-164: every move keeps the dependencies (prerequisites move with it) and saves at once as the draft. */
  protected onOrderChange(ids: readonly string[]): void {
    const prev = this.order();
    const ref = movedItem(prev, ids);
    let next = [...ids];
    let moved = this.draft()?.moved ?? [];
    if (ref) {
      const valid = keepPrerequisites(prev, ids, ref, itemPrerequisites(this.rankInput(), prev));
      next = valid.order;
      const now = new Set(valid.moved.map((m) => m.ref));
      moved = [...moved.filter((m) => !now.has(m.ref) && m.ref !== ref), ...valid.moved];
    }
    this.order.set(next);
    void this.saveDraft(next, moved);
    if (this.saveState() === 'done' || this.saveState() === 'error') {
      this.saveState.set('idle');
      this.saveMessage.set('');
      this.saveFailure.set(null);
      this.prUrl.set('');
    }
  }

  private quietTimer: ReturnType<typeof setTimeout> | null = null;

  /** Draft writes go one at a time, in the order the owner made them. */
  private draftWrites: Promise<void> = Promise.resolve();

  private saveDraft(refs: readonly string[], moved: OrderDraft['moved']): Promise<void> {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (refs.join('\u0000') === this.orderBaseline().join('\u0000')) return this.clearDraft();
    const base = this.orderBase();
    this.draftWrites = this.draftWrites.then(async () => {
      try {
        const r = (await this.session.request('live-index/order/draft', {
          method: 'PUT',
          body: JSON.stringify({ refs, base, moved }),
        })) as { draft: OrderDraft };
        this.draft.set(r.draft);
        this.quietTimer = setTimeout(() => {
          this.quietTimer = null;
          if (this.saveState() === 'idle' && !this.draftConflict()) void this.saveOrder();
        }, QUIET_COMMIT_MS);
      } catch (e) {
        this.saveState.set('error');
        this.saveMessage.set(e instanceof Error ? e.message : 'Request failed');
      }
    });
    return this.draftWrites;
  }

  private clearDraft(): Promise<void> {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.draft.set(null);
    this.draftWrites = this.draftWrites.then(async () => {
      try {
        await this.session.request('live-index/order/draft', { method: 'DELETE' });
      } catch {
        /* The next read shows the draft again if it was not dropped. */
      }
    });
    return this.draftWrites;
  }

  /** The owner drops the draft: the list goes back to the committed order. */
  protected async dropDraft(): Promise<void> {
    this.order.set(this.orderBaseline());
    // The last Commit order's outcome was about the dropped draft: the note goes back to the plain state.
    if (this.saveState() === 'error') this.saveState.set('idle');
    await this.clearDraft();
  }

  /** F-164: a conflicting draft re-applied onto the order as it is now, saved on the new base. */
  protected async reapply(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const refs = reapplyDraft(d.refs, this.orderBaseline());
    const inList = new Set(refs);
    this.order.set(refs);
    await this.saveDraft(
      refs,
      d.moved.filter((m) => inList.has(m.ref) && inList.has(m.because)),
    );
  }

  /** F-150 decision (b): propose against the loaded base, then open the PR behind the owner's Orange card. */
  protected async saveOrder(): Promise<void> {
    if (this.saveDisabled()) return;
    const refs = [...this.order()];
    const base = this.orderBase();
    // B-197-T02: records ranked with "Add to the end" go to the coordinator's job as added (coordinator:F-025-T05).
    const added = newlyRanked(refs, this.orderBaseline());
    this.saveState.set('saving');
    this.saveMessage.set('');
    this.saveFailure.set(null);
    this.saveStale.set(false);
    this.prUrl.set('');
    try {
      const deps = await this.depsForOrder(refs);
      const proposal = (await this.session.request('live-index/order/propose', {
        method: 'POST',
        body: JSON.stringify({ refs, base, deps, ...(added.length ? { added } : {}) }),
      })) as OrderProposal;
      if (!proposal.ok) {
        this.failSave(proposal.message, proposal.stale);
        return;
      }
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: proposal.title ?? 'Reorder the solution order',
          tool: 'solution.reorder_pr',
          args: { refs, base, deps, ...(added.length ? { added } : {}) },
          stage: 'production',
        }),
      })) as {
        outcome: string;
        sortieId: string;
        actionId?: string;
        approvalId?: string;
        reason?: string;
        result?: { prUrl?: string };
      };
      if (act.outcome === 'grant' && typeof act.result?.prUrl === 'string') {
        this.finishSave(act.result.prUrl, refs);
        return;
      }
      if (act.outcome === 'approval' && act.approvalId && act.actionId) {
        this.pending = { sortieId: act.sortieId, actionId: act.actionId, approvalId: act.approvalId, refs, after: 0 };
        this.saveState.set('waiting');
        this.startPolling();
        return;
      }
      if (act.outcome === 'running') {
        this.pending = {
          sortieId: act.sortieId,
          actionId: null,
          approvalId: null,
          refs,
          after: 0,
          until: Date.now() + FOLLOW_SORTIE_MS,
        };
        this.saveState.set('waiting');
        this.startPolling();
        this.following.set(true);
        return;
      }
      this.failSave(act.reason ?? 'the reorder was refused', false);
    } catch (e) {
      this.failSave(e instanceof Error ? e.message : 'Request failed', false);
    }
  }

  /** The dependency edges the job checks, from an unfiltered work_graph read; without one the job keeps its no-edges behaviour. */
  private async depsForOrder(refs: readonly string[]): Promise<Record<string, string[]>> {
    try {
      const g = (await this.session.request('live-index/graph')) as LiveIndexGraphView;
      return g.state === 'ready' ? orderDepsFromGraph(g.graph.nodes, refs) : {};
    } catch {
      return {};
    }
  }

  private failSave(message: string, stale: boolean, failure: ActionFailure | null = null): void {
    this.stopPolling();
    this.saveFailure.set(stale ? null : failure);
    this.pending = null;
    this.saveState.set('error');
    this.saveStale.set(stale);
    this.saveMessage.set(message);
    if (stale) void this.readOrder();
  }

  private finishSave(prUrl: string, refs: readonly string[]): void {
    this.stopPolling();
    this.pending = null;
    this.prUrl.set(prUrl);
    this.orderBaseline.set(refs);
    this.saveState.set('done');
    void this.clearDraft();
    // F-170-T04 (owner decision 3, 2026-12-07): each committed reorder saves the forecast as a baseline.
    const g = this.graphView();
    if (g?.state === 'ready')
      void this.forecastStore.saveBaseline(g.graph.nodes, g.graph.goal, 'reorder').catch(() => undefined);
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => void this.pollOnce(), 3000);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.following.set(false);
  }

  private readonly pollOnce = oneAtATime(() => this.pollOutcome());
  private async pollOutcome(): Promise<void> {
    const p = this.pending;
    if (!p || this.saveState() !== 'waiting') return;
    try {
      const events = (await this.session.request(`sorties/${p.sortieId}/events?after=${p.after}`)) as {
        sequence: number;
        kind: string;
        actionId: string | null;
        payload: unknown;
      }[];
      if (this.pending !== p) return;
      if (events.length) p.after = Math.max(...events.map((e) => e.sequence));
      const outcome = reorderOutcome(events, p.actionId, p.approvalId);
      if (outcome.state === 'done') this.finishSave(outcome.prUrl, p.refs);
      else if (outcome.state === 'failed') this.failSave(outcome.message, outcome.stale, outcome.failure ?? null);
      else if (outcome.state === 'rejected' || outcome.state === 'expired') {
        this.stopPolling();
        this.pending = null;
        this.saveState.set('error');
        this.saveMessage.set(outcome.state === 'rejected' ? this.t().liOrderRejected : this.t().liOrderExpired);
      } else if (outcome.state === 'stopped')
        this.failSave(outcome.reason ? this.t().liOrderRefused + ' ' + outcome.reason : this.t().liOrderStopped, false);
      else if (p.until !== undefined && Date.now() > p.until) this.failSave(this.t().liOrderLostTrack, false);
    } catch {
      /* A failed poll keeps the card waiting; the next one retries. */
    }
  }
}
