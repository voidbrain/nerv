import { Component, inject, signal } from '@angular/core';
import { Language } from './language.ts';
import { pushAvailable, pushSubscribed, setPush } from './push-subscription.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/**
 * F-130-T04: Notifications on /full, moved from the old dashboard's Settings: Turn on asks permission inside the tap,
 * subscribes this page's worker and registers it (POST /api/push/subscribe); Turn off removes it (POST
 * /api/push/unsubscribe). A Safari tab has no PushManager, so it says to open NERV from the Home Screen app.
 */
@Component({
  selector: 'nerv-push-panel',
  imports: [Panel],
  template: `
    <nerv-panel [heading]="t().puTitle" headingId="dash-push" id="push">
      @if (!available) {
        <p class="meta" data-testid="pu-unavailable">{{ t().puUnavailable }}</p>
      } @else {
        <p class="row">
          <span data-testid="pu-state">{{ on() ? t().puOn : t().puOff }}</span>
          <button type="button" class="open" data-testid="pu-toggle" [disabled]="busy()" [attr.aria-pressed]="on()" (click)="toggle()">
            {{ on() ? t().puTurnOff : t().puTurnOn }}
          </button>
        </p>
        <p role="status" class="meta" [class.danger]="failed()">{{ failed() ? t().pushError : '' }}</p>
      }
    </nerv-panel>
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
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  protected readonly available = pushAvailable();
  protected readonly on = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  constructor() {
    if (this.available) void pushSubscribed().then((on) => this.on.set(on));
  }

  protected async toggle(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      const on = !this.on();
      await setPush(on, (path, init) => this.session.request(path, init));
      this.on.set(on);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
