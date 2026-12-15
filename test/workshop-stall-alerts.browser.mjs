// @ts-check
// F-191-T16: the stall notices the service said (F-191-T01, src/stall-watch.ts) are listed at the top of Your turn, one
// Bricks bx-alert each (warn tone, read in place), in the page's language, with what waits and since when; a stall that
// clears leaves the list on the next read. Through the real ledger, GET /api/stalls and the page. Italian and English,
// at 1440 and 320 px, axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { checkStalls, StallLedger, stallsView } from '../src/stall-watch.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    idle: /^No agent running since .+: 1 ready step waits \(alpha:F-001-T01\)\.$/,
    lander: /^Alpha: 2 green PRs wait for a lander since .+ \(#7, #9\)\.$/,
  },
  it: {
    idle: /^Nessun agente al lavoro da .+: 1 passo pronto aspetta \(alpha:F-001-T01\)\.$/,
    lander: /^Alpha: 2 PR verdi aspettano un lander da .+ \(#7, #9\)\.$/,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Your turn lists the stalls said, and drops one that clears (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-stalls-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-home-'));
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
          title: 'Invented agent step',
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          agentHours: 1,
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    const ledger = new StallLedger(store.db);
    /** @type {import('../src/stall-notices.ts').StallScan} */
    let scan = {
      stalls: [
        { key: 'idle', kind: 'idle', what: ['alpha:F-001-T01'] },
        { key: 'no-lander:alpha', kind: 'no-lander', repo: 'alpha', what: ['#7', '#9'] },
      ],
      unread: [],
    };
    const check = (/** @type {Date} */ now) =>
      checkStalls({ ledger, scan: async () => scan, notify: async () => undefined, language, timeZone: 'UTC', now });
    // Both found three hours ago, both said since.
    const start = new Date(Date.now() - 3 * 3_600_000);
    await check(start);
    await check(new Date());
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      stalls: (/** @type {'en' | 'it'} */ lang) => stallsView(ledger, lang, { now: new Date(), timeZone: 'UTC' }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'UTC' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const alerts = `[...document.querySelectorAll('[data-testid="wg-stalls"] bx-alert')]`;
    const lines = `${alerts}.map((a) => a.innerText.replace(/\\s+/g, ' ').trim())`;
    const size = (width) =>
      /** @type {const} */ ([
        'Emulation.setDeviceMetricsOverride',
        { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 },
      ]);
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`${alerts}.length === 2`, 10000);

        // Oldest first, one line each with what waits and since when; warn tone, read in place (no live region).
        const said = /** @type {string[]} */ (await evaluate(lines));
        assert.match(said[0] ?? '', w.idle);
        assert.match(said[1] ?? '', w.lander);
        assert.deepEqual(
          await evaluate(`${alerts}.map((a) => [a.getAttribute('data-tone'), a.getAttribute('role')])`),
          [
            ['warn', 'note'],
            ['warn', 'note'],
          ],
        );
        // Above the steps.
        assert.equal(
          await evaluate(
            `${q('[data-testid="wg-stalls"]')}.getBoundingClientRect().bottom <= ${q('[data-testid="wg-turn-now"]')}.getBoundingClientRect().top`,
          ),
          true,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-list"]')),
          { violations: [], undecided: [] },
          'axe 1440',
        );
        // Light as well as dark: the alert maps the workspace's tokens, never Bricks' light defaults on a dark page.
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-stalls"]')),
          { violations: [], undecided: [] },
          'axe 1440 light',
        );
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });

        // The phone at 320 px: the lines wrap, no sideways scroll, axe clean.
        await page(...size(320));
        await until(`innerWidth === 320`, 10000);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'no sideways scroll');
        assert.equal(
          await evaluate(`${alerts}.every((a) => a.getBoundingClientRect().right <= innerWidth)`),
          true,
          'each alert fits',
        );
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-list"]')),
          { violations: [], undecided: [] },
          'axe 320',
        );

        // The lander starts: the next check clears its stall, and the next read lists only the idle one.
        scan = { stalls: [{ key: 'idle', kind: 'idle', what: ['alpha:F-001-T01'] }], unread: [] };
        await check(new Date());
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`${alerts}.length === 1`, 10000);
        assert.match(/** @type {string[]} */ (await evaluate(lines))[0] ?? '', w.idle);

        // All clear: no list at all.
        scan = { stalls: [], unread: [] };
        await check(new Date());
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`!${q('[data-testid="wg-stalls"]')} && !!${q('[data-testid="wg-turn-now"]')}`, 10000);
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
