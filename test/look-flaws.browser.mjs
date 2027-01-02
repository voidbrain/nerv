// @ts-check
// B-635: four flaws seen in the look checks of 2026-12-27, in Chrome against the real service and the production build
// (run `npm run build` first): a card's date field stands with its own card in Your turn, the field to write to Misato is
// inside Home's window under a line above the page too, a step in Arrange is named by its title (its ID was kept whole until B-650), and Arrange's lists
// have the theme's colours. Neutral invented data. With NERV_PICTURES=<folder> it keeps pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';

const CLEAN = { violations: [], undecided: [] };
const PICTURES = process.env.NERV_PICTURES;
/** @typedef {(method: string, params?: object) => Promise<any>} Page */
const picture = async (/** @type {Page} */ page, /** @type {string} */ name) => {
  if (!PICTURES) return;
  const { data } = await page('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(PICTURES, `${name}.png`), Buffer.from(data, 'base64'));
};
const size = (/** @type {Page} */ page, /** @type {number} */ width, /** @type {number} */ height) =>
  page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });

/** Eight checks for the owner and two agent steps, in one area. */
const step = (/** @type {number} */ n, /** @type {object} */ extra = {}) => ({
  id: `alpha:F-001-T${String(n).padStart(2, '0')}`,
  repo: 'alpha',
  stepId: `F-001-T${String(n).padStart(2, '0')}`,
  parent: 'alpha:F-001',
  kind: 'step',
  title: `Invented step ${n}`,
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  remainingHours: 1,
  dependsOn: [],
  source: { file: `docs/work/tasks/F-001-T${n}.json`, url: null },
  ...extra,
});
const workshop = (/** @type {any} */ store) => {
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step(1),
      step(2),
      ...[3, 4, 5, 6, 7, 8, 9, 10].map((n) => step(n, { ownerKind: 'check', ownerHours: 1, agentHours: 0 })),
    ],
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const area = { repo: 'alpha', id: 'core', title: 'Core', known: true, done: 0, open: 10, hoursLeft: 10 };
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [{ rank: 1, ref: 'alpha:core', ...area }] }),
    liveIndexPositions: () => ({
      state: 'ready',
      positions: { now: [], areas: {} },
      positionsBase: 'a'.repeat(40),
      areaOrder: ['alpha:core'],
      areasBase: 'b'.repeat(40),
    }),
  });
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `B-635-T01: a card's date field is nearer its own card than the next one (${language})`,
    { timeout: 180000 },
    () =>
      homeService(async ({ store, origin, code }) => {
        workshop(store);
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Page.navigate', { url: `${origin}/workshop#code=${await code()}` });
          await until(`!!document.querySelector('[data-testid="li-tab-todo"]')`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
          await until(`document.querySelectorAll('[data-testid="wg-turn-session"] input').length === 8`, 15000);
          for (const [width, height] of [
            [1440, 1000],
            [1600, 1000],
            [390, 844],
          ]) {
            await size(page, width, height);
            await new Promise((ok) => setTimeout(ok, 300));
            // Every date field: the gap up to what is above it in its own item, and down to the next item in its column.
            const gaps = await evaluate(`(() => {
            const box = (e) => e.getBoundingClientRect();
            const items = [...document.querySelectorAll('[data-testid="wg-turn-now-list"] > li')];
            return items.flatMap((li) => {
              const date = box(li.querySelector('input[type="date"]'));
              const next = items.find((o) => box(o).top > date.top && Math.abs(box(o).left - box(li).left) < 2);
              if (!next) return [];
              const above = [...li.querySelectorAll('.wg-turn-sess > *:not(.bx-sr-only):not(input)')].map(box);
              const own = Math.max(0, date.top - Math.max(...above.map((b) => b.bottom)));
              return [{ own, next: box(next).top - date.bottom }];
            });
          })()`);
            assert.ok(gaps.length > 0, `${width}: cards under each other`);
            for (const { own, next } of gaps)
              assert.ok(next > own && next >= 12, `${width}: ${own} px to its own card, ${next} px to the next one`);
            assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${width}`);
            await picture(page, `turn-${width}-${language}`);
            // On a phone the list scrolls in a box of its own, and axe cannot place the text the box clips.
            await evaluate(AXE_SOURCE);
            /** @type {Record<string, string>} */
            const clipped = width === 390 ? { '.wg-turn-cards': 'measured by textContrast in the same step' } : {};
            assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]', clipped)), CLEAN, `axe, ${width}`);
            assert.deepEqual(await evaluate(textContrast('.wg-turn-cards :is(span, time)')), [], `contrast, ${width}`);
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      }, language),
  );

  test(
    `B-635-T03, B-635-T04: Arrange names a step by its title and has the theme's colours (${language})`,
    { timeout: 180000 },
    () =>
      homeService(async ({ store, origin, code }) => {
        workshop(store);
        await browser(async ({ page, evaluate, until, errors }) => {
          for (const choice of [
            { theme: 'simple', mode: 'dark', accent: 'orange' },
            { theme: 'simple', mode: 'light', accent: 'orange' },
            { theme: 'eva', mode: 'dark', accent: 'orange' },
            { theme: 'eva', mode: 'light', accent: 'orange' },
          ]) {
            const at = `${choice.theme} ${choice.mode}`;
            await size(page, 1440, 1000);
            await page('Page.navigate', { url: origin + '/mark.svg' });
            await until(`location.pathname === '/mark.svg'`);
            await evaluate(
              `localStorage.clear(); localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(choice))})`,
            );
            await page('Page.navigate', { url: `${origin}/workshop#code=${await code()}` });
            await until(`!!document.querySelector('[data-testid="wg-arrange"] summary')`, 30000);
            await until(`document.documentElement.lang === '${language}'`, 10000);
            await evaluate(
              `document.querySelector('[data-testid="wg-arrange"] details:not([open]) > summary')?.click()`,
            );
            await until(
              `document.querySelector('[data-testid="wg-arrange-area"] select')?.options.length === 2`,
              15000,
            );
            await evaluate(
              `(() => { const s = document.querySelector('[data-testid="wg-arrange-area"] select'); s.value = 'alpha:core'; s.dispatchEvent(new Event('change')); })()`,
            );
            await until(
              `document.querySelectorAll('[data-testid="wg-arrange-lane"] li[data-item-id^="alpha:"]').length > 1`,
              15000,
            );
            const colours = await evaluate(`(() => {
            const probe = document.querySelector('[data-testid="wg-arrange"]').appendChild(document.createElement('i'));
            probe.style.cssText = 'color:var(--text);background-color:var(--panel2);border:1px solid var(--border)';
            const of = (e) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.borderTopColor]; };
            const wanted = of(probe);
            probe.remove();
            return { wanted, seen: [...document.querySelectorAll('[data-testid="wg-arrange"] select')].map(of) };
          })()`);
            // B-650 (owner 2026-12-30): a step is named by its title, so there is no ID left for a line to break.
            for (const width of [1440, 390]) {
              await size(page, width, width === 390 ? 844 : 1000);
              await new Promise((ok) => setTimeout(ok, 300));
              const labels = await evaluate(
                `[...document.querySelectorAll('[data-testid="wg-arrange-lane"] li[data-item-id^="alpha:"] .bx-sortable-list-label')].map((label) => label.textContent.trim())`,
              );
              assert.ok(labels.length > 1);
              for (const label of labels) assert.match(label, /^Invented step \d+$/, `${at} ${width}`);
              assert.equal(
                await evaluate(`document.documentElement.scrollWidth <= innerWidth`),
                true,
                `${at} ${width}`,
              );
              await evaluate(`document.querySelector('[data-testid="wg-arrange-area"]').scrollIntoView()`);
              await picture(page, `arrange-${at.replace(' ', '-')}-${width}-${language}`);
            }
            const small = await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-arrange"] .edit-list button')].map((b) => Math.round(b.getBoundingClientRect().height)).filter((h) => h < 44)`,
            );
            assert.deepEqual(small, [], `${at}: every Edit button is a 44 px target`);
            assert.ok(colours.seen.length > 1, `${at}: the area list and the project list`);
            for (const seen of colours.seen) assert.deepEqual(seen, colours.wanted, at);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(axeRun('[data-testid="wg-arrange"]')), CLEAN, at);
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      }, language),
  );

  test(
    `B-635-T02: the field to write to Misato is inside Home's window, with a line above too (${language})`,
    { timeout: 180000 },
    () =>
      homeService(async ({ origin, code }) => {
        await browser(async ({ page, evaluate, until, errors, on }) => {
          let busy = false;
          on('Fetch.requestPaused', (/** @type {any} */ { requestId, request }) => {
            const wait = busy && new URL(request.url).pathname === '/api/doctor';
            void page(
              wait ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest',
              wait
                ? {
                    requestId,
                    responseCode: 503,
                    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from(JSON.stringify({ error: 'The service is busy.', waiting: true })).toString(
                      'base64',
                    ),
                  }
                : { requestId },
            ).catch(() => undefined);
          });
          await page('Fetch.enable', { patterns: [{ urlPattern: origin + '/api/*' }] });
          await page('Network.setBypassServiceWorker', { bypass: true });
          const field = `document.querySelector('nerv-home-chat bx-composer :is(input, textarea)')`;
          for (const line of [false, true]) {
            busy = line;
            await size(page, 1440, 1000);
            await page('Page.navigate', { url: origin + '/mark.svg' });
            await until(`location.pathname === '/mark.svg'`);
            await page('Page.navigate', { url: `${origin}/#code=${await code()}` });
            await until(`!!${field}`, 30000);
            await until(`document.documentElement.lang === '${language}'`, 10000);
            if (line) await until(`!!document.querySelector('[data-testid="service-waiting"]')`, 30000);
            for (const [width, height] of [
              [1440, 1000],
              [1024, 700],
            ]) {
              await size(page, width, height);
              await new Promise((ok) => setTimeout(ok, 300));
              const at = `${width} x ${height}, ${line ? 'a line above' : 'no line above'}`;
              const seen = await evaluate(
                `({ top: ${field}.getBoundingClientRect().top, bottom: ${field}.getBoundingClientRect().bottom, page: document.documentElement.scrollHeight })`,
              );
              assert.ok(seen.top >= 0 && seen.bottom <= height, `${at}: the field ends at ${seen.bottom}`);
              assert.ok(seen.page <= height, `${at}: the page is ${seen.page} px high`);
              await picture(page, `home-${width}-${line ? 'line' : 'plain'}-${language}`);
            }
            // Several lines in a low window: Home keeps a floor, so the page scrolls to the field. The page itself is
            // scrolled, as a wheel does: scrollIntoView also moves a box that hides what is over, which no reader can.
            for (const [width, height, lines] of line
              ? []
              : [
                  [1024, 700, 2],
                  [1024, 600, 2],
                  [1024, 600, 3],
                  [720, 600, 2],
                ]) {
              await size(page, width, height);
              await evaluate(
                `(() => { for (let n = 0; n < ${lines}; n++) { const at = document.createElement('div'); at.className = 'stand-in'; at.style.cssText = 'flex: none; height: 156px'; document.querySelector('nerv-app').prepend(at); } })()`,
              );
              await new Promise((ok) => setTimeout(ok, 300));
              await evaluate(`scrollTo(0, document.documentElement.scrollHeight)`);
              const seen = await evaluate(
                `({ top: ${field}.getBoundingClientRect().top, bottom: ${field}.getBoundingClientRect().bottom, page: document.documentElement.scrollHeight })`,
              );
              await evaluate(`document.querySelectorAll('.stand-in').forEach((at) => at.remove())`);
              const at = `${width} x ${height}, ${lines} lines above`;
              assert.ok(seen.page > height, `${at}: the page is ${seen.page} px high, so nothing scrolls`);
              assert.ok(seen.top >= 0 && seen.bottom <= height, `${at}: the field is at ${seen.top} to ${seen.bottom}`);
            }
            // A phone's page scrolls (docs/design/F-130/home-390.png): the field is reached by scrolling, nothing sideways.
            await size(page, 390, 844);
            await new Promise((ok) => setTimeout(ok, 300));
            await evaluate(`${field}.scrollIntoView({ block: 'center' })`);
            assert.ok(
              await evaluate(
                `${field}.getBoundingClientRect().top >= 0 && ${field}.getBoundingClientRect().bottom <= innerHeight`,
              ),
            );
            assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
            await picture(page, `home-390-${line ? 'line' : 'plain'}-${language}`);
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      }, language),
  );
}
