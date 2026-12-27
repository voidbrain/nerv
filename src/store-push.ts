import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import { transaction } from './sqlite-transaction.ts';
import {
  formatBriefPushPayload,
  formatAlertPushPayload,
  formatReminderPushPayload,
  generateVapidKeys,
  sendWebPush,
  type PushSubscriptionRecord,
} from './push.ts';
import type { Reminder } from './store.ts';
import type { DeliveryChannels } from './delivery-state.ts';
import type { FailureTracker } from './failure-tracker.ts';
import type { AuthFailures } from './auth-failures.ts';

const PUSH_LABEL = 'Push delivery to the phone';
export interface StorePushHost {
  readonly db: DatabaseSync;
  readonly deliveries: DeliveryChannels;
  /** F-249-T03: false in quiet hours for an item that is not urgent. */
  mayPush(deliveryId: string, now: Date): boolean;
  getPushFetch(): typeof fetch;
  getPushSubject(): string | undefined;
  /** B-161-T03: the repeat-failure tracker of the data home; none without one. */
  readonly failures?: FailureTracker;
  /** F-138-T02: a push service refusing the Web Push key (401/403, Apple's BadJwtToken) tells the owner once. */
  readonly auth?: AuthFailures;
}

/**
 * Web Push VAPID keys, subscription persistence, and reminder push dispatch
 * extracted from Store (F-095-T04).
 */
export class StorePush {
  private readonly host: StorePushHost;

  constructor(host: StorePushHost) {
    this.host = host;
  }

  getOrGenerateVapidKeys(): { publicKey: string; privateKey: string } {
    const existing = this.host.db.prepare('SELECT public_key, private_key FROM push_vapid WHERE id=?').get('vapid') as
      { public_key: string; private_key: string } | undefined;
    if (existing) {
      return { publicKey: existing.public_key, privateKey: existing.private_key };
    }
    const generated = generateVapidKeys();
    this.host.db
      .prepare('INSERT OR IGNORE INTO push_vapid(id, public_key, private_key, created) VALUES(?, ?, ?, ?)')
      .run('vapid', generated.publicKey, generated.privateKey, new Date().toISOString());
    return generated;
  }

  pushPublicKey(): string {
    return this.getOrGenerateVapidKeys().publicKey;
  }

