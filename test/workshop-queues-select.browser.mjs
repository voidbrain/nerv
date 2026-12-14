// @ts-check
// B-324-T01 (owner screenshots 2026-12-11: "Queues in parallel [1]" beside "Planned: 3 queues"): with 3 queues
// saved, the river's and the Timeline's Queues in parallel select shows 3 on its first render and after a reload,
// not the first option. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test(
  'Queues in parallel shows the saved count on first render, in the river and the Timeline',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-qsel-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-qsel-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: Array.from({ length: 6 }, (_, i) => ({
        id: `alpha:${id(i + 1)}`,
        repo: 'alpha',
        stepId: id(i + 1),
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${i + 1}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        placement: i + 1,
        source: { file: `docs/work/tasks/${id(i + 1)}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(databasePath(home), undefined, { home });
    store.forecastSettings().save({ queues: 3, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const view = (v) => `document.querySelector('[data-testid="wg-view-${v}"] button').click()`;
    // what the select shows: its selected option's text, the words on screen
    const shown = (tid) => `document.querySelector('[data-testid="${tid}"]')?.selectedOptions[0]?.textContent.trim()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        for (const pass of ['first render', 'after a reload']) {
          await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
          await evaluate(view('river'));
          await until(
            // F-181-T33 (the approved mock replaced F-181-T17's Planned info button): the Run block's first row says
            // the saved count.
            `/^Run 3 agents$/.test(document.querySelector('[data-testid="rv-run-row"] summary')?.textContent.trim() ?? '')`,
            10000,
          );
          // F-181-T38: the Run row's ⋯ holds the count (the mock has no select).
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="rv-queues"]').dataset.queues`),
            '3',
            `river, ${pass}`,
          );
          // F-181-T35: the River's head leads back to the step views, whose toolbar picks the Timeline.
          await evaluate(`document.querySelector('[data-testid="rv-back"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-view-timeline"] button')`, 5000);
          await evaluate(view('timeline'));
          await until(
            `/3 queues/.test(document.querySelector('[data-testid="tl-planned"]')?.textContent ?? '')`,
            10000,
          );
          assert.equal(await evaluate(shown('tl-queues')), '3', `Timeline, ${pass}`);
          await page('Page.reload', {});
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
  },
);
