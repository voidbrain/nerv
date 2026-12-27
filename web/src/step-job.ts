import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxTimelineTicks } from '@voidbrain/bricks/components';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import type { JobAction, JobActionsRead } from '../../src/job-events.ts';
import { jobRows, mergeActions, timelineWords } from '../../src/job-panel.ts';
import { followJob } from './job-stream.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-216-T05: the job that runs a step, on the step's row: a tick per action as they happen (🧱 Bricks' bx-timeline-ticks,
 * one picture), a link to the job's own page. A runner whose actions NERV cannot read has the word alone.
 */
@Component({
  selector: 'nerv-step-job',
  imports: [BxTimelineTicks, RouterLink],
  template: `
    <a [routerLink]="['/coding/jobs', job().jobId]" data-testid="gp-job" [attr.aria-label]="rows().length ? null : label()">
      @if (rows().length) {
        <bx-timeline-ticks compact [label]="label()" [labels]="words()" [actions]="rows()" />
      } @else {
        {{ t().gpJob }}
      }
    </a>
  `,
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
    }
    a {
      display: flex;
      align-items: center;
      min-block-size: 24px;
      color: var(--accent);
      font-size: var(--bx-font-size-sm);
    }
  `,
})
export class StepJob {
  readonly job = input.required<CodingJobSummary>();
  /** The step as its row names it. */
  readonly step = input.required<string>();

  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly label = computed(() => this.t().gpJobOf.replace('{step}', this.step()));
  protected readonly words = computed(() => timelineWords(this.language.lang()));
  private readonly actions = signal<readonly JobAction[]>([]);
  protected readonly rows = computed(() => jobRows(this.actions(), this.language.lang()));

  constructor() {
    const id = computed(() => this.job().jobId);
    effect((onCleanup) => {
      const jobId = id();
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      untracked(() => {
        this.actions.set([]);
        void followJob(this.session, jobId, controller.signal, {
          offset: () => 0,
          refused: () => {},
          event: (e) => {
            if (e.event === 'actions') this.actions.update((kept) => mergeActions(kept, e.data as JobActionsRead));
          },
        });
      });
    });
  }
}