  /** B-170: a paired device's subscription carries its id: the device's next subscription replaces it. */
  savePushSubscription(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string;
    deviceId?: string;
  }): void {
    if (!sub || typeof sub !== 'object') throw new Error('Invalid subscription.');
    if (typeof sub.endpoint !== 'string' || !/^https?:\/\//.test(sub.endpoint) || sub.endpoint.length > 1024)
      throw new Error('Invalid subscription endpoint.');
    if (typeof sub.p256dh !== 'string' || !sub.p256dh || sub.p256dh.length > 256)
      throw new Error('Invalid subscription p256dh key.');
    if (typeof sub.auth !== 'string' || !sub.auth || sub.auth.length > 256)
      throw new Error('Invalid subscription auth secret.');
    if (sub.deviceId !== undefined && !/^[a-f0-9]{16}$/.test(sub.deviceId)) throw new Error('Invalid device id.');
    const deviceId = sub.deviceId ?? null;
    transaction(this.host.db, () => {
      if (deviceId) {
        this.host.db
          .prepare('DELETE FROM push_subscriptions WHERE device_id=? AND endpoint<>?')
          .run(deviceId, sub.endpoint);
        // B-183: an unpaired subscription on the same kind of device is a leftover of an earlier install (or one from
        // before subscriptions carried the device id); another platform's, such as a Mac browser's, stays.
        const platform = platformOf(sub.userAgent);
        const unpaired = this.host.db
          .prepare(
            'SELECT endpoint, user_agent AS userAgent FROM push_subscriptions WHERE device_id IS NULL AND endpoint<>?',
          )
          .all(sub.endpoint) as { endpoint: string; userAgent: string | null }[];
        for (const row of unpaired)
          if (platform && platformOf(row.userAgent ?? undefined) === platform)
            this.host.db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(row.endpoint);
      }
      this.host.db
        .prepare(
          'INSERT INTO push_subscriptions(endpoint, p256dh, auth, created, user_agent, device_id) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, user_agent=excluded.user_agent, device_id=excluded.device_id',
        )
        .run(sub.endpoint, sub.p256dh, sub.auth, new Date().toISOString(), sub.userAgent ?? null, deviceId);
    });
  }

  /** B-170: a revoked device gets no more pushes. Returns how many subscriptions it had. */
  forgetPushDevice(deviceId: string): number {
    return Number(this.host.db.prepare('DELETE FROM push_subscriptions WHERE device_id=?').run(deviceId).changes);
  }

  deletePushSubscription(endpoint: string): boolean {
    if (typeof endpoint !== 'string' || !endpoint) return false;
    return this.host.db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(endpoint).changes > 0;
  }

  listPushSubscriptions(): PushSubscriptionRecord[] {
    return this.host.db
      .prepare(
        'SELECT endpoint, p256dh, auth, created, user_agent AS userAgent FROM push_subscriptions ORDER BY created DESC',
      )
      .all() as unknown as PushSubscriptionRecord[];
  }

  getPushSubscription(endpoint: string): PushSubscriptionRecord | null {
    return (
      (this.host.db
        .prepare(
          'SELECT endpoint, p256dh, auth, created, user_agent AS userAgent FROM push_subscriptions WHERE endpoint=?',
        )
        .get(endpoint) as unknown as PushSubscriptionRecord | undefined) ?? null
    );
  }

  /**
   * F-004-T09, F-133: with a subscribed device a new reminder or brief goes to the phone first; without one, to Telegram.
   * F-249-T03: the one place where an item is queued for the phone. In quiet hours only an urgent one is; the rest is
   * Telegram's, which holds it for the morning message.
   */
  queuePushFirst(deliveryId: string, now: Date): void {
    const devices = (this.host.db.prepare('SELECT count(*) AS n FROM push_subscriptions').get() as { n: number }).n;
    if (devices > 0 && this.host.mayPush(deliveryId, now)) this.host.deliveries.queuePush(deliveryId, now);
  }

  async dispatchPushReminders(reminders: Reminder[]): Promise<void> {
    if (reminders.length === 0) return;
    const deliveryOf = (reminder: Reminder) =>
      (
        this.host.db
          .prepare(
            "SELECT d.id FROM deliveries d JOIN delivery_channels p ON p.delivery_id=d.id AND p.channel='push' WHERE d.reminder_id=?",
          )
          .get(reminder.id) as { id: string } | undefined
      )?.id;
    await this.pushQueued(
      reminders.map((reminder) => ({
        deliveryId: deliveryOf(reminder),
        payload: (receipt?: string) => formatReminderPushPayload(reminder, receipt),
      })),
    );
  }

  /** F-133, F-122-T04: brief- and alert-kind inbox items queued for the phone first (`queuePushFirst`), pushed like reminders. */
  async dispatchPushBriefs(deliveryIds: string[]): Promise<void> {
    if (deliveryIds.length === 0) return;
    await this.pushQueued(
      deliveryIds.map((id) => {
        const delivery = this.host.db
          .prepare(
            "SELECT d.id, d.kind, d.message FROM deliveries d JOIN delivery_channels p ON p.delivery_id=d.id AND p.channel='push' WHERE d.id=? AND d.kind IN ('brief','alert')",
          )
          .get(id) as { id: string; kind: string; message: string } | undefined;
        return {
          deliveryId: delivery?.id,
          payload: (receipt?: string) =>
            (delivery!.kind === 'alert' ? formatAlertPushPayload : formatBriefPushPayload)(
              { ...delivery!, message: redactOutput(delivery!.message) },
              receipt,
            ),
        };
      }),
    );
  }

  /**
   * Sends each inbox item queued for the phone to every subscribed device and records the push's outcome. Only items
   * queued for the phone are pushed: one Telegram already sends (no device when it was written) is not.
   */
  private async pushQueued(
    items: { deliveryId: string | undefined; payload: (receipt?: string) => object }[],
  ): Promise<void> {
    const subs = this.listPushSubscriptions();
    if (subs.length === 0) {
      // Queued for the phone, but the last device went away before the send: Telegram sends it at once.
      for (const { deliveryId } of items)
        if (deliveryId) this.host.deliveries.record(deliveryId, 'push', 'failed', new Date(), 'no subscribed device');
      return;
    }
    const vapid = this.getOrGenerateVapidKeys();
    const pushFetch = this.host.getPushFetch();
    let subject: string | undefined;
    try {
      subject = this.host.getPushSubject();
    } catch (error) {
      console.error(
        `push: ${error instanceof Error ? error.message : 'invalid push config'}; using the default subject`,
      );
    }
    for (const { deliveryId, payload: format } of items) {
      if (!deliveryId) continue;
      const payload = format(this.host.deliveries.pushReceipt(deliveryId));
      // F-124-T01: the push service accepted it for at least one device (sent), or for none (failed, last reason).
      let accepted = false;
      let lastReason = 'send failed';
      let keyRefused: string | undefined;
      for (const sub of subs) {
        const host = endpointHost(sub.endpoint);
        try {
          const res = await sendWebPush(sub, payload, { ...vapid, subject }, pushFetch);
          this.recordResult(res.ok, res.status, res.reason);
          if (keyRefusal(res.status, res.reason))
            keyRefused = `HTTP ${res.status}${res.reason ? ` ${res.reason}` : ''}`;
          if (res.ok) accepted = true;
          else {
            lastReason = `HTTP ${res.status}${res.reason ? ` ${res.reason}` : ''}`;
            console.error(`push: delivery to ${host} failed: ${lastReason}`);
          }
          if (res.expired) {
            this.deletePushSubscription(sub.endpoint);
          }
        } catch (error) {
          // Push dispatch error does not break local delivery, but it is no longer silent.
          const reason = error instanceof Error ? error.message.slice(0, 120) : 'send failed';
          this.recordResult(false, 0, reason);
          lastReason = reason;
          console.error(`push: delivery to ${host} failed: ${reason}`);
        }
      }
      this.host.deliveries.record(
        deliveryId,
        'push',
        accepted ? 'sent' : 'failed',
        new Date(),
        accepted ? undefined : lastReason,
      );
      // Review of F-138-T02: one outcome per send, so a stale device refused beside one that accepts is no key failure.
      if (accepted) this.host.auth?.succeeded('web-push');
      else if (keyRefused) this.host.auth?.failed('web-push', keyRefused);
      if (accepted) this.host.failures?.succeeded('push', PUSH_LABEL);
      else
        this.host.failures?.failed('push', deliveryId, PUSH_LABEL, lastReason, {
          inARow: 'twice in a row',
          next: 'Telegram delivers meanwhile.',
        });
    }
  }

  private recordResult(ok: boolean, status: number, reason?: string): void {
    this.host.db
      .prepare(
        'INSERT INTO push_last_result(id, at, ok, status, reason) VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET at=excluded.at, ok=excluded.ok, status=excluded.status, reason=excluded.reason',
      )
      .run('last', new Date().toISOString(), ok ? 1 : 0, status, reason ?? null);
  }

  /**
   * F-152: `lastOpened` is when the owner last opened a push on the phone (its receipt came back). B-183: `devices`
   * counts subscriptions bound to a paired device, as Settings lists them; `unpaired` the rest, which still get pushes.
   */
  status(): {
    devices: number;
    unpaired: number;
    last: { at: string; ok: boolean; status: number; reason: string | null } | null;
    lastOpened: string | null;
  } {
    const counts = this.host.db
      .prepare('SELECT count(device_id) AS devices, count(*) - count(device_id) AS unpaired FROM push_subscriptions')
      .get() as { devices: number; unpaired: number };
    const row = this.host.db.prepare('SELECT at, ok, status, reason FROM push_last_result WHERE id=?').get('last') as
      { at: string; ok: number; status: number; reason: string | null } | undefined;
    const opened = this.host.db
      .prepare("SELECT max(opened_at) AS at FROM delivery_channels WHERE channel='push'")
      .get() as { at: string | null };
    return {
      devices: counts.devices,
      unpaired: counts.unpaired,
      last: row ? { at: row.at, ok: row.ok === 1, status: row.status, reason: row.reason } : null,
      lastOpened: opened.at,
    };
  }
}

/** B-183: the first word in a user agent's parentheses (iPhone, iPad, Macintosh, Windows NT 10.0, …), or ''. */
function platformOf(userAgent: string | undefined): string {
  return /\(([^;)]+)/.exec(userAgent ?? '')?.[1]?.trim() ?? '';
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'unknown host';
  }
}

/**
 * F-138-T02: the push service refused the Web Push key itself: a 401, or a 403 with one of Apple's JWT reasons. Any other
 * 403 (FCM's key mismatch for one old subscription, a policy refusal) is about that subscription, not the key.
 */
function keyRefusal(status: number, reason: string | undefined): boolean {
  return (
    status === 401 || (status === 403 && /^(BadJwtToken|ExpiredProviderToken|InvalidProviderToken)$/.test(reason ?? ''))
  );
}
