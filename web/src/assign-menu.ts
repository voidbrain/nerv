import { Component, computed, inject, input, signal } from '@angular/core';
import {
  BxButton,
  BxDialog,
  BxInput,
  BxMenu,
  type CalendarStepDrop,
  type MenuItem,
  type MenuPoint,
} from '@voidbrain/bricks/components';
import { dayLabel } from '../../src/dates.ts';
import { SESSION_HOUR, type Forecast } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { assignSlots, slotPlace } from '../../src/river-assign.ts';
import { refName, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

/** The menu's last item: pick any day. */
const A_DAY = 'day';

/**
 * F-181-T15: Assign to… for the river and its plan column: a 🧱 Bricks bx-menu of the next sessions and "A day…" (a
 * bx-dialog with a date), opened by a pool chip's or an Unplanned card's right-click, the context-menu key or Shift+F10;
 * a step dropped on the calendar comes here too. The owner's step is kept in that session (the shared forecast settings,
 * F-170-T10), so the calendar, Planned and the river show the same. A night run's steps are not stored yet: an agent
 * step is not placed, and the line says so.
 */
@Component({
  selector: 'nerv-assign-menu',
  imports: [BxButton, BxDialog, BxInput, BxMenu],
  template: `
    <p class="am-note" data-testid="rv-assign-note" role="status">{{ note() }}</p>
    <bx-menu
      data-testid="rv-assign-menu"
      [items]="items()"
      [point]="point()"
      [label]="t().rpAssignTo"
      [(open)]="menuOpen"
      (chosen)="choose($event)"
    />
    <bx-dialog [open]="dayOpen()" [heading]="t().rpAssignTo" (closed)="dayOpen.set(false)">
      <form class="am-day" (submit)="$event.preventDefault(); assignDay()">
        <bx-input inputId="am-day" type="date" [ariaLabel]="t().rpDay" [min]="today()" [(value)]="day" />
        <bx-button type="submit" size="sm" data-testid="rv-assign-day">{{ t().rpAssign }}</bx-button>
      </form>
    </bx-dialog>
  `,
  styles: `
    /* It sits in the river's toolbar row: only its line takes room, on a row of its own; the menu and the dialog float. */
    :host,
    bx-menu {
      display: contents;
    }
    .am-note {
      flex-basis: 100%;
      margin: 0;
      color: var(--muted);
    }
    .am-note:empty {
      display: none;
    }
    .am-day {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2);
    }
  `,
})
export class AssignMenu {
  readonly forecast = input.required<Forecast>();
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  readonly repos = input<readonly RepoName[]>([]);
  /** Today as YYYY-MM-DD. */
  readonly today = input.required<string>();

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly store = inject(ForecastStore);
  protected readonly note = signal('');
  protected readonly menuOpen = signal(false);
  protected readonly point = signal<MenuPoint | null>(null);
  protected readonly dayOpen = signal(false);
  protected readonly day = signal('');
  /** The step the menu or the day dialog places. */
  private readonly stepId = signal<string | null>(null);

  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private readonly evening = `${String(SESSION_HOUR).padStart(2, '0')}:00`;
  protected readonly items = computed<MenuItem[]>(() => [
    ...assignSlots(this.forecast(), this.today()).map((s) => ({
      value: s.id,
      label: `${dayLabel(s.day, this.language())} ${s.time ?? this.evening}`,
    })),
    { value: A_DAY, label: this.t().rpADay },
  ]);

  /** The owner's step a pool chip (its project name and ID) or a card (its id) names; null for any other step. */
  private ownerStep(id: string): string | null {
    const repos = this.repos();
    const n = this.nodes().find((x) => x.id === id || refName(repos, x.id) === id);
    const owner = !!n && this.forecast().items.some((i) => i.id === n.id && i.lane === 'owner');
    if (!owner) this.note.set(this.t().rpOwnerOnly);
    return owner ? n.id : null;
  }

  /** Assign to… for a step, at a point in the viewport. */
  openAt(id: string, x: number, y: number): void {
    const step = this.ownerStep(id);
    if (!step) return;
    this.stepId.set(step);
    this.point.set({ x, y });
    this.menuOpen.set(true);
  }

  /** A step dropped on the calendar: on a session, kept in it; on a day or a night, kept on that day. */
  drop(e: CalendarStepDrop): void {
    const step = this.ownerStep(e.stepId);
    if (!step) return;
    const slot = e.slot ? slotPlace(this.forecast(), e.slot) : null;
    this.place(step, slot?.day ?? e.date, slot?.time);
  }

  protected choose(value: string): void {
    const step = this.stepId();
    if (!step) return;
    if (value === A_DAY) {
      this.day.set(this.today());
      this.dayOpen.set(true);
      return;
    }
    const slot = slotPlace(this.forecast(), value);
    if (slot) this.place(step, slot.day, slot.time);
  }

  protected assignDay(): void {
    const step = this.stepId();
    if (!step || !/^\d{4}-\d{2}-\d{2}$/.test(this.day())) return;
    this.place(step, this.day());
    this.dayOpen.set(false);
  }

  private place(step: string, day: string, time?: string): void {
    this.store.confirm([step], day, undefined, time);
    this.note.set(
      this.t()
        .rpAssigned.replace('{step}', refName(this.repos(), step))
        .replace('{day}', dayLabel(day, this.language())),
    );
  }
}
