// @ts-check
// F-164-T40: the areas panel shows each area's colour beside its name, the same token the cards' leading edge
// uses, in Chrome (run `npm run build` first); the name stays on the card. Italian and English; axe clean. Neutral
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the areas panel is the legend of the cards' area colours (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-legend-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-legend-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, area) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      status: 'planned',
      areas: [area],
      area,
      remainingHours: 2,
      dependsOn: [],
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step('alpha:F-001-T01', 'core'), step('alpha:F-002-T01', 'docs')],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    });
    const area = (id, title, rank) => ({
      rank,
      ref: `alpha:${id}`,
      repo: 'alpha',
      id,
      title,
      known: true,
      done: 0,
      open: 1,
      hoursLeft: 2,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [area('core', 'Engine room', 1), area('docs', 'Guides', 2)],
      }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const swatch = (ref) =>
      `document.querySelector('[data-testid="wg-areas"] bx-button[data-area="${ref}"] [data-testid="wg-area-swatch"]')?.style.background`;
    const edge = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]').style.getPropertyValue('--wg-area')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(
          `!!(${swatch('alpha:core')}) && !!document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]')`,
          30000,
        );
        assert.equal(await evaluate(swatch('alpha:core')), await evaluate(edge('alpha:F-001-T01')));
        assert.equal(await evaluate(swatch('alpha:docs')), await evaluate(edge('alpha:F-002-T01')));
        assert.notEqual(await evaluate(swatch('alpha:core')), await evaluate(swatch('alpha:docs')));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the legend');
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
}
