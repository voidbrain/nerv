import { Component, computed, inject, input, signal } from '@angular/core';
import {
  BxDialog,
  BxDonutChart,
  BxInput,
  BxStackedBarChart,
  type DonutChartSlice,
  type StackedBarSeries,
} from '@voidbrain/bricks/components';
import { BxDataTable, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import type { RepoName } from '../../src/workshop-cards.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import {
  bricksBehind,
  procedureCell,
  procedureColumns,
  reviewJob,
  summaryRows,
  type ActivityState,
  type LiveIndexHealthView,
} from '../../src/workshop-health.ts';
import { markOf, resultsToCheck, type ReviewMark } from '../../src/review-marks.ts';
import type { LiveIndexRunwayView } from '../../src/workshop-runway.ts';
import type { LiveIndexGapsView } from '../../src/workshop-gaps.ts';
import { Language } from './language.ts';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import { Session } from './session.ts';

/**
 * F-166-T02, F-166-T07: the Workshop's Summary tab: one table with a row per project (open steps, yours, agent runway,
 * harness version, last audit, then a column per procedure, those every project runs first), a solution-wide table of
 * the once-per-solution checks, and the chosen project's periodic reviews with their last run and next, overdue ones
 * said in words. Data only from the live index (`project_health`, `runway`, `work_graph`).
 */
/** F-166-T08: the document's headings go under the dialog's h2 title (h1 becomes h3, deeper ones down to h6). */
const underDialog = (html: string): string =>
  html.replace(/<(\/?)h([1-6])\b/g, (_, slash: string, n: string) => `<${slash}h${Math.min(6, Number(n) + 2)}`);

