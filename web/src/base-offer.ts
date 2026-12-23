import { Component, effect, inject, signal, untracked } from '@angular/core';
import { BxAlert, BxButton } from '@voidbrain/bricks/components';
import { BaseSwitch, type BaseOffer as Offer } from './base-switch.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { refreshShellHeaders } from './shell-cache.ts';
import { UpdateWatch } from './update-watch.ts';

/**
 * F-163-T01: when the base that served this page is off, say which known base is up and offer the switch. It never
 * switches by itself (owner, 2026-12-21): the button navigates to that base's own origin and its own pairing.
 */
@Component({
  selector: 'nerv-base-offer',
  imports: [BxAlert, BxButton],
  template: `
    @if (!updates.shown() && offer(); as o) {
      <bx-alert tone="warn" announce="polite" data-testid="base-offer">
        @for (u of o.up; track u.baseId) {
          <p data-testid="base-offer-text">{{ text(o.off, u.baseId) }}</p>
          <bx-button variant="secondary" (pressed)="bases.go(u)">{{
            t().baseOfferOpen.replace('{up}', u.baseId)
          }}</bx-button>
        }
        <p>{{ t().baseOfferNote }}</p>
      </bx-alert>
    }
  `,
  styles: `
    /* bx-alert and bx-button read the Bricks tokens: map them to the workspace's (the simple page has fewer of them). */
    :host {
      display: block;
      --bx-alert-fg: var(--text);
      --bx-text: var(--text);
      --bx-border: var(--border, var(--line));
      --bx-surface-raised: var(--panel2, var(--panel));
      --bx-warn: var(--warn, var(--accent));
    }
    bx-alert {
      margin: var(--bx-space-3);
    }
    p {
      margin: var(--bx-space-2) 0;
    }
  `,
})
export class BaseOffer {
  protected readonly t = inject(Language).t;
  protected readonly offer = signal<Offer | null>(null);
  private readonly session = inject(Session);
  protected readonly bases = inject(BaseSwitch);
  /** F-267-T03: a base that is off for its own update is not offered another: the update banner says it comes back. */
  protected readonly updates = inject(UpdateWatch);

  constructor() {
    // Signed in: this base is up, so keep its list of known bases for the day it is off.
    effect(() => {
      if (!this.session.token()) return;
      untracked(() => this.session.request('bases'))
        .then((list) => this.bases.remember(list))
        .then(() => (typeof caches === 'undefined' ? undefined : refreshShellHeaders(caches, (...a) => fetch(...a))))
        .catch(() => undefined);
    });
    void this.bases.offer().then((o) => this.offer.set(o));
  }

  protected text(off: string, up: string): string {
    return this.t().baseOfferText.replace('{off}', off).replace('{up}', up);
  }
}
