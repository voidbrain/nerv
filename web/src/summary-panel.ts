import { Component, computed, ElementRef, inject, input, output, signal } from '@angular/core';
import {
  BxDialog,
  BxDisclosure,
  BxDonutChart,
  BxDraftBar,
  BxFormField,
  BxIconButton,
  BxInput,
  BxSelect,
  BxSkeleton,
  BxStackedBarChart,
  BxSunburstChart,
  BxToggle,
  type ChartTone,
} from '@voidbrain/bricks/components';
import {
  BxDataTable,
  type TableActionItem,
  type TableCell,
  type TableCellActionEvent,
  type TableColumn,
  type TableMarkState,
  type TableRow,
  type TableSort,
} from '@voidbrain/bricks/patterns';
import {
  areaTokens,
  projectChartTones,
  repoMark,
  type ProjectChartTone,
  type RepoName,
} from '../../src/workshop-cards.ts';
import type { WorkGraphNode, WorkGraphNodeState } from '../../src/live-index.ts';
import {
  hoursLeftTree,
  liveIndexCharts,
  MACRO_AREA_TONE,
  MACRO_AREAS,
  macroAreaWords,
  STEP_CATEGORY_TONE,
  stepCategoryWords,
  summaryCharts,
  type ChartBreakdown,
  type ChartMetric,
  type MacroAreaKey,
  type StepCategoryKey,
} from '../../src/live-index-charts.ts';
import type { LiveIndexMergedView } from '../../src/workshop-merged.ts';
import {
  procedureCell,
  procedureColumns,
  projectProcedures,
  versionMark,
  optInColumns,
  solutionGuide,
  type OptIn,
  reviewJob,
  summaryRows,
  type Activity,
  type ActivityState,
  type SummaryRow,
  type LiveIndexHealthView,
  type Review,
  latestFindings,
  type Finding,
} from '../../src/workshop-health.ts';
import {
  adoptionEffect,
  markOf,
  resultsToCheck,
  type Measure,
  type ReviewJobTokens,
  type ReviewMark,
} from '../../src/review-marks.ts';
import type { FindingMeasure } from '../../src/finding-decisions.ts';
import type { LiveIndexRunwayView } from '../../src/workshop-runway.ts';
import type { LiveIndexGapsView } from '../../src/workshop-gaps.ts';
import { gapProject, gapRecordParts, gapRecordRef } from '../../src/workshop-gap-view.ts';
import { stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { Language } from './language.ts';
import { WorkshopStatus } from './workshop-status.ts';
import {
  areaForecast,
  areasToShow,
  forecast,
  forecastBasis,
  macroAreaForecast,
  sortAreaGroups,
  AREA_SORT_VALUES,
  openPrWork,
  type AreaForecast,
} from '../../src/forecast.ts';
import type { LiveIndexAreasView } from '../../src/workshop-areas.ts';
import { basisText, ForecastStore } from './forecast-store.ts';
import { coarseWhen, formatDate, type FormattedDate } from '../../src/dates.ts';
import {
  draftsOf,
  evidenceKind,
  overLimit,
  SEND_LIMITS,
  sendFindingDecisions,
  toggleDraft,
  type FindingDrafts,
} from '../../src/finding-send.ts';
import { Session } from './session.ts';
import { ownerFace, ownerKindCounts } from '../../src/owner-kind.ts';
import { WorkshopViewsStore } from './workshop-views.ts';
import { sameValue } from '../../src/dashboard-view.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';

/**
 * F-166-T02, F-166-T07: the Workshop's Summary tab: one table with a row per project (open steps, yours, agent runway,
 * harness version, last audit, then a column per procedure, those every project runs first), a solution-wide table of
 * the once-per-solution checks, and the chosen project's periodic reviews with their last run and next, overdue ones
 * said in words. Data only from the live index (`project_health`, `runway`, `work_graph`).
 */
/** F-166-T08: the document's headings go under the dialog's h2 title (h1 becomes h3, deeper ones down to h6). */
/** One tone per state in the steps-by-state charts; bricks adds a pattern per series, so states differ without colour too. */
const STATE_TONE: Record<WorkGraphNodeState, ChartTone> = {
  available: 'accent',
  blocked: 'warn',
  locked: 'info',
  done: 'ok',
};

type SummarySection = 'charts' | 'projects' | 'areas';
const SECTION_KEYS = { charts: 'summaryCharts', projects: 'summaryProjects', areas: 'summaryAreas' } as const;

export const underDialog = (html: string): string =>
  html.replace(/<(\/?)h([1-6])\b/g, (_, slash: string, n: string) => `<${slash}h${Math.min(6, Number(n) + 2)}`);

@Component({
  selector: 'nerv-summary-panel',
  imports: [
    BxDataTable,
    BxDialog,
    BxDisclosure,
    BxDraftBar,
    BxFormField,
    BxIconButton,
    BxInput,
    BxSelect,
    BxSkeleton,
    BxDonutChart,
    BxStackedBarChart,
    BxSunburstChart,
    BxToggle,
  ],
  template: `
    <section class="summary" data-testid="li-summary" [attr.aria-label]="t().liTabSummary">
      <!-- One bar, kept in view while the tab scrolls, jumps to each section and opens it. -->
      <nav class="sm-bar" data-testid="sm-bar" [attr.aria-label]="t().smSections">
        @for (s of shownSections(); track s) {
          <button type="button" class="sm-jump" (click)="jump(s)">{{ sectionName(s) }}</button>
        }
      </nav>
      @if (chain(); as c) {
        <!-- The longest chain and what it does not count yet, one muted sentence; a count lists its items. -->
        <p class="meta chain" data-testid="li-summary-chain">
          {{ t().wgChainAll }}: {{ c.hours }} {{ t().wgHours }}@if (c.gaps.length) {, {{ t().wgNotCounting }}
            @for (g of c.gaps; track g.kind; let last = $last) {
              <button
                type="button"
                class="chain-count"
                data-testid="wg-chain-count"
                [attr.aria-expanded]="chainOpen() === g.kind"
                (click)="chainOpen.set(chainOpen() === g.kind ? '' : g.kind)"
              >
                {{ g.ids.length }}
              </button>
              {{ g.words }}{{ last ? '' : ',' }}
            }: {{ t().smChainMeaning }}}.
        </p>
        @for (g of c.gaps; track g.kind) {
          @if (chainOpen() === g.kind) {
            <p class="chain-items">
              @for (id of g.ids; track id) {
                @if (nodeIds().has(id)) {
                  <button type="button" class="chain-count" data-testid="wg-chain-item" (click)="openStep.emit(id)">
                    {{ id }}
                  </button>
                } @else {
                  <span data-testid="wg-chain-item">{{ id }}</span>
                }
              }
            </p>
          }
        }
      }
      @if (openPr(); as o) {
        <!-- Work done in open PRs: the forecast's measured speed counts it only once it merges. -->
        <p class="meta" data-testid="li-summary-open-pr">{{ o }}</p>
      }
      @if (activeCharts(); as c) {
        <bx-disclosure
          id="sm-sec-charts"
          class="sm-sec"
          data-testid="sm-sec-charts"
          [summary]="sectionName('charts')"
          [open]="folds().charts"
          (openChange)="fold('charts', $event)"
        >
          <div class="charts-controls" data-testid="li-charts-controls">
            <div class="switch-group" role="group" [attr.aria-label]="t().liChartMetricLabel">
              <button
                type="button"
                class="switch-btn"
                data-testid="li-metric-steps"
                [attr.aria-pressed]="chartMetric() === 'steps'"
                (click)="chartMetric.set('steps')"
              >
                {{ t().liChartMetricSteps }}
              </button>
              <button
                type="button"
                class="switch-btn"
                data-testid="li-metric-hours"
                [attr.aria-pressed]="chartMetric() === 'hours'"
                (click)="chartMetric.set('hours')"
              >
                {{ t().liChartMetricHours }}
              </button>
            </div>
            <div class="switch-group" role="group" [attr.aria-label]="t().liChartBreakdownLabel">
              <button
                type="button"
                class="switch-btn"
                data-testid="li-breakdown-status"
                [attr.aria-pressed]="chartBreakdown() === 'status'"
                (click)="chartBreakdown.set('status')"
              >
                {{ t().liChartByStatus }}
              </button>
              <button
                type="button"
                class="switch-btn"
                data-testid="li-breakdown-category"
                [attr.aria-pressed]="chartBreakdown() === 'category'"
                (click)="chartBreakdown.set('category')"
              >
                {{ t().liChartByCategory }}
              </button>
              <button
                type="button"
                class="switch-btn"
                data-testid="li-breakdown-area"
                [attr.aria-pressed]="chartBreakdown() === 'area'"
                (click)="chartBreakdown.set('area')"
              >
                {{ t().liChartByArea }}
              </button>
            </div>
            <!-- Open or All (history) is the Workshop's one Show done setting, for every chart. -->
            <bx-toggle
              data-testid="sm-chart-show-done"
              [checked]="views().showDone"
              (checkedChange)="viewsStore.set({ showDone: $event })"
              >{{ t().wgShowDone }}</bx-toggle
            >
          </div>
          <div class="charts" data-testid="li-charts">
            <bx-donut-chart
              [label]="c.donutLabel"
              [slices]="c.records"
              [emptyText]="t().liChartEmpty"
              [tableLabel]="t().liChartTable"
              [legendLabel]="t().liChartLegend"
              [sliceHeader]="c.sliceHeader"
              [valueHeader]="c.valueHeader"
              [shareHeader]="t().liChartShare"
              [totalLabel]="t().liChartTotal"
              [otherLabel]="t().liChartOther"
            />
            <bx-stacked-bar-chart
              [label]="c.barLabel"
              [categories]="c.repos"
              [categoryIcons]="c.icons"
              [series]="c.steps"
              [emptyText]="t().liChartEmpty"
              [tableLabel]="t().liChartTable"
              [legendLabel]="t().liChartLegend"
              [categoryHeader]="t().liChartRepo"
              [totalHeader]="t().liChartTotal"
            />
            <bx-sunburst-chart
              [label]="c.treeLabel"
              [data]="hoursTree()"
              [unit]="c.treeUnit"
              [emptyText]="t().liChartEmpty"
              [tableLabel]="t().liChartTable"
              [legendLabel]="t().liChartLegend"
              [itemHeader]="t().liChartBranch"
              [valueHeader]="c.treeValueHeader"
              [shareHeader]="t().liChartShare"
              [totalLabel]="t().liChartTotal"
              [zoomOutLabel]="t().liChartBack"
            />
            <section class="chart-prs" data-testid="li-chart-prs">
              @if (mergedChart(); as m) {
                <bx-stacked-bar-chart
                  [label]="t().liChartPrs"
                  [categories]="m.weeks"
                  [series]="m.series"
                  [emptyText]="t().liChartEmpty"
                  [tableLabel]="t().liChartTable"
                  [legendLabel]="t().liChartLegend"
                  [categoryHeader]="t().liChartWeekHeader"
                  [totalHeader]="t().liChartTotal"
                />
              } @else {
                <h3>{{ t().liChartPrs }}</h3>
                @switch (merged()?.state) {
                  @case (undefined) {
                    <bx-skeleton [label]="t().wgLoading" shape="card" [count]="1" />
                  }
                  @case ('not-set-up') {
                    <p class="meta">{{ t().liNotSetUp }}</p>
                    <pre><code>{{ mergedCommands() }}</code></pre>
                  }
                  @case ('failed') {
                    <p class="warn">{{ t().liFailed }} {{ mergedReason() }}</p>
            <button type="button" class="open" data-testid="li-summary-retry" (click)="retry.emit('merged')">
              {{ t().smTryAgain }}
            </button>
            @if (canRegrant(mergedReason())) {
              <button
                type="button"
                class="open"
                data-testid="li-grant-again"
                [disabled]="regranting()"
                (click)="grantAgain('merged')"
              >
                {{ regranting() ? t().liGrantAgainBusy : t().liGrantAgain }}
              </button>
            }
                  }
                }
              }
            </section>
          </div>
        </bx-disclosure>
      }
      <!-- The whole solution first, then the projects compared. -->
      <bx-disclosure
        id="sm-sec-projects"
        class="sm-sec"
        data-testid="sm-sec-projects"
        [summary]="sectionName('projects')"
        [open]="folds().projects"
        (openChange)="fold('projects', $event)"
      >
        @switch (view()?.state) {
          @case (undefined) {
            <bx-skeleton [label]="t().wgLoading" shape="row" [count]="3" />
          }
          @case ('not-set-up') {
            <p class="meta">{{ t().liNotSetUp }}</p>
            <pre><code>{{ commands() }}</code></pre>
          }
          @case ('failed') {
            <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
            <button type="button" class="open" data-testid="li-summary-retry" (click)="retry.emit('health')">
              {{ t().smTryAgain }}
            </button>
            @if (canRegrant(reason())) {
              <button
                type="button"
                class="open"
                data-testid="li-grant-again"
                [disabled]="regranting()"
                (click)="grantAgain('health')"
              >
                {{ regranting() ? t().liGrantAgainBusy : t().liGrantAgain }}
              </button>
            }
          }
        }
        @if (view()?.state === 'ready') {
          <p class="meta" data-testid="li-summary-to-check">{{ t().smToCheckCount.replace('{n}', '' + toCheck()) }}</p>
          <h3 class="name">{{ t().smSolution }}</h3>
          <bx-data-table
            data-testid="li-summary-solution"
            [label]="t().smSolution"
            [columns]="solutionColumns()"
            [rows]="solutionRows()"
            [rowPanel]="checkPanel"
            [(panelOpen)]="checkOpen"
          />
          <!-- A mark opens the project's reviews in place under its row (one at a time; Escape closes). -->
          <bx-data-table
            data-testid="li-summary-projects"
            [label]="t().smProjects"
            [columns]="projectColumns()"
            [rows]="projectRows()"
            [rowPanel]="projectPanel"
            [(panelOpen)]="panel"
          />
          <p class="meta" data-testid="li-summary-legend">{{ t().smLegend }}</p>
          @if (onlySome()) {
            <p class="meta">{{ t().smOnlySome }}</p>
          }
        }
      </bx-disclosure>
      @if (areaRows().length) {
        <bx-disclosure
          id="sm-sec-areas"
          class="sm-sec"
          data-testid="sm-sec-areas"
          [summary]="sectionName('areas')"
          [open]="folds().areas"
          (openChange)="fold('areas', $event)"
        >
          <!-- The areas in the Workshop order with their progress and forecast end, on the Timeline's settings. -->
          <div class="sm-area-bar">
            <!-- Labels on top, both fields one height (Bricks form fields); a change is saved as the Timeline's. -->
            <div class="sm-area-fields">
            <bx-form-field [label]="t().tlQueues">
              <bx-select
                data-testid="sm-queues"
                [options]="queueOptions"
                [value]="'' + settings().queues"
                (change)="keep('queues', $event)"
              />
            </bx-form-field>
            <bx-form-field [label]="t().tlHours">
              <bx-input
                data-testid="sm-hours"
                type="number"
                min="0.5"
                max="24"
                step="0.5"
                [value]="'' + settings().hoursPerDay"
                (change)="keep('hoursPerDay', $event)"
              />
            </bx-form-field>
            </div>
            <!-- The owner (2026-12-11, "a lot of text not needed"): the result only; what it rests on is the
                 info button's name and tooltip. -->
            <span class="meta sm-total"
              ><span data-testid="sm-total">{{ total() }}</span>
              <bx-icon-button data-testid="sm-basis" icon="info" size="sm" [label]="basis()"
            /></span>
            <bx-toggle
              data-testid="sm-show-done"
              [checked]="views().showDone"
              (checkedChange)="viewsStore.set({ showDone: $event })"
              >{{ t().wgShowDone }}</bx-toggle
            >
          </div>
          <bx-data-table
            data-testid="li-summary-areas"
            [label]="t().smAreas"
            [columns]="areaColumns()"
            [rows]="areaRows()"
            (sortChange)="areaSort.set($event)"
            (cellAction)="openArea.emit($event.rowId)"
          />
        </bx-disclosure>
      }
      <ng-template #projectPanel let-row let-columnId="columnId">
        @if (rowOf(row.id); as r) {
        <article class="project" data-testid="li-summary-project" [attr.data-repo]="r.repo">
          <h3 class="name">{{ r.emoji ? r.emoji + ' ' : '' }}{{ r.label }}</h3>
          @if (panelRows().get(r.repo)?.length) {
            <!-- Every procedure the project runs, in the columns' order; a click focuses its button (Safari does not),
                 so the result dialog returns focus there. -->
            <div class="procedures" (click)="focusButton($event)">
              <bx-data-table
                data-testid="li-summary-procedures"
                [label]="t().smReviews + ' · ' + r.label"
                [columns]="panelColumns()"
                [rows]="panelRows().get(r.repo) ?? []"
                (cellAction)="panelAction(r.repo, $event)"
              />
            </div>
            @for (p of panelRows().get(r.repo) ?? []; track p.id) {
              @if (launched().get(r.repo + ':' + p.id); as said) {
                <p class="meta" role="status" data-testid="li-summary-launched">{{ said }}</p>
              }
            }
            <!-- A review's result marks and findings under the table, each under its review's name. -->
            @for (v of r.reviews; track v.kind) {
              @if (findingsOf(v) || (v.result && v.last) || effectText(r.repo, v)) {
                <section class="review" data-testid="li-summary-review" [attr.data-kind]="v.kind">
                  <h4 class="kind">{{ kindName(v.kind) }}</h4>
                  @if (findingsOf(v); as list) {
                    <!-- What is left to decide of this run's findings; ✓ when every one is decided. -->
                    <span class="mark" data-testid="li-summary-mark" [class.flag]="!!undecided(list)">{{
                      undecided(list) ? t().smFindingsLeft.replace('{n}', '' + undecided(list)) : t().smAllDecided
                    }}</span>
                  } @else if (v.result && v.last) {
                    <span class="mark" data-testid="li-summary-mark" [class.flag]="!markOf(r.repo, v)">{{
                      markText(r.repo, v)
                    }}</span>
                  }
                  @if (effectText(r.repo, v); as effect) {
                    <span class="mark" data-testid="li-summary-effect">{{ effect }}</span>
                  }
                  @if (findingsOf(v); as list) {
                    @if (list.length) {
                      <ul class="findings" [attr.aria-label]="t().smFindings + ' · ' + kindName(v.kind)">
                        @for (f of list; track f.id) {
                          <li data-testid="li-summary-finding" [attr.data-finding]="f.id">
                            <span class="finding-text">{{ f.text }}</span>
                            @if (f.decision === 'accepted') {
                              <span class="decided">
                                {{ t().smAccepted }}
                                @if (f.pr) {
                                  <a [href]="f.pr" target="_blank" rel="noopener">{{ prLabel(f.pr) }}</a>
                                }
                              </span>
                            } @else if (declinedReason(f); as said) {
                              <span class="decided">{{ said }}</span>
                            } @else if (f.key && sentNow().has(f.key)) {
                              <span class="decided" role="status">{{ t().smSentWaiting }}</span>
                            } @else if (f.key) {
                              <span class="finding-actions" role="group" [attr.aria-label]="f.text">
                                <button
                                  type="button"
                                  class="open"
                                  data-testid="li-summary-finding-accept"
                                  [attr.aria-pressed]="draftOf(f.key)?.decision === 'accepted'"
                                  (click)="choose(r.repo, v, f, 'accepted')"
                                >
                                  {{ t().smAccept }}
                                </button>
                                <button
                                  type="button"
                                  class="open"
                                  data-testid="li-summary-finding-decline"
                                  [attr.aria-pressed]="draftOf(f.key)?.decision === 'declined'"
                                  (click)="choose(r.repo, v, f, 'declined')"
                                >
                                  {{ t().smDecline }}
                                </button>
                                <button
                                  type="button"
                                  class="open"
                                  [attr.aria-expanded]="inspecting() === f.key"
                                  (click)="inspecting.set(inspecting() === f.key ? '' : f.key)"
                                >
                                  {{ t().smInspect }}
                                </button>
                              </span>
                              @if (draftOf(f.key)?.decision === 'declined') {
                                <bx-input
                                  class="finding-reason"
                                  data-testid="li-summary-finding-reason"
                                  [ariaLabel]="t().smGapReason"
                                  [placeholder]="t().smGapReason"
                                  [value]="draftOf(f.key)?.reason ?? ''"
                                  (valueChange)="setReason(f.key, $event)"
                                />
                              }
                              @if (draftOf(f.key)?.decision === 'accepted') {
                                <!-- How this finding's adoption is measured at the next run, on the card. -->
                                <bx-select
                                  class="finding-reason"
                                  data-testid="li-summary-finding-measure"
                                  [selectId]="'li-summary-measure-' + f.key"
                                  [ariaLabel]="t().smMeasure + ' · ' + f.text"
                                  [options]="measureOptions()"
                                  [value]="draftOf(f.key)?.measure ?? ''"
                                  (valueChange)="setMeasure(f.key, $any($event))"
                                />
                                @if (draftOf(f.key)?.measure === 'skill') {
                                  <bx-input
                                    class="finding-reason"
                                    data-testid="li-summary-finding-measure-skill"
                                    [ariaLabel]="t().smMeasureSkillName"
                                    [placeholder]="t().smMeasureSkillName"
                                    [value]="draftOf(f.key)?.skill ?? ''"
                                    (valueChange)="setSkill(f.key, $event)"
                                  />
                                }
                              }
                              @if (inspecting() === f.key) {
                                <!-- Inspect only reads the evidence: a link opens outside, a document in the dialog. -->
                                <span class="evidence" data-testid="li-summary-evidence">
                                  {{ t().smEvidence }}:
                                  @switch (evidenceKind(f.evidence)) {
                                    @case ('url') {
                                      <a [href]="f.evidence" target="_blank" rel="noopener">{{ f.evidence }}</a>
                                    }
                                    @case ('doc') {
                                      <span>{{ f.evidence }}</span>
                                      <button type="button" class="open" (click)="openResult(r.repo, f.evidence!, null, $event)">
                                        {{ t().smOpenEvidence }}
                                      </button>
                                    }
                                    @case ('path') {
                                      <span>{{ f.evidence }}</span>
                                    }
                                    @default {
                                      <span>{{ t().smNoEvidence }}</span>
                                    }
                                  }
                                </span>
                              }
                            }
                          </li>
                        }
                      </ul>
                    }
                  }
                </section>
              }
            }
            <!-- One Send for the panel: the accepted findings as one PR behind one approval card, then the declines saved. -->
            <bx-draft-bar
              [compact]="true"
              [hasDraft]="draftCount(r.repo) > 0"
              [busy]="sending().has(r.repo)"
              [state]="sendState().get(r.repo)?.state ?? 'idle'"
              [commitLabel]="sendLabel(r.repo)"
              [dropLabel]="t().smClearDecisions"
              [savingText]="t().liNewRecordSending"
              [waitingText]="t().liNewRecordWaiting"
              [errorText]="sendState().get(r.repo)?.text ?? ''"
              [commitDisabled]="overLimit(r.repo) || !!prWaits()"
              [draftText]="prWaits()"
              commitTestId="li-summary-send-decisions"
              (commit)="sendDecisions(r.repo)"
              (dropDraft)="clearDrafts(r.repo)"
            />
            @if (overLimit(r.repo)) {
              <p class="meta" data-testid="li-summary-send-limit">{{ limitText() }}</p>
            }
            @if (sendState().get(r.repo)?.saved; as saved) {
              <p class="meta" role="status" data-testid="li-summary-declines-saved">
                {{ t().smDeclinesSaved.replace('{n}', '' + saved) }}
              </p>
            }
          } @else {
            <p class="meta">{{ t().smNoReviews }}</p>
          }
        </article>
        }
      </ng-template>
      <!-- A solution-wide check's mark opens the same panel in place under its row. -->
      <ng-template #checkPanel let-row>
        @if (checkOf(row.id); as a) {
        <article class="project" data-testid="li-summary-check" [attr.data-kind]="a.kind">
          <h3 class="name">{{ kindName(a.kind) }}</h3>
          <ul class="reviews" [attr.aria-label]="kindName(a.kind)">
            <li [class.overdue]="a.state === 'overdue'">
              @if (checkGuide(a.kind)?.sentence || kindHelp(a.kind); as help) {
                <span class="help">{{ help }}</span>
              }
              @if (checkGuide(a.kind); as g) {
                <button
                  type="button"
                  class="open"
                  data-testid="li-summary-check-guide"
                  [attr.aria-label]="t().smOpenGuide + ' · ' + kindName(a.kind)"
                  (click)="openResult(g.repo, g.guide, null, $event)"
                >
                  {{ t().smOpenGuide }}
                </button>
              }
              @if (!a.served) {
                <span>{{ t().smNotServed }}</span>
              } @else {
                <span>{{ t().smLast }} @if (a.last) {<time [attr.datetime]="a.last" [title]="day(a.last).full"><span class="bx-sr-only">{{ day(a.last).full }}</span><span aria-hidden="true">{{ day(a.last).short }}</span></time>} @else {{{ t().smNever }}}</span>
                @if (a.next) {
                  <span>{{ t().smNext }} <time [attr.datetime]="a.next" [title]="day(a.next).full"><span class="bx-sr-only">{{ day(a.next).full }}</span><span aria-hidden="true">{{ day(a.next).short }}</span></time> · {{ day(a.next, true).relative }}</span>
                }
                @if (a.state === 'overdue') {
                  <span class="flag">{{ t().smOverdue }}</span>
                }
                <span>{{ t().smResult }}: {{ resultText(a) }}</span>
              }
            </li>
          </ul>
        </article>
        }
      </ng-template>
      <bx-dialog [open]="!!shown()" [heading]="shown()?.file ?? ''" (closed)="shown.set(null)">
        @if (shown(); as d) {
          <section class="doc" data-testid="li-summary-doc" [attr.aria-label]="d.file">
            @if (d.html) {
              <div class="doc-body" [innerHTML]="d.html"></div>
            } @else {
              <p class="meta" role="status">{{ d.note }}</p>
            }
          </section>
        }
        @if (shown()?.last) {
          <div bx-dialog-actions class="mark-actions">
            <span class="meta" role="status">{{ markState() }}</span>
            <bx-input
              data-testid="li-summary-mark-note"
              [ariaLabel]="t().smMarkNote"
              [placeholder]="t().smMarkNote"
              [value]="markNote()"
              (valueChange)="markNote.set($event)"
            />
            <!-- One mark per result, whatever was decided on its findings. -->
            <button type="button" class="open" data-testid="li-summary-evaluate" (click)="evaluate()">
              {{ t().smMarkEvaluated }}
            </button>
          </div>
        }
        <button bx-dialog-actions type="button" class="open" data-testid="li-summary-doc-close" (click)="shown.set(null)">
          {{ t().smCloseResult }}
        </button>
      </bx-dialog>
      <section class="gaps" data-testid="li-summary-gaps" [attr.aria-label]="t().smGaps">
        <h3 class="name">{{ t().smGaps }}</h3>
        <p class="meta">{{ t().smGapsNote }}</p>
        @switch (gaps()?.state) {
          @case (undefined) {
            <bx-skeleton [label]="t().wgLoading" shape="lines" [count]="3" />
          }
          @case ('not-set-up') {
            <p class="meta">{{ t().liNotSetUp }}</p>
            <pre><code>{{ gapCommands() }}</code></pre>
          }
          @case ('failed') {
            <p class="warn">{{ t().liFailed }} {{ gapReason() }}</p>
          <button type="button" class="open" data-testid="li-summary-retry" (click)="retry.emit('gaps')">
            {{ t().smTryAgain }}
          </button>
          }
          @case ('ready') {
            @if (gapRows().length) {
              <!-- One table for every project, a project filter, Accept and Decline per proposal. -->
              <bx-select
                class="gap-filter"
                data-testid="li-gap-filter"
                selectId="li-gap-filter"
                [ariaLabel]="t().smGapFilter"
                [options]="gapFilterOptions()"
                [value]="gapFilter()"
                (valueChange)="gapFilter.set($event)"
              />
              @if (prWaits()) {
                <p class="meta" data-testid="li-gap-waits">{{ prWaits() }}</p>
              }
              <bx-data-table
                data-testid="li-gap-table"
                [label]="t().smGapTable"
                [columns]="gapColumns()"
                [rows]="gapTableRows()"
                [rowPanel]="gapPanelTpl"
                [(panelOpen)]="gapPanel"
                (cellAction)="onGapAction($event)"
              />
              <ng-template #gapPanelTpl let-row>
                @if (gapOf(row.id); as g) {
                  <div class="gap-panel" data-testid="li-gap-panel">
                    <p class="proposal">
                      @for (part of g.missingParts; track $index) {@if (part.ref; as ref) {<button
                          type="button"
                          class="id-link"
                          data-testid="li-gap-record"
                          [attr.data-ref]="ref"
                          (click)="openGapRecord(ref)"
                        >{{ part.text }}</button>} @else {{{ part.text }}}}
                    </p>
                    <p>
                      @for (part of g.evidenceParts; track $index) {@if (part.ref; as ref) {<button
                          type="button"
                          class="id-link"
                          data-testid="li-gap-record"
                          [attr.data-ref]="ref"
                          (click)="openGapRecord(ref)"
                        >{{ part.text }}</button>} @else {{{ part.text }}}}
                    </p>
                    @if (gapExplains().get(g.key); as ex) {
                      <div class="gap-explain">
                        @if (ex.state) {
                          <p class="meta" role="status" aria-live="polite" data-testid="li-gap-explain-state">
                            {{ ex.state }}
                          </p>
                        }
                        @if (ex.text) {
                          <p class="gap-explain-label">{{ t().wgExplainModel }}</p>
                          <p class="gap-explain-text" data-testid="li-gap-explain-text">{{ ex.text }}</p>
                        }
                      </div>
                    }
                    @if (declining() === g.key) {
                      <div class="gap-decline">
                        <bx-input
                          data-testid="li-gap-reason"
                          [ariaLabel]="t().smGapReason"
                          [placeholder]="t().smGapReason"
                          [value]="declineReason()"
                          (valueChange)="declineReason.set($event)"
                        />
                        <button type="button" class="open" data-testid="li-gap-decline-send" (click)="decline(g.key)">
                          {{ t().smDecline }}
                        </button>
                        <button type="button" class="open" (click)="declining.set('')">{{ t().smGapCancel }}</button>
                      </div>
                    }
                  </div>
                }
              </ng-template>
            } @else {
              <p class="meta">{{ t().smGapsNone }}</p>
            }
            @if (notServed()) {
              <p class="meta">{{ t().smGapsNotServed }} {{ notServed() }}</p>
            }
          }
        }
      </section>
    </section>
  `,
  styles: `
    /* The bricks charts draw on the workspace tokens, as bx-stat does in the shell. */
    /* The charts sit side by side where two 320 px columns fit, one column on a phone. */
    .charts-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 16px;
      margin-top: 8px;
      /* The Show done switch (bx-toggle) reads the Bricks tokens: map them to the workspace's. */
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
    }
    .switch-group {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .switch-btn {
      font: inherit;
      font-size: 0.8rem;
      padding: 3px 10px;
      min-height: 28px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--panel2);
      color: var(--text);
      cursor: pointer;
    }
    .switch-btn[aria-pressed='true'] {
      background: var(--accent);
      color: var(--brand-fg);
      border-color: var(--accent);
      font-weight: 600;
    }
    .switch-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .charts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
      align-items: start;
      gap: 16px;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-info: var(--info);
      --bx-blue: var(--blue);
      --bx-green: var(--green);
      --bx-orange: var(--orange);
      --bx-series-blue: var(--blue);
      --bx-series-green: var(--green);
      --bx-series-orange: var(--orange);
      --bx-series-violet: var(--eva01);
      --bx-chart-bg: var(--panel2);
      --bx-chart-fg: var(--text);
      --bx-chart-axis: var(--muted);
      --bx-chart-grid: var(--border);
      --bx-chart-border: var(--border);
      --bx-disclosure-fg: var(--text);
      --bx-control-fg: var(--text);
    }
    /* A project's icon under a column: the chart gives it no colour, so the page text colour (emoji keep their own). */
    .charts ::ng-deep svg text.bx-chart-icon {
      fill: var(--text);
    }
    .chart-prs h3 {
      margin: 0;
      font-size: 13px;
      color: var(--title);
    }
    :host {
      display: block;
      min-width: 0;
    }
    .summary {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--bx-space-2);
      min-width: 0;
      overflow-wrap: anywhere;
    }
    /* The bricks table draws on the workspace tokens and scrolls sideways inside itself on the phone. */
    bx-data-table {
      position: relative;
      font-size: 0.85rem;
      --bx-data-table-bg: var(--panel2);
      --bx-data-table-fg: var(--text);
      --bx-data-table-border: var(--border);
      --bx-data-table-header-fg: var(--muted);
      --bx-data-table-sort: var(--accent);
      /* The marks and the open-panel ring use the workspace tokens, as the charts do. */
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-text-muted: var(--muted);
      --bx-accent: var(--accent);
      --bx-surface-sunken: var(--bg);
      /* The action buttons on the theme's raised surface, text and border, never Bricks' light defaults. */
      --bx-surface-raised: var(--panel2);
      --bx-text: var(--text);
      --bx-border: var(--border);
      --bx-on-accent: var(--brand-fg);
      --bx-data-table-padding: 4px 8px;
    }
    .summary > p {
      margin: 0;
    }
    .project {
      display: grid;
      gap: 6px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      min-width: 0;
    }
    .name {
      margin: 0;
      font-size: 1rem;
      color: var(--text);
    }
    /* The section bar stays at the top of the tab while it scrolls, on the panel's own surface. */
    .sm-bar {
      position: sticky;
      top: 0;
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
      padding: var(--bx-space-2) 0;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
    }
    .sm-jump {
      font: inherit;
      font-size: 0.8rem;
      min-height: 28px;
      padding: 0 var(--bx-space-3);
      color: var(--text);
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
    }
    .sm-jump:hover,
    .sm-jump:focus-visible {
      border-color: var(--accent);
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    /* A jump lands the section under the bar, not behind it; the fold's summary reads as the section heading. */
    .sm-sec {
      scroll-margin-top: 48px;
      --bx-disclosure-fg: var(--title);
    }
    /* The two settings one size: a select draws a pixel taller than an input of the same Bricks style. */
    /* The two fields side by side at every width, each up to 12rem; a longer label wraps to more lines, so
       each field fills the row's height with its label on top and its control at the bottom: labels and controls
       line up (bx-form-field's .field and .label are its label-over-control column). */
    .sm-area-fields {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 12rem));
      gap: var(--bx-space-3);
    }
    .sm-area-bar bx-form-field ::ng-deep :is(.bx-form-field-field, .bx-form-field-label) {
      block-size: 100%;
      justify-content: space-between;
    }
    .sm-area-bar bx-form-field ::ng-deep :is(select, input) {
      block-size: 2.5rem;
    }
    .sm-total {
      display: inline-flex;
      align-items: center;
      gap: var(--bx-space-1);
    }
    .sm-area-bar {
      display: flex;
      gap: var(--bx-space-3);
      align-items: end;
      flex-wrap: wrap;
      margin: 0 0 var(--bx-space-2);
      /* The fields' labels and controls on the workspace tokens. */
      --bx-form-field-label: var(--muted);
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      /* The Show done switch (bx-toggle) reads the Bricks tokens: map them to the workspace's. */
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
    }
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
    }
    /* The longest chain's sentence; each count is a small button that lists what it counts. */
    .chain {
      overflow-wrap: anywhere;
    }
    .chain-count {
      font: inherit;
      color: var(--accent);
      background: none;
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0 6px;
      min-height: 24px;
      cursor: pointer;
    }
    .chain-items {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin: 0 0 8px;
      font-size: 0.8rem;
    }
    .reviews {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 2px;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .reviews li {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
    }
    bx-dialog {
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      --bx-text-muted: var(--muted);
    }
    @media (max-width: 850px), (pointer: coarse) {
      bx-dialog {
        --bx-font-size-md: var(--control-font);
      }
    }
    .mark-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .kind {
      color: var(--text);
      min-width: 7em;
    }
    /* The panel's table of procedures scrolls on its own at phone width. */
    .procedures {
      min-width: 0;
    }
    /* A review's result marks and findings under the table, its name as a small heading. */
    .review {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-1) var(--bx-space-2);
      font-size: 0.85rem;
      color: var(--muted);
    }
    .review .kind {
      flex-basis: 100%;
      margin: 0;
      font-size: 0.85rem;
    }
    /* A run's findings under its review, each with its decision or its buttons. */
    .findings {
      flex-basis: 100%;
      list-style: none;
      margin: 2px 0 4px;
      padding: 0 0 0 12px;
      display: grid;
      gap: 4px;
      min-width: 0;
    }
    .findings li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 2px 8px;
      min-width: 0;
    }
    .finding-text {
      color: var(--text);
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .finding-actions {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .finding-actions .open[aria-pressed='true'] {
      color: var(--brand-fg);
      background: var(--accent);
      border-color: var(--accent);
    }
    .decided,
    .evidence {
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .evidence {
      flex-basis: 100%;
    }
    .finding-reason {
      flex: 1 1 12em;
      min-width: 0;
    }
    /* What the review looks for, on its own line under the name. */
    .help {
      flex-basis: 100%;
      font-size: 0.8rem;
    }
    .open {
      font: inherit;
      font-size: 0.8rem;
      color: var(--accent);
      background: none;
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0 6px;
      min-height: 24px;
      cursor: pointer;
    }
    /* A result reads in a large dialog over the page; the document scrolls inside it. */
    bx-dialog {
      --bx-dialog-width: 1200px;
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-dialog-border: var(--border);
      --bx-dialog-backdrop: color-mix(in srgb, var(--bg) 70%, transparent);
    }
    .doc-body {
      max-height: 70vh;
      overflow: auto;
      color: var(--text);
      font-size: 0.9rem;
    }
    .gaps {
      display: grid;
      gap: 6px;
      min-width: 0;
    }
    .gaps > p {
      margin: 0;
    }
    .gap-filter {
      max-width: 16rem;
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--panel2);
    }
    .gap-panel .id-link {
      padding: 0;
      border: 0;
      background: none;
      color: var(--accent);
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
    .gap-explain {
      display: grid;
      gap: 4px;
      margin-top: 6px;
      padding: 6px 8px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-inline-start: 3px solid var(--accent);
      border-radius: 4px;
    }
    .gap-explain p {
      margin: 0;
    }
    .gap-explain-label {
      color: var(--muted);
      font-size: 0.78rem;
    }
    .gap-explain-text {
      color: var(--text);
      white-space: pre-wrap;
    }
    /* The project and Fix-in columns and each action's label stay on one line; the actions wrap as whole
       buttons; Missing is the row's title, Evidence its muted body. */
    bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:first-child,
    bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:nth-child(4),
    bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:nth-child(5) .bx-data-table-action {
      white-space: nowrap;
    }
    bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:nth-child(2) {
      font-weight: 600;
      color: var(--text);
    }
    bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:nth-child(3) {
      color: var(--muted);
    }
    .gap-panel {
      display: grid;
      gap: 6px;
      font-size: 0.85rem;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .gap-panel p {
      margin: 0;
    }
    .gap-decline {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .gap-decline bx-input {
      display: inline-block;
      width: 12rem;
      vertical-align: middle;
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      --bx-text-muted: var(--muted);
    }
    .proposal {
      color: var(--text);
    }
    .overdue .flag,
    .warn {
      color: var(--warn);
      font-weight: 600;
    }
  `,
})
export class SummaryPanel {
  readonly view = input<LiveIndexHealthView | null>(null);
  /** F-166-T05: the coordinator's Gap review proposals. */
  readonly gaps = input<LiveIndexGapsView | null>(null);
  readonly runway = input<LiveIndexRunwayView | null>(null);
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  readonly repos = input<readonly RepoName[]>([]);
  readonly areas = input<readonly { repo: string; id: string; title: string }[]>([]);
  /** F-166-T28: the solution areas in the Workshop order (the live index's solution_areas). */
  readonly areaView = input<LiveIndexAreasView | null>(null);
  /** F-166-T28: a row's area ("repo:area") to open in the Workshop. */
  readonly openArea = output<string>();
  private readonly forecastStore = inject(ForecastStore);
  private readonly now = Date.now();
  /** F-170-T34: the Timeline's forecast plan (its saved settings and allowances), so the ends match the Timeline. */
  private readonly plan = computed(() => this.forecastStore.plan(this.nodes(), this.now));
  private readonly speed = computed(() => this.plan().speed);
  protected readonly settings = computed(() => this.plan().settings);
  protected readonly basis = computed(() => basisText(this.speed(), this.settings(), this.t()));
  protected readonly total = computed(
    () => `${forecastBasis(this.speed(), this.settings()).totalPerDay} h ${this.t().tlPerDay}`,
  );
  protected readonly queueOptions = [1, 2, 3, 4].map((q) => ({ value: String(q), label: String(q) }));
  protected keep(key: 'queues' | 'hoursPerDay', e: Event): void {
    const v = Number((e.target as HTMLInputElement | HTMLSelectElement).value);
    if (Number.isFinite(v) && v > 0) this.forecastStore.keep({ ...this.forecastStore.saved(), [key]: v });
  }
  protected readonly areaColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'order', label: t.colOrder, order: true },
      { id: 'macro', label: t.smMacro, sortable: true },
      { id: 'project', label: t.smProject, sortable: true },
      { id: 'area', label: t.smArea, sortable: true, wrap: true },
      { id: 'done', label: t.smAreaDone, align: 'end', hint: t.smAreaDoneHint, sortable: true },
      { id: 'percent', label: '%', align: 'end', sortable: true },
      { id: 'hours', label: t.smAreaHours, align: 'end', sortable: true },
      { id: 'start', label: t.smAreaStart, hint: t.smAreaStartHint, sortable: true },
      { id: 'end', label: t.smAreaEnd, hint: t.smAreaEndHint, sortable: true },
      { id: 'open', label: t.smAreaActions },
    ];
  });
  /** F-198-T05: the table's sort, so Done, %, Hours left and Forecast end sort by value inside their macro-area. */
  protected readonly areaSort = signal<TableSort | null>(null);
  /** F-198-T04: each macro-area's subtotal row, then its areas in the Workshop order. */
  protected readonly areaRows = computed((): TableRow[] => {
    const v = this.areaView();
    if (v?.state !== 'ready') return [];
    const t = this.t();
    const f = forecast(this.nodes(), this.settings(), this.speed(), this.now);
    // F-166-T39: the farther a day is, the less precisely it is said (src/dates.ts coarseWhen).
    const when = (low: number, high: number) => coarseWhen(low, high, this.now, this.language.lang()).short;
    const macroOf = new Map<string, string>();
    for (const n of this.nodes()) if (n.macroArea) macroOf.set(`${n.repo}:${n.area}`, n.macroArea);
    const words = this.macroWords();
    const colours = areaTokens(this.nodes());
    // F-178-T10 (owner 2026-12-11): an end that waits on the owner says on what, by kind, as BACKLOG.md marks it:
    // "waits on you: 🧑‍🔧 1 to do, 🤔 1 to decide"; the old words when its owner steps name no kind.
    const waits = (refs: readonly string[]) => {
      const c = refs.map((r) => ownerKindCounts(this.nodes(), r));
      const todo = c.reduce((n, x) => n + x.todo, 0);
      const decide = c.reduce((n, x) => n + x.decide, 0);
      const kinds = [
        ...(todo ? [`${ownerFace('procedure')} ${todo} ${t.ownerTodo}`] : []),
        ...(decide ? [`${ownerFace('decision')} ${decide} ${t.ownerDecide}`] : []),
      ];
      return kinds.length ? `${t.smAreaWaits} ${kinds.join(', ')}` : t.smAreaOwner;
    };
    const cells = (a: Omit<AreaForecast, 'ref' | 'repo' | 'title'>, refs: readonly string[]) => {
      let end = '–';
      if (a.end !== null && a.endHigh !== null)
        end = `${a.atLeast ? t.wgAtLeast + ' ' : ''}${when(a.end, a.endHigh)}${a.owner ? ` · ${waits(refs)}` : ''}`;
      return {
        // F-166-T34: implemented steps count as finished and are said apart, as work_graph counts them.
        done: `${a.done + a.implemented} / ${a.total}${a.implemented ? ` · ${t.wgCountVerify.replace('{n}', String(a.implemented))}` : ''}`,
        percent: `${a.percent}%`,
        hours: `${Math.round(a.hoursLeft * 10) / 10} h`,
        start: a.start === null ? '–' : when(a.start, a.start),
        end,
      };
    };
    const shown = areasToShow(areaForecast(v.areas, f), this.views().showDone);
    // F-198-T05: a value column sorts each macro-area's areas by number or day under their subtotal row: the table
    // sorts by each row's place in that order (negated going down, so the table's own descending sort keeps it).
    // B-337-T01: the macro-areas follow their subtotal too.
    const by = this.areaSort();
    const down = by?.direction === 'descending';
    const value = by && (by.column === 'order' || AREA_SORT_VALUES[by.column]);
    const sorted = sortAreaGroups(
      macroAreaForecast(shown, (ref) => macroOf.get(ref) ?? 'unmapped'),
      by?.column ?? null,
      down,
    );
    let place = 0;
    const sort = () => (value ? { [by.column]: down ? -place++ : place++ } : undefined);
    // B-340-T01: each area's place in the fixed order, the Order column.
    const rank = new Map(
      sortAreaGroups(
        macroAreaForecast(shown, (ref) => macroOf.get(ref) ?? 'unmapped'),
        null,
        false,
      )
        .flatMap((g) => g.areas)
        .map((a, i) => [a.ref, String(i + 1)]),
    );
    return sorted.flatMap((g) => {
      const macro = words[g.macro as MacroAreaKey] ?? g.macro;
      return [
        {
          id: 'macro:' + g.macro,
          sort: sort(),
          cells: {
            order: '',
            macro,
            project: '',
            area: t.smMacroAll,
            ...cells(
              g.total,
              g.areas.map((a) => a.ref),
            ),
          },
        },
        ...g.areas.map((a) => ({
          sort: sort(),
          id: a.ref,
          cells: {
            order: rank.get(a.ref) ?? '',
            macro,
            project: repoMark(this.repos(), a.repo).name,
            // F-166-T30: the name as plain text after a square in the area's own colour (B-213); Open ends the row.
            area: {
              kind: 'area' as const,
              label: a.title,
              colorToken: colours.get(a.ref.slice(a.repo.length + 1)) ?? '--muted',
            },
            ...cells(a, [a.ref]),
            // F-166-T40: the button's name says which area it opens (Bricks TableActionItem.name).
            open: {
              kind: 'actions' as const,
              actions: [{ id: 'open', label: t.smAreaOpen, name: t.smAreaOpenNamed.replace('{area}', a.title) }],
            },
          },
        })),
      ];
    });
  });
  /** The macro-areas in words (the charts' breakdown and the areas table): the shared macroAreaWords (F-198-T06). */
  private readonly macroWords = computed((): Record<MacroAreaKey, string> => {
    const words = macroAreaWords(this.t());
    return Object.fromEntries(MACRO_AREAS.map((k) => [k, words[k].full])) as Record<MacroAreaKey, string>;
  });
  protected readonly chartMetric = signal<ChartMetric>('steps');
  protected readonly chartBreakdown = signal<ChartBreakdown>('status');
  /** F-166-T13: records by state and steps per project by state, drawn after the two tables. */
  /** F-169-T10: the longest chain's hours and the kinds of gap it does not count yet, each in words. */
  readonly chain = input<{
    hours: number;
    gaps: readonly { kind: string; ids: readonly string[]; words: string }[];
  } | null>(null);
  /** F-169-T10: a counted step picked here opens in the Steps tab's task panel. */
  readonly openStep = output<string>();
  /** B-243: a card whose read failed asks the card to read it again. */
  readonly retry = output<'health' | 'merged' | 'gaps'>();
  protected readonly chainOpen = signal('');
  protected readonly nodeIds = computed(() => new Set(this.nodes().map((n) => n.id)));
  /** F-170-T19: the agent hours done in open PRs and not yet on main, in one sentence; empty with none. */
  protected readonly openPr = computed(() => {
    const w = openPrWork(this.nodes());
    if (!w.steps.length) return '';
    const t = this.t();
    return t.smOpenPr
      .replace('{h}', `${w.atLeast ? t.wgAtLeast + ' ' : ''}${w.hours}`)
      .replace('{n}', String(w.steps.length));
  });
  /** Each project's icon under its chart column, by name; null until the graph is read. */
  readonly chartIcons = input<Record<string, string> | null>(null);

  protected readonly activeCharts = computed(() => {
    const icons = this.chartIcons();
    if (!icons) return null;
    const t = this.t();
    const metric = this.chartMetric();
    const breakdown = this.chartBreakdown();
    // F-166-T29: Show done is the one Open or All choice: without it every chart counts the open steps only; with it
    // the history too, a done step by the hours it took.
    const history = this.views().showDone;
    const nodes = history ? this.nodes() : this.nodes().filter((n) => n.state !== 'done');
    const scope = history ? t.smChartAll : t.smChartOpen;
    const repos = this.repos();
    const areaList = this.areas();
    const repoTones = projectChartTones(repos);
    const macroWord = this.macroWords();
    const names = {
      solution: t.liChartSolution,
      project: (id: string) => repoMark(repos, id).name,
      area: (repo: string, id: string) => areaList.find((a) => a.repo === repo && a.id === id)?.title ?? id,
      tone: (id: string) => repoTones.get(id),
      macroArea: (id: string) => macroWord[id as MacroAreaKey] ?? id,
    };
    const stateWords = stepStateWords(t);
    if (metric === 'steps' && breakdown === 'status') {
      const c = liveIndexCharts(nodes);
      return {
        records: c.records.map((r) => ({ label: stateWords[r.state], value: r.value, tone: STATE_TONE[r.state] })),
        // B-212: each project by the name the coordinator serves, not its repository ID.
        repos: c.repos.map((id) => repoMark(repos, id).name),
        icons,
        steps: c.steps.map((s) => ({ name: stateWords[s.state], values: s.values, tone: STATE_TONE[s.state] })),
        hours: hoursLeftTree(nodes, names, { history }),
        donutLabel: `${scope} · ${t.liChartRecords}`,
        barLabel: `${scope} · ${t.liChartSteps}`,
        sliceHeader: t.liChartState,
        valueHeader: t.liChartCount,
        treeLabel: history ? t.liChartHoursAll : t.liChartHours,
        treeUnit: 'h',
        treeValueHeader: t.liChartHoursHeader,
      };
    }
    const data = summaryCharts(nodes, { metric, breakdown, history });
    const stateTone: Record<WorkGraphNodeState, ProjectChartTone> = {
      available: 'info',
      blocked: 'danger',
      locked: 'warn',
      done: 'ok',
    };
    const catWord = stepCategoryWords(t);
    const labelOf = (key: string): string =>
      breakdown === 'status'
        ? stepStateWord(key, stateWords)
        : breakdown === 'category'
          ? (catWord[key as StepCategoryKey] ?? key)
          : (macroWord[key as MacroAreaKey] ?? key);
    const toneOf = (key: string): ProjectChartTone | undefined =>
      breakdown === 'status'
        ? stateTone[key as WorkGraphNodeState]
        : breakdown === 'category'
          ? STEP_CATEGORY_TONE[key as StepCategoryKey]
          : MACRO_AREA_TONE[key as MacroAreaKey];
    const tree = hoursLeftTree(nodes, names, { metric, breakdown, history });
    const breakdownWord =
      breakdown === 'status' ? t.liChartByStatus : breakdown === 'category' ? t.liChartByCategory : t.liChartByArea;
    const metricWord = metric === 'hours' ? t.liChartMetricHours : t.liChartMetricSteps;
    const treeLabel =
      breakdown === 'area'
        ? history
          ? t.liChartAreasTreeAll
          : t.liChartAreasTree
        : metric === 'hours'
          ? history
            ? t.liChartHoursAll
            : t.liChartHours
          : history
            ? t.liChartStepsTreeAll
            : t.liChartStepsTree;
    return {
      records: data.donut.map((d) => ({ label: labelOf(d.key), value: d.value, tone: toneOf(d.key) })),
      repos: data.repos.map((id) => repoMark(repos, id).name),
      icons,
      steps: data.bars.map((b) => ({ name: labelOf(b.key), values: b.values, tone: toneOf(b.key) })),
      hours: tree,
      donutLabel: `${scope} · ${metricWord} · ${breakdownWord}`,
      barLabel: `${scope} · ${metricWord} · ${t.liChartRepo} · ${breakdownWord}`,
      sliceHeader: breakdownWord,
      valueHeader: metric === 'hours' ? t.liChartHoursHeader : t.liChartCount,
      treeLabel,
      treeUnit: metric === 'hours' ? 'h' : '',
      treeValueHeader: metric === 'hours' ? t.liChartHoursHeader : t.liChartCount,
    };
  });

  /**
   * B-320: the sunburst's tree, kept while what it draws is the same: the sunburst goes back to the solution when its
   * data changes, so an answer that changes nothing drawn (the views read when the Summary opens) keeps the zoom.
   */
  protected readonly hoursTree = computed(() => this.activeCharts()?.hours ?? null, { equal: sameValue });

  /** F-149-T06: merged PRs per week and project, from the coordinator's work_stats. */
  readonly merged = input<LiveIndexMergedView | null>(null);
  protected readonly mergedChart = computed(() => {
    const v = this.merged();
    if (v?.state !== 'ready') return null;
    const t = this.t();
    const known = this.repos();
    const allRepos = [
      ...known,
      ...v.repos.filter((r) => !known.some((k) => k.id === r.repo)).map((r) => ({ id: r.repo })),
    ];
    const tones = projectChartTones(allRepos);
    return {
      weeks: v.weeks.map((w) => `${t.liChartWeek} ${this.day(w).short}`),
      series: v.repos.map((r) => ({
        name: repoMark(known, r.repo).name,
        values: r.values,
        tone: tones.get(r.repo),
      })),
    };
  });
  protected readonly mergedCommands = computed(() => {
    const v = this.merged();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly mergedReason = computed(() => {
    const v = this.merged();
    return v?.state === 'failed' ? v.reason : '';
  });
  protected readonly regranting = signal(false);
  protected canRegrant(reason: string): boolean {
    return /changed since it was granted/i.test(reason);
  }
  protected async grantAgain(which: 'health' | 'merged' | 'gaps'): Promise<void> {
    if (this.regranting()) return;
    this.regranting.set(true);
    try {
      await this.session.request('tools/regrant', { method: 'POST' });
      this.retry.emit(which);
    } finally {
      this.regranting.set(false);
    }
  }

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly session = inject(Session);
  /** F-166-T33: Show done, the Workshop's one saved setting. */
  protected readonly viewsStore = inject(WorkshopViewsStore);
  protected readonly views = this.viewsStore.views;
  private readonly indexStatus = inject(WorkshopStatus);
  /** F-196-T02: Accept on a proposal and Send for accepted findings open a PR, so they wait while the index is stale. */
  protected readonly prWaits = computed(() => (this.indexStatus.stale() ? this.t().liStaleWaits : ''));
  /** F-166-T15: a date as NERV writes it, with how far it is when asked. */
  protected day(value: string, relative = false): FormattedDate {
    return formatDate(value, this.language.lang(), { relative });
  }
  /** F-166-T06, F-166-T08: the review result open in the dialog, rendered by the service from its repository. */
  protected readonly shown = signal<{
    repo: string;
    file: string;
    last: string | null;
    html: string;
    note: string;
  } | null>(null);
  /** F-166-T10: the owner's marks on review results, and the note typed beside Mark as evaluated (F-166-T36). */
  private readonly marks = signal<readonly ReviewMark[]>([]);
  /** F-166-T36: the accepted findings' measures, one per run. */
  private readonly measures = signal<readonly FindingMeasure[]>([]);
  /** F-166-T21: the counted review jobs of this Mac's work-usage store, for the tokens measure. */
  private readonly reviewTokens = signal<readonly ReviewJobTokens[]>([]);
  protected readonly markNote = signal('');
  /** F-166-T12, F-166-T36: how an accepted finding is measured at the next run. */
  protected readonly measureOptions = computed(() => {
    const t = this.t();
    return [
      { value: '', label: t.smMeasureNone },
      { value: 'findings', label: t.smMeasureFindings },
      { value: 'skill', label: t.smMeasureSkill },
      { value: 'tokens', label: t.smMeasureTokens },
    ];
  });
  protected readonly markState = signal('');
  protected readonly toCheck = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? resultsToCheck(v.projects, this.marks(), new Set(this.declinedNow().keys())) : 0;
  });

  /** F-166-T31: the sections the bar jumps to, in the tab's order; each fold is kept on this device. */
  protected readonly shownSections = computed((): SummarySection[] => [
    ...(this.activeCharts() ? (['charts'] as const) : []),
    'projects',
    ...(this.areaRows().length ? (['areas'] as const) : []),
  ]);
  protected readonly folds = signal<Record<SummarySection, boolean>>({
    charts: sectionOpen('summaryCharts'),
    projects: sectionOpen('summaryProjects'),
    areas: sectionOpen('summaryAreas'),
  });
  protected sectionName(s: SummarySection): string {
    const t = this.t();
    return { charts: t.smCharts, projects: t.smProjects, areas: t.smAreas }[s];
  }
  protected fold(s: SummarySection, open: boolean): void {
    this.folds.update((f) => ({ ...f, [s]: open }));
    setSectionOpen(SECTION_KEYS[s], open);
  }
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected jump(s: SummarySection): void {
    this.fold(s, true);
    this.host.nativeElement.querySelector(`#sm-sec-${s}`)?.scrollIntoView({ block: 'start' });
  }

  constructor() {
    void this.readMarks();
    void this.viewsStore.read();
  }

  private async readMarks(): Promise<void> {
    try {
      const answer = (await this.session.request('live-index/review-marks')) as {
        marks: ReviewMark[];
        tokens?: ReviewJobTokens[];
        measures?: FindingMeasure[];
      };
      this.marks.set(answer.marks);
      this.measures.set(answer.measures ?? []);
      this.reviewTokens.set(answer.tokens ?? []);
    } catch {
      // without marks every result reads To check
    }
  }

  protected markOf(repo: string, review: { last: string | null; result?: string }): ReviewMark | null {
    return markOf(this.marks(), repo, review);
  }

  /** To check, or Evaluated with the owner's note; F-166-T36: a mark from before, Accepted or Declined, too. */
  protected markText(repo: string, review: { last: string | null; result?: string }): string {
    const m = this.markOf(repo, review);
    if (!m) return this.t().smToCheck;
    return m.note ? `${this.t().smEvaluated}: ${m.note}` : this.t().smEvaluated;
  }

  /**
   * F-166-T12: the effect of the newest measure among this review's runs, compared with the run after it: "Adoption
   * worked: 4 → 1 findings still open"; null when none names a measure. F-166-T36: an accepted finding's measure, or
   * a result's from before.
   */
  protected effectText(repo: string, review: Review): string | null {
    const runs = review.runs;
    if (!runs) return null;
    const t = this.t();
    const m = [
      ...this.marks().filter(
        (x) => x.repo === repo && x.measure && runs.some((r) => r.date === x.last && r.result === x.file),
      ),
      ...this.measures().filter(
        (x) => x.repo === repo && x.review === review.kind && runs.some((r) => r.date === x.last),
      ),
    ].sort((a, b) => b.last.localeCompare(a.last))[0];
    const e = m ? adoptionEffect(runs, m, this.reviewTokens()) : null;
    if (!m || !e) return null;
    const what =
      m.measure === 'findings'
        ? t.smMeasureFindings
        : m.measure === 'tokens'
          ? t.smMeasureTokens
          : `${t.smMeasureSkill} ${m.skill}`;
    if (e.state === 'waiting') return `${t.smEffect} (${what}): ${t.smEffectWaiting}`;
    if (e.state === 'not measured') return `${t.smEffect} (${what}): ${t.smEffectNotMeasured}`;
    const word = e.state === 'worked' ? t.smEffectWorked : e.state === 'worse' ? t.smEffectWorse : t.smEffectSame;
    return `${t.smEffect} (${what}): ${word}, ${e.before} → ${e.after}`;
  }

  /** Marks the open result's run as evaluated and closes the dialog; a refusal is said in the dialog. */
  protected async evaluate(): Promise<void> {
    const d = this.shown();
    if (!d?.last) return;
    try {
      await this.session.request('live-index/review-marks', {
        method: 'PUT',
        body: JSON.stringify({
          repo: d.repo,
          file: d.file,
          last: d.last,
          mark: 'evaluated',
          note: this.markNote(),
        }),
      });
      this.shown.set(null);
      await this.readMarks();
    } catch (e) {
      this.markState.set(`${this.t().liFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }

  /**
   * F-166-T18: the choices made in the open panels and not sent yet (src/finding-send.ts); the declines and the
   * accepted findings sent since the view was read; Send's state and the declines it saved, per project.
   */
  private readonly findingDrafts = signal<FindingDrafts>(new Map());
  protected readonly declinedNow = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly sentNow = signal<ReadonlySet<string>>(new Set());
  protected readonly inspecting = signal('');
  protected readonly sending = signal<ReadonlySet<string>>(new Set());
  protected readonly sendState = signal<
    ReadonlyMap<string, { state: 'waiting' | 'error' | 'idle'; text: string; saved: number }>
  >(new Map());
  protected readonly evidenceKind = evidenceKind;

  protected findingsOf(review: Review): Finding[] | null {
    return latestFindings(review);
  }
  protected undecided(list: readonly Finding[]): number {
    return list.filter((f) => !f.decision && !(f.key && this.declinedNow().has(f.key))).length;
  }
  /** "Declined: reason" for a finding declined before or just now; null otherwise. */
  protected declinedReason(f: Finding): string | null {
    const now = f.key ? this.declinedNow().get(f.key) : undefined;
    if (f.decision !== 'declined' && now === undefined) return null;
    const reason = f.decision === 'declined' ? f.reason : now;
    return reason ? `${this.t().smDeclined}: ${reason}` : this.t().smDeclined;
  }
  protected draftOf(key: string) {
    return this.findingDrafts().get(key);
  }
  /** F-166-T36: the draft keeps the run day of the finding, for its measure. */
  protected choose(repo: string, review: Review, finding: Finding, decision: 'accepted' | 'declined'): void {
    const last = review.runs?.at(-1)?.date;
    this.findingDrafts.update((m) =>
      toggleDraft(m, { repo, review: review.kind, finding, decision, reason: '', ...(last ? { last } : {}) }),
    );
  }
  protected setMeasure(key: string, measure: Measure): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, measure }));
  }
  protected setSkill(key: string, skill: string): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, skill }));
  }
  protected setReason(key: string, reason: string): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, reason }));
  }
  protected draftCount(repo: string): number {
    return draftsOf(this.findingDrafts(), repo).length;
  }
  protected overLimit(repo: string): boolean {
    return overLimit(draftsOf(this.findingDrafts(), repo));
  }
  protected limitText(): string {
    return this.t()
      .smSendLimit.replace('{a}', String(SEND_LIMITS.accepted))
      .replace('{d}', String(SEND_LIMITS.declined));
  }
  protected sendLabel(repo: string): string {
    const n = this.draftCount(repo);
    return n === 1 ? this.t().smSendDecision : this.t().smSendDecisions.replace('{n}', String(n));
  }
  protected clearDrafts(repo: string): void {
    this.findingDrafts.update((m) => new Map([...m].filter(([, d]) => d.repo !== repo)));
  }

  /** Send (src/finding-send.ts): what it sent or saved leaves the choices; a failure keeps them and says why. */
  protected async sendDecisions(repo: string): Promise<void> {
    if (this.prWaits()) return;
    const t = this.t();
    this.sending.update((s) => new Set(s).add(repo));
    const out = await sendFindingDecisions(repo, draftsOf(this.findingDrafts(), repo), (path, init) =>
      this.session.request(path, init),
    );
    const done = new Set([...out.sent, ...out.declined.map((d) => d.key)]);
    this.findingDrafts.update((m) => new Map([...m].filter(([k]) => !done.has(k))));
    this.declinedNow.update((m) => new Map([...m, ...out.declined.map((d) => [d.key, d.reason] as const)]));
    this.sentNow.update((s) => new Set([...s, ...out.sent]));
    const error = out.error === 'limit' ? this.limitText() : out.error;
    this.sendState.update((m) =>
      new Map(m).set(repo, {
        state: error ? 'error' : out.sent.length ? 'waiting' : 'idle',
        text: error ? `${t.liNewRecordFailed} ${error}` : '',
        saved: out.declined.length,
      }),
    );
    this.sending.update((s) => new Set([...s].filter((r) => r !== repo)));
  }

  /** F-166-T03: what a Launch said, by "repo:kind": proposed (the card waits for the owner) or why it was refused. */
  protected readonly launched = signal<ReadonlyMap<string, string>>(new Map());

  protected canLaunch(repo: string, kind: string): boolean {
    return reviewJob(repo, kind) !== null;
  }

  protected async launch(repo: string, kind: string): Promise<void> {
    const job = reviewJob(repo, kind);
    if (!job) return;
    const say = (text: string) => this.launched.update((m) => new Map(m).set(`${repo}:${kind}`, text));
    say(this.t().smProposing);
    try {
      await this.session.request('actions', { method: 'POST', body: JSON.stringify(job) });
      say(this.t().smLaunched);
    } catch (e) {
      say(`${this.t().liNewRecordFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }

  protected async openResult(repo: string, file: string, last: string | null, event: Event | null): Promise<void> {
    this.markNote.set('');
    // F-166-T36: a result marked before, Accepted or Declined included, reads Evaluated.
    this.markState.set(markOf(this.marks(), repo, { last, result: file }) ? this.t().smEvaluated : '');
    // The dialog returns focus to what had it when it opened; Safari does not focus a clicked button by itself.
    (event?.currentTarget as HTMLElement | undefined)?.focus();
    this.shown.set({ repo, file, last, html: '', note: this.t().wgDocLoading });
    try {
      const r = (await this.session.request(`live-index/doc?${new URLSearchParams({ repo, file }).toString()}`)) as
        { state: 'ready'; html: string } | { state: 'missing'; reason: string };
      if (this.shown()?.file !== file) return;
      this.shown.set(
        r.state === 'ready'
          ? { repo, file, last, html: underDialog(r.html), note: '' }
          : { repo, file, last, html: '', note: `${this.t().wgDocMissing} ${r.reason}` },
      );
    } catch (e) {
      if (this.shown()?.file === file)
        this.shown.set({
          repo,
          file,
          last,
          html: '',
          note: `${this.t().wgDocMissing} ${e instanceof Error ? e.message : ''}`,
        });
    }
  }
  /** F-166-T14: the project row whose panel is open, and the column it was opened from. */
  protected readonly panel = signal<{ rowId: string; columnId: string | null } | null>(null);
  protected rowOf(repo: string): SummaryRow | null {
    return this.rows().find((r) => r.repo === repo) ?? null;
  }
  private readonly procedures = computed(() => procedureColumns(this.rows()));
  protected readonly onlySome = computed(() => this.procedures().some((c) => !c.shared));

  /**
   * F-166-T25 (owner 2026-12-08: "✓ if last, ✗ if old, - if not used"): a version as a mark, the version itself on hover
   * and for screen readers; "–" when the project does not use it, ? when the index does not say.
   */
  private versionCell(version: string | null | undefined, latest: string | null | undefined): TableCell {
    const t = this.t();
    const mark = versionMark(version, latest);
    if (mark === 'unused') return '–';
    if (mark === 'unknown')
      return { kind: 'mark', state: 'unknown', label: version ?? t.smNotServed, hint: version ?? t.smNotServed };
    const label = mark === 'latest' ? `${version} · ${t.smLatest}` : `${version} · ${t.smBehind} ${latest}`;
    return { kind: 'mark', state: mark === 'latest' ? 'fine' : 'overdue', label, hint: label };
  }

  /** A procedure's state in words with its last run: the day alone when fine, "never" when it never ran. */
  private stateText(state: ActivityState, last: string | null): string {
    const t = this.t();
    if (state === 'never run') return t.smNever;
    const day = last && this.day(last).short;
    if (state === 'fine') return day || t.smFine;
    const word = state === 'overdue' ? t.smOverdue : state === 'due' ? t.smDue : t.smUnknown;
    return day ? `${word} · ${day}` : word;
  }

  /** F-166-T14: what a procedure column checks and how often, for its header hint. */
  private procedureHint(kind: string): string {
    const days = this.rows()
      .flatMap((r) => r.reviews)
      .find((v) => v.kind === kind && v.days)?.days;
    const help = this.kindHelp(kind) || this.kindName(kind);
    return days ? `${help} · ${this.t().smEvery.replace('{n}', String(days))}` : help;
  }

  /** F-166-T14: a procedure's state as a table mark; one that never ran is due. */
  private static mark(state: ActivityState): TableMarkState {
    return state === 'never run' ? 'due' : state;
  }

  protected readonly projectColumns = computed((): TableColumn[] => {
    const t = this.t();
    // F-166-T14: the Health check review is the audit, so Last audit is a column only when no project runs it.
    const audited = this.procedures().some((c) => c.kind === 'audit');
    return [
      { id: 'project', label: t.smProject, sortable: true, hint: t.smProjectHint },
      { id: 'open', label: t.smOpenSteps, sortable: true, align: 'end', hint: t.smOpenHint },
      { id: 'yours', label: t.smYours, sortable: true, align: 'end', hint: t.smYoursHint },
      { id: 'runway', label: t.smRunway, sortable: true, align: 'end', hint: t.smRunwayHint },
      { id: 'harness', label: t.smHarness, sortable: true, hint: t.smHarnessHint },
      { id: 'bricks', label: 'Bricks', sortable: true, hint: t.smBricksHint },
      ...(audited ? [] : [{ id: 'audit', label: t.smLastAudit, sortable: true, hint: t.smAuditHint }]),
      ...this.procedures().map((c) => ({
        id: `p:${c.kind}`,
        label: this.kindName(c.kind) + (c.shared ? '' : ' *'),
        sortable: true,
        hint: this.procedureHint(c.kind),
      })),
      // F-166-T38: a column per harness opt-in, its name and what it does on hover.
      ...(this.rows().some((r) => r.harnessOptIns)
        ? optInColumns.map((k) => ({ id: `o:${k}`, label: this.optName(k), sortable: true, hint: this.optHelp(k) }))
        : []),
    ];
  });

  private readonly optNames = computed(() => SummaryPanel.pairs(this.t().smOptIns));
  private readonly optHelps = computed(() => SummaryPanel.pairs(this.t().smOptInsHelp));
  private optName(k: OptIn): string {
    return this.optNames().get(k) ?? k;
  }
  private optHelp(k: OptIn): string {
    return this.optHelps().get(k) ?? this.optName(k);
  }

  protected readonly projectRows = computed((): TableRow[] =>
    this.rows().map((r) => {
      const cells: Record<string, TableCell> = {
        project: { kind: 'icon', icon: r.emoji ?? r.label.charAt(0), name: r.label },
        open: String(r.openSteps),
        yours: String(r.ownerSteps),
        runway: r.agentHours === null ? '–' : `${r.atLeast ? this.t().wgAtLeast + ' ' : ''}${r.agentHours} h`,
        harness: this.versionCell(r.harnessVersion, r.latestHarness),
        bricks: this.versionCell(r.bricksVersion, r.latestBricks),
        audit: r.lastAudit ? this.day(r.lastAudit).short : this.t().smNever,
      };
      for (const c of this.procedures()) {
        const cell = procedureCell(r, c.kind);
        cells[`p:${c.kind}`] = cell
          ? { kind: 'mark', state: SummaryPanel.mark(cell.state), label: this.stateText(cell.state, cell.last) }
          : '–';
      }
      // F-166-T38: adopted ✓, turned off or not named •, ? when the index does not serve the opt-ins.
      const t = this.t();
      for (const k of optInColumns) {
        const state = r.harnessOptIns?.[k];
        cells[`o:${k}`] = !state
          ? { kind: 'mark', state: 'unknown', label: t.smNotServed }
          : state === 'on'
            ? { kind: 'mark', state: 'fine', label: t.smOptInOn }
            : { kind: 'mark', state: 'due', label: state === 'off' ? t.smOptInOff : t.smOptInAbsent };
      }
      // The versions sort by their own words, not by the mark's glyph.
      const sort = { harness: r.harnessVersion ?? '', bricks: r.bricksVersion ?? '' };
      return { id: r.repo, cells, sort, expandable: true };
    }),
  );

  /** F-166-T24: the project panel's table of procedures. */
  protected readonly panelColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'name', label: t.smProcedure },
      { id: 'what', label: t.smWhatItChecks, wrap: true },
      { id: 'last', label: t.smLastRun },
      { id: 'next', label: t.smNextRun },
      { id: 'state', label: t.smState },
      { id: 'actions', label: t.smActions },
    ];
  });

  /** F-166-T24: per project, a row for every procedure it runs with Launch and Open result where they apply. */
  protected readonly panelRows = computed(() => {
    const t = this.t();
    return new Map(
      this.rows().map((r) => [
        r.repo,
        projectProcedures(r, this.procedures()).map((p): TableRow => {
          const review = r.reviews.find((v) => v.kind === p.kind);
          // F-166-T42: each action's name says its procedure and project (Bricks TableActionItem.name).
          const named = (label: string) =>
            `${label} · ${this.kindName(p.kind)} · ${repoMark(this.repos(), r.repo).name}`;
          const actions: TableActionItem[] = [
            ...(this.canLaunch(r.repo, p.kind) && !this.launched().has(`${r.repo}:${p.kind}`)
              ? [{ id: 'launch', label: t.smLaunch, name: named(t.smLaunch) }]
              : []),
            ...(review?.result?.endsWith('.md')
              ? [{ id: 'result', label: t.smOpenResult, name: named(t.smOpenResult) }]
              : []),
            ...(review?.guide ? [{ id: 'guide', label: t.smOpenGuide, name: named(t.smOpenGuide) }] : []),
          ];
          return {
            id: p.kind,
            cells: {
              name: this.kindName(p.kind),
              // F-166-T32: the guide's first sentence, read from the project, else NERV's own line.
              what: review?.guideSentence || this.kindHelp(p.kind) || '–',
              last: p.last ? this.day(p.last).short : t.smNever,
              next: p.next ? `${this.day(p.next).short} · ${this.day(p.next, true).relative}` : '–',
              state: { kind: 'mark', state: SummaryPanel.mark(p.state), label: this.stateText(p.state, p.last) },
              actions: actions.length ? { kind: 'actions', actions } : '–',
            },
          };
        }),
      ]),
    );
  });

  protected focusButton(event: Event): void {
    (event.target as HTMLElement | null)?.closest('button')?.focus({ preventScroll: true });
  }

  protected panelAction(repo: string, e: TableCellActionEvent): void {
    if (e.actionId === 'launch') void this.launch(repo, e.rowId);
    const review = this.rowOf(repo)?.reviews.find((v) => v.kind === e.rowId);
    if (e.actionId === 'result' && review?.result) void this.openResult(repo, review.result, review.last, null);
    if (e.actionId === 'guide' && review?.guide) void this.openResult(repo, review.guide, null, null);
  }

  /** F-166-T16: the solution-wide check whose panel is open. */
  protected readonly checkOpen = signal<{ rowId: string; columnId: string | null } | null>(null);

  /** The index's solution-wide checks, and suitable models as not served until the index serves them. */
  private readonly checks = computed((): (Activity & { served: boolean })[] => {
    const v = this.view();
    const served = (v?.state === 'ready' ? (v.solution ?? []) : []).map((a) => ({ ...a, served: true }));
    if (served.some((a) => a.kind === 'suitable-models')) return served;
    const missing = { kind: 'suitable-models', last: null, next: null, evidence: null, served: false };
    return [...served, { ...missing, state: 'unknown' as const }];
  });
  /** F-166-T32: a solution check's guide, from the solution repository's review of that kind. */
  protected checkGuide(kind: string) {
    const v = this.view();
    return v?.state === 'ready' ? solutionGuide(v.projects, v.solutionRepo, kind) : null;
  }
  protected checkOf(kind: string) {
    return this.checks().find((a) => a.kind === kind) ?? null;
  }
  protected resultText(a: Activity): string {
    return a.evidence ?? (a.gaps === undefined ? '–' : `${a.gaps} ${this.t().smProposals}`);
  }

  protected readonly solutionColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'kind', label: t.smProcedure, hint: t.smCheckHint },
      { id: 'state', label: t.smLastRun, hint: t.smStateHint },
      { id: 'result', label: t.smResult, hint: t.smResultHint, wrap: true },
    ];
  });

  /** F-166-T16: one row per check with the Projects table's mark; a check not served yet reads ? and says so. */
  protected readonly solutionRows = computed((): TableRow[] =>
    this.checks().map((a) => ({
      id: a.kind,
      cells: {
        kind: this.kindName(a.kind),
        state: {
          kind: 'mark',
          state: a.served ? SummaryPanel.mark(a.state) : 'unknown',
          label: a.served ? this.stateText(a.state, a.last) : this.t().smNotServed,
        },
        result: a.served ? this.resultText(a) : '–',
      },
      expandable: true,
    })),
  );

  protected readonly rows = computed(() => {
    const v = this.view();
    if (v?.state !== 'ready') return [];
    const r = this.runway();
    return summaryRows(v.projects, r?.state === 'ready' ? r.runway : null, this.nodes(), this.repos());
  });
  protected readonly commands = computed(() => {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly reason = computed(() => {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  });
  /** Each proposal with a link to its place when the graph knows it, and its owner by the project's name. */
  protected readonly gapRows = computed(() => {
    const v = this.gaps();
    if (v?.state !== 'ready') return [];
    const named = (id: string | null) => {
      const repo = this.repos().find((r) => r.id === id);
      return repo ? `${repo.emoji ? repo.emoji + ' ' : ''}${repo.label}` : id;
    };
    return v.gaps
      .filter((g) => !this.declined().has(g.key))
      .map((g) => {
        const proj = gapProject(g, this.repos());
        const missing = g.proposal
          .replace(/^[a-z][a-z0-9-]{0,39}:\s*/, '')
          .replaceAll('|', '/')
          .slice(0, 120);
        const recordRef = gapRecordRef(g, proj.id);
        return {
          ...g,
          project: proj.id,
          projectEmoji: proj.emoji,
          projectName: proj.label,
          missing,
          missingParts: gapRecordParts(missing, proj.id),
          evidenceParts: gapRecordParts(g.evidence, proj.id),
          recordRef,
          ownerName: named(g.owner),
        };
      });
  });
  /** F-166-T17: the project filter, '' for every project. */
  protected readonly gapFilter = signal('');
  protected readonly gapFilterOptions = computed(() => [
    { value: '', label: this.t().smGapAll },
    ...[...new Set(this.gapRows().map((g) => g.project))].map((p) => ({
      value: p,
      label: this.repos().find((r) => r.id === p)?.label ?? p,
    })),
  ]);
  protected readonly shownGaps = computed(() =>
    this.gapRows().filter((g) => !this.gapFilter() || g.project === this.gapFilter()),
  );
  /** F-166-T20: the Gap review on Bricks' bx-data-table; IDs, Explain's answer and Decline's reason in the row panel. */
  protected readonly gapColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'project', label: t.smGapProject, sortable: true },
      { id: 'missing', label: t.smGapMissing, wrap: true },
      { id: 'evidence', label: t.smGapEvidence, wrap: true },
      { id: 'fix', label: t.smGapFix },
      { id: 'decision', label: t.smGapDecision },
    ];
  });
  protected readonly gapTableRows = computed((): TableRow[] => {
    const t = this.t();
    return this.shownGaps().map((g) => {
      const said = this.gapSaid().get(g.key);
      const actions = [
        ...(g.recordRef ? [{ id: 'explain', label: t.wgExplain }] : []),
        ...(g.owner && g.missing && !this.prWaits() ? [{ id: 'accept', label: t.smAccept }] : []),
        { id: 'decline', label: t.smDecline },
      ];
      return {
        id: g.key,
        expandable: true,
        cells: {
          project: `${g.projectEmoji ? g.projectEmoji + ' ' : ''}${g.projectName}`,
          missing: `${g.kind} · ${g.missing}`,
          // B-292-T02: the evidence is plain text; its record and step IDs are links in the row's panel.
          evidence: g.evidence,
          fix: g.ownerName ?? '–',
          decision: g.pr
            ? { kind: 'link', label: this.prLabel(g.pr), href: g.pr, external: true }
            : (said ?? { kind: 'actions', actions }),
        },
      };
    });
  });
  protected readonly gapPanel = signal<{ rowId: string; columnId: string | null } | null>(null);
  protected gapOf(key: string) {
    return this.shownGaps().find((g) => g.key === key) ?? null;
  }
  protected onGapAction(e: TableCellActionEvent): void {
    const g = this.gapOf(e.rowId);
    if (!g) return;
    if (e.actionId === 'accept') {
      void this.accept(g);
      return;
    }
    this.gapPanel.set({ rowId: g.key, columnId: null });
    if (e.actionId === 'explain') void this.explainGap(g);
    else if (e.actionId === 'decline') this.startDecline(g.key);
  }
  /** F-166-T17: what Accept said per proposal, and the proposals declined on this page. */
  protected readonly gapSaid = signal(new Map<string, string>());
  protected readonly gapExplains = signal(new Map<string, { state: string; text: string }>());
  private readonly declined = signal(new Set<string>());
  protected readonly declining = signal('');
  protected readonly declineReason = signal('');
  /** Opens a Gap row's record in the Workshop task panel when the graph has a step for it, else in the Summary dialog. */
  protected async openGapRecord(ref: string): Promise<void> {
    const node = this.nodes().find((n) => n.id === ref || `${n.repo}:${n.parent}` === ref);
    if (node) {
      this.openStep.emit(node.id);
      return;
    }
    const repo = ref.slice(0, ref.indexOf(':'));
    this.shown.set({ repo, file: ref, last: null, html: '', note: this.t().wgLoading });
    try {
      const r = (await this.session.request(`live-index/record?${new URLSearchParams({ ref }).toString()}`)) as
        { state: 'ready'; html: string } | { state: 'missing'; reason: string };
      if (this.shown()?.file !== ref) return;
      this.shown.set(
        r.state === 'ready'
          ? { repo, file: ref, last: null, html: r.html, note: '' }
          : { repo, file: ref, last: null, html: '', note: r.reason },
      );
    } catch (e) {
      if (this.shown()?.file === ref)
        this.shown.set({
          repo,
          file: ref,
          last: null,
          html: '',
          note: e instanceof Error ? e.message : this.t().liFailed,
        });
    }
  }
  /** Asks the local model why a Gap review record has no open step / this gap and what comes next. */
  protected async explainGap(g: {
    key: string;
    recordRef: string | null;
    kind: string;
    evidence: string;
  }): Promise<void> {
    if (!g.recordRef) return;
    const t = this.t();
    this.gapExplains.update((m) => new Map(m).set(g.key, { state: t.wgExplaining, text: '' }));
    try {
      const r = (await this.session.request('live-index/gap-explain', {
        method: 'POST',
        body: JSON.stringify({
          ref: g.recordRef,
          kind: g.kind,
          evidence: g.evidence,
          language: this.language.lang(),
        }),
      })) as { state: 'ready'; text: string } | { state: 'failed'; reason: string };
      this.gapExplains.update((m) =>
        new Map(m).set(g.key, r.state === 'ready' ? { state: '', text: r.text } : { state: r.reason, text: '' }),
      );
    } catch (e) {
      this.gapExplains.update((m) =>
        new Map(m).set(g.key, { state: e instanceof Error ? e.message : t.wgExplainFailed, text: '' }),
      );
    }
  }
  protected startDecline(key: string): void {
    this.declineReason.set('');
    this.declining.set(key);
  }
  private say(key: string, text: string): void {
    this.gapSaid.update((m) => new Map(m).set(key, text));
  }
  protected prLabel(url: string): string {
    const n = /\/pull\/(\d+)$/.exec(url)?.[1];
    return n ? `#${n}` : url;
  }
  /** Accept: the missing record as a PR in the owning project, behind the approval card (the New record flow). */
  protected async accept(g: { key: string; owner: string | null; missing: string; evidence: string }): Promise<void> {
    const t = this.t();
    if (!g.owner || this.prWaits()) return;
    const request = { repo: g.owner, title: g.missing };
    this.say(g.key, t.liNewRecordSending);
    try {
      const proposal = (await this.session.request('live-index/records/propose', {
        method: 'POST',
        body: JSON.stringify(request),
      })) as { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return this.say(g.key, `${t.liNewRecordFailed} ${proposal.message}`);
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: proposal.title,
          tool: 'solution.new_record_pr',
          args: { ...request, gap: { key: g.key, evidence: g.evidence } },
          stage: 'production',
        }),
      })) as { outcome: string; reason?: string };
      this.say(
        g.key,
        act.outcome === 'approval'
          ? t.liNewRecordWaiting
          : act.outcome === 'grant'
            ? t.liNewRecordSent
            : `${t.liNewRecordFailed} ${act.reason ?? ''}`,
      );
    } catch (e) {
      this.say(g.key, `${t.liNewRecordFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }
  /** Decline: kept in NERV with the optional reason; the proposal does not come back while its evidence is unchanged. */
  protected async decline(key: string): Promise<void> {
    try {
      await this.session.request('live-index/gap-decisions', {
        method: 'PUT',
        body: JSON.stringify({ key, reason: this.declineReason() }),
      });
      this.declined.update((s) => new Set(s).add(key));
      this.declining.set('');
    } catch (e) {
      this.say(key, `${this.t().liFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }
  protected readonly notServed = computed(() => {
    const v = this.gaps();
    return v?.state === 'ready' ? v.notServed.join('; ') : '';
  });
  protected readonly gapCommands = computed(() => {
    const v = this.gaps();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly gapReason = computed(() => {
    const v = this.gaps();
    return v?.state === 'failed' ? v.reason : '';
  });
  /** "kind:text|kind:text" as a map; the text may hold colons of its own. */
  private static pairs(list: string): ReadonlyMap<string, string> {
    return new Map(list.split('|').map((p) => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)]));
  }
  private readonly kinds = computed(() => SummaryPanel.pairs(this.t().smKinds));
  /** F-166-T09: one line on what each review or check looks for. */
  private readonly kindsHelp = computed(() => SummaryPanel.pairs(this.t().smKindsHelp));

  protected kindHelp(kind: string): string {
    return this.kindsHelp().get(kind) ?? '';
  }

  /** A kind's name; one the language does not name yet reads as its words, capitalised. */
  protected kindName(kind: string): string {
    return this.kinds().get(kind) ?? kind.charAt(0).toUpperCase() + kind.slice(1).replaceAll('-', ' ');
  }
}
