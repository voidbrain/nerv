// @ts-check
// F-164-T66: the Workshop's side column has a Done section below Now, in Chrome (run `npm run build` first): the
// steps closed or implemented in the last 7 days, newest first, each with its project icon, ID, title and day;
// implemented ones read "to verify"; collapsed by default with its count, remembered on this device; a click opens the
// task panel and hover lights the card when it is shown. Italian and English; axe clean; phone width. Neutral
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

// The implemented step's card is striped; its text contrast on both stripes is measured in workshop-verify.
const AXE = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card, measured in workshop-verify.browser.mjs',
});
const NO_FINDINGS = { violations: [], undecided: [] };
const day = (n) =>
  new Date(Date.now() - n * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

for (const [language, words] of /** @type {const} */ ([
  ['en', { done: 'Done', verify: 'To verify' }],
  ['it', { done: 'Fatti', verify: 'Da verificare' }],
])) {
  test(`the side column lists what was finished in the last 7 days (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-done-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-done-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      status: 'planned',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { state: 'done', status: 'closed', closedOn: day(2) }),
        step('alpha:F-001-T02', { status: 'implemented', implementedOn: day(0), remainingHours: 0 }),
        step('beta:F-010-T01', { state: 'done', status: 'closed', closedOn: day(9) }),
        step('beta:F-010-T02'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const toggle = `document.querySelector('[data-testid="wg-done"] summary')`;
    const open = `document.querySelector('[data-testid="wg-done"] details').open`;
    const rows = `[...document.querySelectorAll('[data-testid="wg-done"] [data-testid="wg-done-item"]')]`;
    const login = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/workshop#code=' + (await login()) });
        await until(`!!${toggle}`, 30000);

        // Collapsed by default, with its count.
        assert.equal(await evaluate(open), false);
        assert.match(await evaluate(`${toggle}.textContent`), new RegExp(`${words.done}.*2`));

        // Open: newest first, icon, title and day (B-650: no ID); implemented reads "to verify"; nine days ago is not listed.
        await evaluate(`${toggle}.click()`);
        await until(`${open} && ${rows}.length === 2`, 5000);
        const texts = await evaluate(`${rows}.map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`);
        assert.match(texts[0], /🚦/);
        assert.match(texts[0], /alpha:F-001-T02/);
        assert.match(texts[0], /Invented step alpha:F-001-T02/);
        assert.ok(texts[0].includes(words.verify), 'implemented: to verify');
        assert.match(texts[1], /alpha:F-001-T01/);
        assert.ok(!texts[1].includes(words.verify));
        assert.equal(
          JSON.parse((await evaluate(`localStorage.getItem('nerv.workshop.sections')`)) ?? '{}').done,
          true,
          'the open section is remembered',
        );

        // Hover lights the shown card; a click opens the task panel.
        await evaluate(`${rows}[0].querySelector('bx-step-card').dispatchEvent(new MouseEvent('mouseenter'))`);
        await until(`!!document.querySelector('.wg-node.lineage[data-node-id="alpha:F-001-T02"]')`, 5000);
        await evaluate(`${rows}[0].querySelector('bx-step-card').dispatchEvent(new MouseEvent('mouseleave'))`);
        await evaluate(`${rows}[0].querySelector('button').click()`);
        await until(
          `document.querySelector('[data-testid="wg-detail"]')?.textContent.includes('alpha:F-001-T02')`,
          5000,
        );

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with Done open');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= window.innerWidth + 1`, 10000);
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
