// @ts-check
// F-130-T32: the Kaji line map on /full joins the real service (makeServer over an in-memory store whose bases()
// answers GET /api/bases) and the production build (run `npm run build` first): routes to the main base and the mesh
// line in its reported state, Midori's state, a packet when a peer's heartbeat moves, and a still map under reduced
// motion or on a hidden page. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';

test('F-130-T32 join: the bases map draws the Kaji line the service reports', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-bases-map-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-bases-map-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
  let peerSeen = ago(40);
  const gammaSeen = ago(30);
  const peer = (id, over) => ({
    baseId: id,
    name: id === 'NERV-02' ? 'Beta' : 'Gamma',
    address: '10.0.0.' + id.slice(-1),
    fingerprint: '0123456789abcdef',
    status: 'enrolled',
    self: false,
    online: true,
    main: false,
    health: { state: 'ok', reasons: [] },
    channelFresh: false,
    channel: null,
    ...over,
  });
  store.bases = async () => [
    {
      baseId: 'NERV-01',
      name: 'Alpha',
      address: '10.0.0.1',
      fingerprint: 'abcdef0123456789',
      status: 'enrolled',
      self: true,
      online: true,
      main: true,
      lastSeen: null,
      health: { state: 'ok', reasons: [] },
      channelFresh: true,
      channel: { mode: 'local', checkedAt: ago(30), api: { state: 'responding', at: ago(20) } },
    },
    peer('NERV-02', { lastSeen: peerSeen, reachable: ['NERV-03'] }),
    peer('NERV-03', { lastSeen: gammaSeen, reachable: ['NERV-02'] }),
  ];
  const token = 'm'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const map = `document.querySelector('nerv-bases-map')`;
  const attr = (a) => `${map}?.getAttribute('${a}')`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`(${attr('data-links')} ?? '').includes('NERV-02')`, 30000);
      assert.equal(
        await evaluate(attr('data-links')),
        'NERV-02>NERV-01:route NERV-03>NERV-01:route NERV-02>NERV-03:mesh:ok',
      );
      assert.equal(await evaluate(attr('data-midori')), 'responding');
      assert.match(
        await evaluate(`${map}.querySelector('canvas[role="img"]').getAttribute('aria-label')`),
        /3 bases, 1 reported Telegram routes/,
      );
      assert.equal(await evaluate(attr('data-animating')), 'true');
      // the canvas is drawn: some pixel is not the background
      assert.ok(
        await evaluate(
          `(() => { const c = ${map}.querySelector('canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return true; return false; })()`,
        ),
        'the map is drawn',
      );

      // a peer's heartbeat moves: the next poll sends a packet along its route
      assert.equal(await evaluate(attr('data-packets')), '0');
      peerSeen = ago(1);
      await until(`${attr('data-packets')} === '1'`, 20000);

      // reduced motion, then a hidden page, draw the map still
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await until(`${attr('data-animating')} === 'false'`, 5000);
      await page('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      await until(`${attr('data-animating')} === 'true'`, 5000);
      await evaluate(
        `Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`,
      );
      await until(`${attr('data-animating')} === 'false'`, 5000);
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
  }
});
