import { Component, computed, inject, input, signal } from '@angular/core';
import { BxFormField, BxInput, BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { QueueRunError, type RunUntil } from '../../src/queue-runs.ts';
import { limitNote } from '../../src/queue-save-line.ts';
import { Language } from './language.ts';

/** A local day and time as epoch milliseconds; NaN when either is missing. */
export function localTime(day: string, time: string): number {
  return day && time ? new Date(`${day}T${time}`).getTime() : NaN;
}

/** F-185-T24: a refused queue run in the page's language; any other error is thrown on. */
export function runErrorText(e: unknown, t: ReturnType<Language['t']>): string {
  if (!(e instanceof QueueRunError)) throw e;
  return Object.entries(e.values).reduce(
    (text, [k, v]) => text.replace(`{${k}}`, v),
    t[QueueRunError.keys[e.problem]] as string,
  );
}

/** How long a queue runs: without end, a number of steps or until a time; in + Queue's form and in Change length…. */
@Component({
  selector: 'nerv-queue-length',
  imports: [BxFormField, BxInput, BxSelect],
  template: `
    <bx-form-field [label]="t().qfLength">
      <bx-select data-testid="qf-length" [options]="options()" [(value)]="length" />
    </bx-form-field>
    @if (length() === 'steps') {
      <bx-form-field [label]="t().qfStepCount">
        <bx-input data-testid="qf-steps" type="number" [min]="1" [max]="1000" [(value)]="steps" />
      </bx-form-field>
      <p class="note" data-testid="qf-limit-note" aria-live="polite">{{ note() }}</p>
    } @else if (length() === 'until') {
      <div class="pair">
        <bx-form-field [label]="t().qfDay">
          <bx-input data-testid="qf-until-day" type="date" [min]="today()" [(value)]="day" />
        </bx-form-field>
        <bx-form-field [label]="t().qfTime">
          <bx-input data-testid="qf-until-time" type="time" [(value)]="time" />
        </bx-form-field>
      </div>
    }
    <p class="note" data-testid="qf-closes">{{ t().qfCloses }}</p>
  `,
  styles: `
    /* Its fields are the form's own rows. */
    :host {
      display: contents;
    }
    .note {
      margin: 0;
      color: var(--muted);
    }
    .pair {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
  `,
})
export class QueueLength {
  /** Today as YYYY-MM-DD. */
  readonly today = input.required<string>();
  /** The jobs the queue's limit in force leaves; null: a new queue, or no limit. */
  readonly left = input<number | null>(null);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly length = signal<'endless' | 'steps' | 'until'>('endless');
  protected readonly steps = signal('10');
  /** What the number means, said before the Save. */
  protected readonly note = computed(() =>
    limitNote(Number(this.steps()), this.left(), this.language.lang() === 'it' ? 'it' : 'en'),
  );
  protected readonly day = signal('');
  protected readonly time = signal('07:00');
  protected readonly options = computed<SelectOption[]>(() => [
    { value: 'endless', label: this.t().qfEndless },
    { value: 'steps', label: this.t().qfSteps },
    { value: 'until', label: this.t().qfUntil },
  ]);

  /** Shows a queue's length as it is now. */
  show(until: RunUntil | undefined): void {
    this.length.set(!until ? 'endless' : 'steps' in until ? 'steps' : 'until');
    if (until && 'steps' in until) this.steps.set(String(until.steps));
    if (until && 'at' in until) {
      const d = new Date(until.at);
      const two = (n: number) => String(n).padStart(2, '0');
      this.day.set(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`);
      this.time.set(`${two(d.getHours())}:${two(d.getMinutes())}`);
    } else this.day.set(this.today());
  }

  /** What the fields say; undefined: without end. */
  until(): RunUntil | undefined {
    if (this.length() === 'steps') return { steps: Number(this.steps()) };
    return this.length() === 'until' ? { at: localTime(this.day(), this.time()) } : undefined;
  }
}
