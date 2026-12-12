import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton, BxDisclosure, BxIconButton } from '@voidbrain/bricks/components';
import { formatDate } from '../../src/dates.ts';
import { runRows, type RunAgent } from '../../src/queue-runs.ts';
import { ForecastStore, plannedText } from './forecast-store.ts';
import { Language } from './language.ts';
import { QueueForm } from './queue-form.ts';

/**
 * F-181-T17 (river v2, second pass): the Run block on top of the river's right column. Queues in parallel, the
 * Timeline's one setting (changing one changes the other), then one row per run: the queues that run now, and each
 * queue + Queue set for later; a row opens to its queues, each with its runner and model when + Queue added it and
 * the batch and step it runs. "Planned" in one word, the sentence behind its info button, until 𖣂 NERV:F-185-T04
 * drives the running queues.
 */
@Component({
  selector: 'nerv-run-block',
  imports: [BxButton, BxDisclosure, BxIconButton, QueueForm],
  template: `
    <section class="rb-frame" data-testid="rv-run" aria-labelledby="rb-title">
      <div class="rb-top">
        <h2 class="rb-title" id="rb-title">{{ t().rvRun }}</h2>
        <span class="rb-planned" data-testid="rv-planned">{{ t().rvRunPlanned }}</span>
        <bx-icon-button data-testid="rv-planned-info" icon="info" size="sm" [label]="planned()" />
      </div>
      <label class="rb-field"
        >{{ t().tlQueues }}
        <select data-testid="rv-queues" [value]="'' + queues()" (change)="setQueues($event)">
          @for (q of choices(); track q) {
            <option [value]="'' + q" [selected]="q === queues()">{{ q }}</option>
          }
        </select></label
      >
      @for (row of rows(); track row.key) {
        <bx-disclosure data-testid="rv-run-row" [summary]="row.summary" [attr.title]="row.summary">
          <ul class="rb-agents">
            @for (a of row.agents; track a) {
              <li class="rb-agent" data-testid="rv-run-agent" [attr.title]="a">{{ a }}</li>
            }
          </ul>
        </bx-disclosure>
      }
      @if (!running()) {
        <p class="rb-idle" data-testid="rv-idle" [attr.title]="t().rvIdle">{{ t().rvIdle }}</p>
      }
      <div class="rb-add">
        <nerv-queue-form [today]="today()" />
        <bx-button
          size="sm"
          variant="secondary"
          data-testid="rv-what-if"
          [disabled]="previewing()"
          (click)="whatIf.emit()"
          >{{ t().rvWhatIfOne }}</bx-button
        >
      </div>
    </section>
  `,
  styles: `
    .rb-frame {
      display: grid;
      gap: var(--bx-space-2);
      padding-block-end: var(--bx-space-3);
      border-block-end: 1px solid var(--border);
      min-inline-size: 0;
    }
    .rb-top {
      display: flex;
      align-items: center;
      gap: var(--bx-space-2);
    }
    .rb-title {
      margin: 0;
      font-size: 1rem;
    }
    .rb-planned,
    .rb-field,
    .rb-idle {
      color: var(--muted);
    }
    .rb-field {
      display: inline-flex;
      align-items: center;
      gap: var(--bx-space-2);
    }
    .rb-field select {
      min-block-size: 32px;
      padding: 0 0.5rem;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
    }
    .rb-field select:focus-visible {
      border-color: var(--accent);
    }
    @media (max-width: 640px) {
      .rb-field select {
        font-size: 16px;
      }
    }
    .rb-agents {
      display: grid;
      gap: var(--bx-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    /* One line each (owner 2026-12-11): a long line ends in an ellipsis, its full text the title. */
    .rb-agent,
    .rb-idle {
      margin: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .rb-add {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2);
    }
  `,
})
export class RunBlock {
  /** The queues in parallel (the forecast settings, with their default). */
  readonly queues = input.required<number>();
  /** What each queue runs, by number: its batch and the step an agent runs now. */
  readonly work = input<ReadonlyMap<number, string>>(new Map());
  /** Whether a batch of NERV's queue store runs; else the block says why Running is empty. */
  readonly running = input(true);
  /** Today as YYYY-MM-DD, for + Queue. */
  readonly today = input.required<string>();
  /** The page's time (epoch ms): a queue set for a time before it is no longer listed. */
  readonly now = input.required<number>();
  /** F-181-T21: a what-if is drawn in the river; What if waits for its Apply or Discard. */
  readonly previewing = input(false);
  /** F-181-T21: What if: +1 agent now, previewed in the river before it changes the Run rows. */
  readonly whatIf = output<void>();

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly store = inject(ForecastStore);

  protected readonly planned = computed(() => plannedText(this.queues(), this.t()));
  /** F-185-T10: the queues in parallel to pick from, at least four, more when + Queue added them. */
  protected readonly choices = computed(() => Array.from({ length: Math.max(4, this.queues()) }, (_, i) => i + 1));

  private when(at: number): string {
    const d = formatDate(new Date(at).toISOString(), this.lang.lang() === 'it' ? 'it' : 'en');
    return `${d.short} ${d.time}`;
  }

  private agent(a: RunAgent): string {
    const t = this.t();
    const r = a.run;
    const until = r?.until
      ? 'steps' in r.until
        ? t.rvRunSteps.replace('{n}', String(r.until.steps))
        : t.rvRunUntil.replace('{when}', this.when(r.until.at))
      : null;
    return [
      t.rvQueue.replace('{n}', String(a.queue)),
      ...(r ? [r.runner, r.model === 'default' ? t.qfDefault : r.model] : []),
      ...(until ? [until] : []),
      ...(this.work().has(a.queue) ? [this.work().get(a.queue)!] : []),
    ].join(' · ');
  }

  protected readonly rows = computed(() => {
    const t = this.t();
    return runRows({ ...this.store.saved(), queues: this.queues() }, this.now()).map((row, i) => ({
      key: i,
      summary:
        row.start === 'now'
          ? row.agents.length === 1
            ? t.rvRunNowOne
            : t.rvRunNow.replace('{n}', String(row.agents.length))
          : t.rvRunLater.replace('{when}', this.when(row.start)),
      agents: row.agents.map((a) => this.agent(a)),
    }));
  });

  /** F-181-T09: the queue count is the Timeline's setting: changing it here re-plans both. */
  protected setQueues(e: Event): void {
    const v = Number((e.target as HTMLSelectElement).value);
    if (Number.isFinite(v) && v > 0) this.store.keep({ ...this.store.saved(), queues: v });
  }
}
