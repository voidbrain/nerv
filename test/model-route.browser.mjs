// @ts-check
// F-158-T03: live model-routing graph in the Models panel, end to end in Chrome (run `npm run build` first).
// Joins nerv-model-route -> GET /api/models/routing -> Bricks bx-topology-map with fixture decisions (including one
// whose model is no longer in settings), verifies left-to-right columns, lit path, one-shot packet motion and reduced
// motion, decision picker, plain & Eva voices in EN & IT via routeReason, axe + textContrast, and phone-width scroll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decideRouteHops } from '../src/route-decision.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

/** @param {'local' | 'cloud' | 'subscription'} route @param {string} model */
const obs = (route, model) => ({
  route,
  requestedModel: model,
  returnedModel: model,
  inputTokens: 15,
  outputTokens: 8,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 25,
  outcome: /** @type {const} */ ('success'),
});

/** @param {string} name @param {'local' | 'cloud'} route */
const model = (name, route) => ({
  name,
  route,
  category: /** @type {const} */ ('general'),
  categorySource: /** @type {const} */ ('inferred'),
  parameters: null,
  sizeBytes: null,
  capabilities: [],
  strength: null,
});

test(
  'F-158-T03 join: Models panel draws routing columns, lights decisions, switches voice/language and fits phone',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-model-route-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-model-route-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
          cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
          roles: {
            misato: { route: 'local', model: 'gemma4:26b' },
            casper: { model: 'gemma4:12b' },
            consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
          },
        },
        pilots: [
          {
            id: 'printer',
            name: 'Print Master',
            domain: '3D printing',
            keywords: ['filament'],
            model: 'gemma4:12b',
            stage: 'prototype',
          },
        ],
      }),
    );

    const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
    store.setLanguage = async (/** @type {string} */ language) => ({ language });
    store.modelSetup = async () => ({
      models: {
        local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
        cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
      },
    });
    store.modelCatalogue = async () => ({
      ollama: { reachable: true, url: 'http://127.0.0.1:11434' },
      cloud: { enabled: true, model: 'claude-haiku-5-5', hasKey: true },
      subscription: { enabled: false },
      roles: {
        misato: { route: 'local', model: 'gemma4:26b' },
        casper: { route: 'local', model: 'gemma4:12b' },
        consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
      },
      models: [model('gemma4:26b', 'local'), model('gemma4:12b', 'local'), model('claude-haiku-5-5', 'cloud')],
    });

    // Oldest first so the newest decision is first in GET /api/models/routing.
    const removedId = store.usage.begin('misato.step');
    store.usage.finish(
      removedId,
      obs('local', 'retired-model:7b'),
      [],
      decideRouteHops({
        sortieId: 'sortie-0',
        request: 'misato.step',
        pilot: 'Misato',
        role: 'misato',
        route: 'local',
        model: 'retired-model:7b',
      }),
    );
    const casperId = store.usage.begin('casper.verdict');
    store.usage.finish(
      casperId,
      obs('local', 'gemma4:12b'),
      [],
      decideRouteHops({
        sortieId: 'sortie-1',
        request: 'casper.verdict',
        pilot: 'Casper',
        role: 'casper',
        route: 'local',
        model: 'gemma4:12b',
      }),
    );
    const newestId = store.usage.begin('consultant.advise');
    store.usage.finish(
      newestId,
      obs('cloud', 'claude-haiku-5-5'),
      [],
      decideRouteHops({
        sortieId: 'sortie-2',
        request: 'consultant.advise',
        pilot: 'Print Master',
        role: 'consultant',
        route: 'cloud',
        model: 'claude-haiku-5-5',
        cloudEnabledForRole: true,
        selectedByCost: true,
      }),
    );

    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const host = `document.querySelector('nerv-model-route')`;
    const map = `${host}.querySelector('bx-topology-map')`;
    const pathText = () => `${host}.querySelector('[data-testid="mr-path"]').innerText.replace(/\\s+/g, ' ').trim()`;
    const pickHeader = (/** @type {number} */ index, /** @type {string} */ value) =>
      `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;

    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`!!${host}?.querySelector('[data-testid="mr-path"] li')`, 30000);

        // Five columns drawn strictly left to right.
        const xs = await evaluate(
          `['request:', 'pilot:', 'role:', 'route:', 'model:'].map((p) => parseFloat([...${map}.querySelectorAll('.bx-tm-node')].find((n) => n.dataset.nodeId.startsWith(p)).style.left))`,
        );
        assert.deepEqual(xs, [10, 30, 50, 70, 90]);

        // Newest decision is lit by default with packets animating and routeReason text per hop.
        assert.deepEqual(
          await evaluate(`[...${map}.querySelectorAll('.bx-tm-node[data-tone="ok"]')].map((n) => n.dataset.nodeId)`),
          [
            'request:consultant.advise',
            'pilot:Print Master',
            'role:consultant',
            'route:cloud',
            'model:claude-haiku-5-5',
          ],
        );
        assert.equal(await evaluate(`${map}.getAttribute('data-moving')`), 'true');
        assert.equal(await evaluate(`${map}.querySelectorAll('.bx-tm-packet').length`), 4);
        const enPath = await evaluate(pathText());
        assert.ok(enPath.includes('Request: advice from a pilot'), enPath);
        assert.ok(enPath.includes('cloud: enabled for this role'), enPath);
        assert.ok(enPath.includes("claude-haiku-5-5: cheapest model that passed Print Master's tests"), enPath);
        assert.equal(/\b[BF]-\d{3}\b/.test(await evaluate(`${host}.innerText`)), false, 'no backlog IDs in UI text');

        // Reduced motion stops packet animation.
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await until(`${map}.getAttribute('data-moving') !== 'true'`, 5000);
        assert.equal(await evaluate(`${map}.querySelectorAll('.bx-tm-packet').length`), 0);
        await page('Emulation.setEmulatedMedia', { features: [] });

        // All three decisions (including the removed model) show in the decision selector.
        const options = await evaluate(
          `[...${host}.querySelectorAll('[data-testid="mr-decision"] option')].map((o) => ({ value: o.value, text: o.textContent.trim() }))`,
        );
        assert.equal(options.length, 3);
        assert.ok(options[2].text.includes('retired-model:7b (not in settings)'), options[2].text);

        // Choosing the older Casper decision switches the lit path and hop text.
        await evaluate(
          `(() => { const s = ${host}.querySelector('[data-testid="mr-decision"] select'); s.value = '${casperId}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await until(`${pathText()}.includes('Casper: always local')`, 5000);
        assert.equal(await evaluate(`${map}.querySelector('[data-node-id="model:gemma4:12b"]').dataset.tone`), 'ok');

        // Choosing the decision whose model is no longer in settings still renders it with a warning tone and note.
        await evaluate(
          `(() => { const s = ${host}.querySelector('[data-testid="mr-decision"] select'); s.value = '${removedId}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await until(`!!${host}.querySelector('[data-testid="mr-removed-note"]')`, 5000);
        assert.equal(
          await evaluate(`${map}.querySelector('[data-node-id="model:retired-model:7b"]').dataset.tone`),
          'warn',
        );
        assert.ok((await evaluate(pathText())).includes('local: you chose to stay local'));

        // Axe + textContrast in Simple English.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('nerv-model-route', { 'bx-topology-map': 'measured by textContrast below' })),
          { violations: [], undecided: [] },
          'axe Simple EN',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-model-route bx-topology-map')), [], 'contrast Simple EN');

        // Switch to Eva theme and Italian language: hop text and headings update to Eva Italian.
        await evaluate(pickHeader(1, 'eva'));
        await evaluate(pickHeader(0, 'it'));
        await until(`${pathText()}.includes('S²: su energia interna per tuo ordine')`, 10000);
        assert.equal(await evaluate(`${host}.querySelector('h3').textContent.trim()`), 'MAGI · instradamento modelli');
        assert.deepEqual(
          await evaluate(axeRun('nerv-model-route', { 'bx-topology-map': 'measured by textContrast below' })),
          { violations: [], undecided: [] },
          'axe Eva IT',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-model-route bx-topology-map')), [], 'contrast Eva IT');

        // Phone width (390 px): map scrolls inside its own box and the page never overflows sideways.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),
          true,
          'no sideways scroll at 390 px',
        );
        assert.equal(
          await evaluate(
            `(() => { const s = ${host}.querySelector('[data-testid="mr-scroll"]'); return s.scrollWidth > s.clientWidth; })()`,
          ),
          true,
          'routing map scrolls inside its box at 390 px',
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  },
);
