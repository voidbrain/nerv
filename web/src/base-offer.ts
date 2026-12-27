import { Component, effect, inject, signal, untracked } from '@angular/core';
import { BxAlert, BxButton } from '@voidbrain/bricks/components';
import { palette, type Accent } from '../../src/dashboard-theme.ts';
import { BaseSwitch, type BaseOffer as Offer } from './base-switch.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { refreshShellHeaders } from './shell-cache.ts';
import { ThemeService } from './theme.ts';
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
          <p>
            @for (b of [{ id: o.off, accent: o.offAccent }, { id: u.baseId, accent: u.accent }]; track b.id) {
              <span
                class="mark"
                aria-hidden="true"
                data-testid="base-offer-mark"
                [attr.data-base]="b.id"
                [style.--mark]="colour(b.accent)"
              ></span>
            }
            <span data-testid="base-offer-text">{{ text(o.off, u.baseId) }}</span>
          </p>
          <bx-button variant="secondary" (pressed)="bases.go(u)">{{
            t().baseOfferOpen.replace('{up}', u.baseId)
          }}</bx-button>
        }
        <p>{{ t().baseOfferNote }}</p>
      </bx-alert>
    }
  `,
  styles: `
    p {
      margin: var(--bx-space-2) 0;
    }
    /* F-163-T07: each base named in the line, in its own colour; the words name it. */
    .mark {
      display: inline-block;
      inline-size: 0.75em;
      block-size: 0.75em;
      margin-inline-end: var(--bx-space-1);
      border-radius: 50%;
      background: var(--mark);
    }
  `,
})
export class BaseOffer {
  protected readonly t = inject(Language).t;
  protected readonly offer = signal<Offer | null>(null);
  private readonly session = inject(Session);
  protected readonly bases = inject(BaseSwitch);
  private readonly theme = inject(ThemeService);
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

  /** A base's colour in the theme and mode this page has. */
  protected colour(accent: Accent): string {
    return palette({ ...this.theme.choice(), mode: this.theme.mode(), accent })['accent']!;
  }

  protected text(off: string, up: string): string {
    return this.t().baseOfferText.replace('{off}', off).replace('{up}', up);
  }
}
