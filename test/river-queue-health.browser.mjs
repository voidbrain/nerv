// @ts-check
// The River's queue heads say each queue's health from GET /api/queues/health: working, waiting since when, or stuck
// since when; a queue that starts nothing says why and what NERV does about it under its running batch. In Chrome
// (run `npm run build` first). Italian and English; axe at 1440 px. Neutral invented data.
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

const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      stuck: /Queue A[^]*stuck since (\w+ \d+ \w+ )?\d{2}:\d{2}/,
      working: /Queue B[^]*working/,
      wait: 'Alpha has 23 open PRs (limit 10)',
      action: 'starts the next step once the open PRs fall under the limit',
    },
  ],
  [
    'it',
    {
      stuck: /Coda A[^]*ferma dalle (\w+ \d+ \w+ )?\d{2}:\d{2}/,
      working: /Coda B[^]*al lavoro/,
      wait: 'Alpha ha 23 PR aperte (limite 10)',
      action: 'avvia il passo successivo quando le PR aperte scendono sotto il limite',
    },
  ],
])) {
  test(`the River's queue heads say each queue's health (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-q-health-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-q-health-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, placement) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      placement,
      remainingHours: 2,
      dependsOn: [],
      category: 'code',
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step('alpha:F-001-T01', 1), step('beta:F-010-T01', 2)],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
    store.queues().freeze(1, ['alpha:F-001-T01']);
    store.queues().freeze(2, ['beta:F-010-T01']);
    const since = new Date(Date.now() - 25 * 60_000).toISOString();
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      queueHealth: () => [
        {
          queue: 1,
          state: 'idle',
          batch: 1,
          wait: words.wait,
          causes: ['pr-limit'],
          since,
          action: words.action,
        },
        { queue: 2, state: 'working', batch: 1, wait: null, causes: [], since: null, action: null },
      ],
    });
    const token = 'h'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const heads = `[...document.querySelectorAll('[data-testid="wg-river"] .bx-rv-head')].map((h) => h.textContent.replace(/\\s+/g, ' '))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('wg-view-river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(AXE_SOURCE);
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`${button('wg-view-river')}.click()`);
        // The running batch of the queue that starts nothing says why and what NERV does about it.
        await until(
          `(${river}?.textContent ?? '').includes(${JSON.stringify(`${words.wait} · ${words.action}`)})`,
          15000,
        );
        const [a, b] = /** @type {string[]} */ (await evaluate(heads));
        assert.match(a, words.stuck, 'the stuck queue says since when');
        assert.match(b, words.working, 'the working queue says it works');
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          NO_FINDINGS,
          'axe on the River',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-river')), [], 'River text contrast');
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
