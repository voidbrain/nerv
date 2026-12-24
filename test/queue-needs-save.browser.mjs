// @ts-check
// F-268-T03: a queue the owner saved before its Save was the approval waits for one Save, and the River says so in one
// line with the button; a press approves it with no card, and the line goes. A Save on queues that changed elsewhere
// saves nothing and says so. In Chrome (run `npm run build` first), 1440 and 390 px, Italian and English. Invented data.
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

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      credit: 'API credit: at most $5.00 a day, $1.00 per job',
      wait: 'Q-01, Q-02 wait for your Save: press it once',
      save: 'Save',
      changed: 'changed elsewhere',
    },
  ],
  [
    'it',
    {
      credit: 'Credito API: al massimo $5.00 al giorno, $1.00 per job',
      wait: 'Q-01, Q-02 aspettano un tuo Salva: premilo una volta',
      save: 'Salva',
      changed: 'cambiate altrove',
    },
  ],
])) {
  test(`the River asks for one Save, and a press approves the queues (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-needs-save-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-needs-save-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          state: 'available',
          areas: ['core'],
          area: 'core',
          placement: 1,
          remainingHours: 2,
          dependsOn: [],
          category: 'code',
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    const run = { runner: /** @type {const} */ ('claude'), model: 'default', start: /** @type {const} */ ('now') };
    store.forecastSettings().save({ queues: 2, runs: [run, { ...run, runner: 'claude-sdk' }] });
    const live = (/** @type {number} */ q) => store.queues().grants.standingLive(store.queues().grants.standing(q));
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      creditLimits: () => ({ jobUsd: 1, dayUsd: 5 }),
      queueControls: () => [],
      queueControl: async () => [],
      queueHealth: () =>
        [1, 2].map((queue) => ({
          queue,
          state: 'waiting',
          batch: null,
          wait: live(queue) ? null : 'waits for your Save',
          causes: live(queue) ? [] : ['needs-save'],
          noEnd: null,
          since: null,
          action: null,
        })),
    });
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
    const text = (/** @type {string} */ id) => `(${q(id)}?.textContent ?? '').replace(/\\s+/g, ' ')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('wg-view-river')}?.querySelector('button')`, 30000);
        await evaluate(`${q('wg-view-river')}.querySelector('button').click()`);
        await evaluate(AXE_SOURCE);
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await until(`${text('rv-needs-save')}.includes(${JSON.stringify(words.wait)})`, 15000);
          assert.equal((await evaluate(text('rv-save-queues'))).trim(), words.save);
          if (width === 1440)
            assert.ok(
              (await evaluate(text('rv-credit'))).includes(words.credit),
              'the limits in force, not the ones meant',
            );
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="rv-needs-save"]')),
            { violations: [], undecided: [] },
            `axe on the line at ${width}`,
          );
        }
        // The queues change elsewhere after the page read them: the press saves nothing, and the page says so.
        store.forecastSettings().save({ queues: 2, runs: [run, { ...run, runner: 'codex' }] });
        // The page's read of the current ones is slow: it says so only when it shows them, so the next press counts.
        await evaluate(`{
          const ask = window.fetch;
          window.fetch = async (url, init) => {
            if (String(url?.url ?? url).includes('live-index/forecast-settings') && (init?.method ?? 'GET') === 'GET')
              await new Promise((done) => setTimeout(done, 1500));
            return ask(url, init);
          };
        }`);
        await evaluate(`${q('rv-save-queues')}.querySelector('button').click()`);
        await until(`${text('rv-queues-refused')}.includes(${JSON.stringify(words.changed)})`, 10000);
        assert.deepEqual([live(1), live(2)], [false, false], 'nothing was approved');
        // Now the page shows the current ones: the same press approves them, with no card.
        await evaluate(`${q('rv-save-queues')}.querySelector('button').click()`);
        await until(`!${q('rv-needs-save')} && !${q('rv-queues-refused')}`, 15000);
        assert.deepEqual([live(1), live(2)], [true, true]);
        assert.equal(store.queues().grants.standing(2)?.runner, 'codex');
        assert.deepEqual(store.ledger.pendingApprovals(), []);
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
