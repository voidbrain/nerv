import { Component, computed, inject, output, signal } from '@angular/core';
import {
  BxButton,
  BxDialog,
  BxFormField,
  BxMenu,
  BxSelect,
  type MenuItem,
  type MenuPoint,
  type SelectOption,
} from '@voidbrain/bricks/components';
import { RUNNERS, runnerModels, type QueueControls, type Runner } from '../../src/queue-runs.ts';
import { Language } from './language.ts';

/** What a queue head's ⋯ menu can do. */
export type QueueAction = 'stack' | 'ask' | 'remove' | 'model' | 'agent' | 'pause' | 'resume' | 'stop' | 'card';

/** A choice from the menu; `model` names the model picked in Change model…'s dialog. */
export interface QueueChoice {
  queue: string;
  action: QueueAction;
  model?: string;
  /** Change agent…'s runner, with its `model`. */
  runner?: Runner;
}

/** B-545: a queue's controls as the page knows them now. */
export interface MenuControls extends QueueControls {
  /** Whether the service said them; unknown, neither Pause, Resume nor Stop is offered. */
  known: boolean;
  /** A Pause, Stop or Resume waits for its answer: the menu shows the new state, not to be pressed. */
  busy: boolean;
  /** The queue waits for the owner's approval: the menu opens the card. */
  card: boolean;
}

/**
 * F-181-T39: a River queue head's ⋯ (the approved mock), a 🧱 Bricks bx-menu at the button. A queue running now offers
 * Stack or Unstack (a band's Stack) and Ask Misato (the Run block's link); a queue set for later offers Remove. The
 * River does the action. F-185-T24: a queue + Queue added offers Change model… (a 🧱 Bricks bx-dialog with its
 * runner's models), a queue running now Pause or Resume and the last queue still running Stop, through the queue's one
 * stored control (F-164-T93, /api/queues/controls; src/queue-runs.ts queueControls).
 */
@Component({
  selector: 'nerv-queue-menu',
  imports: [BxButton, BxDialog, BxFormField, BxMenu, BxSelect],
  template: `
    <bx-menu
      data-testid="rv-queue-menu"
      [items]="items()"
      [point]="point()"
      [label]="queue()"
      [(open)]="open"
      (chosen)="pick($event)"
    />
    <!-- Drawn only while open, as + Queue's form is. -->
    @if (picking()) {
      <bx-dialog
        data-testid="rv-model-dialog"
        [open]="picking()"
        [heading]="t().rvModelHeading.replace('{queue}', queue())"
        (closed)="picking.set(false)"
      >
        <form class="qm-form" (submit)="$event.preventDefault(); saveModel()">
          <bx-form-field [label]="t().qfModel">
            <bx-select data-testid="rv-model-select" [options]="modelOptions()" [(value)]="model" />
          </bx-form-field>
          <bx-button type="submit" size="sm" data-testid="rv-model-save">{{ t().rvModelSave }}</bx-button>
        </form>
      </bx-dialog>
    }
    @if (pickingAgent()) {
      <bx-dialog
        data-testid="rv-agent-dialog"
        [open]="pickingAgent()"
        [heading]="t().rvAgentHeading.replace('{queue}', queue())"
        (closed)="pickingAgent.set(false)"
      >
        <form class="qm-form" (submit)="$event.preventDefault(); saveAgent()">
          <bx-form-field [label]="t().qfRunner">
            <bx-select data-testid="rv-agent-select" [options]="runners" [value]="runner()" (valueChange)="setRunner($event)" />
          </bx-form-field>
          <bx-form-field [label]="t().qfModel">
            <bx-select data-testid="rv-agent-model-select" [options]="agentModelOptions()" [(value)]="model" />
          </bx-form-field>
          <bx-button type="submit" size="sm" data-testid="rv-agent-save">{{ t().rvModelSave }}</bx-button>
        </form>
      </bx-dialog>
    }
  `,
  styles: `
    :host,
    bx-menu {
      display: contents;
    }
    .qm-form {
      display: grid;
      gap: var(--bx-space-3);
    }
  `,
})
export class QueueMenu {
  readonly chosen = output<QueueChoice>();

