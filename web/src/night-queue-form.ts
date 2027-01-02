import { Component, computed, inject, input, signal } from '@angular/core';
import { BxButton, BxInput, BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { NIGHT_FROM, NIGHT_TO } from '../../src/night-queue.ts';
import { MAX_QUEUES, queueName, RUNNERS, runnerModels, type Runner } from '../../src/queue-runs.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { modelLabel } from './model-label.ts';

/**
 * F-170-T15: the Timeline's night queue form: which queue, its runner, a model from that runner's list, From and To.
 * Only queues past the day queues are offered: a day queue's number never doubles as a night queue's.
 */
@Component({
  selector: 'nerv-night-queue-form',
  imports: [BxButton, BxInput, BxSelect],
  template: `
    <span class="fld">
      <label for="tl-night-q-select">{{ t().tlNightQueueLabel }}</label>
      <bx-select
        size="sm"
        selectId="tl-night-q-select"
        data-testid="tl-night-q"
        [options]="queueOptions()"
        [(value)]="queue"
      />
    </span>
    <span class="fld">
      <label for="tl-night-runner-select">{{ t().tlNightRunner }}</label>
      <bx-select
        size="sm"
        selectId="tl-night-runner-select"
        data-testid="tl-night-runner"
        [options]="runnerOptions"
        [value]="runner()"
        (valueChange)="pickRunner($event)"
      />
    </span>
    <span class="fld">
      <label for="tl-night-model-select">{{ t().tlNightModel }}</label>
      <bx-select
        size="sm"
        selectId="tl-night-model-select"
        data-testid="tl-night-model"
        [options]="modelOptions()"
        [(value)]="model"
      />
    </span>
    <span class="fld">
      <label for="tl-night-from-input">{{ t().tlNightFrom }}</label>
      <bx-input size="sm" inputId="tl-night-from-input" data-testid="tl-night-from" type="time" [(value)]="from" />
    </span>
    <span class="fld">
      <label for="tl-night-to-input">{{ t().tlNightTo }}</label>
      <bx-input size="sm" inputId="tl-night-to-input" data-testid="tl-night-to" type="time" [(value)]="to" />
    </span>
    <bx-button size="sm" data-testid="tl-night-save" (pressed)="save()">{{ t().tlNightSave }}</bx-button>
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2) var(--bx-space-3);
    }
    .fld {
      display: inline-flex;
      align-items: center;
      gap: var(--bx-space-1);
    }
  `,
})
export class NightQueueForm {
  /** The day queues set in the what-if: the night queues are the numbers above it. */
  readonly queues = input.required<number>();
  private readonly store = inject(ForecastStore);
  protected readonly t = inject(Language).t;
  protected readonly runnerOptions: SelectOption<Runner>[] = RUNNERS.map((r) => ({ value: r, label: r }));
  protected readonly queue = signal(MAX_QUEUES);
  protected readonly runner = signal<Runner>('claude');
  protected readonly model = signal('default');
  protected readonly from = signal(NIGHT_FROM);
  protected readonly to = signal(NIGHT_TO);
  protected readonly queueOptions = computed((): SelectOption<number>[] =>
    Array.from({ length: MAX_QUEUES }, (_, i) => i + 1)
      .filter((q) => q > this.queues())
      .map((q) => ({ value: q, label: queueName(q) })),
  );
  protected readonly modelOptions = computed((): SelectOption[] =>
    runnerModels(this.runner()).map((m) => ({
      value: m,
      label: m === 'default' ? m : modelLabel(this.runner(), m, this.t()),
    })),
  );

  protected pickRunner(runner: Runner): void {
    this.runner.set(runner);
    this.model.set('default');
  }

  protected save(): void {
    void this.store.setNight(this.queue(), {
      runner: this.runner(),
      model: this.model(),
      from: this.from(),
      to: this.to(),
    });
  }
}
