import { Component, effect, inject, signal } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { BaseSwitch, type BaseOffer as Offer } from './base-switch.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-163-T01: when the base that served this page is off, say which known base is up and offer the switch. It never
 * switches by itself (owner, 2026-12-21): the button navigates to that base's own origin and its own pairing.
 */
@Component({
  selector: 'nerv-base-offer',
  imports: [BxButton],
  template: `
    @if (offer(); as o) {
      <section class="base-offer" role="status" [attr.aria-label]="t().baseOfferTitle" data-testid="base-offer">
        @for (u of o.up; track u.baseId) {
          <p data-testid="base-offer-text">{{ text(o.off, u.baseId) }}</p>
          <bx-button variant="secondary" (pressed)="go(u)">{{ t().baseOfferOpen.replace('{up}', u.baseId) }}</bx-button>
        }
        <p class="note">{{ t().baseOfferNote }}</p>
      </section>
    }
  `,
  styles: `
    .base-offer {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      border: 1px solid var(--accent);
      background: var(--panel);
      border-radius: 8px;
      padding: 12px 20px;
      margin: 12px;
    }
    p {
      margin: 0;
      flex: 1 1 240px;
      color: var(--text);
    }
    .note {
      flex-basis: 100%;
      color: var(--muted, var(--text));
      font-size: 0.875rem;
    }
  `,
})
export class BaseOffer {
  readonly t = inject(Language).t;
  readonly offer = signal<Offer | null>(null);
  private readonly session = inject(Session);
  private readonly bases = inject(BaseSwitch);

  constructor() {
    // Signed in: this base is up, so keep its list of known bases for the day it is off.
    effect(() => {
      if (!this.session.token()) return;
      this.session
        .request('bases')
        .then((list) => this.bases.remember(list))
        .catch(() => undefined);
    });
    void this.bases.offer().then((o) => this.offer.set(o));
  }

  text(off: string, up: string): string {
    return this.t().baseOfferText.replace('{off}', off).replace('{up}', up);
  }

  go(target: { baseId: string; origin: string }): void {
    this.bases.go(target);
  }
}
