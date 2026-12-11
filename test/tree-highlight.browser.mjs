// @ts-check
// F-164-T33: in Chrome (run `npm run build` first), hovering or focusing a Tree row highlights as on the graph: the
// chosen highlight (F-164-T32), with the needed and waits tags of F-164-T19; rows outside it dim within text contrast;
// the switch shows in the Tree view too. Axe clean. Neutral invented data.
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

test('tree rows highlight like the graph: needed, waits, the chosen switch', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-treehl-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-treehl-home-'));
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
  const token = 't'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = (id) => `document.querySelector('.wg-tree-card[data-node-id="${id}"]')`;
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
      const dim = (id) => `${card(id)}.classList.contains('dim')`;
      await open();
      await evaluate(`document.querySelector('[data-testid="wg-view-tree"] button').click()`);
      await until(`!!document.querySelector('[data-testid="wg-tree"]')`, 10000);
      const goal = await evaluate(`!!document.querySelector('[data-testid="wg-tree-goal"]')`);
      if (goal)
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-tree-goal"]'); s.value = 'alpha:F-001-T03'; s.dispatchEvent(new Event('change')); })()`,
        );
      // F-197-T01 (requirement changed: the Tree is project › area › record › step, folded): open the rows down to
      // the three steps.
      await until(
        `(() => { document.querySelector('.wg-tree-toggle[aria-expanded="false"]')?.click(); return ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'].every((id) => !!document.querySelector('.wg-tree-card[data-node-id="' + id + '"]')); })()`,
        10000,
      );
      // The switch is reachable from the Tree view; Chain by default.
      assert.equal(
        await evaluate(`document.querySelector('[data-testid="wg-hl-chain"] button').getAttribute('aria-pressed')`),
        'true',
      );

      // Chain: hovering the middle row tags its prerequisite "needed" and its dependent "waits".
      await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseenter'))`);
      await until(`${tag('alpha:F-001-T01')} === 'needed'`, 5000);
      assert.equal(await evaluate(tag('alpha:F-001-T03')), 'waits');
      assert.equal(await evaluate(lit('alpha:F-001-T01')), true);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with a tree row highlighted');
      await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseleave'))`);
      await until(`${tag('alpha:F-001-T01')} === ''`, 5000);

      // Area, by keyboard focus: the docs row lights alone; the core rows dim.
      await evaluate(`document.querySelector('[data-testid="wg-hl-area"] button').click()`);
      await evaluate(`${card('alpha:F-001-T03')}.focus()`);
      await until(dim('alpha:F-001-T01'), 5000);
      assert.equal(await evaluate(dim('alpha:F-001-T02')), true);
      assert.equal(await evaluate(tag('alpha:F-001-T01')), '');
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
