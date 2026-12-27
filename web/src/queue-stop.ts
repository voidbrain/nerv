import { Component, inject, output, signal } from '@angular/core';
import { BxButton, BxDialog } from '@voidbrain/bricks/components';
import { queueName } from '../../src/queue-runs.ts';
import { Language } from './language.ts';

/** The queue to stop, and what then takes the focus when the button pressed is gone. */
export interface StopAsked {
  queue: number;
  back?: () => HTMLElement | null;
}

/** F-221-T03: the one question before a queue's Stop, wherever its button is; `stopped` is the yes. */
@Component({
  selector: 'nerv-queue-stop',
  imports: [BxButton, BxDialog],
  // Escape answers no here; the panel the question may stand in stays open.
  host: { '(keydown.escape)': '$event.stopPropagation()' },
  template: `
    <bx-dialog
      data-testid="queue-stop"
      [dismissible]="true"
      [open]="asking()"
      [heading]="t().qrStopHeading.replace('{queue}', queueName(asked().queue))"
      (closed)="asking.set(false)"
    >
      <p>{{ t().qrStopText }}</p>
      <bx-button bx-dialog-actions data-testid="queue-stop-no" (pressed)="asking.set(false)">{{ t().cancel }}</bx-button>
      <bx-button bx-dialog-actions variant="danger" data-testid="queue-stop-yes" (pressed)="yes()">{{
        t().rvStop
      }}</bx-button>
    </bx-dialog>
  `,
  styles: `
    /* Its dialog opens over the page: closed, it takes no place, nor a gap, where it stands. */
    :host {
      position: absolute;
    }
    p {
      margin: 0;
    }
  `,
})
export class QueueStop {
  readonly stopped = output<StopAsked>();
  protected readonly t = inject(Language).t;
  protected readonly queueName = queueName;
  protected readonly asking = signal(false);
  protected readonly asked = signal<StopAsked>({ queue: 1 });

  ask(queue: number, back?: () => HTMLElement | null): void {
    this.asked.set({ queue, back });
    this.asking.set(true);
  }

  protected yes(): void {
    // A second quick press: the first one took it.
    if (!this.asking()) return;
    this.asking.set(false);
    this.stopped.emit(this.asked());
  }
}
