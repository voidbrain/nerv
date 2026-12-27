/**
 * F-130-T04: Web Push for the workspace, shared by Home and /full (push-switch.ts). The permission is
 * asked only inside a tap (`setPush(true, …)` called from a click); a Safari tab has no PushManager, so it reports
 * unavailable and the page says to open the Home Screen app.
 */
type Request = (path: string, init?: RequestInit) => Promise<unknown>;

/** Whether this page can receive pushes: a service worker, PushManager and notifications. */
export function pushAvailable(): boolean {
  return (
    typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  );
}

/** F-130-T43: the person did not allow notifications when asked (the browser's answer was not "granted"). */
export class PermissionDeclined extends Error {}

/** Whether this page's worker holds a push subscription; throws when the worker cannot be reached. */
export async function pushSubscribed(): Promise<boolean> {
  const reg = await navigator.serviceWorker.ready;
  return !!(await reg.pushManager.getSubscription());
}

function keyBytes(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/**
 * Turns push on (asks permission, subscribes with the service's VAPID key, registers the subscription) or off
 * (unsubscribes here, then removes it from the service). Throws when it cannot.
 */
export async function setPush(on: boolean, request: Request): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (!on) {
    if (!existing) return;
    await existing.unsubscribe();
    await request('push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: existing.endpoint }) });
    return;
  }
  if (existing) return;
  if ((await Notification.requestPermission()) !== 'granted') throw new PermissionDeclined('Permission denied');
  const key = (await request('push/key')) as { publicKey?: string };
  if (!key?.publicKey) throw new Error('No VAPID key');
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(key.publicKey) as unknown as BufferSource,
  });
  await request('push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.toJSON().keys, userAgent: navigator.userAgent }),
  });
}
