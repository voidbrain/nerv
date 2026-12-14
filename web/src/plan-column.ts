import { Component, computed, inject, input, model, output, signal } from '@angular/core';
import {
  BxCalendar,
  BxIconButton,
  BxStepCard,
  BxToggle,
  type CalendarNightSlot,
  type CalendarSession,
  type CalendarSlotState,
  type CalendarStepDrop,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import { dayLabel, formatDate } from '../../src/dates.ts';
import { stepHours, type Forecast } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { unplannedSteps } from '../../src/river-assign.ts';
import { nightGroup, sessionGroup, type StepGroup } from '../../src/step-groups.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import { refName, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { GroupPanel } from './group-panel.ts';
import { Language } from './language.ts';

type SlotGroup = Extract<StepGroup, { kind: 'session' | 'night' }>;

/**
 * F-181-T13: the river's plan column: one 🧱 Bricks bx-calendar in its day-cell look (planner; Week and Month), with
 * Nights and Me toggles (both on), so a night run and an owner session sit side by side in a day; a picked day lists
 * its slots under the calendar, and Planned lists every slot, each kept or planned in words. A slot opens the F-181-T10
 * group panel in the column, and Back returns. F-181-T26: framed like the batch panel, the calendar fixed at the top and
 * only the sections scrolling, the day's zone always there, slots as bx-step-card rows, a widen toggle. F-181-T15:
 * Unplanned lists the owner's steps with no kept session, one line each; a card drags to a day or a session on the
 * calendar, and its right-click, context-menu key or Shift+F10 (a long press on a phone) asks for Assign to….
 */
@Component({
  selector: 'nerv-plan-column',
  imports: [BxCalendar, BxIconButton, BxStepCard, BxToggle, GroupPanel],
  template: `
    @if (openGroup(); as g) {
      <nerv-group-panel
        [group]="g"
        [repos]="repos()"
        [working]="working()"
        [backLabel]="t().rpBack"
        (stepOpen)="stepOpen.emit($event)"
        (closed)="openId.set(null)"
      />
    } @else {
      <section class="rp-frame" data-testid="rv-plan-frame" aria-labelledby="rp-title">
        <div class="rp-top">
          <h2 class="rp-title" id="rp-title">{{ t().rpPlan }}</h2>
          @if (canWiden()) {
            <bx-icon-button
              data-testid="rv-plan-wide"
              kind="toggle"
              size="sm"
              [icon]="wide() ? 'chevron-right' : 'chevron-left'"
              [label]="t().rpWiden"
              [(on)]="wide"
            />
          }
        </div>
        <bx-calendar
          [label]="t().rpCalendar"
          [anchorDate]="today()"
          [planner]="true"
          [showNights]="nights()"
          [showSessions]="me()"
          [sessions]="calSessions()"
          [nightSlots]="calNights()"
          [slotLabels]="slotLabels()"
          [weekdayNames]="weekdayNames()"
          [showLabel]="false"
          [dayMarks]="false"
          weekFrom="anchor"
          [legend]="t().rpLegend"
          [(selectedDay)]="day"
          (sessionSelect)="openId.set($event.id)"
          (nightSelect)="openId.set($event.id)"
          (stepDrop)="assignDrop.emit($event)"
        >
          <!-- The mock: Nights and Me at the far end of the calendar's Week | Month row (🧱 Bricks 0.33.0). -->
          <div bx-calendar-tools class="rp-toggles" role="group" [attr.aria-label]="t().rpShow">
            <bx-toggle data-testid="rv-plan-show-nights" [checked]="nights()" (checkedChange)="nights.set($event)">{{
              t().rpNights
            }}</bx-toggle>
            <bx-toggle data-testid="rv-plan-show-me" [checked]="me()" (checkedChange)="me.set($event)">{{
              t().rpMe
            }}</bx-toggle>
          </div>
        </bx-calendar>
        <!-- Only the sections scroll; the day's zone is always there, so picking a day moves nothing. -->
        <div class="rp-scroll" data-testid="rv-plan-scroll">
          <section class="rp-zone" data-testid="rv-plan-day" aria-labelledby="rp-day">
            @if (day(); as d) {
              <h3 class="rp-head" id="rp-day">{{ dayLabel(d) }}</h3>
              @for (g of dayGroups(); track g.id) {
                <bx-step-card data-testid="rv-slot" size="row" [item]="slotItem(g)" (open)="openId.set(g.id)" />
              } @empty {
                <p class="rp-none">{{ t().rpNone }}</p>
              }
            } @else {
              <h3 class="rp-head" id="rp-day">{{ t().rpDay }}</h3>
              <p class="rp-none">{{ t().rpPickDay }}</p>
            }
          </section>
          <section class="rp-zone" data-testid="rv-plan-planned" aria-labelledby="rp-planned">
            <h3 class="rp-head" id="rp-planned">{{ t().rpPlanned }}</h3>
            @for (g of shown(); track g.id) {
              <bx-step-card data-testid="rv-slot" size="row" [item]="slotItem(g)" (open)="openId.set(g.id)" />
            } @empty {
              <p class="rp-none">{{ t().rpNone }}</p>
            }
          </section>
          <section class="rp-zone" data-testid="rv-plan-unplanned" aria-labelledby="rp-unplanned">
            <h3 class="rp-head" id="rp-unplanned">{{ t().rpUnplanned }}</h3>
            @for (s of unplanned(); track s.id; let first = $first) {
              @if (first) {
                <p class="rp-none">{{ t().rpUnplannedHint }}</p>
              }
              <bx-step-card
                data-testid="rv-unplanned"
                size="block"
                [draggable]="true"
                [item]="s.item"
                (open)="stepOpen.emit(s.id)"
                (cardDragStart)="drag($event, s.id)"
                (contextmenu)="menuAt($event, s.id)"
                (cardKey)="menuKey($event, s.id)"
              />
            } @empty {
              <p class="rp-none">{{ t().rpNothingToPlace }}</p>
            }
          </section>
        </div>
      </section>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      min-block-size: 0;
    }
    /* The batch panel's frame (bx-group-panel's border, radius and padding), on the workspace tokens. */
    .rp-frame {
      display: flex;
      flex-direction: column;
      gap: var(--bx-space-3);
      min-block-size: 0;
      box-sizing: border-box;
      padding: var(--bx-space-3);
      border: var(--bx-line-width) solid var(--border);
      border-radius: var(--bx-radius);
      background: var(--panel);
    }
    .rp-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--bx-space-2);
    }
    .rp-title {
      margin: 0;
      font-size: var(--bx-font-size-lg);
    }
    .rp-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-3);
    }
    .rp-scroll {
      display: grid;
      align-content: start;
      gap: var(--bx-space-3);
      flex: 1 1 auto;
      min-block-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .rp-zone {
      display: grid;
      gap: var(--bx-space-1);
      min-inline-size: 0;
    }
    .rp-head {
      margin: 0;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .rp-none {
      margin: 0;
      color: var(--muted);
    }
  `,
})
export class PlanColumn {
  readonly forecast = input.required<Forecast>();
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  readonly repos = input<readonly RepoName[]>([]);
  readonly working = input<ReadonlyMap<string, WorkingMarker>>(new Map());
  /** Today as YYYY-MM-DD, where the calendar opens. */
  readonly today = input.required<string>();
  /** The night runs' model, shown on their chips. */
  readonly model = input('');
  /** F-181-T26: beside the river the column can widen; full screen it cannot. */
  readonly canWiden = input(false);
  /** F-181-T26: the column widened (the river keeps it on this device). */
  readonly wide = model(false);
  readonly stepOpen = output<string>();
  /** F-181-T15: Assign to… asked for a step, at a point in the viewport. */
  readonly assignMenu = output<{ id: string; x: number; y: number }>();
  /** F-181-T15: a step dropped on the calendar. */
  readonly assignDrop = output<CalendarStepDrop>();

  private readonly store = inject(ForecastStore);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly nights = signal(true);
  protected readonly me = signal(true);
  protected readonly day = signal<string | null>(null);
  protected readonly openId = signal<string | null>(null);

  private readonly groups = computed<SlotGroup[]>(() => {
    const f = this.forecast();
    const nodes = this.nodes();
    return [...f.sessions.map((s) => sessionGroup(s, nodes)), ...f.nights.map((n) => nightGroup(n, nodes))]
      .filter((g): g is SlotGroup => g.kind !== 'batch')
      .sort((a, b) => a.start - b.start);
  });
  /** The slots the toggles show. */
  protected readonly shown = computed(() =>
    this.groups().filter((g) => (g.kind === 'night' ? this.nights() : this.me())),
  );
  protected readonly dayGroups = computed(() => this.shown().filter((g) => g.day === this.day()));
  /** F-181-T15: the owner's steps with no kept session, as one-line cards. */
  protected readonly unplanned = computed(() => {
    const repos = this.repos();
    const byId = new Map(this.nodes().map((n) => [n.id, n]));
    return unplannedSteps(this.forecast(), this.store.saved().confirmed).flatMap((id) => {
      const n = byId.get(id);
      if (!n) return [];
      const hours = stepHours(n);
      // The block card's one line (ellipsis, the whole text as its title) reads "Alpha:F-001-T02 Title".
      const item: StepCardItem = {
        id: refName(repos, id),
        title: `${refName(repos, id)} ${n.title}`,
        projectMark: repos.find((r) => r.id === n.repo)?.emoji ?? undefined,
        projectLabel: repoMark(repos, n.repo).name,
        ...(hours === null ? {} : { meta: hours + ' h' }),
      };
      return [{ id, item }];
    });
  });
  protected drag(e: DragEvent, id: string): void {
    e.dataTransfer?.setData('text/plain', id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  protected menuAt(e: MouseEvent, id: string): void {
    e.preventDefault();
    this.assignMenu.emit({ id, x: e.clientX, y: e.clientY });
  }
  protected menuKey(e: KeyboardEvent, id: string): void {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    e.preventDefault();
    const box = (e.target as HTMLElement).getBoundingClientRect();
    this.assignMenu.emit({ id, x: box.left, y: box.bottom });
  }
  protected readonly openGroup = computed(() => this.groups().find((g) => g.id === this.openId()) ?? null);

  private stateOf(g: SlotGroup): CalendarSlotState {
    return g.kind === 'session' && g.kept ? 'kept' : 'planned';
  }
  private items(g: SlotGroup): string[] {
    return g.steps.map((s) => `${refName(this.repos(), s.id)} · ${s.title}`);
  }
  protected readonly calSessions = computed<CalendarSession[]>(() =>
    this.groups().flatMap((g) =>
      g.kind === 'session'
        ? [
            {
              id: g.id,
              date: g.day,
              label: `${this.t().gpSession} · ${this.t().gpMinutes.replace('{n}', String(g.minutes))}`,
              items: this.items(g),
              state: this.stateOf(g),
            },
          ]
        : [],
    ),
  );
  protected readonly calNights = computed<CalendarNightSlot[]>(() =>
    this.groups().flatMap((g) =>
      g.kind === 'night'
        ? [
            {
              id: g.id,
              date: g.day,
              items: this.items(g),
              hours: g.hours,
              model: this.model(),
              state: 'planned' as const,
            },
          ]
        : [],
    ),
  );
  protected readonly slotLabels = computed(() => ({ kept: this.t().rpKept, planned: this.t().rpPlannedSlot }));
  protected readonly weekdayNames = computed(() => this.t().tlWeekdays.split(','));

  protected dayLabel(day: string): string {
    return dayLabel(day, this.language());
  }
  /** F-181-T26: a slot as a step-card row: "Thu 11 Dec 23:00", "Night run", "3 h · planned", whole and wrapped. */
  protected slotItem(g: SlotGroup): StepCardItem {
    const t = this.t();
    const at = formatDate(new Date(g.start).toISOString(), this.language());
    const length = g.kind === 'session' ? t.gpMinutes.replace('{n}', String(g.minutes)) : `${g.hours} h`;
    const state = this.stateOf(g) === 'kept' ? t.rpKept : t.rpPlannedSlot;
    return {
      id: `${at.short} ${at.time}`,
      title: g.kind === 'session' ? t.gpSession : t.gpNight,
      meta: `${length} · ${state}`,
    };
  }
}
