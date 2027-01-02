// @ts-check
// F-164-T39 (owner 2026-12-04: "can substitute with dim on hover, hide on click?", "shift click areas will
// multiselect"): in Chrome (run `npm run build` first), hovering or focusing an area in the areas panel dims the other
// areas' steps; a click (or Enter) hides them and the same click shows every step again; Shift adds or takes out an
// area; no Hide other areas switch. Italian and English; axe clean, on the phone too (B-239). Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`an area dims on hover and hides on click (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-area-pick-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-area-pick-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const steps = [
      ['alpha:F-001-T01', 'api'],
      ['alpha:F-002-T01', 'ui'],
      ['beta:F-003-T01', 'docs'],
    ];
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: steps.map(([id, area]) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: [area],
        area,
        remainingHours: 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
      })),
      edges: [],
      repos: [
        { id: 'alpha', emoji: null, label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const area = (ref, title) => ({
      rank: 1,
      ref,
      repo: ref.split(':')[0],
      id: ref.split(':')[1],
      title,
      known: true,
      done: 0,
      open: 1,
      hoursLeft: 1,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          area('alpha:api', 'Invented API'),
          area('alpha:ui', 'Invented UI'),
          area('beta:docs', 'Invented docs'),
          area('alpha:both', 'Invented rules'),
          area('beta:both', 'Invented rules'),
        ],
      }),
      liveIndexOrder: () => ({ state: 'ready', order: steps.map(([id]) => id) }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (ref) => `document.querySelector('[data-testid="wg-areas"] bx-button[data-area="${ref}"] button')`;
    const shown = `JSON.stringify([...document.querySelectorAll('nerv-work-graph .wg-node-box[data-node-id]')].map((n) => n.dataset.nodeId).sort())`;
    const dimmed = `JSON.stringify([...document.querySelectorAll('nerv-work-graph .wg-node-box.outside')].map((n) => n.dataset.nodeId).sort())`;
    const all = JSON.stringify(steps.map(([id]) => id).sort());
    const click = (ref, shift = false) =>
      `${button(ref)}.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: ${shift} }))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`${shown} === ${JSON.stringify(all)} && !!${button('alpha:api')}`, 30000);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-hide-others"]')`), false, 'no switch');

        // Hover dims the other areas' steps; leaving ends it. Focus does what hover does.
        await evaluate(`${button('alpha:api')}.closest('bx-button').dispatchEvent(new MouseEvent('mouseenter'))`);
        await until(`${dimmed} === '["alpha:F-002-T01","beta:F-003-T01"]'`, 5000);
        assert.equal(await evaluate(shown), all, 'hover hides nothing');
        await evaluate(`${button('alpha:api')}.closest('bx-button').dispatchEvent(new MouseEvent('mouseleave'))`);
        await until(`${dimmed} === '[]'`, 5000);
        await evaluate(`${button('beta:docs')}.focus()`);
        await until(`${dimmed} === '["alpha:F-001-T01","alpha:F-002-T01"]'`, 5000);
        await evaluate(`${button('beta:docs')}.blur()`);
        await until(`${dimmed} === '[]'`, 5000);

        // A click hides the other areas' steps; the same click shows them again.
        await evaluate(click('alpha:api'));
        await until(`${shown} === '["alpha:F-001-T01"]'`, 5000);
        assert.equal(await evaluate(`${button('alpha:api')}.getAttribute('aria-pressed')`), 'true');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with an area picked');
        await evaluate(click('alpha:api'));
        await until(`${shown} === ${JSON.stringify(all)}`, 5000);

        // Shift adds an area to the pick and takes it out; a plain click picks one area again.
        await evaluate(click('alpha:api'));
        await evaluate(click('beta:docs', true));
        await until(`${shown} === '["alpha:F-001-T01","beta:F-003-T01"]'`, 5000);
        assert.equal(await evaluate(`${button('beta:docs')}.getAttribute('aria-pressed')`), 'true');
        await evaluate(click('alpha:api', true));
        await until(`${shown} === '["beta:F-003-T01"]'`, 5000);
        await evaluate(click('alpha:ui'));
        await until(`${shown} === '["alpha:F-002-T01"]'`, 5000);
        assert.equal(await evaluate(`${button('beta:docs')}.getAttribute('aria-pressed')`), 'false');
        await evaluate(click('alpha:ui'));
        await until(`${shown} === ${JSON.stringify(all)}`, 5000);

        // A plain click on one of two picked areas keeps it alone, and it stays pressed.
        await evaluate(click('alpha:api'));
        await evaluate(click('beta:docs', true));
        await until(`${shown} === '["alpha:F-001-T01","beta:F-003-T01"]'`, 5000);
        await evaluate(click('alpha:api'));
        await until(`${shown} === '["alpha:F-001-T01"]'`, 5000);
        assert.equal(await evaluate(`${button('alpha:api')}.getAttribute('aria-pressed')`), 'true');
        assert.equal(await evaluate(`${button('beta:docs')}.getAttribute('aria-pressed')`), 'false');
        await evaluate(click('alpha:api'));
        await until(`${shown} === ${JSON.stringify(all)}`, 5000);

        // An area two projects share is one card with both names and the total; a click picks both parts.
        assert.equal(await evaluate(`${button('beta:both')} === null`), true, 'no second card');
        const shared = await evaluate(`${button('alpha:both')}.textContent.replace(/\\s+/g, ' ')`);
        assert.match(shared, /Alpha · Beta.* 2 · 2 h/i);
        await evaluate(click('alpha:both'));
        await until(`${button('alpha:both')}.getAttribute('aria-pressed') === 'true' && ${shown} === '[]'`, 5000);
        await evaluate(click('alpha:both'));
        await until(`${shown} === ${JSON.stringify(all)}`, 5000);

        // Each area is a 44 px target, its words clear of its edges.
        assert.deepEqual(
          await evaluate(
            `(() => { const s = getComputedStyle(${button('alpha:api')}); return [${button('alpha:api')}.getBoundingClientRect().height >= 44, s.paddingTop]; })()`,
          ),
          [true, '6px'],
        );

        // B-239: the phone. The page fits 390 px; the Now strip scrolls inside itself; axe clean.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`matchMedia('(max-width: 640px)').matches`, 5000);
        const wide = await evaluate(
          `({ page: document.documentElement.scrollWidth, now: document.querySelector('[data-testid="wg-now"]').getBoundingClientRect().right })`,
        );
        assert.ok(wide.page <= 390 && wide.now <= 390, `the page fits the phone: ${JSON.stringify(wide)}`);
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
