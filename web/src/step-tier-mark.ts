import { Component, computed, inject, input } from '@angular/core';
import { STEP_TIERS, type StepTier } from '../../src/step-tier.ts';
import { Language } from './language.ts';
import { tierTitle } from './step-tier-words.ts';

/** F-185-T25: a step's model tier as three bars, one, two or three filled; a step without a tier draws nothing. */
@Component({
  selector: 'nerv-step-tier',
  template: `
    @if (tier(); as own) {
      <span role="img" [attr.aria-label]="title()" [attr.title]="title()"
        ><svg viewBox="0 0 14 10" aria-hidden="true" focusable="false">
          @for (t of tiers; track t) {
            <rect
              [attr.x]="$index * 5 + 0.5"
              [attr.y]="6.5 - $index * 3"
              width="3"
              [attr.height]="3 + $index * 3"
              [attr.data-on]="$index <= tiers.indexOf(own) ? '' : null"
            />
          }</svg
      ></span>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    span {
      display: inline-flex;
      flex: none;
    }
    /* Drawn as SVG: the page's own rules for small elements do not reach it. */
    svg {
      display: block;
      flex: none;
      inline-size: 14px;
      block-size: 10px;
    }
    rect {
      fill: none;
      stroke: var(--muted);
      stroke-width: 1;
    }
    rect[data-on] {
      fill: var(--muted);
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
