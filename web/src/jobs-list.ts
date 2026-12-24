import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { BxBadge, BxButton, BxCard, BxIcon } from '@voidbrain/bricks/components';
import {
  BxDataTable,
  BxFilterBar,
  type FilterDefinition,
  type TableColumn,
  type TableRow,
} from '@voidbrain/bricks/patterns';
import { RUN_RESULTS, type CodingRun, type CodingRunsPage } from '../../src/coding-job-history.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { resultOf } from '../../src/job-page.ts';
import {
  PERIODS,
  jobCells,
  jobSort,
  jobsAddress,
  jobsCount,
  jobsFilter,
  jobsQuery,
  mergeRuns,
  type JobsFilter,
} from '../../src/jobs-list.ts';
import { projectName } from '../../src/running-agents.ts';
import { JobForm } from './job-form.ts';
import { Language } from './language.ts';
import { readProjectIcon } from './project-icon.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

const EVERY_MS = 10_000;
/** The address follows the search once the typing pauses. */
const TYPING_MS = 300;

/**
 * F-216-T09 (docs/design/F-216/jobs-list-1440.png, jobs-list-390.png): every coding job NERV keeps, at /coding/jobs: a
 * table with search and filters, one card a job on a phone. The filters stand in the address; a job leads to its page.
 */
@Component({
  selector: 'nerv-jobs-list',
  imports: [BxBadge, BxButton, BxCard, BxDataTable, BxFilterBar, BxIcon, JobForm, Panel, RouterLink],
  template: `
    <nerv-panel [heading]="t().cjTitle" headingId="jobs-list">
      <div class="head">
        <p class="counts" role="status" data-testid="jl-counts">{{ counts() }}</p>
        <span class="go"><a routerLink="/coding">{{ t().jlBack }}</a> <nerv-job-form [projects]="startIn()" [icons]="icons()" /></span>
      </div>
      <div class="filters" [class.phone]="narrow()">
        <bx-filter-bar [filters]="filters()" [values]="filter()" (valuesChange)="choose($event)" />
        @if (narrow()) {
          <bx-button variant="secondary" size="sm" data-testid="jl-filters" [expanded]="more()" (pressed)="more.set(!more())">{{ t().jlFilters }}</bx-button>
        }
      </div>
      @if (failed()) {
        <p class="note" role="status" data-testid="jl-failed">{{ t().jlFailed }}</p>
      }
      @if (of() && !jobs().length) {
        <p class="note" data-testid="jl-none">{{ t().jlNone }}</p>
      } @else if (narrow()) {
        <ul class="cards">
          @for (j of jobs(); track j.run.jobId) {
            <li [attr.data-job]="j.run.jobId">
              <bx-card>
                <div class="line">
                  <h3><a [routerLink]="['/coding/jobs', j.run.jobId]">{{ j.name }}</a></h3>
                  <bx-badge [tone]="j.result.tone"><bx-icon [name]="j.result.icon" /> {{ j.result.word }}</bx-badge>
                </div>
                @if (j.title) {
                  <p class="title">{{ j.title }}</p>
                }
                <p class="meta">{{ j.cells.agent }} · {{ j.cells.started }} · {{ j.cells.took }}</p>
                @if (j.cells.known) {
                  <p class="meta">{{ j.cells.known }}</p>
                }
                @if (j.cells.why) {
                  <p class="meta why">{{ j.cells.why }}</p>
                }
              </bx-card>
            </li>
          }
        </ul>
      } @else if (of()) {
        <bx-data-table data-testid="jl-table" [label]="t().cjTitle" [columns]="columns()" [rows]="rows()" [selectable]="true" (rowSelect)="show($event)" />
      }
      @if (next()) {
        <bx-button class="older" variant="secondary" size="sm" data-testid="jl-older" (pressed)="older()">{{ t().jlOlder }}</bx-button>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      /* The Bricks parts read the Bricks tokens: map them to the workspace's, as the backlog does. */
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
      --bx-control-bg: var(--bg);
      --bx-control-fg: var(--text);
      --bx-form-field-label: var(--muted);
      --bx-card-bg: var(--panel2);
      --bx-card-fg: var(--text);
      --bx-card-border: var(--border);
      --bx-card-padding: 12px;
      --bx-card-gap: 4px;
      --bx-focus: var(--accent);
    }
    a {
      color: var(--accent);
    }
    .go {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .head,
    .line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 16px;
    }
    .head,
    .note {
      margin: 0 0 16px;
      font-size: 13px;
    }
    p {
      margin: 0;
    }
    .counts,
    .meta {
      color: var(--muted);
    }
    .filters {
      display: grid;
      gap: 8px;
      margin: 0 0 16px;
      justify-items: start;
    }
    .filters.phone {
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: start;
    }
    .phone [data-testid='jl-filters'] {
      /* Beside the search field, below its label. */
      margin-top: 28px;
    }
    bx-filter-bar {
      width: 100%;
    }
    bx-data-table {
      font-size: 13px;
      --bx-data-table-bg: var(--panel2);
      --bx-data-table-fg: var(--text);
      --bx-data-table-border: var(--border);
      --bx-data-table-header-fg: var(--muted);
      --bx-data-table-sort: var(--accent);
    }
    .cards {
      display: grid;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 13px;
    }
    .cards li {
      min-width: 0;
    }
    .cards h3 {
      margin: 0;
      font-size: 14px;
    }
    .cards h3 a {
      color: var(--text);
    }
    .cards .title {
      color: var(--text);
    }
    .cards .meta {
      font-size: 12px;
    }
    .why {
      display: -webkit-box;
      overflow: hidden;
      overflow-wrap: anywhere;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
    }
    .older {
      margin-top: 12px;
    }
  `,
})
export class JobsList {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly t = this.language.t;

