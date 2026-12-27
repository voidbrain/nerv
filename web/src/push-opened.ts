/**
 * F-130-T44 (B-170 on the old app): iOS may drop the worker's report of a tapped notification, so the page reports it
 * too: the receipt in its address (?opened=), and, on load and whenever the app is looked at again, each receipt
 * workspace-sw.js kept whose notification the phone had listed and no longer shows. No sign-in is needed: the receipt
 * is the credential, and a repeat keeps the first time.
 */
const KEPT = 'nerv-push-app';

export async function reportOpenedPushes(win: Window & typeof globalThis): Promise<void> {
  const report = (receipt: string) =>
    win
      .fetch('/api/push/opened', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'ngsw-bypass': '1' },
        body: JSON.stringify({ receipt, via: 'page' }),
      })
      .then(
        (r) => r.ok || r.status === 404,
        () => false,
      );
  const kept = async () => {
    try {
      const cache = await win.caches.open(KEPT);
      const entries = await cache.keys();
      if (!entries.length) return;
      const reg = await win.navigator.serviceWorker.getRegistration('/');
      const shown = new Set((await reg!.getNotifications()).map((n) => n.tag));
      for (const entry of entries) {
        const receipt = entry.url.split('/').pop()!;
        // Only one the worker saw listed: on a phone that lists none, a missing notification says nothing.
        if (shown.has('nerv-push-' + receipt) || (await (await cache.match(entry))!.text()) !== 'listed') continue;
        if (await report(receipt)) await cache.delete(entry);
      }
    } catch {
      // No worker, cache or list here: the worker's own report and the Telegram fallback remain.
    }
  };
  const { pathname, search, hash } = win.location;
  const opened = /^\?opened=([A-Za-z0-9_-]{24})$/.exec(search);
  if (opened) win.history.replaceState(null, '', pathname + hash);
  win.document.addEventListener('visibilitychange', () => {
    if (win.document.visibilityState === 'visible') void kept();
  });
  if (opened) await report(opened[1]!);
  await kept();
}
