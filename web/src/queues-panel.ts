import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxDisclosure, BxListRow } from '@voidbrain/bricks/components';
import type { queueCounts } from '../../src/workshop-filters.ts';
import { Language } from './language.ts';
import { PositionsDraft } from './positions-draft.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';

/**
 * F-164-T81: the side column's Queues section: each queue NERV's state knows, Parked and Not ranked, with their open
 * step counts. A click picks that one as the Queue filter (F-185-T06), a second click clears it. Folds like the other
 * sections, kept on this device. The card owns the pick; Bricks' bx-list-row draws each row. Open, it reads the
 * positions once, for the parked steps.
 */
@Component({
  selector: 'nerv-queues-panel',
  imports: [BxDisclosure, BxListRow],
  template: `
    <section class="queues" data-testid="wg-sec-queues" [attr.aria-label]="t().wgQueues">
      <bx-disclosure [summary]="t().wgQueues" [open]="opened()" (openChange)="setOpen($event)">
        <p class="what">{{ t().wgQueuesWhat }}</p>
        <ul class="list">
          @for (r of rows(); track r.value) {
            <li data-testid="wg-queues-row" [attr.data-queue]="r.value">
              <bx-list-row
                [label]="r.label"
                [detail]="r.steps === 1 ? t().wgQueueStepOne : t().wgQueueSteps.replace('{n}', '' + r.steps)"
                [interactive]="true"
                [active]="picked() === r.value"
                (rowSelect)="pick.emit(picked() === r.value ? '' : r.value)"
              />
            </li>
          }
        </ul>
      </bx-disclosure>
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    bx-disclosure {
      --bx-disclosure-fg: var(--muted);
      --bx-disclosure-indent: 0;
    }
    .what {
      margin: 0 0 4px;
      color: var(--muted);
      font-size: 0.85rem;
    }
    /* Bricks' list row reads the Bricks tokens: map them to the workspace's, like the areas beside it. */
    bx-list-row {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-accent: var(--accent);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-active: var(--accent);
      --bx-list-row-detail: var(--muted);
    }
    .list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
  `,
})
export class QueuesPanel {
  readonly counts = input<ReturnType<typeof queueCounts>>({ queues: [], parked: 0, unranked: 0 });
  /** The Queue filter's pick: '' all, a queue number, 'parked' or 'unranked'. */
  readonly picked = input('');
  readonly pick = output<string>();
  protected readonly t = inject(Language).t;
  protected readonly rows = computed(() => {
    const t = this.t();
    const c = this.counts();
    return [
      ...c.queues.map((q) => ({
        value: String(q.queue),
        label: t.rvQueue.replace('{n}', String(q.queue)),
        steps: q.steps,
      })),
      { value: 'parked', label: t.rvParked, steps: c.parked },
      { value: 'unranked', label: t.wgNotRanked, steps: c.unranked },
    ];
  });
  private readonly positionsDraft = inject(PositionsDraft);
  protected readonly opened = signal(sectionOpen('queues'));
  constructor() {
    if (this.opened()) void this.positionsDraft.ready();
  }
  protected setOpen(open: boolean): void {
    this.opened.set(open);
    setSectionOpen('queues', open);
    if (open) void this.positionsDraft.ready();
  }
}
