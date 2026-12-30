// @ts-check
// F-254-T02 (owner 2026-12-22: "NOT REALLY working offline btw"): the Workshop is opened once with its base answering;
// then every call to the base fails as if it were gone, the page is opened again, and it still shows the saved data with
// its age and an offline mark. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test(
  'the Workshop shows its saved data, its age and an offline mark when the base is gone',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-offline-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-offline-home-'));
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
          title: 'Invented owner check',
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          ownerKind: 'check',
          ownerHours: 0.25,
          agentHours: 0,
          remainingHours: 0.25,
          dependsOn: [],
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
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ sel) => `document.querySelector(${JSON.stringify(sel)})`;
    try {
      await browser(async ({ page, evaluate, until, on, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        // Saved after the first read: give the page its moment to write.
        await new Promise((done) => setTimeout(done, 1500));

        // The base goes away: every call to it fails as a lost connection does.
        on('Fetch.requestPaused', (/** @type {any} */ p) => {
          const fail = p.request.url.includes('/api/');
          void page(fail ? 'Fetch.failRequest' : 'Fetch.continueRequest', {
            requestId: p.requestId,
            ...(fail ? { errorReason: 'InternetDisconnected' } : {}),
          });
        });
        await page('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        await page('Page.reload');
        await until(`!!${q('[data-testid="offline-mark"]')}`, 30000);
        assert.match(await evaluate(`${q('[data-testid="offline-mark"]')}.innerText`), /saved .* ago|saved just now/);
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