@Component({
  selector: 'nerv-summary-panel',
  imports: [BxDataTable, BxDialog, BxInput, BxDonutChart, BxStackedBarChart],
  template: `
    <section class="summary" data-testid="li-summary" [attr.aria-label]="t().liTabSummary">
      @switch (view()?.state) {
        @case (undefined) {
          <p class="meta">{{ t().wgLoading }}</p>
        }
        @case ('not-set-up') {
          <p class="meta">{{ t().liNotSetUp }}</p>
          <pre><code>{{ commands() }}</code></pre>
        }
        @case ('failed') {
          <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
        }
      }
      @if (view()?.state === 'ready') {
        <p class="meta" data-testid="li-summary-to-check">{{ t().smToCheckCount.replace('{n}', '' + toCheck()) }}</p>
        <h3 class="name">{{ t().smProjects }}</h3>
        <bx-data-table
          data-testid="li-summary-projects"
          [label]="t().smProjects"
          [columns]="projectColumns()"
          [rows]="projectRows()"
          [selectable]="true"
          (rowSelect)="chosen.set($event)"
        />
        @if (onlySome()) {
          <p class="meta">{{ t().smOnlySome }}</p>
        }
        <h3 class="name">{{ t().smSolution }}</h3>
        <bx-data-table
          data-testid="li-summary-solution"
          [label]="t().smSolution"
          [columns]="solutionColumns()"
          [rows]="solutionRows()"
        />
      }
      @if (charts(); as c) {
        <div class="charts" data-testid="li-charts">
          <bx-donut-chart
            [label]="t().liChartRecords"
            [slices]="c.records"
            [emptyText]="t().liChartEmpty"
            [tableLabel]="t().liChartTable"
            [legendLabel]="t().liChartLegend"
            [sliceHeader]="t().liChartState"
            [valueHeader]="t().liChartCount"
            [shareHeader]="t().liChartShare"
            [totalLabel]="t().liChartTotal"
            [otherLabel]="t().liChartOther"
          />
          <bx-stacked-bar-chart
            [label]="t().liChartSteps"
            [categories]="c.repos"
            [series]="c.steps"
            [emptyText]="t().liChartEmpty"
            [tableLabel]="t().liChartTable"
            [legendLabel]="t().liChartLegend"
            [categoryHeader]="t().liChartRepo"
            [totalHeader]="t().liChartTotal"
          />
          <section class="chart-missing" aria-labelledby="li-chart-prs">
            <h3 id="li-chart-prs">{{ t().liChartPrs }}</h3>
            <p class="meta">{{ t().liChartPrsMissing }}</p>
          </section>
        </div>
      }
      @if (chosenRow(); as r) {
        <article class="project" data-testid="li-summary-project" [attr.data-repo]="r.repo">
          <h3 class="name">{{ r.emoji ? r.emoji + ' ' : '' }}{{ r.label }}</h3>
          @if (r.reviews.length) {
            <ul class="reviews" [attr.aria-label]="t().smReviews">
              @for (v of r.reviews; track v.kind) {
                <li [class.overdue]="v.overdue" data-testid="li-summary-review">
                  <span class="kind">{{ kindName(v.kind) }}</span>
                  @if (kindHelp(v.kind); as help) {
                    <span class="help">{{ help }}</span>
                  }
                  <span>{{ t().smLast }} @if (v.last) {<time [attr.datetime]="v.last" [title]="day(v.last).full"><span class="bx-sr-only">{{ day(v.last).full }}</span><span aria-hidden="true">{{ day(v.last).short }}</span></time>} @else {{{ t().smNever }}}</span>
                  @if (v.due) {
                    <span>{{ t().smNext }} <time [attr.datetime]="v.due" [title]="day(v.due).full"><span class="bx-sr-only">{{ day(v.due).full }}</span><span aria-hidden="true">{{ day(v.due).short }}</span></time> · {{ day(v.due, true).relative }}</span>
                  }
                  @if (v.overdue) {
                    <span class="flag">{{ t().smOverdue }}</span>
                  }
                  @if (canLaunch(r.repo, v.kind)) {
                    @if (launched().get(r.repo + ':' + v.kind); as said) {
                      <span class="meta" role="status" data-testid="li-summary-launched">{{ said }}</span>
                    } @else {
                      <button
                        type="button"
                        class="open"
                        data-testid="li-summary-launch"
                        [attr.aria-label]="t().smLaunch + ' · ' + kindName(v.kind) + ' · ' + r.label"
                        (click)="launch(r.repo, v.kind)"
                      >
                        {{ t().smLaunch }}
                      </button>
                    }
                  }
                  @if (v.result && v.last) {
                    <span class="mark" data-testid="li-summary-mark" [class.flag]="!markOf(r.repo, v)">{{
                      markText(r.repo, v)
                    }}</span>
                  }
                  @if (v.result?.endsWith('.md')) {
                    <button
                      type="button"
                      class="open"
                      data-testid="li-summary-open-result"
                      [attr.aria-label]="t().smOpenResult + ' · ' + kindName(v.kind) + ' · ' + r.label"
                      (click)="openResult(r.repo, v.result!, v.last, $event)"
                    >
                      {{ t().smOpenResult }}
                    </button>
                  }
                </li>
              }
            </ul>
          } @else {
            <p class="meta">{{ t().smNoReviews }}</p>
          }
        </article>
      } @else if (rows().length) {
        <p class="meta">{{ t().smChoose }}</p>
      }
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
            <button type="button" class="open" data-testid="li-summary-accept" (click)="mark('accepted')">
              {{ t().smAccept }}
            </button>
            <button type="button" class="open" data-testid="li-summary-decline" (click)="mark('declined')">
              {{ t().smDecline }}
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
            <p class="meta">{{ t().wgLoading }}</p>
          }
          @case ('not-set-up') {
            <p class="meta">{{ t().liNotSetUp }}</p>
            <pre><code>{{ gapCommands() }}</code></pre>
          }
          @case ('failed') {
            <p class="warn">{{ t().liFailed }} {{ gapReason() }}</p>
          }
          @case ('ready') {
            @if (gapRows().length) {
              <ul class="gap-list">
                @for (g of gapRows(); track $index) {
                  <li data-testid="li-summary-gap">
                    <span class="kind">{{ g.kind }}</span>
                    @if (g.url) {
                      <a [href]="g.url" target="_blank" rel="noopener">{{ g.where }}</a>
                    } @else {
                      <span>{{ g.where }}</span>
                    }
                    <span>{{ g.evidence }}</span>
                    <span class="proposal">{{ g.proposal }}</span>
                    @if (g.ownerName) {
                      <span class="meta">{{ t().smGapFix }} {{ g.ownerName }}</span>
                    }
                  </li>
                }
              </ul>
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
      --bx-chart-bg: var(--panel2);
      --bx-chart-fg: var(--text);
      --bx-chart-axis: var(--muted);
      --bx-chart-grid: var(--border);
      --bx-chart-border: var(--border);
      --bx-disclosure-fg: var(--text);
      --bx-control-fg: var(--text);
    }
    .chart-missing h3 {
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
      gap: 8px;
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
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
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
    .gaps > p,
    .gap-list {
      margin: 0;
    }
    .gap-list {
      list-style: none;
      padding: 0;
      display: grid;
      gap: 6px;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .gap-list li {
      display: grid;
      gap: 2px;
      padding: 6px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
    }
    .gap-list a {
      color: var(--accent);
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
  /** F-166-T13: records by state and steps per project by state, drawn after the two tables. */
  readonly charts = input<{
    records: DonutChartSlice[];
    repos: string[];
    steps: StackedBarSeries[];
  } | null>(null);

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly session = inject(Session);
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
  /** F-166-T10: the owner's marks on review results, and the note typed beside Accept and Decline. */
  private readonly marks = signal<readonly ReviewMark[]>([]);
  protected readonly markNote = signal('');
  protected readonly markState = signal('');
  protected readonly toCheck = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? resultsToCheck(v.projects, this.marks()) : 0;
  });

  constructor() {
    void this.readMarks();
  }

  private async readMarks(): Promise<void> {
    try {
      this.marks.set(((await this.session.request('live-index/review-marks')) as { marks: ReviewMark[] }).marks);
    } catch {
      // without marks every result reads To check
    }
  }

  protected markOf(repo: string, review: { last: string | null; result?: string }): ReviewMark | null {
    return markOf(this.marks(), repo, review);
  }

  /** To check, or Accepted / Declined with the owner's note. */
  protected markText(repo: string, review: { last: string | null; result?: string }): string {
    const m = this.markOf(repo, review);
    if (!m) return this.t().smToCheck;
    const word = m.mark === 'accepted' ? this.t().smAccepted : this.t().smDeclined;
    return m.note ? `${word}: ${m.note}` : word;
  }

  /** Saves the mark on the open result's run and closes the dialog; a refusal is said in the dialog. */
  protected async mark(mark: 'accepted' | 'declined'): Promise<void> {
    const d = this.shown();
    if (!d?.last) return;
    try {
      await this.session.request('live-index/review-marks', {
        method: 'PUT',
        body: JSON.stringify({ repo: d.repo, file: d.file, last: d.last, mark, note: this.markNote() }),
      });
      this.shown.set(null);
      await this.readMarks();
    } catch (e) {
      this.markState.set(`${this.t().liFailed} ${e instanceof Error ? e.message : ''}`);
    }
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
    say(this.t().wgLoading);
    try {
      await this.session.request('actions', { method: 'POST', body: JSON.stringify(job) });
      say(this.t().smLaunched);
    } catch (e) {
      say(`${this.t().liFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }

  protected async openResult(repo: string, file: string, last: string | null, event: Event): Promise<void> {
    this.markNote.set('');
    this.markState.set('');
    // The dialog returns focus to what had it when it opened; Safari does not focus a clicked button by itself.
    (event.currentTarget as HTMLElement).focus();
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
  /** F-166-T07: the project whose reviews show below the tables, chosen in the project table. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly chosenRow = computed(() => this.rows().find((r) => r.repo === this.chosen()) ?? null);
  private readonly procedures = computed(() => procedureColumns(this.rows()));
  protected readonly onlySome = computed(() => this.procedures().some((c) => !c.shared));

  /** F-166-T11: the project's Bricks version, "none" without Bricks, "–" when the index does not say, marked when behind. */
  private bricksText(r: { bricksVersion?: string | null; latestBricks?: string | null }): string {
    if (r.bricksVersion === undefined) return '–';
    if (r.bricksVersion === null) return this.t().smNoBricks;
    return bricksBehind(r.bricksVersion, r.latestBricks)
      ? `${r.bricksVersion} · ${this.t().smBehind} ${r.latestBricks}`
      : r.bricksVersion;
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

  protected readonly projectColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'project', label: t.smProject, sortable: true },
      { id: 'open', label: t.smOpenSteps, sortable: true, align: 'end' },
      { id: 'yours', label: t.smYours, sortable: true, align: 'end' },
      { id: 'runway', label: t.smRunway, sortable: true, align: 'end' },
      { id: 'harness', label: t.smHarness, sortable: true },
      { id: 'bricks', label: 'Bricks', sortable: true },
      { id: 'audit', label: t.smLastAudit, sortable: true },
      ...this.procedures().map((c) => ({
        id: `p:${c.kind}`,
        label: this.kindName(c.kind) + (c.shared ? '' : ' *'),
        sortable: true,
      })),
    ];
  });

  protected readonly projectRows = computed((): TableRow[] =>
    this.rows().map((r) => {
      const cells: Record<string, string> = {
        project: `${r.emoji ? r.emoji + ' ' : ''}${r.label}`,
        open: String(r.openSteps),
        yours: String(r.ownerSteps),
        runway: r.agentHours === null ? '–' : `${r.atLeast ? this.t().wgAtLeast + ' ' : ''}${r.agentHours} h`,
        harness: r.harnessVersion ?? '–',
        bricks: this.bricksText(r),
        audit: r.lastAudit ? this.day(r.lastAudit).short : this.t().smNever,
      };
      for (const c of this.procedures()) {
        const cell = procedureCell(r, c.kind);
        cells[`p:${c.kind}`] = cell ? this.stateText(cell.state, cell.last) : '–';
      }
      return { id: r.repo, cells };
    }),
  );

  protected readonly solutionColumns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'kind', label: t.smProcedure },
      { id: 'help', label: t.smLooksFor },
      { id: 'last', label: t.smLastRun },
      { id: 'result', label: t.smResult },
      { id: 'next', label: t.smNextDue },
    ];
  });

  /** The index's solution row, and suitable models as not served until the index serves them. */
  protected readonly solutionRows = computed((): TableRow[] => {
    const t = this.t();
    const v = this.view();
    const served = v?.state === 'ready' ? (v.solution ?? []) : [];
    const rows = served.map((a) => ({
      id: a.kind,
      cells: {
        kind: this.kindName(a.kind),
        help: this.kindHelp(a.kind),
        last: this.stateText(a.state, a.last),
        result: a.evidence ?? (a.gaps === undefined ? '–' : `${a.gaps} ${t.smProposals}`),
        next: a.next ?? '–',
      },
    }));
    if (served.some((a) => a.kind === 'suitable-models')) return rows;
    return [
      ...rows,
      {
        id: 'suitable-models',
        cells: {
          kind: this.kindName('suitable-models'),
          help: this.kindHelp('suitable-models'),
          last: t.smNotServed,
          result: '–',
          next: '–',
        },
      },
    ];
  });

  protected readonly rows = computed(() => {
    const v = this.view();
    if (v?.state !== 'ready') return [];
    const r = this.runway();
    return summaryRows(v.projects, r?.state === 'ready' ? r.runway : [], this.nodes(), this.repos());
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
    return v.gaps.map((g) => {
      const repo = this.repos().find((r) => r.id === g.owner);
      return {
        ...g,
        url: this.nodes().find((n) => n.id === g.where)?.source.url ?? null,
        ownerName: repo ? `${repo.emoji ? repo.emoji + ' ' : ''}${repo.label}` : g.owner,
      };
    });
  });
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
