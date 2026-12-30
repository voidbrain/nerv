import { Component, computed, inject, input } from '@angular/core';
import { BxAlert } from '@voidbrain/bricks/components';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { newCount } from '../../src/work-hours.ts';
import { Language } from './language.ts';
import { newCountText } from './measured-words.ts';

/** F-258-T10: since when the hours left are counted anew and what they were, so a lower figure is not read as work done. */
@Component({
  selector: 'nerv-new-count',
  imports: [BxAlert],
  template: `
    @if (text(); as line) {
      <bx-alert tone="info" data-testid="new-count">{{ line }}</bx-alert>
    }
  `,
  styles: `
    bx-alert {
      margin-block-end: var(--bx-space-3);
    }
  `,
})
export class NewCountNote {
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  /** Every step, where a search or a filter can narrow `nodes`. */
  readonly all = input<readonly WorkGraphNode[] | null>(null);
  private readonly language = inject(Language);
  protected readonly text = computed(() => {
    const c = newCount(this.nodes());
    return c && newCountText(c, this.language.lang(), this.nodes().length < (this.all()?.length ?? 0));
  });
}
