import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  type TemplateRef,
  viewChild,
} from '@angular/core';
import {
  AREA_COLOR_TOKEN,
  BxCalendar,
  BxCard,
  BxDock,
  BxDockPanel,
  BxStepCard,
  BxTag,
  BxToggle,
  type CalendarNightSlot,
  type CalendarSession,
  type CalendarSlotState,
  type CalendarStepDrop,
  type StepCardItem,
  workGraphAreaStyle,
} from '@voidbrain/bricks/components';
import { dayLabel, formatDate } from '../../src/dates.ts';
import { stepHours, type Forecast } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { nightRunSteps, unplannedSteps } from '../../src/river-assign.ts';
import {
  checksDone,
  nightGroup,
  sessionGroup,
  slotFill,
  type GroupStep,
  type StepGroup,
} from '../../src/step-groups.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import { areaOrder, refName, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { DOCK_WORDS } from './dock-words.ts';
import { ForecastStore } from './forecast-store.ts';
import { GroupPanel } from './group-panel.ts';
import { Language } from './language.ts';

type SlotGroup = Extract<StepGroup, { kind: 'session' | 'night' }>;

/** F-261-T02: a batch, a step or a landing opened on the River. */
export interface OpenedPanel {
  readonly id: 'step' | 'batch' | 'train';
  readonly heading: string;
  readonly summary: string;
  readonly body: TemplateRef<unknown>;
  readonly close: () => void;
}

/**
 * F-181-T13: the river's plan column: one 🧱 Bricks bx-calendar in its day-cell look (planner; Week and Month), with
 * Nights and Me toggles (both on), so a night run and an owner session sit side by side in a day; a picked day lists
 * its slots under the calendar, and Planned lists every slot, each kept or planned in words. A slot opens the F-181-T10
 * group panel in the column, and Back returns. F-181-T38 (the approved mock): three 🧱 Bricks bx-cards, the calendar
 * with today picked, Planned (slot cards with their steps as chips) and Unplanned. The cards use Bricks' quiet head and the
 * fitted slot card (F-181-T54, 🧱 Bricks:F-033-T29). F-261-T01: beside the River these are panels of one 🧱 Bricks
 * bx-dock, with Run; the cards are the phone's. F-181-T26: the calendar fixed at the top and only the sections scrolling,
 * the day's zone always there, slots as bx-step-card rows. F-181-T15:
 * Unplanned lists the owner's steps with no kept session and the night-run steps in no night, one line each; a card drags to a day or a session on the
 * calendar, and its right-click, context-menu key or Shift+F10 (a long press on a phone) asks for Assign to….
 */
