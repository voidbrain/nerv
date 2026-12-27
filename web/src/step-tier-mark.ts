import { Component, computed, inject, input } from '@angular/core';
import { STEP_TIERS, type StepTier } from '../../src/step-tier.ts';
import { Language } from './language.ts';
import { tierTitle } from './step-tier-words.ts';

/** F-185-T25: a step's model tier as three bars, one, two or three filled; a step without a tier draws nothing. */
@Component({
  selector: 'nerv-step-tier',
  template: `
    @if (tier(); as own) {
      <span class="bars" role="img" [attr.aria-label]="title()" [attr.title]="title()"
        >@for (t of tiers; track t) {<i [attr.data-on]="$index <= tiers.indexOf(own) ? '' : null"></i>}</span
      >
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .bars {
      display: inline-flex;
      flex: none;
      align-items: flex-end;
      gap: 1px;
      block-size: 10px;
    }
    i {
      box-sizing: border-box;
      inline-size: 3px;
      block-size: 10px;
      border: 1px solid var(--muted);
    }
    i:nth-child(1) {
      block-size: 4px;
    }
    i:nth-child(2) {
      block-size: 7px;
    }
    i[data-on] {
      background: var(--muted);
    }
  `,
})
export class StepTierMark {
  private readonly lang = inject(Language);
  readonly tier = input<StepTier | null | undefined>(null);
  protected readonly tiers = STEP_TIERS;
  protected readonly title = computed(() => {
    const tier = this.tier();
    return tier ? tierTitle(tier, this.lang.lang() === 'it' ? 'it' : 'en') : null;
  });
}
