import { Component, computed, inject, model } from '@angular/core';
import { BxSelect, type GanttZoom } from '@voidbrain/bricks/components';
import {
  readTimelineOrder,
  readTimelineRows,
  TIMELINE_ORDERS,
  TIMELINE_ROWS,
  type TimelineOrder,
  type TimelineRows,
} from '../../src/timeline-rows.ts';
import { Language } from './language.ts';

/** The words of the rows' choices; the closed areas' row beside them. */
export const TIMELINE_ROWS_WORDS = {
  it: {
    order: 'Ordine',
    closedAreas: 'Chiuse',
    rows: { step: 'Passi', queue: 'Lotti', area: 'Aree' },
    orders: { solution: 'Della soluzione', starts: 'Chi parte prima', closes: 'Chi chiude prima' },
  },
  en: {
    order: 'Order',
    closedAreas: 'Closed',
    rows: { step: 'Steps', queue: 'Batches', area: 'Areas' },
    orders: { solution: "The solution's", starts: 'Starts next', closes: 'Closes next' },
  },
};

const VIEW_KEY = 'nerv.timeline.view';
const ZOOMS: readonly GanttZoom[] = ['day', 'week', 'month', '3m', '6m', 'all'];

/** The Timeline's choices kept on this device: month, areas and the solution's order when none. */
export interface TimelineView {
  zoom: GanttZoom;
  rows: TimelineRows;
  order: TimelineOrder;
}

export function readTimelineView(): TimelineView {
  let kept: Partial<Record<keyof TimelineView, unknown>> | null = null;
  try {
    kept = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as Partial<Record<keyof TimelineView, unknown>> | null;
  } catch {
    // storage off or unreadable: the defaults
  }
  return {
    zoom: ZOOMS.find((z) => z === kept?.zoom) ?? 'month',
    rows: readTimelineRows(kept?.rows),
    order: readTimelineOrder(kept?.order),
  };
}

export function keepTimelineView(view: TimelineView): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // storage off: the choice holds for this visit
  }
}

/** F-170-T11, F-170-T37: what the Timeline's rows are (steps, batches, areas) and the order they go in. */
@Component({
  selector: 'nerv-timeline-rows-pick',
  imports: [BxSelect],
  template: `
    <div class="field">
      <label for="tl-rows">{{ t().wgMatrixRows }}</label>
      <bx-select
        data-testid="tl-rows"
        selectId="tl-rows"
        size="sm"
        [options]="rowOptions()"
        [value]="rows()"
        (valueChange)="rows.set(asRows($event))"
      />
    </div>
    <div class="field">
      <label for="tl-order">{{ words().order }}</label>
      <bx-select
        data-testid="tl-order"
        selectId="tl-order"
        size="sm"
        [options]="orderOptions()"
        [value]="order()"
        (valueChange)="order.set(asOrder($event))"
      />
    </div>
  `,
  styles: `
    :host {
      display: contents;
    }
    /* As the settings row's other fields (timeline-view): the label over its field. */
    .field {
      display: grid;
      gap: var(--bx-space-1);
      color: var(--muted);
    }
  `,
})
export class TimelineRowsPick {
  readonly rows = model.required<TimelineRows>();
  readonly order = model.required<TimelineOrder>();
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly words = computed(() => TIMELINE_ROWS_WORDS[this.lang.lang() === 'it' ? 'it' : 'en']);
  protected readonly rowOptions = computed(() =>
    TIMELINE_ROWS.map((value) => ({ value, label: this.words().rows[value] })),
  );
  protected readonly orderOptions = computed(() =>
    TIMELINE_ORDERS.map((value) => ({ value, label: this.words().orders[value] })),
  );
  protected readonly asRows = readTimelineRows;
  protected readonly asOrder = readTimelineOrder;
}
