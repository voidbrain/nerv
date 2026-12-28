import { Component, computed, inject, input } from '@angular/core';
import type { StepTier } from '../../src/step-tier.ts';
import { Language } from './language.ts';
import { tierTitle } from './step-tier-words.ts';

/** F-185-T25: a step's model tier in the words of its panel; a step without one says nothing. Its bars come with Bricks. */
@Component({
  selector: 'nerv-step-tier',
  template: `@if (words(); as said) {
    · <span data-testid="wg-tier">{{ said }}</span>
  }`,
})
export class StepTierLine {
  private readonly lang = inject(Language);
  readonly tier = input<StepTier | null | undefined>(null);
  protected readonly words = computed(() => {
    const tier = this.tier();
    return tier ? tierTitle(tier, this.lang.lang() === 'it' ? 'it' : 'en') : null;
  });
}
