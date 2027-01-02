import { queueName } from '../../src/queue-runs.ts';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { landingPrs, queueOverNumber } from '../../src/batch-river.ts';
import { BxButton, BxDisclosure } from '@voidbrain/bricks/components';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { refLabel, titleLabel, type RepoName } from '../../src/workshop-cards.ts';
import {
  generateQueue,
  generatedQueueNote,
  type GeneratedNote,
  type GeneratedQueue,
} from '../../src/generated-queue.ts';
import { queueRows, type QueueRow } from '../../src/workshop-filters.ts';
import { workingMarker } from '../../src/working-marker.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { PositionsDraft } from './positions-draft.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';

/**
 * F-164-T81: the Workshop side column's Queues section: each queue, Parked and Not ranked with their open steps, a
 * click setting the one Queue filter (F-185-T06). F-164-T63: Generate queue N fills a new queue from the order as a
 * positions draft, edited with Move to queue N and committed as one reorder PR; each choice says why. B-612-T03: a
 * queue above the saved number that still holds steps or lands PRs says why beside its count, in the River's words.
 */
@Component({
  selector: 'nerv-queues-panel',
  imports: [BxButton, BxDisclosure],
  template: `
    <div data-testid="wg-sec-queues">
      <bx-disclosure [summary]="t().wgQueues" [open]="opened()" (openChange)="setOpen($event)">
        <p class="what">{{ t().wgQueuesWhat }}</p>
        <ul class="rows">
          @for (r of rows(); track r.pick) {
            <li>
              <button
                type="button"
                class="row"
                data-testid="wg-queue-row"
                [attr.aria-pressed]="pick() === r.pick"
                (click)="pickChange.emit(pick() === r.pick ? '' : r.pick)"
              >
                <span class="text">
                  <span class="name">{{ label(r) }}</span>
                  @if (reason(r); as why) {
                    {{ ' ' }}<span class="why">{{ why }}</span>
                  }
                </span>{{ ' ' }}
                <span class="count">{{ r.count }}</span>
              </button>
            </li>
          }
        </ul>
        <bx-button
          variant="secondary"
          size="sm"
          data-testid="wg-queue-generate"
          [disabled]="busy()"
          (pressed)="generate()"
          >{{ t().wgQueueGenerate.replace('{n}', queueName(nextQueue())) }}</bx-button
        >
        @if (generated(); as g) {
          <div class="generated" role="status">
            <p class="what">{{ summary(g) }}</p>
            @if (g.notes.length) {
              <ul class="notes" data-testid="wg-queue-notes">
                @for (n of g.notes; track n.step) {
                  <li [class.skipped]="n.kind === 'skipped'">
                    <span class="step">{{ named(n.step) }}</span> {{ why(n) }}
                  </li>
                }
              </ul>
            }
          </div>
        }
        @if (positionsDraft.draft()) {
          <p class="what" data-testid="wg-queue-draft">{{ t().wgQueueDraft }}</p>
        }
      </bx-disclosure>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    bx-disclosure {
      --bx-disclosure-indent: 0;
    }
    .what {
      margin: 0 0 4px;
      color: var(--muted);
      font-size: 0.85rem;
    }
    ul {
      list-style: none;
      margin: 0 0 6px;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      inline-size: 100%;
      min-block-size: 32px;
      padding: 4px 8px;
      font: inherit;
      font-size: 0.85rem;
      color: var(--text);
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
    }
    .row:hover,
    .row:focus-visible,
    .row[aria-pressed='true'] {
      border-color: var(--accent);
    }
    .text {
      min-inline-size: 0;
      text-align: start;
    }
    .why {
      display: block;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .count {
      color: var(--muted);
    }
    .generated {
      margin-block-start: 6px;
    }
    .notes li {
      font-size: 0.85rem;
      overflow-wrap: anywhere;
    }
    .notes .skipped {
      color: var(--muted);
    }
    .step {
      font-weight: 600;
    }
  `,
})
export class QueuesPanel {
  /** The graph's nodes; the open steps are counted. */
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  /** The projects' icons and names (the work graph's repos). */
  readonly repos = input<readonly RepoName[]>([]);
  private readonly byId = computed(() => new Map(this.nodes().map((n) => [n.id, n])));
  /** Each step's queue from NERV's queue state, as the Queue filter reads it. */
  readonly queues = input<ReadonlyMap<string, number>>(new Map());
  /** The Queue filter's pick ('' all). */
  readonly pick = input('');
  readonly pickChange = output<string>();
  protected readonly positionsDraft = inject(PositionsDraft);
  protected readonly t = inject(Language).t;
  protected readonly opened = signal(sectionOpen('queues'));
  protected readonly generated = signal<GeneratedQueue | null>(null);
  protected readonly busy = this.positionsDraft.busy;
  private readonly parked = computed(() => new Set(this.positionsDraft.positions().parked ?? []));
  protected readonly rows = computed(() =>
    queueRows(
      this.nodes()
        .filter((n) => n.kind === 'step' && n.state !== 'done')
        .map((n) => n.id),
      this.queues(),
      this.parked(),
    ),
  );
  private readonly store = inject(ForecastStore);
  /** B-612-T03: why each queue above the saved number is still listed, by queue; a night queue has its own place. */
  private readonly over = computed(() => {
    const saved = this.store.saved();
    const nights = new Set((saved.nights ?? []).map((n) => n.queue));
    const byId = new Map(this.nodes().map((n) => [n.id, n]));
    const batches = this.store.batches();
    const jobs = this.store.jobs();
    const landing = landingPrs(batches, null, byId);
    const active = (id: string) => {
      const node = byId.get(id);
      return !!node && (workingMarker(node, jobs, new Date())?.source ?? 'pr') !== 'pr';
    };
    return new Map(
      this.rows().flatMap((r) => {
        if (typeof r.queue !== 'number' || nights.has(r.queue)) return [];
        const facts = { batches, byId, controls: this.store.controls(), active, jobs, prs: landing.get(r.queue) };
        const why = queueOverNumber(r.queue, saved.queues ?? 1, facts, this.t());
        return why ? [[r.queue, why] as const] : [];
      }),
    );
  });
  protected readonly nextQueue = computed(() => (this.positionsDraft.positions().queues ?? []).length + 1);
  protected readonly queueName = queueName;

