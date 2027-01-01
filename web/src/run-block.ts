import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxButton, BxCard, BxDisclosure, BxIconButton, BxMenu, type MenuItem } from '@voidbrain/bricks/components';
import { formatDate, nearWhen } from '../../src/dates.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import type { RepoName } from '../../src/workshop-cards.ts';
import { queueName, runAbout, runRows, runRowSummary, type RunAgent } from '../../src/queue-runs.ts';
import { ForecastStore, queuesText } from './forecast-store.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';
import { QueueHealthReading } from './queue-health.ts';
import { QueueForm } from './queue-form.ts';

/**
 * F-181-T17 (river v2, second pass): the Run block on top of the river's right column. Queues in parallel, the
 * Timeline's one setting (changing one changes the other), then one row per run: the queues that run now, and each
 * queue + Queue set for later; a row opens to its queues, each with its runner and model when + Queue added it and
 * the batch and step it runs. Its last line counts the queues and those that run an agent now (F-185-T21).
 */
@Component({
  selector: 'nerv-run-block',
  imports: [BxButton, BxCard, BxDisclosure, BxIconButton, BxMenu, NgTemplateOutlet, QueueForm],
  template: `
    <!-- The approved mock: the Run panel says it is the Timeline's setting. In the dock its bar is the dock's. -->
    @if (docked()) {
      <div class="rb-docked" data-testid="rv-run">
        <span class="rb-meta">{{ t().rvRunSame }}</span>
        <ng-container [ngTemplateOutlet]="body" />
      </div>
    } @else {
      <bx-card data-testid="rv-run" [quiet]="true" [heading]="t().rvRun">
        <span bx-card-meta class="rb-meta">{{ t().rvRunSame }}</span>
        <ng-container [ngTemplateOutlet]="body" />
      </bx-card>
    }
    <ng-template #body>
      @for (row of rows(); track row.key) {
        <div class="rb-row">
          <bx-disclosure data-testid="rv-run-row" [summary]="row.summary" [attr.title]="row.summary" [open]="row.key === 0">
            <ul class="rb-agents">
              @for (a of row.agents; track a) {
                <li class="rb-agent" data-testid="rv-run-agent" [attr.title]="a">{{ a }}</li>
              }
            </ul>
            <!-- Each row asks Misato about its agents; no code page link until the page exists. -->
            <button type="button" class="rb-ask" data-testid="rv-ask" (click)="ask(row.about)">
              {{ t().rvAskMisato }}
            </button>
          </bx-disclosure>
          @if (row.key === 0) {
            <!-- The row's ⋯ sets the queues in parallel (the Timeline's one setting): the mock has no select. -->
            <span #more class="rb-more" data-testid="rv-queues" [attr.data-queues]="queues()">
              <bx-icon-button icon="more" size="sm" [label]="t().rvRunAgents" (pressed)="menuOpen.set(true)" />
            </span>
            <bx-menu
              [items]="choices()"
              [anchor]="more"
              [label]="t().rvRunAgents"
              [(open)]="menuOpen"
              (chosen)="setQueues($event)"
            />
          }
        </div>
      }
      @if (!running()) {
        <p class="rb-idle" data-testid="rv-idle" [attr.title]="t().rvIdle">{{ t().rvIdle }}</p>
      }
      @for (gone of removed(); track gone.queue) {
        <p class="rb-removed" data-testid="rv-removed">
          {{ gone.words }}
          <bx-button size="sm" variant="secondary" (click)="bringBack.emit(gone.queue)">{{ gone.back }}</bx-button>
        </p>
      }
      <div class="rb-add bx-cluster bx-gap-2">
        <nerv-queue-form [today]="today()" [label]="t().rvAddRun" [nodes]="nodes()" [repos]="repos()" />
        <bx-button
          size="sm"
          variant="secondary"
          data-testid="rv-what-if"
          [disabled]="previewing()"
          (click)="whatIf.emit()"
          >{{ t().rvWhatIfOne }}</bx-button
        >
      </div>
      @if (creditWords(); as words) {
        <p class="rb-plan" data-testid="rv-credit">{{ words }}</p>
      }
      <p class="rb-plan" data-testid="rv-run-plan">{{ count() }}</p>
    </ng-template>
  `,
  styles: `
    .rb-docked {
      display: grid;
      gap: var(--bx-space-2);
    }
    .rb-meta,
    .rb-plan,
    .rb-idle {
      color: var(--muted);
    }
    .rb-meta {
      font-size: 0.75rem;
    }
    .rb-plan {
      margin: 0;
      font-size: 0.8rem;
    }
    /* Each run a bordered row, its ⋯ at the summary's far end (the mock). */
    .rb-row {
      position: relative;
      padding: var(--bx-space-1) var(--bx-space-2);
      border: var(--bx-line-width) solid var(--border);
      border-radius: var(--bx-radius);
    }
    .rb-row:has(.rb-more) bx-disclosure {
      padding-inline-end: 28px;
    }
    .rb-more {
      position: absolute;
      inset-block-start: var(--bx-space-1);
      inset-inline-end: var(--bx-space-1);
    }
    /* Ask Misato reads as a link (the mock): it opens the Workshop's chat with Misato. */
    .rb-ask {
      margin-block-start: var(--bx-space-1);
      padding: 0;
      border: 0;
      background: none;
      color: var(--accent);
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
    .rb-ask:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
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
    .rb-removed {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2);
      margin: 0;
    }
  `,
})
export class RunBlock {
  /** F-261-T01: drawn in a panel of the River's dock, whose bar has the title. */
  readonly docked = input(false);
  /** The queues in parallel (the forecast settings, with their default). */
  readonly queues = input.required<number>();
  /** B-612: the highest queue the River draws: the queues set for later are numbered after it. */
  readonly last = input.required<number>();
  /** What each queue runs, by number: its batch and the step an agent runs now. */
  readonly work = input<ReadonlyMap<number, string>>(new Map());
  /** Whether a batch of NERV's queue store runs; else the block says why Running is empty. */
  readonly running = input(true);
  /** Today as YYYY-MM-DD, for + Queue. */
  readonly today = input.required<string>();
  /** F-185-T78: the work graph and project names, for + Queue's choice of whole projects. */
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  readonly repos = input<readonly RepoName[]>([]);
  /** The page's time (epoch ms): a queue set for a time before it is no longer listed. */
  readonly now = input.required<number>();
  /** F-181-T21: a what-if is drawn in the river; What if waits for its Apply or Discard. */
  readonly previewing = input(false);
  /** F-181-T21: What if: +1 agent now, previewed in the river before it changes the Run rows. */
  readonly whatIf = output<void>();
  /** F-185-T43: a removed queue's Bring back: its number. */
  readonly bringBack = output<number>();

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly store = inject(ForecastStore);

