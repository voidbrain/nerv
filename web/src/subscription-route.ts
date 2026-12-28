import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton, type ComboboxOption } from '@voidbrain/bricks/components';
import type { ModelCatalogue } from '../../src/model-catalogue-types.ts';
import { Language } from './language.ts';

/** F-154-T08: the words of the subscription's choices, in the same register as the rest of the models panel. */
const WORDS = {
  it: {
    name: 'Claude con il tuo abbonamento',
    short: 'abbonamento',
    on: 'accesa',
    isOff: 'spenta',
    turnOn: 'Accendi',
    turnOff: 'Spegni',
    how: 'Solo per Misato e solo per te. Usa il programma Claude con cui hai fatto l’accesso su questo computer e consuma i limiti del tuo abbonamento, non il credito API.',
    inUse: 'Per spegnerla, scegli prima un altro modello per Misato.',
  },
  en: {
    name: 'Claude with your subscription',
    short: 'subscription',
    on: 'on',
    isOff: 'off',
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    how: 'Only for Misato, and only for you. It uses the Claude program you signed in to on this computer, and your subscription’s limits, not API credit.',
    inUse: 'To turn it off, first choose another model for Misato.',
  },
} as const;

/** Misato's choices by the subscription once it is on: the cloud's Claude models, in a group and by a name of their own. */
export function subscriptionOptions(catalogue: ModelCatalogue | null, lang: 'it' | 'en'): ComboboxOption[] {
  if (!catalogue?.subscription?.enabled) return [];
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
      <bx-button
        size="sm"
        variant="secondary"
        [ariaLabel]="(enabled() ? w().turnOff : w().turnOn) + ': ' + w().name"
        [disabled]="disabled() || inUse()"
        (pressed)="toggleEnabled.emit(!enabled())"
        >{{ enabled() ? w().turnOff : w().turnOn }}</bx-button
      >
      <p class="meta">{{ w().how }}{{ inUse() ? ' ' + w().inUse : '' }}</p>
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
  /** Misato answers by it now: turning it off would leave Misato without a route. */
  protected readonly inUse = computed(() => this.enabled() && this.catalogue()?.roles.misato?.route === 'subscription');
  private readonly language = inject(Language);
  protected readonly w = computed(() => WORDS[this.language.lang()]);
}
