// @ts-check
// F-164-T46: the task panel shows the step's branches as a small tree, what it needs above and what waits on it
// below; a row scrolls to its card and focuses it. In Chrome (run `npm run build` first); Italian and English; axe
// clean; phone width. Neutral invented data.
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

for (const [language, words] of /** @type {const} */ ([
  ['en', { needs: 'Needs', waits: 'Waits on it' }],
  ['it', { needs: 'Ha bisogno di', waits: 'Aspettano questo' }],
])) {
  test(`the task panel shows the step's branches (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-branches-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-branches-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02', {
          state: 'locked',
          dependsOn: ['alpha:F-001-T01'],
          unlocks: ['beta:F-010-T01'],
        }),
        step('beta:F-010-T01', {
          state: 'locked',
          remainingHours: 4,
          dependsOn: ['alpha:F-001-T02', 'alpha:F-000-T09'],
        }),
      ],
      edges: [
        { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
        { from: 'alpha:F-001-T02', to: 'beta:F-010-T01', crossRepo: true },
      ],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const chips = (testid) =>
      `[...document.querySelectorAll('[data-testid="${testid}"]')].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]')`, 30000);
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').click()`);
        const tree = `document.querySelector('[data-testid="wg-branches"]')`;
        await until(`!!${tree}`, 10000);
        const text = await evaluate(`${tree}.textContent.replace(/\\s+/g, ' ')`);
        assert.ok(text.indexOf(words.needs) < text.indexOf('alpha:F-001-T01'), `needs above: ${text}`);
        assert.ok(text.indexOf(words.waits) < text.indexOf('beta:F-010-T01'), `waits below: ${text}`);
        assert.ok(text.indexOf('alpha:F-001-T01') < text.indexOf('beta:F-010-T01'), text);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the branches open');
        // a row scrolls to its card and focuses it; the panel stays on the step
        await evaluate(`${tree}.querySelector('[data-branch="beta:F-010-T01"]').click()`);
        await until(`document.activeElement?.getAttribute('data-node-id') === 'beta:F-010-T01'`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('#wg-panel-title').textContent`),
          'Invented step alpha:F-001-T02',
        );

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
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