  protected readonly chat = inject(MisatoChat);
  private readonly health = inject(QueueHealthReading);
  protected readonly count = computed(() => queuesText(this.queues(), this.health.working(), this.t()));
  /** F-185-T10: the queues in parallel to pick from, at least four, more when + Queue added them; the set one off. */
  protected readonly choices = computed<MenuItem[]>(() =>
    Array.from({ length: Math.max(4, this.queues()) }, (_, i) => ({
      value: String(i + 1),
      label: i === 0 ? this.t().rvAgentsOne : this.t().rvAgents.replace('{n}', String(i + 1)),
      disabled: i + 1 === this.queues(),
    })),
  );
  protected readonly menuOpen = signal(false);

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
    const spent = this.store.controlsRead() ? this.store.spend().find((s) => s.queue === a.queue)?.usd : undefined;
    const cap = t.rvRunCap.replace('{cap}', (r?.capUsd ?? 0).toFixed(2));
    return [
      t.rvQueue.replace('{n}', queueName(a.queue)),
      ...(r ? [r.runner, ...(r.model === 'default' ? [] : [r.model])] : []),
      ...(until ? [until] : []),
      // F-213-T06: the queue's total dollar cap and what its runs have spent against it.
      ...(r?.capUsd === undefined
        ? []
        : [
            // Not read, or read without this queue: the cap alone, never a spend of zero.
            spent === undefined ? cap.split(' · ')[0]! : cap.replace('{spent}', spent.toFixed(2)),
          ]),
      ...(this.work().has(a.queue) ? [this.work().get(a.queue)!] : []),
      // F-185-T26: the steps the owner named for it, run first.
      ...(r?.steps ? [t.rvRunFirst.replace('{steps}', r.steps.join(', '))] : []),
    ].join(' · ');
  }

  /** F-185-T43: the queues off the River, each with its way back. */
  protected readonly removed = computed(() =>
    this.store
      .controls()
      .filter((c) => c.removed)
      .map(({ queue }) => {
        const name = this.t().rvQueue.replace('{n}', queueName(queue));
        return {
          queue,
          words: this.t().rvRemoved.replace('{queue}', name),
          back: this.t().rvBringBack.replace('{queue}', name),
        };
      }),
  );

  protected readonly rows = computed(() => {
    const t = this.t();
    // The stopped queues are left out by number: any of them may be stopped or removed, not only the last.
    const stopped = new Set(
      this.store
        .controls()
        .filter((c) => c.control === 'stopped')
        .map((c) => c.queue),
    );
    return runRows({ ...this.store.saved(), queues: this.store.saved().queues ?? 1 }, this.now(), this.last())
      .map((row) => (row.start === 'now' ? { ...row, agents: row.agents.filter((a) => !stopped.has(a.queue)) } : row))
      .map((row, i) => ({
        key: i,
        summary: runRowSummary(
          row,
          { now: t.rvRunNow, nowOne: t.rvRunNowOne, later: t.rvRunLater, queue: t.rvQueue },
          (at) => nearWhen(at, this.now(), this.lang.lang() === 'it' ? 'it' : 'en'),
        ),
        agents: row.agents.map((a) => this.agent(a)),
      }))
      .map((r) => ({ ...r, about: runAbout(r.summary, r.agents) }));
  });

  /** F-268-T03: the API credit's limits in force, when a queue runs on it: a setting that is missing shows here. */
  protected readonly creditWords = computed(() => {
    const credit = this.store.credit();
    if (!credit || !this.store.saved().runs?.some((r) => r.runner === 'claude-sdk')) return null;
    return this.t().rvCredit.replace('{day}', credit.dayUsd.toFixed(2)).replace('{job}', credit.jobUsd.toFixed(2));
  });

  /** F-181-T30: opens the Workshop's chat with Misato, the row's agents as its About line. */
  protected ask(about: string): void {
    this.chat.ask(about);
  }

  /** F-181-T09: the queue count is the Timeline's setting: changing it here re-plans both. */
  protected setQueues(value: string): void {
    const v = Number(value);
    if (Number.isFinite(v) && v > 0) this.store.keep({ ...this.store.saved(), queues: v });
  }
}
