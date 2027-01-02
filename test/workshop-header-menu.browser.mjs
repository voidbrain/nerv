// @ts-check
// B-514-T01: on a narrow screen the Workshop header's "..." Display menu (Bricks bx-toolbar-overflow / bx-popover)
// must stay fully inside the viewport, with the language select and every control inside it visible, no sideways
// scroll and axe clean in English and Italian (widths 390, 320 and 1280, height 844), including after changing the
// select inside the panel. Joins the real makeServer over an in-memory store and the production build (run
// `npm run build` first). Set NERV_SHOT=<file> to save a PNG of the 390 px English case with the panel open.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const TOLERANCE = 0.5;
const MENU_BUTTON = '[data-testid="ws-display"] button.bx-tb-more';
const POPOVER = '[data-testid="ws-display"] bx-popover';
const LANG_SELECT = '[data-testid="ws-display"] nerv-language-control select';
// At narrow widths the wrapped clock row can sit directly beneath the open Display popover inside nerv-page-header, so axe
// leaves its covered contrast undecided; closed-header axe measures .clock unoccluded before opening the menu.
const OCCLUDED_NARROW = {
  '.clock':
    'at narrow widths the open Display popover can overlay the wrapped clock row below it; closed-header axe measures its contrast',
};
const SETTLED = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))';

const MEASURE_PANEL = `(() => {
  const vw = window.innerWidth;
  const button = document.querySelector(${JSON.stringify(MENU_BUTTON)});
  const pop = document.querySelector(${JSON.stringify(POPOVER)});
  const langSelect = document.querySelector(${JSON.stringify(LANG_SELECT)});
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const controls = pop
    ? [...pop.querySelectorAll('select, button, input, textarea')].map((el) => ({
        tag: el.tagName.toLowerCase(),
        label: el.closest('label')?.textContent?.trim() ?? el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '',
        box: box(el),
      }))
    : [];
  const labels = pop
    ? [...pop.querySelectorAll('label')].map((el) => ({
        text: el.textContent?.trim() ?? '',
        box: box(el),
      }))
    : [];
  return {
    vw,
    expanded: button?.getAttribute('aria-expanded') ?? null,
    hidden: pop?.hidden ?? true,
    panel: pop ? box(pop) : null,
    langSelect: langSelect ? box(langSelect) : null,
    controls,
    labels,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  };
})()`;

/**
 * @typedef {{ left: number; right: number; top: number; bottom: number; width: number; height: number }} Box
 * @typedef {{
 *   vw: number;
 *   expanded: string | null;
 *   hidden: boolean;
 *   panel: Box | null;
 *   langSelect: Box | null;
 *   controls: { tag: string; label: string; box: Box }[];
 *   labels: { text: string; box: Box }[];
 *   scrollWidth: number;
 *   clientWidth: number;
 * }} PanelReading
 */

/** @param {Box} b @param {number} vw */
const fits = (b, vw) => b.width > 0 && b.height > 0 && b.left >= -TOLERANCE && b.right <= vw + TOLERANCE;

/**
 * Checks that the open Display panel, its language select and every control and label inside it lie within the
 * viewport with 0.5 px tolerance, and that the page has no sideways scroll.
 * @param {PanelReading} reading
 * @param {string} where
 */
function assertInside(reading, where) {
  assert.equal(reading.expanded, 'true', `${where}: menu button aria-expanded`);
  assert.equal(reading.hidden, false, `${where}: popover visible`);
  assert.ok(reading.panel, `${where}: popover present`);
  assert.ok(
    fits(reading.panel, reading.vw),
    `${where}: panel inside viewport: ${JSON.stringify({ vw: reading.vw, panel: reading.panel })}`,
  );
  assert.ok(reading.langSelect, `${where}: language select present`);
  assert.ok(
    fits(reading.langSelect, reading.vw),
    `${where}: language select inside viewport: ${JSON.stringify({ vw: reading.vw, select: reading.langSelect })}`,
  );
  assert.ok(reading.controls.length >= 4, `${where}: panel has its display controls (${reading.controls.length})`);
  for (const control of reading.controls) {
    assert.ok(
      fits(control.box, reading.vw),
      `${where}: control inside viewport: ${JSON.stringify({ vw: reading.vw, control })}`,
    );
  }
  for (const label of reading.labels) {
    assert.ok(
      fits(label.box, reading.vw),
      `${where}: label inside viewport: ${JSON.stringify({ vw: reading.vw, label })}`,
    );
  }
  assert.ok(
    reading.scrollWidth <= reading.clientWidth,
    `${where}: no sideways scroll (${reading.scrollWidth} <= ${reading.clientWidth})`,
  );
}