@Component({
  selector: 'nerv-plan-column',
  imports: [BxCalendar, BxCard, BxDock, BxDockPanel, BxStepCard, BxTag, BxToggle, GroupPanel, NgTemplateOutlet],
  template: `
    <ng-template #slotBody let-v>
      <span class="rp-slot-head"
        ><span class="rp-slot-title">{{ v.title }}</span>&ngsp;<span class="rp-slot-meta">· {{ v.meta }}</span></span
      >
      <span class="rp-chips">
        @for (c of v.chips; track $index) {
          <bx-tag
            >@if (c.area) {
              <span class="rp-chip-area" aria-hidden="true" [style.--rp-area]="c.area"></span>
            }
            @if (c.mark) {
              <span aria-hidden="true">{{ c.mark }}</span>&ngsp;<span class="sr-only">{{ c.project }}</span
              >{{ c.text }}
            } @else {
              {{ c.project + c.text }}
            }</bx-tag
          >
        } @empty {
          <span class="rp-drop">{{ t().rpDrop }}</span>
        }
      </span>
    </ng-template>
    <ng-template #slotCard let-v>
      <bx-step-card
        data-testid="rv-slot"
        size="full"
        [fit]="true"
        [item]="v.item"
        [bodyTemplate]="slotBody"
        [bodyContext]="v"
        (open)="openId.set(v.id)"
        (dragover)="$event.preventDefault()"
        (drop)="dropOn($event, v)"
      />
    </ng-template>
    <ng-template #calendar>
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
        [viewLabels]="viewLabels()"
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
      @if (day() || !docked()) {
        <!-- On a phone the day's zone is always there, today picked on open. In the dock, whose height never changes, it
             comes with the picked day, so Planned has the room, as drawn. -->
        <section class="rp-zone" data-testid="rv-plan-day" aria-labelledby="rp-day">
          @if (day(); as d) {
            <div class="rp-zone-head">
              <h3 class="rp-head" id="rp-day">{{ dayLabel(d) }}</h3>
              <span class="rp-meta">{{ t().rpPickedDay }}</span>
            </div>
            @for (v of daySlots(); track v.id) {
              <ng-container [ngTemplateOutlet]="slotCard" [ngTemplateOutletContext]="{ $implicit: v }" />
            } @empty {
              <p class="rp-none">{{ t().rpNone }}</p>
            }
          } @else {
            <h3 class="rp-head" id="rp-day">{{ t().rpDay }}</h3>
            <p class="rp-none">{{ t().rpPickDay }}</p>
          }
        </section>
      }
    </ng-template>
    <ng-template #planned>
      @for (v of plannedSlots(); track v.id) {
        <ng-container [ngTemplateOutlet]="slotCard" [ngTemplateOutletContext]="{ $implicit: v }" />
      } @empty {
        <p class="rp-none">{{ t().rpNone }}</p>
      }
    </ng-template>
    <ng-template #unplannedSteps>
      @for (s of unplanned(); track s.id) {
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
      <p class="rp-none rp-hint">{{ t().rpUnplannedHint }}</p>
    </ng-template>
    @if (docked()) {
      <!-- F-261-T01 (panels-default-1440.png): one column of panels, 320 px, as tall as the River whatever it holds. -->
      <bx-dock class="rp-dock" storageKey="nerv.river.dock" [label]="words().column" [labels]="words().labels">
        @for (p of opened(); track p.id) {
          <ng-template [bxDockPanel]="p.id" [heading]="p.heading" [summary]="p.summary" closable (closed)="p.close()">
            <ng-container [ngTemplateOutlet]="p.body" />
          </ng-template>
        }
        @if (openGroup(); as g) {
          <ng-template
            bxDockPanel="slot"
            [heading]="g.kind === 'night' ? t().gpNight : t().gpSession"
            [summary]="dayLabel(g.day)"
            closable
            (closed)="openId.set(null)"
          >
            <ng-container [ngTemplateOutlet]="slotGroup" [ngTemplateOutletContext]="{ $implicit: g }" />
          </ng-template>
        }
        <ng-template bxDockPanel="run" [heading]="t().rvRun" [summary]="runSummary()" folded>
          <ng-container [ngTemplateOutlet]="run()" />
        </ng-template>
        <ng-template bxDockPanel="calendar" [heading]="words().calendar" [summary]="dayLabel(day() ?? today())">
          <div class="rp-cal" data-testid="rv-plan-frame"><ng-container [ngTemplateOutlet]="calendar" /></div>
        </ng-template>
        <ng-template bxDockPanel="planned" [heading]="t().rpPlanned" [summary]="slotCount()" fill>
          <div class="rp-list" data-testid="rv-plan-planned"><ng-container [ngTemplateOutlet]="planned" /></div>
        </ng-template>
        <ng-template bxDockPanel="unplanned" [heading]="t().rpUnplanned" [summary]="toPlace()">
          <div class="rp-list" data-testid="rv-plan-unplanned">
            <ng-container [ngTemplateOutlet]="unplannedSteps" />
          </div>
        </ng-template>
      </bx-dock>
    } @else {
      <ng-container [ngTemplateOutlet]="run()" />
      @if (openGroup(); as g) {
        <ng-container [ngTemplateOutlet]="slotGroup" [ngTemplateOutletContext]="{ $implicit: g }" />
      } @else {
        <!-- The approved mock: the calendar's card, with the picked day's slots, stays put while Planned and Unplanned
             scroll under it. -->
        <bx-card class="rp-cal" data-testid="rv-plan-frame"><ng-container [ngTemplateOutlet]="calendar" /></bx-card>
        <!-- A keyboard reaches the scroll area even when nothing inside it takes focus. -->
        <div
          class="rp-scroll"
          data-testid="rv-plan-scroll"
          tabindex="0"
          role="region"
          aria-labelledby="rp-planned rp-unplanned"
        >
          <bx-card data-testid="rv-plan-planned" [quiet]="true" headingId="rp-planned" [heading]="t().rpPlanned">
            <span bx-card-meta class="rp-meta">{{ slotCount() }}</span>
            <ng-container [ngTemplateOutlet]="planned" />
          </bx-card>
          <bx-card data-testid="rv-plan-unplanned" [quiet]="true" headingId="rp-unplanned" [heading]="t().rpUnplanned">
            <span bx-card-meta class="rp-meta">{{ toPlace() }}</span>
            <ng-container [ngTemplateOutlet]="unplannedSteps" />
          </bx-card>
        </div>
      }
    }
    <ng-template #slotGroup let-g>
      <nerv-group-panel
        [group]="g"
        [repos]="repos()"
        [working]="working()"
        [backLabel]="docked() ? null : t().rpBack"
        (stepOpen)="stepOpen.emit($event)"
        (closed)="openId.set(null)"
      />
    </ng-template>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--bx-space-3);
      min-inline-size: 0;
      min-block-size: 0;
    }
    bx-card {
      flex: none;
    }
    /* The River's own row is its height. Bricks' room for the width handle is 2 px more than four queues leave at 1440 px. */
    .rp-dock {
      --bx-dock-height: 100%;
      margin-inline-start: -2px;
    }
    .rp-list {
      display: grid;
      gap: var(--bx-space-2);
    }
    /* 🧱 Bricks' square day takes its width from its height: in this column a day with a night and a session ran into the
       next one. It keeps to its column. */
    .rp-cal ::ng-deep .bx-cal-day {
      box-sizing: border-box;
      inline-size: 100%;
    }
    /* One row with Week | Month in the column's 320 px, as drawn: their letters, and room for a font wider than macOS'. */
    .rp-cal ::ng-deep .bx-cal-head {
      gap: var(--bx-space-1);
    }
    .rp-cal ::ng-deep .bx-cal-btn {
      padding-inline: calc(var(--bx-space-1) * 1.5);
    }
    .rp-toggles {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-1);
      --bx-font-size-md: var(--bx-font-size-xs);
      --bx-space-2: var(--bx-space-1);
    }
    .rp-scroll {
      display: flex;
      flex-direction: column;
      gap: var(--bx-space-3);
      flex: 1 1 auto;
      min-block-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .rp-scroll:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .rp-zone {
      display: grid;
      gap: var(--bx-space-1);
      min-inline-size: 0;
    }
    .rp-zone-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: var(--bx-space-2);
    }
    .rp-head {
      margin: 0;
      font-size: 0.85rem;
    }
    .rp-meta,
    .rp-none,
    .rp-slot-meta,
    .rp-drop {
      color: var(--muted);
    }
    .rp-none {
      margin: 0;
    }
    .rp-meta {
      font-size: 0.75rem;
    }
    .rp-hint {
      font-size: 0.8rem;
    }
    /* A slot card (the mock): its head on one line, its steps as chips under it, or "Drop steps here". */
    .rp-slot-head {
      display: block;
      text-align: start;
    }
    /* The pool's chip in 🧱 Bricks: a square in the area's colour, then the project's icon for its name. */
    .rp-chip-area {
      display: inline-block;
      inline-size: 10px;
      block-size: 10px;
      margin-inline-end: var(--bx-space-1);
      border-radius: 2px;
      background: var(--rp-area);
    }
    .rp-slot-title {
      font-weight: 600;
    }
    .rp-chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-1);
      margin-block-start: var(--bx-space-1);
    }
  `,
})
export class PlanColumn {
  readonly forecast = input.required<Forecast>();
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  readonly repos = input<readonly RepoName[]>([]);
  /** F-181-T21: with a what-if drawn, the steps it puts on another day, each with the day it had (null: in no slot). */
  readonly moves = input<ReadonlyMap<string, string | null>>(new Map());
  readonly working = input<ReadonlyMap<string, WorkingMarker>>(new Map());
  /** Today as YYYY-MM-DD, where the calendar opens. */
  readonly today = input.required<string>();
  /** F-261-T01: beside the River a dock of panels; full screen (a phone's Plan button) one card under the other. */
  readonly docked = input(false);
  /** The Run block, which the River fills, and its one line while its panel is folded. */
  readonly run = input.required<TemplateRef<unknown>>();
  readonly runSummary = input('');
  /** F-261-T02: what the reader opened, each a panel on top of the plan's until it is closed. */
  readonly opened = input<readonly OpenedPanel[]>([]);
  readonly stepOpen = output<string>();
  /** F-181-T15: Assign to… asked for a step, at a point in the viewport. */
  readonly assignMenu = output<{ id: string; x: number; y: number }>();
  /** F-181-T15: a step dropped on the calendar. */
  readonly assignDrop = output<CalendarStepDrop>();

