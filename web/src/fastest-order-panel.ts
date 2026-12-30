import { Component, computed, inject, input, signal } from '@angular/core';
import { BxDataTable, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { formatDate } from '../../src/dates.ts';
import {
  daysGained,
  fastestOrder,
  goalDaysGained,
  placeByPositions,
  type FastestGoal,
} from '../../src/fastest-order.ts';
import { forecast, type ForecastSettings, type Speed } from '../../src/forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from '../../src/live-index.ts';
import { Language } from './language.ts';
import { noDateText } from './measured-words.ts';
import { PositionsDraft } from './positions-draft.ts';

/**
 * F-170-T20: the Timeline's Fastest order. For a goal the owner picks (everything, the Workshop's goal or one area) it
 * proposes the positions that end it soonest, saves them as the Workshop's positions draft and shows the days each
 * area gains; Confirm sends the same reorder proposal as Commit positions, Discard drops the draft. Never the default.
 */
@Component({
  selector: 'nerv-fastest-order',
  imports: [BxDataTable],
  template: `
    <!-- Drawn in bx-gantt's bar (bx-gantt-actions): its controls beside the zoom, the result on its own line. -->
    <span class="ff-bar" role="group" data-testid="tl-sec-fastest" [attr.aria-label]="t().ffTitle">
      <label
        >{{ t().ffGoal }}
        <select data-testid="ff-goal" [value]="goalKey()" (change)="goalKey.set($any($event.target).value)">
          <option value="all">{{ t().ffAll }}</option>
          @if (goal(); as g) {
            <option [value]="'record:' + g.target">{{ t().ffWorkshopGoal }} {{ g.title }}</option>
          }
          @for (a of areas(); track a) {
            <option [value]="'area:' + a">{{ t().ffArea }} {{ a }}</option>
          }
        </select></label
      >
      <label
        ><input type="checkbox" data-testid="ff-move-areas" [checked]="moveAreas()" (change)="moveAreas.set(!moveAreas())" />
        {{ t().ffMoveAreas }}</label
      >
      <button type="button" class="ff-btn" data-testid="ff-run" [disabled]="positions.busy()" (click)="propose()">
        {{ t().ffRun }}
      </button>
      @if (gains()) {
        <button type="button" class="ff-btn" data-testid="ff-confirm" [disabled]="positions.busy()" (click)="confirm()">
          {{ t().ffConfirm }}
        </button>
        <button type="button" class="ff-btn" data-testid="ff-discard" [disabled]="positions.busy()" (click)="discard()">
          {{ t().ffDiscard }}
        </button>
      }
    </span>
    <div class="ff-result">
      <p class="ff-meta" role="status" data-testid="ff-status">{{ status() }}</p>
      @if (!noDate() && gains(); as g) {
        <bx-data-table data-testid="ff-gains" [label]="t().ffGains" [columns]="columns()" [rows]="g" />
      }
      @for (url of positions.prUrls(); track url) {
        <p><a [href]="url" target="_blank" rel="noopener" data-testid="ff-pr">{{ t().liOrderPr }}</a></p>
      }
    </div>
  `,
  styles: `
    /* In the Gantt's bar: the controls flow with its groups; the status and the days gained take a line of their own. */
    :host {
      display: contents;
    }
    .ff-bar {
      display: inline-flex;
      gap: var(--bx-space-2);
      align-items: center;
      flex-wrap: wrap;
    }
    .ff-result {
      flex: 1 1 100%;
    }
    .ff-meta {
      color: var(--muted);
      margin: 0;
    }
    .ff-meta:empty {
      display: none;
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
    .ff-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .ff-btn:hover,
    .ff-btn:focus-visible {
      border-color: var(--accent);
    }
    bx-data-table {
      display: block;
      position: relative;
      margin-bottom: 8px;
      --bx-data-table-padding: 4px 8px;
    }
  `,
})
export class FastestOrderPanel {
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  readonly settings = input.required<ForecastSettings>();
  readonly speed = input.required<Speed>();
  readonly goal = input<WorkGraphGoal | null>(null);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly positions = inject(PositionsDraft);
  private readonly now = Date.now();
  protected readonly goalKey = signal('all');
  protected readonly moveAreas = signal(false);
  private readonly proposed = signal<{
    gains: ReturnType<typeof daysGained>;
    goalDays: number;
    pinned: string[];
  } | null>(null);
  private readonly failure = signal('');
  /** F-258-T10: why the days gained are not said. */
  protected readonly noDate = computed(() => noDateText(this.before(), this.lang.lang() === 'it' ? 'it' : 'en'));
  private readonly before = computed(() => forecast([], this.settings(), this.speed(), this.now));

  protected readonly areas = computed(() =>
    [
      ...new Set(
        this.nodes()
          .filter((n) => n.kind === 'step' && n.state !== 'done')
          .map((n) => `${n.repo}:${n.area}`),
      ),
    ].sort(),
  );

  protected readonly columns = computed((): TableColumn[] => {
    const t = this.t();
    return [
      { id: 'area', label: t.ffColArea },
      { id: 'before', label: t.ffColBefore },
      { id: 'after', label: t.ffColAfter },
      { id: 'days', label: t.ffColDays },
    ];
  });

  protected readonly gains = computed((): TableRow[] | null => {
    const p = this.proposed();
    if (!p || !this.positions.draft()) return null;
    const t = this.t();
    return p.gains.map((g) => ({
      id: g.area,
      cells: {
        area: g.area,
        before: this.day(g.before),
        after: this.day(g.after),
        days: g.days > 0 ? `${g.days} ${t.ffSooner}` : g.days < 0 ? `${-g.days} ${t.ffLater}` : t.ffSame,
      },
    }));
  });

  protected readonly status = computed(() => {
    const t = this.t();
    if (this.failure()) return this.failure();
    const state = this.positions.state();
    if (state === 'saving') return t.liOrderSaving;
    if (state === 'waiting') return t.liOrderWaiting;
    if (state === 'error') return this.positions.message();
    const p = this.proposed();
    if (!p || !this.positions.draft()) return t.ffHint;
    const draft = this.noDate()
      ? t.ffDraftNoDate.replace('{why}', this.noDate())
      : t.ffDraft.replace('{days}', String(p.goalDays));
    return p.pinned.length
      ? `${draft} ${t.ffPins.replace('{steps}', p.pinned.map((id) => id.slice(id.indexOf(':') + 1)).join(', '))}`
      : draft;
  });

  protected async propose(): Promise<void> {
    this.failure.set('');
    if (!(await this.positions.ready())) return this.failure.set(this.t().ffNoPositions);
    const key = this.goalKey();
    const goal: FastestGoal =
      key === 'all'
        ? { kind: 'all' }
        : key.startsWith('area:')
          ? { kind: 'area', ref: key.slice(5) }
          : { kind: 'record', ref: key.slice(7) };
    const nodes = this.nodes();
    const was = { positions: this.positions.positions(), areaOrder: this.positions.areaOrder() };
    const next = fastestOrder(nodes, was.positions, was.areaOrder, goal, this.moveAreas());
    const before = forecast(
      placeByPositions(nodes, was.positions, was.areaOrder),
      this.settings(),
      this.speed(),
      this.now,
    );
    const after = forecast(
      placeByPositions(nodes, next.positions, next.areaOrder),
      this.settings(),
      this.speed(),
      this.now,
    );
    const goalDays = goalDaysGained(nodes, goal, before, after);
    await this.positions.save(next);
    this.proposed.set({ gains: daysGained(before, after), goalDays, pinned: next.pinned });
  }

  protected async confirm(): Promise<void> {
    await this.positions.commit();
    this.proposed.set(null);
  }

  protected async discard(): Promise<void> {
    await this.positions.drop();
    this.proposed.set(null);
  }

  private day(iso: string): string {
    return formatDate(iso, this.lang.lang() === 'it' ? 'it' : 'en').short;
  }
}
