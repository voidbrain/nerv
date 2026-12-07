import { Component, computed, inject, input, signal } from '@angular/core';
import { BxGantt, type GanttItem, type GanttZoom } from '@voidbrain/bricks/components';
import { ASSUMED_HOURS_PER_DAY, forecast, isoDay, measuredSpeed, type ForecastSettings } from '../../src/forecast.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { Language } from './language.ts';

const KEY = 'nerv.workshop.forecast';

function saved(): Partial<ForecastSettings> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ForecastSettings>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * F-170-T02: the Timeline view of the Workshop's Steps tab: the forecast of every shown open step as a bar (bx-gantt),
 * rows grouped by area in the solution order with the Now lane first, each landing as a range. Queues and agent hours
 * per day are editable as a what-if: the new last landing shows beside the current one and nothing changes until
 * Save. Settings are kept on this device.
 */
@Component({
  selector: 'nerv-timeline',
  imports: [BxGantt],
  template: `
    <div class="tl" data-testid="wg-timeline">
      <p class="tl-bar">
        <label
          >{{ t().tlQueues }}
          <select data-testid="tl-queues" [value]="'' + draft().queues" (change)="set('queues', $event)">
            @for (q of [1, 2, 3, 4]; track q) {
              <option [value]="'' + q">{{ q }}</option>
            }
          </select></label
        >
        <label
          >{{ t().tlHours }}
          <input
            data-testid="tl-hours"
            type="number"
            min="0.5"
            max="24"
            step="0.5"
            [value]="draft().hoursPerDay"
            (change)="set('hoursPerDay', $event)"
        /></label>
        <span class="meta" data-testid="tl-speed">{{ speedText() }}</span>
      </p>
      <p class="tl-sum" role="status" data-testid="tl-summary">
        {{ t().tlLast }} <b>{{ day(current().last) }}</b>
        @if (changed()) {
          · {{ t().tlWhatIf }} <b data-testid="tl-whatif">{{ day(whatIf().last) }}</b>
          <button type="button" class="btn" data-testid="tl-save" (click)="save()">{{ t().tlSave }}</button>
          <button type="button" class="btn" (click)="reset()">{{ t().tlReset }}</button>
        }
      </p>
      <bx-gantt [label]="t().tlLabel" [items]="items()" [emptyText]="t().tlEmpty" [(zoom)]="zoom" />
      <p class="meta small">{{ t().tlLegend }}</p>
    </div>
  `,
  styles: `
    /* bx-gantt reads the Bricks tokens: map them to the workspace's (as the Summary's charts do). */
    .tl {
      padding: 8px;
      font-size: 0.85rem;
      color: var(--text);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
    }
    .tl-bar,
    .tl-sum {
      display: flex;
      gap: 12px;
      align-items: center;
      flex-wrap: wrap;
      margin: 0 0 8px;
    }
    .meta {
      color: var(--muted);
    }
    .small {
      font-size: 0.8rem;
    }
    select,
    input {
      margin-left: 6px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 4px;
    }
    input {
      width: 4.5em;
    }
    .btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .btn:hover,
    .btn:focus-visible {
      border-color: var(--accent);
    }
  `,
})
export class TimelineView {
  /** The steps the Workshop shows (its search and filters applied). */
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  /** Every node of the graph: the speed is measured on all of them. */
  readonly allNodes = input.required<readonly WorkGraphNode[]>();
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly zoom = signal<GanttZoom>('month');
  private readonly now = Date.now();

  protected readonly speed = computed(() => measuredSpeed(this.allNodes(), this.now));
  /** The measured default: today's measured hours per day split over one queue, or the stated assumption. */
  private readonly defaults = computed<ForecastSettings>(() => ({
    queues: 1,
    hoursPerDay: this.speed().hoursPerDay ?? ASSUMED_HOURS_PER_DAY,
  }));
  private readonly stored = signal(saved());
  protected readonly settings = computed<ForecastSettings>(() => ({ ...this.defaults(), ...this.stored() }));
  private readonly edits = signal<Partial<ForecastSettings>>({});
  /** The settings with the unsaved what-if edits. */
  protected readonly draft = computed<ForecastSettings>(() => ({ ...this.settings(), ...this.edits() }));
  protected readonly changed = computed(() => Object.keys(this.edits()).length > 0);

  protected readonly current = computed(() => forecast(this.nodes(), this.settings(), this.speed(), this.now));
  protected readonly whatIf = computed(() => forecast(this.nodes(), this.draft(), this.speed(), this.now));

  protected readonly items = computed<GanttItem[]>(() => {
    const t = this.t();
    const f = this.changed() ? this.whatIf() : this.current();
    const groupOf = (i: (typeof f.items)[number]) => (i.pinned ? t.tlNow : i.area);
    const rank = (i: (typeof f.items)[number]) => (i.pinned ? -1 : (i.areaRank ?? 1e6));
    return [...f.items]
      .sort((a, b) => rank(a) - rank(b) || a.start - b.start)
      .map((i) => {
        const lo = this.day(i.end);
        const hi = this.day(i.endHigh);
        const lands = (i.atLeast ? t.tlAtLeast + ' ' : '') + (lo === hi ? lo : `${lo}–${hi}`);
        const who = i.lane === 'owner' ? t.tlYou : `Q${i.queue}`;
        return {
          id: i.id,
          label: `${i.id} · ${i.title} · ${who} · ${lands}`,
          group: groupOf(i),
          start: isoDay(i.start),
          end: isoDay(i.endHigh),
          tone: i.lane === 'owner' ? 'warn' : i.critical ? 'danger' : i.atLeast ? 'neutral' : 'accent',
        };
      });
  });

  protected readonly speedText = computed(() => {
    const s = this.speed();
    const t = this.t();
    const measured =
      s.hoursPerDay === null ? `${t.tlAssumed} ${ASSUMED_HOURS_PER_DAY} h` : `${t.tlMeasured} ${s.hoursPerDay} h`;
    const ratios =
      s.samples >= 5
        ? `${t.tlRatio} ×${s.medianRatio.toFixed(2)}–×${s.highRatio.toFixed(2)} (${s.samples})`
        : `${t.tlRatio} ×1–×1.5 (${t.tlFewSamples})`;
    return `${measured} · ${ratios}`;
  });

  protected day(t: number | null): string {
    if (t === null) return '—';
    return new Date(t).toLocaleDateString(this.lang.lang() === 'it' ? 'it-IT' : 'en-GB', {
      day: 'numeric',
      month: 'short',
    });
  }

  protected set(key: keyof ForecastSettings, e: Event): void {
    const v = Number((e.target as HTMLInputElement | HTMLSelectElement).value);
    if (!Number.isFinite(v) || v <= 0) return;
    const next = { ...this.edits(), [key]: v };
    if (next[key] === this.settings()[key]) delete next[key];
    this.edits.set(next);
  }

  protected save(): void {
    const next = { ...this.stored(), ...this.edits() };
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* a private window keeps it for this page only */
    }
    this.stored.set(next);
    this.edits.set({});
  }

  protected reset(): void {
    this.edits.set({});
  }
}
