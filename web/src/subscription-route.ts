import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton, type ComboboxOption } from '@voidbrain/bricks/components';
import type { ModelCatalogue } from '../../src/model-catalogue-types.ts';
import { Language } from './language.ts';
import { SUBSCRIPTION_WORDS as WORDS } from './subscription-words.ts';

/** Misato's choices by the subscription once it is on: the cloud's Claude models, in a group and by a name of their own. */
export function subscriptionOptions(catalogue: ModelCatalogue | null, lang: 'it' | 'en'): ComboboxOption[] {
  if (!catalogue?.subscription?.enabled || catalogue.subscription.notHere) return [];
  const words = WORDS[lang];
  return catalogue.models
    .filter((m) => m.route === 'cloud' && m.name.startsWith('claude-'))
    .map((m) => ({
      value: `subscription:${m.name}`,
      label: `${m.name} (${words.short})`,
      group: words.name,
    }));
}

/** The switch of the subscription route in the models panel; off until the owner turns it on. */
@Component({
  selector: 'nerv-subscription-route',
  imports: [BxButton],
  template: `
    <div class="row" data-setting="subscription">
      <p class="field-label">{{ w().name }}: {{ enabled() ? w().on : w().isOff }}</p>
      @if (enabled() || !notHere()) {
        <bx-button
          size="sm"
          variant="secondary"
          [ariaLabel]="(enabled() ? w().turnOff : w().turnOn) + ': ' + w().name"
          [disabled]="disabled() || inUse()"
          (pressed)="toggleEnabled.emit(!enabled())"
          >{{ enabled() ? w().turnOff : w().turnOn }}</bx-button
        >
      }
      <p class="meta">{{ notHere() ? w().onWindows : w().how }}{{ inUse() ? ' ' + w().inUse : '' }}</p>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      padding-top: 8px;
      border-top: 1px solid var(--border);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    p {
      margin: 0;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
    .field-label {
      font-weight: 600;
      color: var(--text);
    }
    .meta {
      color: var(--muted);
    }
  `,
})
export class SubscriptionRouteSection {
  readonly catalogue = input.required<ModelCatalogue | null>();
  readonly disabled = input(false);
  readonly toggleEnabled = output<boolean>();

  protected readonly enabled = computed(() => !!this.catalogue()?.subscription?.enabled);
  protected readonly notHere = computed(() => !!this.catalogue()?.subscription?.notHere);
  /** Misato answers by it now: turning it off would leave Misato without a route. */
  protected readonly inUse = computed(() => this.enabled() && this.catalogue()?.roles.misato?.route === 'subscription');
  private readonly language = inject(Language);
  protected readonly w = computed(() => WORDS[this.language.lang()]);
}
