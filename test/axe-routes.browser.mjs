// @ts-check
// F-190-T01: one axe pass per main route, with the harness's tools/axe-routes.mjs on NERV's own CDP driver
// (test/fixtures/browser.mjs): a serious or critical violation fails the route, a moderate or minor one is printed.
// A main page added to web/src/app.ts (or the old /dashboard/ page) is added to ROUTES. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { axeReport, axeRoutes } from '../tools/axe-routes.mjs';
import { browser } from './fixtures/browser.mjs';

/** Each main route and the expression that is true once its page has drawn. */
const ROUTES = {
  '/': `!!document.querySelector('nerv-nodo header') && !document.querySelector('nerv-nodo .connect')`,
  '/full': `document.querySelector('nerv-dashboard [role=status]')?.textContent.trim() === 'Connected · live'`,
  '/workshop': `document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 2`,
  '/coding': `!!document.querySelector('nerv-coding-jobs-card .empty')`,
  '/dashboard/': `!!document.getElementById('clock-date')?.textContent`,
};

test('@axe one axe pass per main route', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-axe-routes-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-axe-routes-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = ['alpha:F-001-T01', 'alpha:F-001-T02'];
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
    modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
    lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
  });
  store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
  const token = 'x'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      /** @param {string} route */
      const open = async (route) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + route + '#code=' + login.code });
        await until(ROUTES[/** @type {keyof typeof ROUTES} */ (route)], 30000);
      };
      const results = await axeRoutes(Object.keys(ROUTES), { open, evaluate });
      const { failed, text } = axeReport(results);
      if (text) console.log(text);
      assert.equal(failed, false, text);
      // B-303: the old dashboard's banner and its buttons sit inside a landmark, so axe reports no region there.
      const region = results.find((r) => r.route === '/dashboard/')?.reported.filter((v) => v.id === 'region') ?? [];
      assert.deepEqual(
        region.flatMap((v) => v.targets),
        [],
        'every part of /dashboard/ is inside a landmark',
      );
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