  protected readonly t = inject(Language).t;
  protected readonly open = signal(false);
  protected readonly point = signal<MenuPoint | null>(null);
  protected readonly queue = signal('');
  private readonly kind = signal<'later' | 'stacked' | 'folded'>('stacked');
  /** Null for a what-if's preview queue: only Stack or Unstack and Ask Misato. */
  private readonly controls = signal<MenuControls | null>(null);
  protected readonly picking = signal(false);
  protected readonly pickingAgent = signal(false);
  protected readonly runner = signal<Runner>('claude');
  protected readonly runners: SelectOption[] = RUNNERS.map((r) => ({ value: r, label: r }));
  protected readonly model = signal('default');
  private current = 'default';
  private currentRunner: Runner = 'claude';

  protected readonly modelOptions = computed<SelectOption[]>(() =>
    (this.controls()?.models ?? []).map((m) => ({ value: m, label: m === 'default' ? this.t().qfDefault : m })),
  );

  protected readonly agentModelOptions = computed<SelectOption[]>(() =>
    runnerModels(this.runner()).map((m) => ({ value: m, label: m === 'default' ? this.t().qfDefault : m })),
  );

  protected readonly items = computed<MenuItem[]>(() => {
    const t = this.t();
    const kind = this.kind();
    const c = this.controls();
    const model: MenuItem[] = c?.models.length
      ? [
          { value: 'agent', label: t.rvChangeAgent },
          { value: 'model', label: t.rvChangeModel },
        ]
      : [];
    if (kind === 'later') return [...model, { value: 'remove', label: t.rvRemoveQueue }];
    const controls: MenuItem[] = c
      ? [
          ...(c.card ? [{ value: 'card', label: t.rvOpenCard }] : []),
          ...model,
          ...(c.known
            ? [
                { value: c.control ? 'resume' : 'pause', label: c.control ? t.rvResume : t.rvPause, disabled: c.busy },
                ...(c.stop ? [{ value: 'stop', label: t.rvStop, disabled: c.busy }] : []),
              ]
            : []),
        ]
      : [];
    return [
      { value: 'stack', label: kind === 'stacked' ? t.rvUnstack : t.rvStack },
      ...controls,
      { value: 'ask', label: t.rvAskMisato },
    ];
  });

  protected pick(value: string): void {
    if (value === 'model') {
      this.model.set(this.current);
      this.picking.set(true);
    } else if (value === 'agent') {
      this.runner.set(this.currentRunner);
      this.model.set(this.current);
      this.pickingAgent.set(true);
    } else this.chosen.emit({ queue: this.queue(), action: value as QueueAction });
  }

  protected setRunner(runner: string): void {
    this.runner.set(runner as Runner);
    this.model.set('default');
  }

  protected saveAgent(): void {
    this.pickingAgent.set(false);
    if (this.runner() !== this.currentRunner || this.model() !== this.current)
      this.chosen.emit({ queue: this.queue(), action: 'agent', runner: this.runner(), model: this.model() });
  }

  protected saveModel(): void {
    this.picking.set(false);
    if (this.model() !== this.current) this.chosen.emit({ queue: this.queue(), action: 'model', model: this.model() });
  }

  /** Opens the menu of `queue` at a point in the viewport; `model` and `runner` are the queue's now. */
  openAt(
    queue: string,
    kind: 'later' | 'stacked' | 'folded',
    x: number,
    y: number,
    controls: MenuControls | null,
    model: string,
    runner: Runner,
  ): void {
    this.queue.set(queue);
    this.kind.set(kind);
    this.controls.set(controls);
    this.current = model;
    this.currentRunner = runner;
    this.point.set({ x, y });
    this.open.set(true);
  }
}