  private readonly address = toSignal(this.route.queryParams, { requireSync: true });
  /** What the bar holds: at once what is chosen, and what the address says when that changes. */
  protected readonly filter = signal<JobsFilter>(jobsFilter(this.address()));
  private readonly runs = signal<readonly CodingRun[]>([]);
  protected readonly of = signal<CodingRunsPage['of']>(undefined);
  /** F-216-T11: the projects where a job can start. */
  protected readonly startIn = signal<readonly string[]>([]);
  protected readonly next = signal<string | undefined>(undefined);
  protected readonly failed = signal(false);
  protected readonly more = signal(false);
  protected readonly narrow = signal(false);
  private readonly now = signal(new Date());
  protected readonly icons = signal<ReadonlyMap<string, string>>(new Map());
  private readonly asked = new Set<string>();
  /** The list that is asked for: an answer for another one is dropped. */
  private list = 0;
  /** The list that `runs` belongs to: it stays the one before while the new one cannot be read. */
  private shown = 0;
  private typing: ReturnType<typeof setTimeout> | undefined;

  protected readonly counts = computed(() => {
    const of = this.of();
    return of ? jobsCount(of, this.runs().length, this.language.lang()) : '';
  });
  protected readonly filters = computed<FilterDefinition[]>(() => {
    const t = this.t();
    const lang = this.language.lang();
    const of = this.of();
    // What the address asks for stands in the bar also when no job has it.
    const some = (all: readonly string[] = [], chosen: string) => [...new Set([...all, ...(chosen ? [chosen] : [])])];
    const search: FilterDefinition = { id: 'q', kind: 'text', label: t.jlSearch, placeholder: t.jlSearchHint };
    if (this.narrow() && !this.more()) return [search];
    const select = (id: string, label: string, options: { value: string; label: string }[]): FilterDefinition => ({
      id,
      kind: 'select',
      label,
      options,
    });
    return [
      search,
      select('project', t.jlProject, [
        { value: '', label: t.jlAllProjects },
        ...some(of?.projects, this.filter().project).map((p) => ({ value: p, label: projectName(p) })),
      ]),
      select('agent', t.jlAgent, [
        { value: '', label: t.jlAllAgents },
        ...some(of?.agents, this.filter().agent).map((a) => ({ value: a, label: a })),
      ]),
      select('result', t.jlState, [
        { value: '', label: t.jlAnyState },
        ...RUN_RESULTS.map((result) => ({ value: result, label: resultOf({ result }, lang).word })),
      ]),
      select('by', t.jlStartedBy, [
        { value: '', label: t.jlQueuesAndHand },
        { value: 'queue', label: t.jlQueues },
        { value: 'hand', label: t.jlHand },
      ]),
      select(
        'period',
        t.jlPeriod,
        PERIODS.map((p) => ({ value: p, label: p === 'all' ? t.jlAllTime : t.jlLastDays.replace('{n}', p) })),
      ),
    ];
  });
  protected readonly columns = computed<TableColumn[]>(() => {
    const t = this.t();
    return [
      { id: 'step', label: t.jlStep, sortable: true, emphasis: true },
      { id: 'title', label: t.jlTitle, wrap: true },
      { id: 'agent', label: t.jlAgent, sortable: true },
      { id: 'started', label: t.jlStarted, sortable: true },
      { id: 'took', label: t.jlTook, sortable: true, align: 'end' },
      { id: 'result', label: t.jlResult, sortable: true },
      { id: 'pr', label: 'PR' },
      { id: 'tests', label: t.jlTests },
      { id: 'tokens', label: t.jlTokens, sortable: true, align: 'end' },
      { id: 'cost', label: t.jlCost, sortable: true, align: 'end' },
    ];
  });
  protected readonly jobs = computed(() => {
    const lang = this.language.lang();
    const now = this.now();
    return this.runs().map((run) => {
      const cells = jobCells(run, lang, { now });
      const icon = this.icons().get(run.repoId);
      return {
        run,
        cells,
        name: [icon, projectName(run.repoId), run.stepId ?? run.jobId].filter(Boolean).join(' '),
        title: run.title ?? run.what ?? '',
        result: resultOf(run, lang),
      };
    });
  });
  protected readonly rows = computed<TableRow[]>(() =>
    this.jobs().map(({ run, cells, name, title }) => ({
      id: run.jobId,
      cells: {
        step: name,
        title,
        agent: cells.agent,
        started: cells.started,
        took: cells.took,
        result: {
          kind: 'text',
          label: cells.result.word,
          icon: cells.result.icon,
          tone: cells.result.tone,
          ...(cells.why ? { hint: cells.why, tip: true } : {}),
        },
        pr: cells.pr,
        tests: cells.tests,
        tokens: cells.tokens,
        cost: cells.cost,
      },
      sort: jobSort(run, this.now()),
    })),
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    effect(() => {
      const filter = jobsFilter(this.address());
      untracked(() => {
        this.filter.set(filter);
        this.list++;
        void this.read();
      });
    });
    const timer = setInterval(() => void this.read(), EVERY_MS);
    destroyRef.onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
    });
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const update = () => this.narrow.set(media.matches);
    update();
    media.addEventListener('change', update);
    destroyRef.onDestroy(() => media.removeEventListener('change', update));
  }

  protected choose(values: Readonly<Record<string, string>>): void {
    const filter = jobsFilter(values);
    const typed = filter.q !== this.filter().q;
    this.filter.set(filter);
    clearTimeout(this.typing);
    this.typing = setTimeout(
      () => void this.router.navigate([], { queryParams: jobsAddress(filter), replaceUrl: true }),
      typed ? TYPING_MS : 0,
    );
  }

  protected show(jobId: string): void {
    void this.router.navigate(['/coding/jobs', jobId]);
  }

  /** The first page: again every few seconds, above the older pages that are there, unless those are of another list. */
  private async read(): Promise<void> {
    const list = this.list;
    const now = new Date();
    try {
      const page = await this.page(jobsQuery(jobsFilter(this.address()), now));
      if (page.runs.some((r) => r.state === 'running')) {
        // The tokens so far are in the list of the newest jobs only.
        const { jobs } = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
        page.runs = page.runs.map((r) => ({
          ...r,
          ...jobs.find((j) => j.jobId === r.jobId && r.state === 'running' && j.state === 'running'),
        }));
      }
      if (list !== this.list) return;
      const runs = this.shown === list ? mergeRuns(this.runs(), page) : page.runs;
      this.shown = list;
      if (runs.length === page.runs.length) this.next.set(page.next);
      this.runs.set(runs);
      this.of.set(page.of);
      this.startIn.set(page.startIn ?? []);
      this.now.set(now);
      this.failed.set(false);
      for (const { repoId } of page.runs) void this.readIcon(repoId);
    } catch {
      // The list keeps what it has; the next read tries again.
      if (list === this.list) this.failed.set(true);
    }
  }

  protected async older(): Promise<void> {
    const list = this.list;
    if (this.shown !== list) return this.read();
    const before = this.next();
    try {
      const page = await this.page(jobsQuery(jobsFilter(this.address()), new Date(), before));
      if (list !== this.list || before !== this.next()) return;
      this.runs.update((runs) => [...runs, ...page.runs]);
      this.next.set(page.next);
      for (const { repoId } of page.runs) void this.readIcon(repoId);
    } catch {
      if (list === this.list) this.failed.set(true);
    }
  }

  private async page(query: string): Promise<CodingRunsPage> {
    return (await this.session.request(`coding/runs?${query}`)) as CodingRunsPage;
  }

  /** Once per project. */
  private async readIcon(repo: string): Promise<void> {
    if (this.asked.has(repo)) return;
    this.asked.add(repo);
    const icon = await readProjectIcon(this.session, repo);
    if (icon) this.icons.update((all) => new Map(all).set(repo, icon));
  }
}
