// @ts-check
// F-169-T09 (owner 2026-12-05, "there is space for search and chips in same line"): in Chrome (run `npm run build`
// first), the Workshop header is one compact line on a wide window: the search box (named by its placeholder and an
// accessible label, no label line above it), its scope chips and the main tabs share a line, and the steps view
// starts higher than before; on the phone the box and the chips wrap and nothing scrolls sideways. Axe clean; Italian
// and English. Neutral invented data.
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
/** Measured 2026-12-05 on main before this change: the steps view started at 520 px at 1440 × 1000 in this fixture. */
const STEPS_TOP_BEFORE = 520;

for (const [language, name] of /** @type {const} */ ([
  ['en', 'Search across projects'],
  ['it', 'Cerca tra i progetti'],
])) {
  test(`the Workshop header is one compact line on a wide window (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-header-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-header-home-'));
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
          title: 'Paint the fence',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 2,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🪴', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexSearch: () => ({ state: 'ready', hits: [], truncated: false, skipped: [] }),
    });
    const token = 'h'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const box = (selector) =>
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, middle: (r.top + r.bottom) / 2 }; })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('nerv-work-graph [data-node-id="alpha:F-001-T01"]')`, 30000);

        // The box is named without a label line above it.
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="li-search"] input[role="combobox"]').getAttribute('aria-label')`,
          ),
          name,
        );
        assert.equal(await evaluate(`!!document.querySelector('label[for="li-search-input"]')`), false);

        // At 1440 px the box and its chips share one line; F-169-T10 (deliberate) moved the main tabs to the panel's
        // title line.
        const input = await evaluate(box('[data-testid="li-search"] input[role="combobox"]'));
        const chips = await evaluate(box('nerv-live-index-search .chips'));
        assert.ok(
          Math.abs(input.middle - chips.middle) <= 2,
          `box and chips on one line: ${JSON.stringify([input, chips])}`,
        );
        assert.equal(
          await evaluate(`!!document.querySelector('.bx-card-head bx-tabs [role="tablist"]')`),
          true,
          'tabs on the title line',
        );

        // The steps view starts well above where it did.
        const stepsTop = await evaluate(`document.querySelector('nerv-work-graph').getBoundingClientRect().top`);
        assert.ok(stepsTop <= STEPS_TOP_BEFORE - 40, `steps view starts at ${stepsTop}, before ${STEPS_TOP_BEFORE}`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at 1440 px');

        // On the phone the box and the chips wrap to two lines and nothing scrolls sideways.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        const phoneInput = await evaluate(box('[data-testid="li-search"] input[role="combobox"]'));
        const phoneChips = await evaluate(box('nerv-live-index-search .chips'));
        assert.ok(phoneChips.top >= phoneInput.bottom - 1, 'the chips wrap below the box on the phone');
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
