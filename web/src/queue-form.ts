import { modelLabel } from './model-label.ts';
import { Component, computed, inject, input, signal } from '@angular/core';
import { BxButton, BxDialog, BxFormField, BxInput, BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { formatDate } from '../../src/dates.ts';
import {
  addRun,
  QueueRunError,
  modelChoice,
  parseQueueRuns,
  RUNNERS,
  runnerModels,
  type QueueRun,
  type Runner,
} from '../../src/queue-runs.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

/**
 * F-185-T10: + Queue, a 🧱 Bricks bx-dialog form that adds a queue with its runner, model (a pick list: the one that
 * runner used last, else its default), when it starts (now, or a day and time) and its length (without end, a number
 * of steps, or until a time). Kept in the shared forecast settings, so the river and the Timeline follow at once; a
 * plan until 𖣂 NERV:F-185-T04 starts agents, and the line says so. F-185-T26: the steps it runs first, if any.
 */
@Component({
  selector: 'nerv-queue-form',
  imports: [BxButton, BxDialog, BxFormField, BxInput, BxSelect],
  template: `
    <bx-button size="sm" variant="secondary" data-testid="qf-open" (click)="openForm()">{{
      label() ?? t().qfAdd
    }}</bx-button>
    <p class="qf-note" data-testid="qf-note" role="status">{{ note() }}</p>
    <!-- Drawn only while open: its labelled fields stay out of the toolbar it sits in. -->
    @if (open()) {
    <bx-dialog [open]="open()" [heading]="t().qfHeading" (closed)="open.set(false)">
      <form class="qf-form" (submit)="$event.preventDefault(); save()">
        <bx-form-field [label]="t().qfRunner">
          <bx-select data-testid="qf-runner" [options]="runners" [value]="runner()" (valueChange)="pickRunner($event)" />
        </bx-form-field>
        <bx-form-field [label]="t().qfModel">
          <bx-select data-testid="qf-model" [options]="models()" [(value)]="model" />
        </bx-form-field>
        <bx-form-field [label]="t().qfWhen">
          <bx-select data-testid="qf-when" [options]="whenOptions()" [(value)]="when" />
        </bx-form-field>
        @if (when() === 'at') {
          <div class="qf-pair">
            <bx-form-field [label]="t().qfDay">
              <bx-input data-testid="qf-day" type="date" [min]="today()" [(value)]="day" />
            </bx-form-field>
            <bx-form-field [label]="t().qfTime">
              <bx-input data-testid="qf-time" type="time" [(value)]="time" />
            </bx-form-field>
          </div>
        }
        <bx-form-field [label]="t().qfLength">
          <bx-select data-testid="qf-length" [options]="lengthOptions()" [(value)]="length" />
        </bx-form-field>
        @if (length() === 'steps') {
          <bx-form-field [label]="t().qfStepCount">
            <bx-input data-testid="qf-steps" type="number" [min]="1" [max]="1000" [(value)]="steps" />
          </bx-form-field>
        } @else if (length() === 'until') {
          <div class="qf-pair">
            <bx-form-field [label]="t().qfDay">
              <bx-input data-testid="qf-until-day" type="date" [min]="today()" [(value)]="untilDay" />
            </bx-form-field>
            <bx-form-field [label]="t().qfTime">
              <bx-input data-testid="qf-until-time" type="time" [(value)]="untilTime" />
            </bx-form-field>
          </div>
        }
        <!-- The steps it runs first, then the Workshop order. -->
        <bx-form-field [label]="t().qfFirst">
          <bx-input data-testid="qf-first" [(value)]="first" />
        </bx-form-field>
        @if (runner() === 'claude-sdk') {
          <bx-form-field [label]="t().qfCap">
            <bx-input data-testid="qf-cap" type="number" [min]="1" [max]="1000" [(value)]="cap" />
          </bx-form-field>
        }
        <p class="qf-error" data-testid="qf-error" role="alert">{{ error() }}</p>
        <bx-button type="submit" size="sm" data-testid="qf-save">{{ t().qfSave }}</bx-button>
      </form>
    </bx-dialog>
    }
  `,
  styles: `
    /* It sits in a toolbar group: the button takes room there, the line goes on a row of its own, the dialog floats. */
    :host {
      display: contents;
    }
    .qf-note {
      flex-basis: 100%;
      margin: 0;
      color: var(--muted);
    }
    .qf-note:empty,
    .qf-error:empty {
      display: none;
    }
    .qf-form {
      display: grid;
      gap: var(--bx-space-3);
    }
    .qf-pair {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
    .qf-error {
      margin: 0;
      color: var(--danger);
    }
  `,
})
export class QueueForm {
  /** Today as YYYY-MM-DD. */
  readonly today = input.required<string>();
  /** The open button's words: "+ Queue" by default, "+ Add a run" in the Run block (the mock). */
  readonly label = input<string | null>(null);

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly store = inject(ForecastStore);
  protected readonly open = signal(false);
  protected readonly note = signal('');
  protected readonly error = signal('');
  protected readonly runner = signal<Runner>('claude');
  protected readonly model = signal('default');
  protected readonly when = signal<'now' | 'at'>('now');
  protected readonly day = signal('');
  protected readonly time = signal('01:00');
  protected readonly length = signal<'endless' | 'steps' | 'until'>('endless');
  protected readonly steps = signal('10');
  protected readonly untilDay = signal('');
  protected readonly untilTime = signal('07:00');
  protected readonly first = signal('');
  // F-213-T06: a claude-sdk queue's total dollar cap ($1 to $1000); empty: only the job and day caps apply.
  protected readonly cap = signal('');

  protected readonly runners: SelectOption[] = RUNNERS.map((r) => ({ value: r, label: r }));
  protected readonly models = computed<SelectOption[]>(() =>
    runnerModels(this.runner()).map((m) => ({ value: m, label: modelLabel(this.runner(), m, this.t()) })),
  );
  protected readonly whenOptions = computed<SelectOption[]>(() => [
    { value: 'now', label: this.t().qfNow },
    { value: 'at', label: this.t().qfAt },
  ]);
  protected readonly lengthOptions = computed<SelectOption[]>(() => [
    { value: 'endless', label: this.t().qfEndless },
    { value: 'steps', label: this.t().qfSteps },
    { value: 'until', label: this.t().qfUntil },
  ]);

  private runs(): readonly QueueRun[] {
    return this.store.saved().runs ?? [];
  }

  protected openForm(): void {
    this.error.set('');
    this.day.set(this.today());
    this.untilDay.set(this.today());
    this.first.set('');
    this.cap.set('');
    this.model.set(modelChoice(this.runner(), this.runs()));
    this.open.set(true);
  }

  protected pickRunner(value: string): void {
    this.runner.set(value as Runner);
    this.model.set(modelChoice(value as Runner, this.runs()));
  }

  /** A local day and time as epoch milliseconds; NaN when either is missing. */
  private at(day: string, time: string): number {
    return day && time ? new Date(`${day}T${time}`).getTime() : NaN;
  }

  protected save(): void {
    // B-607: a second quick click: the queue is added and the form closed.
    if (!this.open()) return;
    const run: Record<string, unknown> = {
      runner: this.runner(),
      model: this.model(),
      start: this.when() === 'now' ? 'now' : this.at(this.day(), this.time()),
    };
    if (this.length() === 'steps') run['until'] = { steps: Number(this.steps()) };
    if (this.length() === 'until') run['until'] = { at: this.at(this.untilDay(), this.untilTime()) };
    const first = this.first()
      .split(/[\s,]+/)
      .filter(Boolean);
    if (first.length) run['steps'] = first;
    if (this.runner() === 'claude-sdk' && this.cap().trim()) {
      run['capUsd'] = Number(this.cap());
      // The cap counts from now: an earlier run on the same queue number does not count against it.
      run['capSince'] = Date.now();
    }
    try {
      const [checked] = parseQueueRuns([run]);
      this.store.keep(addRun(this.store.saved(), checked!));
      const lang = this.lang.lang() === 'it' ? 'it' : 'en';
      const t = this.t();
      const start = checked!.start;
      const when =
        start === 'now'
          ? t.qfStartsNow
          : t.qfStarts.replace('{when}', formatDate(new Date(start).toISOString(), lang).full);
      this.note.set(
        t.qfAdded
          .replace('{runner}', checked!.runner)
          .replace('{model}', checked!.model === 'default' ? t.qfDefault : checked!.model)
          .replace('{when}', when),
      );
      this.open.set(false);
    } catch (e) {
      // F-185-T24: a refusal in the page's language.
      if (!(e instanceof QueueRunError)) throw e;
      this.error.set(
        Object.entries(e.values).reduce(
          (text, [k, v]) => text.replace(`{${k}}`, v),
          this.t()[QueueRunError.keys[e.problem]] as string,
        ),
      );
    }
  }
}
