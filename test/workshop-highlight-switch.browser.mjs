// @ts-check
// F-164-T32: the highlight switch in Chrome (run `npm run build` first): Chain, Area or Record decides what hovering or
// focusing a card lights; the choice is remembered on this device; axe clean. Neutral invented data.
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

test('the highlight switch: chain, area or record, remembered', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-hlswitch-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-hlswitch-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const step = (id, dependsOn = [], area = 'core') => ({
    id,
    repo: 'alpha',
    stepId: id.split(':')[1],
    parent: id.split(':')[1].slice(0, 5),
    kind: 'step',
    title: `Invented step ${id}`,
    state: dependsOn.length ? 'locked' : 'available',
    areas: [area],
    area,
    remainingHours: 2,
    dependsOn,
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01'),
      step('alpha:F-001-T02', ['alpha:F-001-T01']),
      step('alpha:F-001-T03', ['alpha:F-001-T02'], 'docs'),
      step('alpha:F-002-T01'),
    ],
    edges: [
      { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
      { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', crossRepo: false },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
  });
  const token = 's'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
  const tag = (id) => `${card(id)}.querySelector('[data-testid="wg-role"]')?.textContent.trim() ?? ''`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const open = async () => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-hl-chain"] button')`, 30000);
      };
      const lit = (id) => `${card(id)}.classList.contains('lineage')`;
      const pressed = (k) => `document.querySelector('[data-testid="wg-hl-${k}"] button').getAttribute('aria-pressed')`;
      await open();
      await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
      assert.equal(await evaluate(pressed('chain')), 'true');

      // Area: hovering a core step lights the other core steps, not the docs one; no needed or waits tags.
      await evaluate(`document.querySelector('[data-testid="wg-hl-area"] button').click()`);
      await evaluate(`${card('alpha:F-001-T01')}.dispatchEvent(new MouseEvent('mouseenter'))`);
      await until(lit('alpha:F-002-T01'), 5000);
      assert.equal(await evaluate(lit('alpha:F-001-T02')), true);
      assert.equal(await evaluate(lit('alpha:F-001-T03')), false);
      assert.equal(await evaluate(tag('alpha:F-002-T01')), '');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the area lit');
      await evaluate(`${card('alpha:F-001-T01')}.dispatchEvent(new MouseEvent('mouseleave'))`);
      // B-298: leaving a card keeps its highlight for 150 ms; entering another card within it switches straight to it,
      // with no frame where nothing is lit; over empty space the normal state returns after 150 ms.
      const nodes = `[...document.querySelectorAll('.wg-node[data-node-id]')]`;
      const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`;
      await until(`!${nodes}.some((c) => c.classList.contains('lineage'))`, 5000);
      assert.deepEqual(
        await evaluate(`(async () => {
          ${card('alpha:F-001-T01')}.dispatchEvent(new MouseEvent('mouseenter'));
          await ${frames};
          let gap = false;
          const watch = new MutationObserver(() => {
            if (!${nodes}.some((c) => c.classList.contains('lineage'))) gap = true;
          });
          watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
          ${card('alpha:F-001-T01')}.dispatchEvent(new MouseEvent('mouseleave'));
          await ${frames};
          const held = ${lit('alpha:F-002-T01')};
          ${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseenter'));
          await ${frames};
          watch.disconnect();
          return { held, gap, next: ${lit('alpha:F-001-T01')} };
        })()`),
        { held: true, gap: false, next: true },
        'held after leaving, then straight to the next card',
      );
      await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseleave'))`);
      await until(`!${nodes}.some((c) => c.classList.contains('lineage'))`, 5000);

      // Record: keyboard focus lights the other steps of F-001, not F-002.
      await evaluate(`document.querySelector('[data-testid="wg-hl-record"] button').click()`);
      await evaluate(`${card('alpha:F-001-T01')}.focus()`);
      await until(lit('alpha:F-001-T03'), 5000);
      assert.equal(await evaluate(lit('alpha:F-002-T01')), false);

      // Remembered on this device.
      await open();
      assert.equal(await evaluate(pressed('record')), 'true');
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
