// @ts-check
// B-453-T01: two settings saves in a row, the first one's reply delayed past the second's. The newer change stays on
// screen and in the saved settings. A proxy in front of the service holds back the first PUT of the forecast settings;
// the saves are two queues added from the + Queue form. In Chrome (run `npm run build` first). Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('an older settings save reply never overwrites a newer change', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-saves-order-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-saves-order-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      {
        id: 'alpha:F-001-T01',
        repo: 'alpha',
        stepId: 'F-001-T01',
        parent: 'F-001',
        kind: 'step',
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        agentHours: 1,
        remainingHours: 1,
        dependsOn: [],
        title: 'Invented agent step',
        placement: 1,
        source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
      },
    ],
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
  });
  const token = 's'.repeat(32);
  const inner = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => inner.listen(0, '127.0.0.1', () => done(undefined)));
  const innerPort = /** @type {import('node:net').AddressInfo} */ (inner.address()).port;
  let held = false;
  // The proxy forwards everything; the first PUT of the settings goes on a second late.
  const proxy = createServer((req, res) => {
    const forward = () =>
      req.pipe(
        httpRequest(
          { host: '127.0.0.1', port: innerPort, path: req.url, method: req.method, headers: req.headers },
          (r) => {
            res.writeHead(r.statusCode ?? 502, r.headers);
            r.pipe(res);
          },
        ),
      );
    if (req.method === 'PUT' && req.url?.endsWith('/live-index/forecast-settings') && !held) {
      held = true;
      setTimeout(forward, 1500);
    } else forward();
  });
  await new Promise((done) => proxy.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (proxy.address()).port}`;
  const saved = async () =>
    await (
      await fetch(`http://127.0.0.1:${innerPort}/api/live-index/forecast-settings`, {
        headers: { authorization: 'Bearer ' + token },
      })
    ).json();
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const dialog = q('.rv-tools nerv-queue-form bx-dialog');
  const open = q('.rv-tools [data-testid="qf-open"] button');
  // The queues that run now share one Run row; each queue + Queue added names its runner there.
  const rows = `[...document.querySelectorAll('[data-testid="rv-run"] [data-testid="rv-run-agent"]')].filter((a) => a.textContent.includes('claude'))`;
  const addQueue = async (/** @type {(js: string) => Promise<unknown>} */ evaluate, until) => {
    await evaluate(`${open}.click()`);
    await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
    await evaluate(`${q('.rv-tools [data-testid="qf-save"] button')}.click()`);
    await until(`!${dialog}?.querySelector('dialog[open]')`, 5000);
  };
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(`http://127.0.0.1:${innerPort}/api/session/codes`, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
        })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
      await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
      await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
      await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
      await until(`!!${open}`, 10000);
      await addQueue(evaluate, until); // its PUT is held back
      await addQueue(evaluate, until); // the newer one: both queues
      await until(`${rows}.length === 2`, 5000);
      // Past the held reply: the page and the saved settings both keep two queues.
      await new Promise((r) => setTimeout(r, 4000));
      assert.equal(await evaluate(`${rows}.length`), 2, 'the older reply did not roll the page back');
      const s = await saved();
      assert.equal(s.runs?.length, 2, 'the older save did not overwrite the newer settings');
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    await new Promise((done) => {
      proxy.close(() => done(undefined));
      proxy.closeAllConnections();
    });
    await new Promise((done) => {
      inner.close(() => done(undefined));
      inner.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
