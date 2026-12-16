// @ts-check
// B-316-T01: hovering a matrix column's fold button shows its tooltip ("Collapse Planned") above the column: the
// tooltip is the topmost element at its centre (elementFromPoint) in every column, open or folded, over cards and
// over the folded column's dashed recap; Italian and English; axe. In Chrome (run `npm run build` first).
// Neutral invented data.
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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a column's fold tooltip draws above the column (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-fold-tip-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-fold-tip-home-'));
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
        step(2),
        step(3, { state: 'locked', agentHours: 3 }),
        step(4, { state: 'locked', agentHours: 4 }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const heads = `[...document.querySelectorAll('[data-testid="wg-head-col"]')]`;
    const tip = `[...document.querySelectorAll('[data-testid="wg-head-col"] [role="tooltip"]:not([hidden])')]`;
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
        await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T03"]')`, 15000);
        // Fold one column so its dashed recap sits under its head, as in the owner's screenshot.
        await evaluate(
          `document.querySelector('[data-testid="wg-head-col"][data-key="locked"] [data-testid="wg-fold"] button').click()`,
        );
        await until(`!!document.querySelector('[data-testid="wg-recap"]')`, 10000);
        const keys = /** @type {string[]} */ (await evaluate(`${heads}.map((h) => h.dataset.key)`));
        assert.ok(keys.length >= 2, 'several columns');
        await evaluate(AXE_SOURCE);
        for (const key of keys) {
          const button = `document.querySelector('[data-testid="wg-head-col"][data-key="${key}"] [data-testid="wg-fold"] button')`;
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
          const at = /** @type {{ x: number, y: number }} */ (
            await evaluate(
              `(() => { const b = ${button}; b.scrollIntoView({ block: 'center', inline: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
            )
          );
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
          await until(`${tip}.length === 1`, 5000);
          const top = /** @type {{ inside: boolean, hit: string, text: string }} */ (
            await evaluate(
              `(() => { const t = ${tip}[0]; const r = t.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { inside: !!e && t.contains(e), hit: e ? e.tagName + '.' + e.className : 'none', text: t.textContent.trim() }; })()`,
            )
          );
          assert.equal(
            top.text,
            await evaluate(`${button}.getAttribute('aria-label')`),
            'the tooltip names the button',
          );
          assert.ok(top.inside, `the ${key} column's tooltip is topmost at its centre, not ${top.hit}`);
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-live-index-card', { '.wg-node-meta': 'measured in workshop-fold.browser.mjs' }),
            ),
            { violations: [], undecided: [] },
            `axe with the ${key} tooltip open`,
          );
        }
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
