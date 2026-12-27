import { Component, inject } from '@angular/core';
import { BxCard } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { PushSwitch } from './push-switch.ts';

/**
 * F-130-T04: Notifications on /full, moved from the old dashboard's Settings: Turn on asks permission inside the tap,
 * subscribes this page's worker and registers it (POST /api/push/subscribe); Turn off removes it (POST
 * /api/push/unsubscribe). A Safari tab has no PushManager, so it says to open NERV from the Home Screen app.
 */
@Component({
  selector: 'nerv-push-panel',
  imports: [BxCard],
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().puTitle" headingId="dash-push" id="push">
      @if (!push.available) {
        @if (safariTab) {
          <p class="meta" data-testid="pu-unavailable">{{ t().puUnavailable }}</p>
        } @else {
          <p class="meta" data-testid="pu-note">{{ t().puNoBrowser }}</p>
        }
      } @else if (push.permission() === 'denied') {
        <p class="meta" data-testid="pu-note">{{ t().puBlocked }}</p>
      } @else if (push.checking()) {
        <p class="meta" data-testid="pu-note">{{ t().puChecking }}</p>
      } @else if (push.broken()) {
        <p class="meta" data-testid="pu-note">{{ t().puBroken }}</p>
      } @else {
        <p class="row">
          <span data-testid="pu-state">{{ push.on() ? t().puOn : t().puOff }}</span>
          <button type="button" class="open" data-testid="pu-toggle" [disabled]="push.busy()" [attr.aria-pressed]="push.on()" (click)="push.toggle()">
            {{ push.on() ? t().puTurnOff : t().puTurnOn }}
          </button>
        </p>
        <p role="status" class="meta" [class.danger]="push.failed()" [attr.data-testid]="push.declined() ? 'pu-note' : null">
          {{ push.failed() ? t().pushError : push.declined() ? t().puDeclined : '' }}
        </p>
      }
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .meta {
      color: var(--muted);
    }
    .danger {
      color: var(--danger);
    }
    .row {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
      margin: 0;
    }
    .open {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .open:hover,
    .open:focus-visible {
      border-color: var(--accent);
    }
  `,
})
export class PushPanel {
  protected readonly t = inject(Language).t;
  protected readonly push = inject(PushSwitch);
  /** Only Safari (iOS) has `navigator.standalone`: its tab can receive pushes once the app is on the Home Screen. */
  protected readonly safariTab = 'standalone' in navigator;
}
