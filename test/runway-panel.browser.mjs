// @ts-check
// F-164-T31: the runway panel in the Workshop end to end in Chrome (run `npm run build` first): per project the doable
// agent hours, the blocks the rest reaches (a block that is a step opens it), the projects with nothing to do, the
// source problems, the block named in a blocked step's panel, the grant command when not set up; axe clean, phone
// width. Neutral invented data.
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
const text = (sel) => `document.querySelector('${sel}')?.textContent ?? ''`;

test(
  'runway panel: hours, blocks, nothing to do, source problems, the block in the step panel',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-runway-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-runway-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T09', { lane: 'owner', ownerKind: 'decision' }),
        step('alpha:F-001-T01', {
          state: 'locked',
          dependsOn: ['alpha:F-001-T09'],
          block: { kind: 'owner', id: 'alpha:F-001-T09' },
        }),
        step('alpha:F-001-T02'),
      ],
      edges: [{ from: 'alpha:F-001-T09', to: 'alpha:F-001-T01', crossRepo: false }],
      sourceProblems: [{ repo: 'beta', message: 'docs/work/tasks/F-004-T01.json: invented bad JSON' }],
    });
    const ready = {
      state: 'ready',
      runway: [
        {
          repo: 'alpha',
          agentHours: 3.5,
          atLeast: true,
          unestimated: ['alpha:F-001-T02'],
          blocks: [{ kind: 'owner', id: 'alpha:F-001-T09' }],
          unblockOwnerHours: 0.5,
        },
        { repo: 'beta', agentHours: 0, atLeast: false, unestimated: [], blocks: [], unblockOwnerHours: 0 },
      ],
      nothingToDo: [{ repo: 'beta', why: 'no open agent work' }],
      unknown: [{ repo: 'gamma', reason: 'repository unreadable' }],
    };
    /** @type {unknown} */
    let runwayView = ready;
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRunway: () => runwayView,
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-runway"]')`, 30000);
        };
        await open();
        await until(`/alpha/.test(${text('[data-testid="wg-runway"]')})`, 30000);
        const panel = await evaluate(text('[data-testid="wg-runway"]'));
        assert.match(panel, /alpha[\s\S]*at least 3\.5 h/);
        assert.match(panel, /owner step[\s\S]*alpha:F-001-T09/);
        assert.match(panel, /0\.5 h of yours unblocks/);
        assert.match(panel, /Nothing to do[\s\S]*beta[\s\S]*no open agent work/);
        assert.match(
          panel,
          /Source problems[\s\S]*beta[\s\S]*invented bad JSON[\s\S]*gamma[\s\S]*repository unreadable/,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the runway');

        // A block that is a step opens its panel; a blocked step's panel names its block.
        await evaluate(`document.querySelector('[data-testid="wg-runway-block"] button').click()`);
        await until(`/alpha:F-001-T09/.test(${text('[data-testid="wg-detail"]')})`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-block"]')`, 10000);
        assert.match(await evaluate(text('[data-testid="wg-block"]')), /owner step alpha:F-001-T09/);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with a blocked step open');

        // Phone width: the panel fits.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]')?.click()`);
        await until(
          `(() => { const p = document.querySelector('[data-testid="wg-runway"]'); return p && p.scrollWidth <= p.clientWidth + 1; })()`,
          10000,
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });

        // Not set up: the grant command, as on the Order tab.
        runwayView = { state: 'not-set-up', commands: ['nerv tools grant coordinator/runway'] };
        await open();
        await until(`/nerv tools grant coordinator\\/runway/.test(${text('[data-testid="wg-runway"]')})`, 30000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe when not set up');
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
