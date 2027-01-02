import { Component, computed, inject, input, signal } from '@angular/core';
import {
  BxDonutChart,
  BxStackedBarChart,
  BxSunburstChart,
  BxToggle,
  type ChartTone,
} from '@voidbrain/bricks/components';
import { projectChartTones, repoMark, type ProjectChartTone, type RepoName } from '../../src/workshop-cards.ts';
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
import { stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import { sameValue } from '../../src/dashboard-view.ts';
import { Language } from './language.ts';
import { WorkshopViewsStore } from './workshop-views.ts';

/** One tone per state in the steps-by-state charts; bricks adds a pattern per series, so states differ without colour too. */
const STATE_TONE: Record<WorkGraphNodeState, ChartTone> = {
  available: 'accent',
  blocked: 'warn',
  locked: 'info',
  done: 'ok',
};

/**
 * F-203-T02: the Summary's charts (records and steps by state, hours left, merged PRs per week) with their metric and
 * breakdown switches, split out of the Summary panel, which keeps the section's fold.
 */
@Component({
  selector: 'nerv-summary-charts',
  imports: [BxDonutChart, BxStackedBarChart, BxSunburstChart, BxToggle],
  template: `
    @if (active(); as c) {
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
            <!-- Loading, not set up or failed: the Summary says which, with its retry. -->
            <ng-content />
          }
        </section>
      </div>
    }
  `,
  styles: `
    /* The charts sit side by side where two 320 px columns fit, one column on a phone. */
    .charts-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 16px;
      margin-top: 8px;
    }
    /* A flex item of the controls row, so flex and inline-flex draw the same. */
    .switch-group {
      display: flex;
      flex-flow: row wrap;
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
    /* A project's icon under a column: the chart gives it no colour, so the page text colour (emoji keep their own). */
    .charts ::ng-deep svg text.bx-chart-icon {
      fill: var(--text);
    }
    .chart-prs h3 {
      margin: 0;
      font-size: 13px;
      color: var(--title);
    }
    .charts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
      align-items: start;
      gap: 16px;
    }
    :host {
      display: block;
      min-width: 0;
    }
  `,
})
export class SummaryCharts {
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  readonly repos = input<readonly RepoName[]>([]);
  readonly areas = input<readonly { repo: string; id: string; title: string }[]>([]);
  /** Each project's icon under its chart column, by name; null until the graph is read. */
  readonly icons = input<Record<string, string> | null>(null);
  /** F-149-T06: merged PRs per week and project, from the coordinator's work_stats. */
  readonly merged = input<LiveIndexMergedView | null>(null);

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  /** F-166-T33: Show done, the Workshop's one saved setting. */
  protected readonly viewsStore = inject(WorkshopViewsStore);
  protected readonly views = this.viewsStore.views;

  protected readonly chartMetric = signal<ChartMetric>('steps');
  protected readonly chartBreakdown = signal<ChartBreakdown>('status');

  /** The macro-areas in words: the shared macroAreaWords (F-198-T06). */
  private readonly macroWords = computed((): Record<MacroAreaKey, string> => {
    const words = macroAreaWords(this.t());
    return Object.fromEntries(MACRO_AREAS.map((k) => [k, words[k].full])) as Record<MacroAreaKey, string>;
  });

  protected readonly active = computed(() => {
    const icons = this.icons();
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
  protected readonly hoursTree = computed(() => this.active()?.hours ?? null, { equal: sameValue });

  private day(value: string): FormattedDate {
    return formatDate(value, this.language.lang(), { relative: false });
  }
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
}