  private readonly dock = viewChild(BxDock);
  /** Unfolds an open panel and brings it to the front: another step or batch was picked while it was there. */
  show(id: OpenedPanel['id']): void {
    this.dock()?.show(id);
  }

  private readonly store = inject(ForecastStore);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly words = computed(() => DOCK_WORDS[this.language()]);
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly nights = signal(true);
  protected readonly me = signal(true);
  /** F-181-T38 (the mock): today is picked on open, not in the dock (F-261-T01); a second click on it clears it. */
  protected readonly day = linkedSignal<string | null>(() => (this.docked() ? null : this.today()));
  protected readonly openId = signal<string | null>(null);

  private readonly byId = computed(() => new Map(this.nodes().map((n) => [n.id, n])));
  private readonly areas = computed(() => areaOrder(this.nodes()));
  private readonly groups = computed<SlotGroup[]>(() => {
    const f = this.forecast();
    const nodes = this.nodes();
    return [...f.sessions.map((s) => sessionGroup(s, nodes)), ...f.nights.map((n) => nightGroup(n, nodes))].sort(
      (a, b) => a.start - b.start,
    );
  });
  /** The slots the toggles show. */
  protected readonly shown = computed(() =>
    this.groups().filter((g) => (g.kind === 'night' ? this.nights() : this.me())),
  );
  protected readonly dayGroups = computed(() => this.shown().filter((g) => g.day === this.day()));
  /** F-181-T15: the owner's steps with no kept session and the night-run steps in no night, as one-line cards. */
  protected readonly unplanned = computed(() => {
    const repos = this.repos();
    const byId = this.byId();
    const nightRun = nightRunSteps(this.nodes(), this.store.batches());
    return unplannedSteps(this.forecast(), this.store.saved().confirmed, nightRun).flatMap((id) => {
      const n = byId.get(id);
      if (!n) return [];
      const hours = stepHours(n);
      const meta = [...(nightRun.has(id) ? [this.t().gpNight] : []), ...(hours === null ? [] : [hours + ' h'])];
      // The block card's one line (ellipsis, the whole text as its title) reads "Alpha:F-001-T02 Title".
      const item: StepCardItem = {
        id: refName(repos, id),
        title: `${refName(repos, id)} ${n.title}`,
        projectMark: repos.find((r) => r.id === n.repo)?.emoji ?? undefined,
        projectLabel: repoMark(repos, n.repo).name,
        ...(meta.length ? { meta: meta.join(' · ') } : {}),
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
  /** F-181-T21: " · was ~Mon 7 Dec" or " · new" on a step the what-if moved; empty on any other. */
  private moved(id: string): string {
    const was = this.moves().get(id);
    if (was === undefined) return '';
    const t = this.t();
    return ' · ' + (was === null ? t.rvWhatIfNew : t.rvWhatIfWas.replace('{day}', dayLabel(was, this.language())));
  }
  private items(g: SlotGroup): string[] {
    return g.steps.map((s) => `${refName(this.repos(), s.id)} · ${s.title}`);
  }
  private slotTime(g: SlotGroup): { start: string; end: string } {
    const clock = (at: number) => formatDate(new Date(at).toISOString(), this.language()).time;
    return { start: clock(g.start), end: clock(g.start + slotFill(g).of * 3_600_000) };
  }
  protected readonly calSessions = computed<CalendarSession[]>(() =>
    this.groups().flatMap((g) =>
      g.kind === 'session'
        ? [
            {
              id: g.id,
              date: g.day,
              time: this.slotTime(g),
              label:
                `${this.t().gpSession} · ${this.t().gpMinutes.replace('{n}', String(g.minutes))}` +
                [...new Set(g.steps.map((s) => this.moved(s.id)))].join(''),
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
              time: this.slotTime(g),
              items: this.items(g),
              hours: g.hours,
              model: g.model,
              state: 'planned' as const,
            },
          ]
        : [],
    ),
  );
  protected readonly slotLabels = computed(() => ({ kept: this.t().rpKept, planned: this.t().rpPlannedSlot }));
  protected readonly viewLabels = computed(() => ({ week: this.t().rvWeek, month: this.t().rvMonth }));
  protected readonly weekdayNames = computed(() => this.t().tlWeekdays.split(','));

  protected dayLabel(day: string): string {
    return dayLabel(day, this.language());
  }
  /**
   * F-181-T38 (the approved mock): a slot as a card: "Night run Mon 7 Dec 23:00 · planned · 1 of 3 h" in Planned,
   * "Night run 23:00–02:00 · …" under the picked day, its steps as chips ("▪ 🅰 F-001-T04 · 1 h"). A night says its
   * runner and model (a runner's own default alone, as the Run block does), a session how many of its checks are done.
   */
  private slotView(g: SlotGroup, withDay: boolean) {
    const t = this.t();
    const lang = this.language();
    const { start, end } = this.slotTime(g);
    const fill = slotFill(g);
    const kind = g.kind === 'session' ? t.gpSession : t.gpNight;
    const title = withDay ? `${kind} ${dayLabel(g.day, lang)} ${start}` : `${kind} ${start}–${end}`;
    const state = this.stateOf(g) === 'kept' ? t.rpKept : t.rpPlannedSlot;
    const length =
      g.kind === 'session'
        ? t.gpMinutes.replace('{n}', String(g.minutes))
        : g.steps.length
          ? t.rpFill.replace('{filled}', String(fill.filled)).replace('{of}', String(fill.of))
          : t.rpFree.replace('{n}', String(fill.of));
    const meta = [state, length, ...(g.kind === 'night' ? this.runsOn(g) : this.checks(g))].join(' · ');
    return {
      id: g.id,
      day: g.day,
      title,
      meta,
      item: { id: title, title: meta } satisfies StepCardItem,
      chips: g.steps.map((s) => this.chip(s)),
    };
  }
  private chip(s: GroupStep) {
    const n = this.byId().get(s.id);
    const name = refName(this.repos(), s.id);
    const id = name.slice(name.indexOf(':') + 1);
    return {
      area: n && AREA_COLOR_TOKEN[workGraphAreaStyle(n.area, this.areas()).colorSlot],
      mark: this.repos().find((r) => r.id === n?.repo)?.emoji,
      project: name.slice(0, name.length - id.length),
      text: `${id}${s.hours === null ? '' : ` · ${s.hours} h`}${this.moved(s.id)}`,
    };
  }
  private runsOn(g: Extract<SlotGroup, { kind: 'night' }>): string[] {
    const runner = this.store.saved().nights?.find((n) => n.queue === g.queue)?.runner;
    return [...(runner ? [runner] : []), ...(g.model === 'default' ? [] : [g.model])];
  }
  private checks(g: Extract<SlotGroup, { kind: 'session' }>): string[] {
    const n = checksDone(g, this.nodes(), this.store.saved());
    return n ? [this.count(this.t().rpChecksDone, n)] : [];
  }
  private count(words: string, n: number): string {
    return words.split('|')[n === 1 ? 0 : 1]!.replace('{n}', String(n));
  }
  protected readonly plannedSlots = computed(() => this.shown().map((g) => this.slotView(g, true)));
  protected readonly daySlots = computed(() => this.dayGroups().map((g) => this.slotView(g, false)));
  protected readonly slotCount = computed(() => this.count(this.t().rpSlots, this.shown().length));
  protected readonly toPlace = computed(() => this.t().rpToPlace.replace('{n}', String(this.unplanned().length)));
  /** F-181-T38: a step dropped on a slot card is kept in that slot, as on the calendar. */
  protected dropOn(e: DragEvent, v: { id: string; day: string }): void {
    const stepId = e.dataTransfer?.getData('text/plain');
    if (!stepId) return;
    e.preventDefault();
    this.assignDrop.emit({ stepId, date: v.day, slot: v.id });
  }
}
