import { inject, Service, signal } from '@angular/core';
import { pushAvailable, pushSubscribed, setPush } from './push-subscription.ts';
import { Session } from './session.ts';

/** F-130-T04, F-130-T33: this device's notifications, on or off, for Home and the Dashboard's Notifications alike. */
@Service()
export class PushSwitch {
  private readonly session = inject(Session);
  readonly available = pushAvailable();
  readonly on = signal(false);
  readonly busy = signal(false);
  readonly failed = signal(false);

  constructor() {
    if (this.available) void pushSubscribed().then((on) => this.on.set(on));
  }

  /** Called from a tap: the browser asks permission only inside one. */
  async toggle(): Promise<void> {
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
