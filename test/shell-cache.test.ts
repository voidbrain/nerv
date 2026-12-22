// F-163-T08: when the page may put its current headers in the service worker's cache, and when it must not. Invented
// pages; nothing reaches a network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refreshShellHeaders } from '../web/src/shell-cache.ts';

const PAGE = '<!doctype html><title>NERV</title>';
const SHELL = 'ngsw:/:db:hash:assets:shell:cache';
const reply = (policy: string | null, body = PAGE, status = 200) =>
  new Response(body, { status, headers: policy ? { 'content-security-policy': policy } : {} });

async function refresh(fresh: () => Response | Promise<Response>, kept = reply('old'), name = SHELL) {
  const caches = new Map([[name, new Map([['/index.html', kept]])]]);
  const store = {
    keys: async () => [...caches.keys()],
    open: async (n: string) => ({
      match: async (url: string) => caches.get(n)!.get(url)?.clone(),
      put: async (url: string, r: Response) => void caches.get(n)!.set(url, r),
    }),
  };
  await refreshShellHeaders(store as unknown as CacheStorage, (async () => fresh()) as typeof fetch);
  const now = caches.get(name)!.get('/index.html')!;
  return { policy: now.headers.get('content-security-policy'), body: await now.text() };
}

test('F-163-T08: the same page with another policy replaces the cached one', async () => {
  assert.deepEqual(await refresh(() => reply('new')), { policy: 'new', body: PAGE });
});

test('F-163-T08: a reply with no policy, a failed one, another page or another cache changes nothing', async () => {
  const kept = { policy: 'old', body: PAGE };
  assert.deepEqual(await refresh(() => reply(null)), kept, 'no policy');
  assert.deepEqual(await refresh(() => reply('new', PAGE, 503)), kept, 'failed');
  assert.deepEqual(await refresh(() => reply('new', '<title>Sign in to the network</title>')), kept, 'another page');
  assert.deepEqual(await refresh(() => reply('new', '')), kept, 'cut');
  assert.deepEqual(await refresh(() => reply('new'), reply('old'), 'another-app'), kept, 'not the shell cache');
  const same = reply('old');
  assert.deepEqual(await refresh(() => reply('old'), same), kept, 'same policy');
});

test('F-163-T08: a base that does not answer leaves the cached page', async () => {
  const kept = reply('old');
  await assert.rejects(refresh(() => Promise.reject(new TypeError('fetch failed')), kept));
  assert.equal(await kept.text(), PAGE);
});
