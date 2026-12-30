import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, inject, input, linkedSignal, output, signal } from '@angular/core';
import {
  BxDisclosure,
  BxMeter,
  BxSelect,
  BxStepCard,
  type SelectOption,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import { BxDataTable, type TableColumn, type TableRow, type TableSort } from '@voidbrain/bricks/patterns';
import {
  ALL_PROJECTS,
  backlogArea,
  backlogCells,
  backlogSort,
  backlogRows,
  type BacklogRow,
  type BacklogWords,
} from '../../src/backlog-records.ts';
import { formatDate } from '../../src/dates.ts';
import { forecast, isoDay, stepHours } from '../../src/forecast.ts';
import type { WorkGraphData } from '../../src/live-index.ts';
import { stepState, stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { repoMark } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { noDateText } from './measured-words.ts';
import { Language } from './language.ts';
import { MoreRows } from './more-rows.ts';
import { PAGE, windowLine } from './work-graph-pages.ts';

/** B-629: the project picked in the Backlog view, remembered on this device. */
const PROJECT_KEY = 'nerv.workshop.backlogProject';

function readProject(): string {
  try {
    return localStorage.getItem(PROJECT_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * F-200-T01: the Workshop's Backlog view. Pick a project and read its records in the solution order (their first placed
 * step), then by priority: each a disclosure whose line gives its ID, title, kind, priority, status, area, steps done,
 * hours left and forecast end, and which opens to its steps' meter and step cards. Done records fold at the end. Data
 * only from the index's work_graph answer (coordinator:F-033-T34).
 * F-201-T01: on a wide screen the records are a Bricks table, one row each with % done in its own column, and the ID
 * opens the row's steps in place; at 640 px or less the table reflows to the list of disclosures.
 */
@Component({
  selector: 'nerv-backlog',
  imports: [BxDataTable, BxDisclosure, BxMeter, BxSelect, BxStepCard, MoreRows, NgTemplateOutlet],
  template: `
    <section class="bl-view" data-testid="wg-backlog" [attr.aria-label]="t().wgViewBacklog">
      <div class="bl-head">
        <label for="bl-project">{{ t().blProject }}</label>
        <bx-select
          data-testid="bl-project"
          selectId="bl-project"
          [options]="projects()"
          [value]="project()"
          (valueChange)="pickProject($event)"
        />
      </div>
      <p class="bl-what">{{ all() ? t().blWhatAll : t().blWhat }}</p>
      @if (noDate(); as none) {
        <p class="bl-what" data-testid="bl-no-date">{{ t().blColEnds }}: {{ none }}</p>
      }
      @if (rows().length > size) {
        <p class="bl-what" data-testid="wg-window-pos" aria-live="polite">{{ windowText() }}</p>
      }
      @if (!narrow() && (open().length || done().length)) {
        @if (open().length) {
          <bx-data-table
            data-testid="bl-table"
            [label]="all() ? t().blAllProjects : t().blTable"
            [columns]="columns()"
            [rows]="openTable().slice(0, shown())"
            [rowPanel]="panel"
            [(panelOpen)]="opened"
            (sortChange)="sort.set($event)"
          />
        }
        @if (done().length) {
          <div class="bl-done" data-testid="bl-done">
            <bx-disclosure [summary]="t().blDone + ' (' + done().length + ')'" [(open)]="doneOpen">
              <bx-data-table
                data-testid="bl-done-table"
                [label]="t().blDone"
                [columns]="columns()"
                [rows]="doneTable().slice(0, shownDone())"
                [rowPanel]="panel"
                (sortChange)="doneSort.set($event)"
              />
            </bx-disclosure>
          </div>
        }
      } @else if (open().length || done().length) {
        <ol class="bl-list">
          @for (r of open().slice(0, shown()); track r.id) {
            <li data-testid="bl-record" [attr.data-record]="r.id">
              <ng-container *ngTemplateOutlet="row; context: { $implicit: r }" />
            </li>
          }
        </ol>
        @if (done().length) {
          <div class="bl-done" data-testid="bl-done">
            <bx-disclosure [summary]="t().blDone + ' (' + done().length + ')'" [(open)]="doneOpen">
              <ol class="bl-list">
                @for (r of done().slice(0, shownDone()); track r.id) {
                  <li data-testid="bl-record" [attr.data-record]="r.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: r }" />
                  </li>
                }
              </ol>
            </bx-disclosure>
          </div>
        }
      } @else {
        <p class="bl-empty">{{ t().blEmpty }}</p>
      }
      @if (shown() < open().length + (doneOpen() ? done().length : 0)) {
        <nerv-more-rows [drawn]="shown()" (near)="shown.set(shown() + size)" />
      }
      <ng-template #row let-r>
        <bx-disclosure [summary]="line(r)" [open]="opens().has(r.id)" (openChange)="setOpen(r.id, $event)">
          <ng-container *ngTemplateOutlet="steps; context: { $implicit: r }" />
        </bx-disclosure>
      </ng-template>
      <ng-template #panel let-row>
        @if (record(row.id); as r) {
          <ng-container *ngTemplateOutlet="steps; context: { $implicit: r }" />
        }
      </ng-template>
      <ng-template #steps let-r>
        <bx-meter
          [label]="meterLabel(r)"
          [value]="r.stepsDone"
          [max]="r.steps || 1"
          [valueText]="stepsText(r)"
          tone="ok"
        />
        <ul class="bl-steps">
          @for (id of r.stepIds; track id) {
            @if (card(id); as item) {
              <li><bx-step-card size="row" [item]="item" (open)="stepOpen.emit($event)" /></li>
            }
          }
        </ul>
      </ng-template>
    </section>
  `,
  styles: `
    .bl-view {
      position: relative;
      display: grid;
      gap: 0.5rem;
      padding: 0.5rem;
      font-size: 0.85rem;
      color: var(--text);
      --bx-data-table-padding: 4px 8px;
    }
    .bl-head {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .bl-what,
    .bl-empty {
      margin: 0;
      color: var(--muted);
    }
    .bl-list,
    .bl-steps {
      display: grid;
      gap: 0.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .bl-steps {
      margin-block-start: 0.5rem;
    }
  `,
})
export class BacklogView {
  readonly graph = input.required<WorkGraphData>();
  readonly stepOpen = output<string>();
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly store = inject(ForecastStore);
  private readonly now = Date.now();
  private readonly pick = signal(readProject());
  protected readonly projects = computed((): SelectOption[] => {
    const g = this.graph();
    const ids = [...new Set(g.records.map((r) => r.repo))];
    const named = g.repos.map((r) => r.id).filter((id) => ids.includes(id));
    const each = [...named, ...ids.filter((id) => !named.includes(id))].map((id) => {
      const r = repoMark(g.repos, id);
      return { value: id, label: r.mark === r.name ? r.name : `${r.mark} ${r.name}` };
    });
    // F-201-T03: every project together, first in the picker; the first project stays the default.
    return each.length > 1 ? [{ value: ALL_PROJECTS, label: this.t().blAllProjects }, ...each] : each;
  });
  protected readonly all = computed(() => this.project() === ALL_PROJECTS);
  protected readonly project = computed(() => {
    const ids = this.projects().map((p) => p.value);
    const own = ids.filter((id) => id !== ALL_PROJECTS);
    return ids.includes(this.pick()) ? this.pick() : (own[0] ?? '');
  });
  private readonly planned = computed(() => {
    const { nodes } = this.graph();
    const { speed, settings } = this.store.plan(nodes, this.now);
    return forecast(nodes, settings, speed, this.now);
  });
  /** F-258-T10: why no record says when it ends. */
  protected readonly noDate = computed(() => noDateText(this.planned(), this.language.lang()));
  protected readonly rows = computed(() =>
    backlogRows(this.graph().records, this.graph().nodes, this.planned(), this.project()),
  );
  protected readonly open = computed(() => this.rows().filter((r) => !r.done));
  protected readonly done = computed(() => this.rows().filter((r) => r.done));
  /** F-201-T01: at 640 px or less (the Workshop's phone width) the table reflows to the list of disclosures. */
  protected readonly narrow = signal(false);
  protected readonly columns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'order', label: t.colOrder, order: true },
      { id: 'id', label: t.blColId },
      ...(this.all() ? [{ id: 'project', label: t.blProject }] : []),
      { id: 'title', label: t.blColTitle, wrap: true },
      { id: 'kind', label: t.blColKind },
      { id: 'priority', label: t.blColPriority, sortable: true },
      { id: 'status', label: t.blColStatus },
      { id: 'area', label: t.blColArea },
      { id: 'steps', label: t.blColSteps },
      { id: 'percent', label: t.blColPercent, align: 'end', sortable: true },
      { id: 'hours', label: t.blColHours, align: 'end', sortable: true },
      { id: 'ends', label: t.blColEnds, sortable: true },
    ];
  });
  /** F-205-T02: how many records are drawn, the open ones first; more as the reader nears the last. */
  protected readonly size = PAGE;
  protected readonly shown = linkedSignal({ source: () => this.project(), computation: () => PAGE });
  protected readonly shownDone = computed(() => Math.max(0, this.shown() - this.open().length));
  /** Which records are drawn, and how many are in the folded Done section. */
  protected readonly windowText = computed(() => {
    const t = this.t();
    const total = this.open().length + (this.doneOpen() ? this.done().length : 0);
    const n = Math.min(this.shown(), total);
    const words = { range: t.blWindowPos, some: t.blWindowPos, folded: t.wgWindowFolded };
    return windowLine(words, { from: 1, to: n, n, total }, this.rows().length);
  });
  /** A table that is made anew, after a phone's width say, starts unsorted. */
  protected readonly sort = linkedSignal<boolean, TableSort | null>({
    source: () => !this.narrow() && this.open().length > 0,
    computation: () => null,
  });
  protected readonly doneSort = linkedSignal<boolean, TableSort | null>({
    source: () => !this.narrow() && this.done().length > 0,
    computation: () => null,
  });
  protected readonly openTable = computed(() => this.sorted(this.open(), this.sort()));
  protected readonly doneTable = computed(() => this.sorted(this.done(), this.doneSort()));
  /** A table sorts only the rows it has, so all are sorted here, by the same numbers, before the first are drawn. */
  private sorted(rows: readonly BacklogRow[], sort: TableSort | null): TableRow[] {
    const all = this.table(rows);
    if (!sort) return all;
    const by = (r: TableRow) => Number(r.sort?.[sort.column]) * (sort.direction === 'ascending' ? 1 : -1);
    return all.sort((a, b) => by(a) - by(b));
  }
  /** F-205-T01: the Done section, the table's open record, and on a phone each open one. */
  protected readonly doneOpen = signal(false);
  protected readonly opened = linkedSignal<string, { rowId: string; columnId: string | null } | null>({
    source: () => this.project(),
    computation: () => null,
  });
  protected readonly opens = signal<ReadonlySet<string>>(new Set());
  protected setOpen(id: string, open: boolean): void {
    this.opens.update((s) => new Set(open ? [...s, id] : [...s].filter((x) => x !== id)));
  }
  foldAll(fold: boolean): void {
    this.doneOpen.set(!fold);
    this.opens.set(new Set(fold ? [] : this.rows().map((r) => r.id)));
    if (fold) this.opened.set(null);
  }
  private readonly byId = computed(() => new Map(this.rows().map((r) => [r.id, r])));

  constructor() {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const update = () => this.narrow.set(media.matches);
    update();
    media.addEventListener('change', update);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', update));
  }

  protected pickProject(value: string): void {
    this.pick.set(value);
    try {
      localStorage.setItem(PROJECT_KEY, value);
    } catch {
      // storage unavailable: the pick still works for this visit
    }
  }

  protected record(id: string): BacklogRow | undefined {
    return this.byId().get(id);
  }
  private table(rows: readonly BacklogRow[]): TableRow[] {
    const t = this.t();
    const lang = this.language.lang();
    const words: Omit<BacklogWords, 'mark' | 'project'> = {
      alsoIn: t.blAlsoIn,
      feature: t.blKindFeature,
      bug: t.blKindBug,
      status: this.statusWords(),
      steps: t.blSteps,
      hoursLeft: t.blHours,
      atLeast: t.wgAtLeast,
      none: '–',
      date: (ms) => formatDate(isoDay(ms), lang).short,
    };
    return rows.map((r, i) => ({
      id: r.id,
      cells: (({ mark, name }) => ({ order: String(i + 1), ...backlogCells(r, { ...words, mark, project: name }) }))(
        repoMark(this.graph().repos, r.repo),
      ),
      sort: backlogSort(r, i + 1),
      expandable: r.stepIds.length > 0,
    }));
  }
  private readonly nodes = computed(() => new Map(this.graph().nodes.map((n) => [n.id, n])));

  protected stepsText(r: BacklogRow): string {
    return this.t().blSteps.replace('{done}', String(r.stepsDone)).replace('{total}', String(r.steps));
  }
  protected meterLabel(r: BacklogRow): string {
    return this.t().blMeter.replace('{id}', r.recordId);
  }
  private statusWords(): Record<string, string> {
    const t = this.t();
    return { Open: t.blStatusOpen, Blocked: t.blStatusBlocked, Closed: t.blStatusClosed, Verified: t.blStatusVerified };
  }
  private statusWord(status: string): string {
    return this.statusWords()[status] ?? status;
  }
  protected line(r: BacklogRow): string {
    const t = this.t();
    const parts = [
      `${repoMark(this.graph().repos, r.repo).mark} ${r.recordId}`,
      r.title,
      r.kind === 'B' ? t.blKindBug : t.blKindFeature,
      ...(r.priority ? [r.priority] : []),
      this.statusWord(r.status),
      ...(r.area ? [backlogArea(r, { alsoIn: t.blAlsoIn })] : []),
      this.stepsText(r),
    ];
    if (!r.done) parts.push(t.blHoursLeft.replace('{h}', String(Math.round(r.hoursLeft * 10) / 10)));
    if (r.endHigh !== null) {
      const date = formatDate(isoDay(r.endHigh), this.language.lang()).short;
      parts.push(t.blEnds.replace('{date}', (r.atLeast ? t.wgAtLeast + ' ' : '') + date));
    }
    return parts.join(' · ');
  }
  protected card(id: string): StepCardItem | null {
    const n = this.nodes().get(id);
    if (!n) return null;
    const hours = stepHours(n);
    return {
      id: n.id,
      title: n.title,
      area: n.area,
      state: n.state,
      stateWord: stepStateWord(stepState(n), stepStateWords(this.t())),
      ...(hours !== null && n.state !== 'done' ? { meta: `${Math.round(hours * 10) / 10} h` } : {}),
    };
  }
}
