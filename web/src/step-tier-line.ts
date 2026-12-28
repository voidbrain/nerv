import { booleanAttribute, Component, computed, inject, input } from '@angular/core';
import { BxLevelBars } from '@voidbrain/bricks/components';
import type { StepTier } from '../../src/step-tier.ts';
import { Language } from './language.ts';
import { tierLevel } from './step-tier-words.ts';

export { tierLevel } from './step-tier-words.ts';

/** F-185-T25: a step's model tier as small bars with its words beside them; `bars`: on a card, the words on hover. */
@Component({
  selector: 'nerv-step-tier',
  imports: [BxLevelBars],
  template: `@if (level(); as l) {
    @if (bars()) {
      <bx-level-bars [level]="l" />
    } @else {
      · <bx-level-bars silent [level]="l" />&ngsp;<span data-testid="wg-tier">{{ l.label }}</span>
    }
  }`,
  // On a card, which spaces its parts, it takes no place of its own and is as quiet as the category's icon.
  styles: `
    :host([bars]) {
      display: contents;
      color: var(--muted);
    }
  `,
})
export class StepTierLine {
  private readonly lang = inject(Language);
  readonly tier = input<StepTier | null | undefined>(null);
  readonly bars = input(false, { transform: booleanAttribute });
  protected readonly level = computed(() => tierLevel(this.tier(), this.lang.lang()));
}
