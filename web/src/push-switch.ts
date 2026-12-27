import { inject, Service, signal } from '@angular/core';
import { PermissionDeclined, pushAvailable, pushSubscribed, setPush } from './push-subscription.ts';
import { Session } from './session.ts';

/** F-130-T04, F-130-T33: this device's notifications, on or off, for Home and the Dashboard's Notifications alike. */
@Service()
export class PushSwitch {
  private readonly session = inject(Session);
  readonly available = pushAvailable();
  readonly on = signal(false);
  readonly busy = signal(false);
  readonly failed = signal(false);
  /** F-130-T43: the check of this device is still running. */
  readonly checking = signal(true);
  /** F-130-T43: this page's worker could not be reached. */
  readonly broken = signal(false);
  /** F-130-T43: the browser's permission, read again after each ask. */
  readonly permission = signal<NotificationPermission | undefined>(
    this.available ? Notification.permission : undefined,
  );
  /** F-130-T43: the last ask was not answered with "allow". */
  readonly declined = signal(false);

  constructor() {
    if (this.available) {
      pushSubscribed().then(
        (on) => {
          this.on.set(on);
          this.checking.set(false);
        },
        () => {
          this.broken.set(true);
          this.checking.set(false);
        },
      );
    }
  }

  /** Called from a tap: the browser asks permission only inside one. */
  async toggle(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    this.declined.set(false);
    try {
      const on = !this.on();
      await setPush(on, (path, init) => this.session.request(path, init));
      this.on.set(on);
    } catch (error) {
      if (error instanceof PermissionDeclined) this.declined.set(true);
      else this.failed.set(true);
    } finally {
      if (this.available) this.permission.set(Notification.permission);
      this.busy.set(false);
    }
  }
}
