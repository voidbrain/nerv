import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { largeReviews, resultsToCheck, type ReviewJobTokens, type ReviewMark } from '../../src/review-marks.ts';
import type { LiveIndexHealthView } from '../../src/workshop-health.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { toVerify } from '../../src/step-state.ts';
import { Language } from './language.ts';
import { FOLD_KEY, LAYOUT_KEY, readFolded, readLayoutChoice, VERIFY_KEY } from './work-graph.ts';

/**
 * F-166-T31: what waits for a check, two counts of different things: the results of the projects' reviews, and the steps
 * merged and not yet verified, whose words are a button that shows them in the Workshop.
 */
@Component({
  selector: 'nerv-summary-to-check',
  imports: [BxButton],
  template: `
    <p data-testid="li-summary-to-check">{{ t().smToCheckCount.replace('{n}', '' + results()) }}</p>
    @for (line of large(); track line) {
      <p data-testid="li-summary-large">{{ line }}</p>
    }
    @if (steps(); as n) {
      <p>
        <bx-button variant="ghost" size="sm" data-testid="li-summary-to-verify" (pressed)="show()">{{
          n === 1 ? t().smToVerifyOne : t().smToVerify.replace('{n}', '' + n)
        }}</bx-button>
      </p>
    }
  `,
  styles: `
    p {
      margin: 0 0 var(--bx-space-2);
      font-size: 0.8rem;
      color: var(--muted);
    }
  `,
})
export class SummaryToCheck {
  readonly view = input<LiveIndexHealthView | null>(null);
  readonly marks = input<readonly ReviewMark[]>([]);
  /** The findings declined since the view was read, by their key. */
  readonly declined = input<ReadonlyMap<string, string>>(new Map());
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  /** F-192-T24: the counted review jobs; each that used more than 3 million tokens is named with its change. */
  readonly tokens = input<readonly ReviewJobTokens[]>([]);
  /** The Workshop is set to show the steps: the card opens it. */
  readonly opened = output();
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly large = computed(() =>
    largeReviews(this.tokens()).map((job) => {
      const n = (job.tokens / 1e6).toFixed(1);
      return this.t()
        .smLargeReview.replace('{n}', this.language.lang() === 'it' ? n.replace('.', ',') : n)
        .replace('{change}', job.change ?? `${job.repo} ${job.started.slice(0, 10)}`);
    }),
  );
  protected readonly results = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? resultsToCheck(v.projects, this.marks(), new Set(this.declined().keys())) : 0;
  });
  protected readonly steps = computed(() => this.nodes().filter((n) => n.kind === 'step' && toVerify(n)).length);

  /** The Workshop's own settings on this device, read when it opens: the Kanban with its To verify column unfolded. */
  protected show(): void {
    const folded = readFolded();
    try {
      localStorage.setItem(VERIFY_KEY, 'false');
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...readLayoutChoice(), kind: 'matrix' }));
      localStorage.setItem(FOLD_KEY, JSON.stringify({ ...folded, cols: folded.cols.filter((c) => c !== 'verify') }));
    } catch {
      // storage unavailable: the Workshop opens as this device last had it
    }
    this.opened.emit();
  }
}