  constructor() {
    // Parked lives in the order file: read the positions once, as a card's move does.
    void this.positionsDraft.ready();
  }

  protected setOpen(open: boolean): void {
    this.opened.set(open);
    setSectionOpen('queues', open);
  }

  protected reason(r: QueueRow): string | undefined {
    return typeof r.queue === 'number' ? this.over().get(r.queue) : undefined;
  }

  protected label(r: QueueRow): string {
    const t = this.t();
    if (r.queue === 'parked') return t.rvParked;
    if (r.queue === 'unranked') return t.wgQueueUnranked;
    return t.rvQueue.replace('{n}', queueName(r.queue));
  }

  protected async generate(): Promise<void> {
    if (!(await this.positionsDraft.ready())) return;
    const positions = this.positionsDraft.positions();
    await this.store.readBatches();
    const jobsPerRepo = this.store.jobsPerRepo();
    const g = generateQueue(this.nodes(), {
      queues: positions.queues ?? [],
      parked: positions.parked ?? [],
      ...(jobsPerRepo === undefined ? {} : { jobsPerRepo }),
    });
    this.generated.set(g);
    if (g.steps.length)
      await this.positionsDraft.save({ positions: { ...positions, queues: [...(positions.queues ?? []), g.steps] } });
  }

  protected summary(g: GeneratedQueue): string {
    return generatedQueueNote(g, this.t());
  }

  /** B-650: a step by its project and title; one the graph does not hold by its reference as people read it. */
  protected named(id: string): string {
    return titleLabel(this.repos(), id, this.byId().get(id)?.title);
  }

  protected why(n: GeneratedNote): string {
    const t = this.t();
    const on = n.kind === 'skipped' ? `“${this.byId().get(n.on)?.title ?? refLabel(this.repos(), n.on)}”` : '';
    if (n.kind === 'taken')
      return n.why === 'docsOnly'
        ? t.wgQueueWhyDocsOnly
        : n.why === 'otherRepo'
          ? t.wgQueueWhyOtherRepo
          : t.wgQueueWhyNext;
    if (n.queue === 'parked') return t.wgQueueWhyWaitsParked.replace('{on}', on);
    return (n.why === 'sameRepo' ? t.wgQueueWhySameRepo : t.wgQueueWhyWaits)
      .replace('{n}', queueName(n.queue))
      .replace('{on}', on);
  }
}
