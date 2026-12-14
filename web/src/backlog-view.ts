import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import {
  BxDisclosure,
  BxMeter,
  BxSelect,
  BxStepCard,
  type SelectOption,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import { BxDataTable, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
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
import { forecast, forecastSettings, isoDay, measuredSpeed, stepHours } from '../../src/forecast.ts';
import type { WorkGraphData } from '../../src/live-index.ts';
import { stepState, stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { repoMark } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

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
  imports: [BxDataTable, BxDisclosure, BxMeter, BxSelect, BxStepCard, NgTemplateOutlet],
  template: `
    <section class="bl-view" data-testid="wg-backlog" [attr.aria-label]="t().wgViewBacklog">
      <div class="bl-head">
        <label for="bl-project">{{ t().blProject }}</label>
        <bx-select
          data-testid="bl-project"
          selectId="bl-project"
          [options]="projects()"
          [value]="project()"
          (valueChange)="pick.set($event)"
        />
      </div>
      <p class="bl-what">{{ all() ? t().blWhatAll : t().blWhat }}</p>
      @if (!narrow() && (open().length || done().length)) {
        @if (open().length) {
          <bx-data-table
            data-testid="bl-table"
            [label]="all() ? t().blAllProjects : t().blTable"
            [columns]="columns()"
            [rows]="openTable()"
            [rowPanel]="panel"
          />
        }
        @if (done().length) {
          <div class="bl-done" data-testid="bl-done">
            <bx-disclosure [summary]="t().blDone + ' (' + done().length + ')'">
              <bx-data-table
                data-testid="bl-done-table"
                [label]="t().blDone"
                [columns]="columns()"
                [rows]="doneTable()"
                [rowPanel]="panel"
              />
            </bx-disclosure>
          </div>
        }
      } @else if (open().length || done().length) {
        <ol class="bl-list">
          @for (r of open(); track r.id) {
            <li data-testid="bl-record" [attr.data-record]="r.id">
              <ng-container *ngTemplateOutlet="row; context: { $implicit: r }" />
            </li>
          }
        </ol>
        @if (done().length) {
          <div class="bl-done" data-testid="bl-done">
            <bx-disclosure [summary]="t().blDone + ' (' + done().length + ')'">
              <ol class="bl-list">
                @for (r of done(); track r.id) {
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
      <ng-template #row let-r>
        <bx-disclosure [summary]="line(r)">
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
      display: grid;
      gap: 0.5rem;
      padding: 0.5rem;
      font-size: 0.85rem;
      color: var(--text);
      /* The Bricks parts read the Bricks tokens: map them to the workspace's, as the Timeline and the river do. */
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
      --bx-disclosure-fg: var(--text);
      --bx-focus: var(--accent);
      --bx-data-table-bg: var(--panel2);
      --bx-data-table-fg: var(--text);
      --bx-data-table-border: var(--border);
      --bx-data-table-header-fg: var(--muted);
      --bx-data-table-sort: var(--accent);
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
  protected readonly pick = signal('');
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
  private readonly rows = computed(() => {
    const g = this.graph();
    const speed = measuredSpeed(
      g.nodes,
      this.now,
      this.store.queuesRan(),
      this.store.landingHours(),
      this.store.landingRepos(),
    );
    const f = forecast(g.nodes, forecastSettings(speed, this.store.saved()), speed, this.now);
    return backlogRows(g.records, g.nodes, f, this.project());
  });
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
  protected readonly openTable = computed(() => this.table(this.open()));
  protected readonly doneTable = computed(() => this.table(this.done()));
  private readonly byId = computed(() => new Map(this.rows().map((r) => [r.id, r])));

  constructor() {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const update = () => this.narrow.set(media.matches);
    update();
    media.addEventListener('change', update);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', update));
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
