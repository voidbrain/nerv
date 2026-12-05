// @ts-check
// F-164-T59: a step that is implemented and only waits for verification reads "To verify" (words, not the stripes
// alone), never "ready" or its hours; an open PR reads "In PR #n"; a switch hides the steps to verify, remembered on this
// device (Kanban's own column: test/workshop-cards.test.ts); a step to start reads "ready". In Chrome (run `npm run build` first).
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

const STEPS = [
  { n: 1, status: 'implemented' },
  { n: 2, status: 'planned', prs: [{ number: 41, state: 'open', ci: 'pending' }] },
  { n: 3, status: 'planned' },
];

for (const language of ['en', 'it']) {
  test(`steps to verify are marked and can be hidden (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-verify-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-verify-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: STEPS.map(({ n, status, prs }) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status,
        state: 'available',
        earliestStart: 0,
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        agentHours: 2,
        dependsOn: [],
        prs: prs ?? [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      workshopViews: () => ({ showDone: false, expanded: true, hideOthers: false }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words =
      language === 'it'
        ? { verify: 'Da verificare', pr: 'In PR #41', ready: 'pronta' }
        : { verify: 'To verify', pr: 'In PR #41', ready: 'ready' };
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const cards = `document.querySelectorAll('nerv-work-graph .wg-node-box[data-node-id]')`;
        await until(`${cards}.length === 3`, 30000);
        const card = (n) => `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T0${n}"]')`;
        await until(`${card(1)}.innerText.includes(${JSON.stringify(words.verify)})`, 10000);
        const text = async (n) => /** @type {string} */ (await evaluate(`${card(n)}.innerText`));
        assert.match(await text(1), new RegExp(words.verify), 'an implemented step reads To verify');
        assert.doesNotMatch(await text(1), new RegExp(`\\b${words.ready}\\b|2h`), 'neither ready nor its hours');
        assert.match(await text(2), /In PR #41/, 'an open PR is said in words');
        assert.match(await text(3), new RegExp(`\\b${words.ready}\\b`), 'a step to start reads ready');
        const striped = async (n) =>
          /** @type {boolean} */ (await evaluate(`${card(n)}.classList.contains('waiting')`));
        assert.deepEqual([await striped(1), await striped(2), await striped(3)], [true, true, false]);
        // the switch: shown by default, hides the steps to verify, remembered after a reload
        const sw = `document.querySelector('[data-testid="wg-hide-verify"]')`;
        assert.equal(await evaluate(`${sw}.getAttribute('aria-checked')`), 'false');
        await evaluate(`${sw}.click()`);
        await until(`${cards}.length === 2 && !${card(1)}`, 5000);
        await page('Page.reload', {});
        await until(`${cards}.length === 2`, 30000);
        assert.equal(await evaluate(`${sw}.getAttribute('aria-checked')`), 'true', 'remembered after a reload');
        await evaluate(`${sw}.click()`);
        await until(`${cards}.length === 3`, 5000);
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
