/**
 * F-163-T01: the service worker keeps the page with the headers it had when this version was installed, and serves that
 * copy until the next version, even after a reload. Its Content-Security-Policy names the bases the page may ask, so a
 * base known since then would never be asked. This puts the page's current headers in the worker's cache, only when the
 * page itself is the same.
 */
export async function refreshShellHeaders(store: CacheStorage, load: typeof fetch): Promise<void> {
  const names = (await store.keys()).filter((name) => name.endsWith(':assets:shell:cache'));
  if (!names.length) return;
  // ngsw-bypass: from the base, not from the worker.
  const fresh = await load('/index.html?ngsw-bypass=true', { cache: 'no-store' });
  if (!fresh.ok) return;
  const policy = fresh.headers.get('content-security-policy');
  if (!policy) return; // not the base's own answer: the cached page must never lose its policy
  const text = await fresh.clone().text();
  for (const name of names) {
    const cache = await store.open(name);
    const kept = await cache.match('/index.html');
    if (kept && kept.headers.get('content-security-policy') !== policy && (await kept.text()) === text)
      await cache.put('/index.html', fresh.clone());
  }
}
