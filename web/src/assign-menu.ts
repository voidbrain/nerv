import { Component, computed, inject, input, signal } from '@angular/core';
import {
  BxButton,
  BxDialog,
  BxDraftBar,
  BxInput,
  BxMenu,
  type CalendarStepDrop,
  type MenuItem,
  type MenuPoint,
} from '@voidbrain/bricks/components';
import { dayLabel, formatDate } from '../../src/dates.ts';
import { isoDay, SESSION_HOUR, type Forecast } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { assignSlots, nightChoices, nightStart, slotPlace } from '../../src/river-assign.ts';
import { queueLetter } from '../../src/queue-runs.ts';
import { refName, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

/** The menu's last item: pick any day. */
const A_DAY = 'day';
/** F-170-T15: Run at night in queue N ("night:N"), Not at night ("unnight:N"). */
const NIGHT = /^(un)?night:(\d)$/;

/**
 * F-181-T15: Assign to… for the river and its plan column: a 🧱 Bricks bx-menu of the next sessions and "A day…" (a
 * bx-dialog with a date), opened by a pool chip's or an Unplanned card's right-click, the context-menu key or Shift+F10;
 * a step dropped on the calendar comes here too. The owner's step is kept in that session (the shared forecast settings,
 * F-170-T10), so the calendar, Planned and the river show the same. F-170-T15 (owner 2026-12-13): an agent step's
 * menu offers Run at night in each night queue, which adds it to that queue's draft (its line says the night it goes
 * to, "→ Mon 23:00"), or Not at night, which takes it out; each draft has a 🧱 Bricks bx-draft-bar whose Confirm batch
 * freezes it, and only then does it run.
 */
@Component({
  selector: 'nerv-assign-menu',
  imports: [BxButton, BxDialog, BxDraftBar, BxInput, BxMenu],
  template: `
    <p class="am-note" data-testid="rv-assign-note" role="status">{{ shownNote() }}</p>
    @for (d of drafts(); track d.queue) {
      <bx-draft-bar
        class="am-draft"
        [compact]="true"
        [hasDraft]="true"
        [draftText]="d.text"
        [commitLabel]="t().rpConfirmBatch"
        [dropLabel]="t().rpDropDraft"
        barTestId="rv-night-draft"
        commitTestId="rv-night-confirm"
        dropTestId="rv-night-drop"
        (commit)="store.confirmNight(d.queue)"
        (dropDraft)="dropDraft(d.queue)"
      />
    }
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
    .am-draft {
      flex-basis: 100%;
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
  protected readonly store = inject(ForecastStore);
  protected readonly note = signal('');
  /** F-170-T15: the step last put in a night draft; its line says the night it goes to, once the forecast has it. */
  private readonly toNight = signal<string | null>(null);
  protected readonly menuOpen = signal(false);
  protected readonly point = signal<MenuPoint | null>(null);
  protected readonly dayOpen = signal(false);
  protected readonly day = signal('');
  /** The step the menu or the day dialog places. */
  private readonly stepId = signal<string | null>(null);

  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private readonly evening = `${String(SESSION_HOUR).padStart(2, '0')}:00`;
  /** The owner's step is kept in a session; an agent step goes to a night queue's draft or leaves it (F-170-T15). */
  private readonly owner = signal(true);
  protected readonly items = computed<MenuItem[]>(() => {
    const t = this.t();
    if (!this.owner())
      return nightChoices(this.store.nights(), this.stepId() ?? '').map((c) => ({
        value: `${c.add ? '' : 'un'}night:${c.queue}`,
        label: (c.add ? t.rpRunAtNight : t.rpNotAtNight).replace('{q}', queueLetter(c.queue)),
      }));
    return [
      ...assignSlots(this.forecast(), this.today()).map((s) => ({
        value: s.id,
        label: `${dayLabel(s.day, this.language())} ${s.time ?? this.evening}`,
      })),
      { value: A_DAY, label: t.rpADay },
    ];
  });

  /** F-170-T15: the line, or for a step just put in a night draft, the night it goes to ("→ Mon 23:00"). */
  protected readonly shownNote = computed(() => {
    const step = this.toNight();
    const at = step ? nightStart(this.forecast(), step) : null;
    if (!step || at === null) return this.note();
    const when = `${dayLabel(isoDay(at), this.language())} ${formatDate(new Date(at).toISOString(), this.language()).time}`;
    return this.t().rpAtNight.replace('{step}', refName(this.repos(), step)).replace('{when}', when);
  });

  /** F-170-T15: each night queue's draft, in words, with its bar's Confirm batch. */
  protected readonly drafts = computed(() =>
    this.store
      .nights()
      .filter((n) => n.draft.length)
      .map((n) => ({
        queue: n.queue,
        text: this.t()
          .rpNightDraft.replace('{q}', queueLetter(n.queue))
          .replace('{n}', String(n.draft.length))
          .replace('{steps}', n.draft.map((s) => refName(this.repos(), s)).join(', ')),
      })),
  );

  /** The step a pool chip (its project name and ID) or a card (its id) names, and whether it is the owner's. */
  private stepOf(id: string): { id: string; owner: boolean } | null {
    const repos = this.repos();
    const n = this.nodes().find((x) => x.id === id || refName(repos, x.id) === id);
    if (!n) return null;
    return { id: n.id, owner: this.forecast().items.some((i) => i.id === n.id && i.lane === 'owner') };
  }

  /** The owner's step a pool chip or a card names; null for any other step, and the line says so. */
  private ownerStep(id: string): string | null {
    const s = this.stepOf(id);
    if (!s?.owner) this.note.set(this.t().rpOwnerOnly);
    return s?.owner ? s.id : null;
  }

  /** Assign to… for a step, at a point in the viewport; for an agent step, Run at night or Not at night. */
  openAt(id: string, x: number, y: number): void {
    const s = this.stepOf(id);
    if (!s) return;
    if (!s.owner && !nightChoices(this.store.nights(), s.id).length) {
      this.note.set(this.t().rpOwnerOnly);
      return;
    }
    this.toNight.set(null);
    this.owner.set(s.owner);
    this.stepId.set(s.id);
    this.point.set({ x, y });
    this.menuOpen.set(true);
  }

  /** F-170-T15: Drop on a night draft takes each of its steps out. */
  protected async dropDraft(queue: number): Promise<void> {
    for (const step of this.store.nights().find((n) => n.queue === queue)?.draft ?? [])
      await this.store.draftNight(queue, step, false);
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
    const night = NIGHT.exec(value);
    if (night) {
      const add = !night[1];
      void this.store.draftNight(Number(night[2]), step, add).then((ok) => {
        this.toNight.set(ok && add ? step : null);
        this.note.set(
          ok
            ? add
              ? ''
              : this.t().rpNotAtNightDone.replace('{step}', refName(this.repos(), step))
            : this.store.nightError(),
        );
      });
      return;
    }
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
