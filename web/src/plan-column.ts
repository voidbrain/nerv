import { Component, computed, inject, input, output, signal } from '@angular/core';
import {
  BxCalendar,
  type CalendarNightSlot,
  type CalendarSession,
  type CalendarSlotState,
} from '@voidbrain/bricks/components';
import { dayLabel, formatDate } from '../../src/dates.ts';
import type { Forecast } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { nightGroup, sessionGroup, type StepGroup } from '../../src/step-groups.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import { refName, type RepoName } from '../../src/workshop-cards.ts';
import { GroupPanel } from './group-panel.ts';
import { Language } from './language.ts';

type SlotGroup = Extract<StepGroup, { kind: 'session' | 'night' }>;

/**
 * F-181-T13: the river's plan column: one 🧱 Bricks bx-calendar in its day-cell look (planner; Week and Month), with
 * Nights and Me toggles (both on), so a night run and an owner session sit side by side in a day; a picked day lists
 * its slots under the calendar, and Planned lists every slot, each kept or planned in words on one line. A slot opens
 * the F-181-T10 group panel in the column, and Back returns.
 */
@Component({
  selector: 'nerv-plan-column',
  imports: [BxCalendar, GroupPanel],
  template: `
    @if (openGroup(); as g) {
      <nerv-group-panel
        [group]="g"
        [repos]="repos()"
        [working]="working()"
        [closeLabel]="t().rpBack"
        (stepOpen)="stepOpen.emit($event)"
        (closed)="openId.set(null)"
      />
    } @else {
      <div class="rp-toggles" role="group" [attr.aria-label]="t().rpShow">
        <button
          type="button"
          class="rp-toggle"
          data-testid="rv-plan-show-nights"
          [attr.aria-pressed]="nights()"
          (click)="nights.set(!nights())"
        >
          {{ t().rpNights }}
        </button>
        <button
          type="button"
          class="rp-toggle"
          data-testid="rv-plan-show-me"
          [attr.aria-pressed]="me()"
          (click)="me.set(!me())"
        >
          {{ t().rpMe }}
        </button>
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
        [(selectedDay)]="day"
        (sessionSelect)="openId.set($event.id)"
        (nightSelect)="openId.set($event.id)"
      />
      @if (day(); as d) {
        <section class="rp-zone" data-testid="rv-plan-day" [attr.aria-labelledby]="'rp-day-' + d">
          <h3 class="rp-head" [id]="'rp-day-' + d">{{ dayLabel(d) }}</h3>
          @for (g of dayGroups(); track g.id) {
            <button type="button" class="rp-slot" data-testid="rv-slot" [title]="slotText(g)" (click)="openId.set(g.id)">
              <span class="rp-slot-text">{{ slotText(g) }}</span>
            </button>
          } @empty {
            <p class="rp-none">{{ t().rpNone }}</p>
          }
        </section>
      }
      <section class="rp-zone" data-testid="rv-plan-planned" aria-labelledby="rp-planned">
        <h3 class="rp-head" id="rp-planned">{{ t().rpPlanned }}</h3>
        @for (g of shown(); track g.id) {
          <button type="button" class="rp-slot" data-testid="rv-slot" [title]="slotText(g)" (click)="openId.set(g.id)">
            <span class="rp-slot-text">{{ slotText(g) }}</span>
          </button>
        } @empty {
          <p class="rp-none">{{ t().rpNone }}</p>
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: grid;
      align-content: start;
      gap: 0.75rem;
      min-inline-size: 0;
    }
    .rp-toggles {
      display: flex;
      gap: 0.5rem;
    }
    .rp-toggle,
    .rp-slot {
      min-block-size: 36px;
      padding: 0 0.75rem;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
      cursor: pointer;
    }
    .rp-toggle[aria-pressed='true'] {
      border-color: var(--accent);
      color: var(--accent);
    }
    .rp-toggle:focus-visible,
    .rp-slot:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .rp-zone {
      display: grid;
      gap: 0.375rem;
      min-inline-size: 0;
    }
    .rp-head {
      margin: 0;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .rp-slot {
      display: flex;
      min-inline-size: 0;
      text-align: start;
    }
    /* No line breaks: one line, an ellipsis, the full text as the title. */
    .rp-slot-text {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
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
  readonly stepOpen = output<string>();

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
  /** "Night run · Thu 11 Dec 23:00 · 3 h · planned". */
  protected slotText(g: SlotGroup): string {
    const t = this.t();
    const at = formatDate(new Date(g.start).toISOString(), this.language());
    const length = g.kind === 'session' ? t.gpMinutes.replace('{n}', String(g.minutes)) : `${g.hours} h`;
    const state = this.stateOf(g) === 'kept' ? t.rpKept : t.rpPlannedSlot;
    return `${g.kind === 'session' ? t.gpSession : t.gpNight} · ${at.short} ${at.time} · ${length} · ${state}`;
  }
}
