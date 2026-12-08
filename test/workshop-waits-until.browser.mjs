// @ts-check
// F-164-T71: in the task panel, a step waiting for a date says "Waits until <day>" in its header and beside it in
// Depends on and Unlocks, and a closed prerequisite its closing day, in Chrome (run `npm run build` first). Italian
// and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { formatDate } from '../src/dates.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const AHEAD = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
const CLOSED = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { until: 'Waits until', done: 'Done' }],
  ['it', { until: 'In attesa fino al', done: 'Fatto' }],
])) {
  const day = (/** @type {string} */ d) => formatDate(d, language).short;
  test(`the task panel names a calendar wait and a closing day (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-waits-until-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-waits-until-home-'));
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
        step('alpha:F-001-T01', { state: 'done', status: 'closed', closedOn: CLOSED }),
        step('alpha:F-001-T02', {
          state: 'locked',
          notBefore: AHEAD,
          dependsOn: ['alpha:F-001-T01'],
          unlocks: ['beta:F-010-T01'],
        }),
        step('beta:F-010-T01', {
          state: 'locked',
          notBefore: AHEAD,
          remainingHours: 4,
          dependsOn: ['alpha:F-001-T02'],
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
        await until(`${chips('wg-dep')}.length === 1`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-detail-head"] .wg-state-word').textContent.trim()`),
          `${words.until} ${day(AHEAD)}`,
        );
        assert.deepEqual(await evaluate(chips('wg-dep')), [`🚦 Alpha:F-001-T01 ${words.done} ${day(CLOSED)}`]);
        assert.deepEqual(await evaluate(chips('wg-unlock')), [`Beta:F-010-T01 ${words.until} ${day(AHEAD)}`]);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the panel open');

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
