// @ts-check
// F-164-T18: the Workshop's two line switches, Dependencies and Order (flow), are remembered on this device like the
// other view settings: a switch turned off stays off after a reload. In Chrome (run `npm run build` first). Neutral
// invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('the line switches are remembered after a reload', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-lines-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-lines-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = Array.from({ length: 10 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((id) => ({
      id,
      repo: 'alpha',
      stepId: id.split(':')[1],
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    })),
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    workshopViews: () => ({ showDone: false, expanded: true }),
  });
  const token = 'c'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 10`, 30000);
      const on = (id) => `document.querySelector('[data-testid="${id}"] button').getAttribute('aria-checked')`;
      assert.equal(await evaluate(on('wg-lines-flow')), 'true', 'both kinds are on by default');
      assert.equal(await evaluate(on('wg-lines-deps')), 'true');
      await evaluate(`document.querySelector('[data-testid="wg-lines-flow"] button').click()`);
      await until(`${on('wg-lines-flow')} === 'false'`, 5000);
      await page('Page.reload', {});
      await until(`document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 10`, 30000);
      assert.equal(await evaluate(on('wg-lines-flow')), 'false', 'Order stays off after a reload');
      assert.equal(await evaluate(on('wg-lines-deps')), 'true');
      await evaluate(`document.querySelector('[data-testid="wg-lines-flow"] button').click()`);
      await until(`${on('wg-lines-flow')} === 'true'`, 5000);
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
});