for (const [language, displayLabel, widths] of /** @type {const} */ ([
  ['en', 'Display', [390, 320, 1280]],
  ['it', 'Aspetto', [390, 320]],
])) {
  test(
    `B-514-T01: the Workshop header Display menu stays inside the viewport (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-ws-menu-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-ws-menu-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        snapshot: new Date().toISOString(),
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
      /** @type {'en' | 'it'} */
      let currentLanguage = language;
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        languageSettings: () => ({ language: currentLanguage }),
        setLanguage: (/** @type {unknown} */ next) => {
          if (next !== 'en' && next !== 'it') throw new Error('Language must be it or en.');
          currentLanguage = next;
          return { language: currentLanguage };
        },
        liveIndex: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown }),
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexSearch: () => ({ state: 'ready', hits: [], truncated: false, skipped: [] }),
      });
      const token = 'm'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const otherLanguage = language === 'en' ? 'it' : 'en';
      const shot = process.env.NERV_SHOT;
      const chooseLanguage = (/** @type {'en' | 'it'} */ next) => `(() => {
        const sel = document.querySelector(${JSON.stringify(LANG_SELECT)});
        sel.value = ${JSON.stringify(next)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(
            `document.documentElement.lang === '${language}' && document.querySelector('${MENU_BUTTON}')?.getAttribute('aria-label') === '${displayLabel}' && !!document.querySelector('[data-testid="ws-age"]') && !!document.querySelector('nerv-work-graph [data-node-id="alpha:F-001-T01"]')`,
            30000,
          );
          await evaluate(AXE_SOURCE);

          for (const width of widths) {
            const where = `${language} at ${width} px`;
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 844,
              deviceScaleFactor: 1,
              mobile: width < 640,
            });
            await until(`window.innerWidth === ${width}`, 10000);
            await evaluate(SETTLED);

            // A field on a phone is at 16 px (the style guide), or it zooms the page when it takes the focus.
            if (width <= 850)
              assert.deepEqual(
                await evaluate(
                  `[...new Set([...document.querySelectorAll('[data-testid="ws-display"] select')].map((s) => getComputedStyle(s).fontSize))]`,
                ),
                ['16px'],
                where,
              );

            // Closed-header axe measures every header element (including .clock) unoccluded.
            assert.deepEqual(
              await evaluate(axeRun('nerv-page-header')),
              NO_FINDINGS,
              `axe on closed header (${where})`,
            );

            await evaluate(`document.querySelector(${JSON.stringify(MENU_BUTTON)}).click()`);
            await until(
              `document.querySelector(${JSON.stringify(MENU_BUTTON)})?.getAttribute('aria-expanded') === 'true' && document.querySelector(${JSON.stringify(POPOVER)})?.hidden === false && document.querySelector(${JSON.stringify(POPOVER)}).getBoundingClientRect().width > 0`,
              10000,
            );
            await evaluate(SETTLED);

            assertInside(await evaluate(MEASURE_PANEL), where);
            assert.deepEqual(
              await evaluate(axeRun('nerv-page-header', width < 640 ? OCCLUDED_NARROW : undefined)),
              NO_FINDINGS,
              `axe on open header (${where})`,
            );

            if (language === 'en' && width === 390 && shot) {
              const png = /** @type {{ data: string }} */ (await page('Page.captureScreenshot', { format: 'png' }));
              mkdirSync(dirname(shot), { recursive: true });
              writeFileSync(shot, Buffer.from(png.data, 'base64'));
            }

            // Changing the language select inside the open panel keeps it open and inside the viewport.
            await evaluate(chooseLanguage(otherLanguage));
            await until(
              `document.documentElement.lang === '${otherLanguage}' && document.querySelector(${JSON.stringify(LANG_SELECT)})?.disabled === false`,
              10000,
            );
            await evaluate(SETTLED);
            assertInside(await evaluate(MEASURE_PANEL), `${where} after select -> ${otherLanguage}`);

            await evaluate(chooseLanguage(language));
            await until(
              `document.documentElement.lang === '${language}' && document.querySelector(${JSON.stringify(LANG_SELECT)})?.disabled === false`,
              10000,
            );
            await evaluate(SETTLED);
            assertInside(await evaluate(MEASURE_PANEL), `${where} after select -> ${language}`);

            await evaluate(`document.querySelector(${JSON.stringify(MENU_BUTTON)}).click()`);
            await until(`document.querySelector(${JSON.stringify(POPOVER)})?.hidden === true`, 5000);
          }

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
}
