// @ts-check
// F-164-T06: a matrix column or lane folds into one block per cell with its steps, hours (agent, owner) and owner
// checks; a click on the block or the heading's button opens it again; the fold is remembered after a reload; Italian
// and English. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: { fold: 'Collapse Locked', recap: '2 steps · 7 h · 0.5 owner h · owner checks: 1', open: 'Expand Locked' },
  it: { fold: 'Comprimi Bloccato', recap: '2 passi · 7 h · 0.5 ore tue · controlli tuoi: 1', open: 'Espandi Bloccato' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a matrix column folds into a recap and opens again (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-fold-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-fold-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (n, extra = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step(1),
        step(2, { state: 'locked', agentHours: 3, ownerHours: 0.5 }),
        step(3, { state: 'locked', agentHours: 4, ownerHours: 0, ownerKind: 'decision' }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const card = (n) => `document.querySelector('.wg-node[data-node-id="alpha:F-001-T0${n}"]')`;
    const fold = `document.querySelector('[data-testid="wg-head-col"][data-key="locked"] [data-testid="wg-fold"] button')`;
    const recap = `document.querySelector('[data-testid="wg-recap"]')`;
    const w = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token },
          })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'state'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`!!${card(2)}`, 15000);
        assert.equal(await evaluate(`${fold}.getAttribute('aria-label')`), w.fold, 'the heading names what it folds');
        await evaluate(`${fold}.click()`);
        await until(`!${card(2)} && !!${recap}`, 10000);
        assert.equal(await evaluate(`${card(3)}`), null, 'no card of the folded column');
        assert.ok(!!(await evaluate(`${card(1)}`)), 'the other columns keep their cards');
        assert.equal(await evaluate(`${recap}.title`), w.recap, 'steps, agent and owner hours, owner checks');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('nerv-live-index-card', { '.wg-node-meta': 'measured with textContrast below' })),
          { violations: [], undecided: [] },
          'axe',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-live-index-card .wg-fold-recap')), [], 'recap contrast');
        await page('Page.reload', {});
        await until(`!!${recap}`, 30000);
        assert.equal(await evaluate(`${card(2)}`), null, 'remembered after a reload');
        assert.equal(await evaluate(`${fold}.getAttribute('aria-label')`), w.open, 'the heading offers to expand');
        await evaluate(`${recap}.click()`);
        await until(`!!${card(2)} && !${recap}`, 10000);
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
