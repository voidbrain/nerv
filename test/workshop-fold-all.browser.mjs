// @ts-check
// F-205-T01 (owner 2026-12-11: "i prefer collapse expand categories, not results"; "in pages where not makes sense, is
// it disabled?"): Collapse all folds the groups of the view on screen and Expand all opens them; every step stays counted
// in its folded group. The Treemap has no groups: both buttons stay, disabled, and say why. In Chrome (run `npm run
// build` first). Italian and English, axe. Invented data. The Timeline's areas are in test/timeline-rows.browser.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { core: '8 open · 8 h left', web: '4 open · 4 h left', why: 'no groups' },
  it: { core: '8 aperti · 8 h rimaste', web: '4 aperti · 4 h rimaste', why: 'non ha gruppi' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Collapse all folds the groups of each view, never the results (${language})`, { timeout: 180000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-fold-home-'));
    const ids = Array.from({ length: 13 }, (_, i) => `F-${String(i + 1).padStart(3, '0')}-T01`);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: ids.map((stepId, i) => ({
        id: `alpha:${stepId}`,
        repo: 'alpha',
        stepId,
        parent: stepId.slice(0, 5),
        kind: 'step',
        title: `Invented step ${i + 1}`,
        status: i === 12 ? 'closed' : 'planned',
        state: i === 12 ? 'done' : 'available',
        areas: [i % 3 ? 'core' : 'web'],
        area: i % 3 ? 'core' : 'web',
        remainingHours: i === 12 ? 0 : 1,
        placement: i + 1,
        areaRank: i % 3 ? 0 : 1,
        dependsOn: i ? [`alpha:${ids[0]}`] : [],
        source: { file: `docs/work/tasks/${stepId}.json`, url: null },
      })),
      edges: ids.slice(1).map((x) => ({ from: `alpha:${ids[0]}`, to: `alpha:${x}` })),
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      records: ids.map((x, i) => ({
        id: `alpha:${x.slice(0, 5)}`,
        repo: 'alpha',
        recordId: x.slice(0, 5),
        kind: 'F',
        title: `Invented record ${i + 1}`,
        priority: 'P2',
        status: i === 12 ? 'Closed' : 'Open',
        steps: 1,
        stepsDone: i === 12 ? 1 : 0,
      })),
    });
    let views = { showDone: false, expanded: false };
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexOrder: () => ({ state: 'ready', order: ids.map((x) => `alpha:${x}`) }),
      workshopViews: () => ({
        get: () => views,
        save: (/** @type {object} */ v) => (views = { ...views, ...v }),
      }),
    });
    const token = 'w'.repeat(32);
    const webRoot = resolve('dist/web/browser');
    const server = makeServer(store, token, { webRoot, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (/** @type {string} */ x) => `document.querySelector('[data-testid="${x}"] button')`;
    const count = (/** @type {string} */ css) => `document.querySelectorAll(${JSON.stringify(css)}).length`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const headers = { authorization: 'Bearer ' + token };
        const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const press = (/** @type {string} */ x) => evaluate(`${button(x)}.click()`);
        const axe = async (/** @type {string} */ what) => {
          await evaluate(AXE_SOURCE);
          const found = await evaluate(axeRun('nerv-live-index-card'));
          assert.deepEqual(found, { violations: [], undecided: [] }, `axe, ${what}`);
        };
        const CARD = '.wg-node-box[data-node-id]';
        const HEAD = '[data-testid="wg-area-head"]';
        await until(`${count(CARD)} === 12`, 30000);

        for (const view of ['wg-view-graph', 'wg-layout-list']) {
          await press(view);
          await until(`${count(CARD)} === 12 && ${count(HEAD)} === 0`, 5000);
          await press('wg-collapse-all');
          await until(`${count(HEAD)} === 2 && ${count(CARD)} === 0`, 5000);
          const heads = await evaluate(
            `[...document.querySelectorAll('${HEAD}')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`,
          );
          assert.ok(heads[0].includes('web') && heads[0].includes(words.web), heads[0]);
          assert.ok(heads[1].includes('core') && heads[1].includes(words.core), heads[1]);
          await axe(`${view}, folded`);
          // One area opens alone, and its first step takes the focus.
          await evaluate(`document.querySelectorAll('${HEAD}')[0].click()`);
          await until(`${count(HEAD)} === 1 && ${count(CARD)} === 4`, 5000);
          await until(`document.activeElement?.dataset.nodeId === 'alpha:${ids[0]}'`, 5000);
          await press('wg-expand-all');
          await until(`${count(HEAD)} === 0 && ${count(CARD)} === 12`, 5000);
        }

        await press('wg-layout-matrix');
        await until(`${count('[data-testid="wg-head-row"]')} === 2 && ${count(CARD)} > 0`, 5000);
        // The Kanban draws the cards on and near the screen, so not all twelve.
        const near = await evaluate(count(CARD));
        await press('wg-collapse-all');
        await until(`${count(CARD)} === 0 && ${count('[data-testid="wg-recap"]')} > 0`, 5000);
        await press('wg-expand-all');
        await until(`${count(CARD)} === ${near} && ${count('[data-testid="wg-recap"]')} === 0`, 5000);

        const ROW = '.wg-tree-card';
        await press('wg-view-tree');
        await until(`${count('[data-testid="wg-tree-group"]')} === 1 && ${count(ROW)} === 0`, 5000);
        await press('wg-expand-all');
        // The Tree lists the done step too, in its record's "done" group.
        await until(`${count(ROW)} === 13`, 5000);
        await press('wg-collapse-all');
        await until(`${count(ROW)} === 0 && ${count('[data-testid="wg-tree-group"]')} === 1`, 5000);

        // Backlog: its sections. The table opens one record at a time, so on a wide screen the section is Done.
        const done = `!!document.querySelector('[data-testid="bl-done"] details')?.open`;
        await press('wg-view-backlog');
        await until(`!!document.querySelector('[data-testid="bl-done"]')`, 10000);
        assert.equal(await evaluate(done), false);
        await press('wg-expand-all');
        await until(done, 5000);
        await press('wg-collapse-all');
        await until(`!(${done})`, 5000);

        // The Treemap has no groups to fold.
        await press('wg-layout-treemap');
        await until(`${count('.wg-tile')} > 0 || ${count('.wg-drill')} > 0`, 5000);
        for (const x of ['wg-collapse-all', 'wg-expand-all']) {
          await until(`${button(x)}.disabled || ${button(x)}.getAttribute('aria-disabled') === 'true'`, 5000);
          const said = await evaluate(
            `${button(x)}.closest('[data-testid="${x}"]').outerHTML + (${button(x)}.getAttribute('aria-label') ?? '')`,
          );
          assert.ok(said.includes(words.why), said);
        }
        await axe('Treemap');

        // On a phone the records are disclosures: they open and fold together.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await press('wg-view-backlog');
        const RECORD = '[data-testid="bl-record"] details[open]';
        // Twelve open records, and the done one inside its closed section.
        await until(`${count('[data-testid="bl-record"]')} === 13 && ${count(RECORD)} === 0`, 5000);
        await press('wg-expand-all');
        await until(`${count(RECORD)} >= 12`, 5000);
        await press('wg-collapse-all');
        await until(`${count(RECORD)} === 0`, 5000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(() => done(undefined)));
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
