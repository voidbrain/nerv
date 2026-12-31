import { Component, inject, input, output } from '@angular/core';
import { BxAlert, BxButton } from '@voidbrain/bricks/components';
import type { RiverPlanBatch } from '../../src/batch-river.ts';
import { queueName } from '../../src/queue-runs.ts';
import type { SaveLine } from '../../src/queue-save-line.ts';
import type { PressedSave } from '../../src/queue-setting.ts';
import { Language } from './language.ts';

/**
 * F-268-T03, B-604: the queues only the owner's Save starts. F-185-T31: one Save for all queues whose jobs are used up,
 * or for one of them.
 */
@Component({
  selector: 'nerv-queue-save-lines',
  imports: [BxAlert, BxButton],
  template: `
    @for (line of lines(); track line.used) {
      <bx-alert tone="warn" announce="polite" [attr.data-testid]="line.used ? 'rv-jobs-used' : 'rv-needs-save'">
        @for (part of parts(line.tiers ? line.words + ' ' + line.tiers : line.words); track $index) {
          @if ($odd) {
            <span class="whole">{{ part }}</span>
          } @else {
            {{ part }}
          }
        }
        <span bx-alert-actions>
          @if (line.used && ownDrafts(line).length) {
            <bx-button size="sm" variant="ghost" data-testid="rv-show-draft" (pressed)="show.emit(ownDrafts(line))">{{ t().rvDraftShow }}</bx-button>
          }
          <bx-button size="sm" data-testid="rv-save-queues" [disabled]="saving()" (pressed)="save.emit(line.save)">{{
            t().rvModelSave
          }}</bx-button>
          @if (line.used && line.save.length > 1) {
            @for (s of line.save; track s.queue) {
              <bx-button
                size="sm"
                variant="ghost"
                [attr.data-testid]="'rv-save-' + s.queue"
                [disabled]="saving()"
                (pressed)="save.emit([s])"
                >{{ t().rvModelSave }} {{ queueName(s.queue) }}</bx-button
              >
            }
          }
        </span>
      </bx-alert>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .whole {
      white-space: nowrap;
    }
  `,
})
export class QueueSaveLines {
  readonly lines = input.required<readonly SaveLine[]>();
  readonly saving = input(false);
  /** F-185-T61: the River draws what a Save would start; `show` leads there. */
  readonly drafts = input<readonly RiverPlanBatch[]>([]);
  /** The drafts of the line's own queues. */
  readonly show = output<readonly RiverPlanBatch[]>();
  readonly save = output<readonly PressedSave[]>();
  protected readonly t = inject(Language).t;
  protected readonly queueName = queueName;
  protected ownDrafts = (line: SaveLine): RiverPlanBatch[] =>
    this.drafts().filter((d) => line.save.some((s) => s.queue === d.queue));
  /** The words in parts, every second one a queue's name, which does not break at its hyphen. */
  protected parts(words: string): string[] {
    return words.split(/(Q-\d\d)/);
  }
}
