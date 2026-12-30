// @ts-check
// F-170-T11, F-170-T12: the Timeline's Gantt rows and the Day view. Areas start folded and Expand all opens them; a bar
// shows the project icon and the step ID, a click opens the step's panel; the rows and the zoom are kept on the device;
// the Day view opens on today, with Previous, Today and Next in the page's words. Italian and English; axe clean. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: { rows: ['Steps', 'Batches', 'Areas'], nav: ['Previous', 'Today', 'Next'], queue: 'Q-01' },
  it: { rows: ['Passi', 'Lotti', 'Aree'], nav: ['Precedente', 'Oggi', 'Successivo'], queue: 'Q-01' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline's rows, bars and Day view (${language})`, { timeout: 180000 }, async () => {
    const words = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-tl-rows-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-tl-rows-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, area, hours) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: [area],
      area,
      remainingHours: hours,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [...measuredSteps(), node(1, 'core', 1), node(2, 'core', 2), node(3, 'docs', 3)],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🅰', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const gantt = 'nerv-timeline bx-gantt';
    const rows = (value) =>
      `(() => { const s = ${q('[data-testid="tl-rows"] select')}; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;
    const open = async (evaluate, until, page) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
      await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
      await until(`!!${q(gantt)}`, 10000);
    };
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await open(evaluate, until, page);
        // The rows switch: Steps, Batches, Areas, in the page's words.
        assert.deepEqual(
          await evaluate(`[...${q('[data-testid="tl-rows"] select')}.options].map((o) => o.textContent.trim())`),
          words.rows,
        );
        // Areas start folded: one summary bar per area, its colour swatch, no step rows.
        await until(`!!${q(`${gantt} [data-gantt-group="core"]`)}`, 10000);
        assert.equal(
          await evaluate(`${q(`${gantt} [data-gantt-group="core"]`)}.getAttribute('aria-expanded')`),
          'false',
        );
        assert.equal(await evaluate(`document.querySelectorAll('${gantt} [data-testid="bx-gantt-swatch"]').length`), 2);
        assert.equal(await evaluate(`document.querySelectorAll('${gantt} [data-testid="bx-gantt-bar"]').length`), 0);
        // F-170-T36: each area's swatch is its card colour (areaTokens, B-213): core --blue, docs --eva01, the 2nd
        // area, which bx-gantt's own slots drew green.
        const drawn = (group) =>
          evaluate(
            `getComputedStyle(${q(`${gantt} [data-gantt-group="${group}"] [data-testid="bx-gantt-swatch"]`)}).backgroundColor`,
          );
        const token = (name) =>
          evaluate(`(() => { const p = document.createElement('span'); p.style.background = 'var(${name})';
            ${q('nerv-timeline')}.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })()`);
        assert.equal(await drawn('core'), await token('--blue'), 'core takes its card colour');
        assert.equal(await drawn('docs'), await token('--eva01'), 'docs takes its card colour');
        assert.notEqual(await token('--eva01'), await token('--green'), 'the card colour is not the old slot');
        // Expand all opens every area; a bar's row shows the project icon and the step ID.
        await evaluate(`${q('[data-testid="wg-expand-all"] button')}.click()`);
        await until(`document.querySelectorAll('${gantt} [data-testid="bx-gantt-bar"]').length === 3`, 5000);
        assert.match(await evaluate(`${q(`${gantt} .bx-gantt-item-short`)}.textContent`), /🅰\s*F-001-T0\d/);
        // Collapse all folds them again; one area's arrow opens it alone.
        await evaluate(`${q('[data-testid="wg-collapse-all"] button')}.click()`);
        await until(`document.querySelectorAll('${gantt} [data-testid="bx-gantt-bar"]').length === 0`, 5000);
        await evaluate(`${q(`${gantt} [data-gantt-group="docs"]`)}.click()`);
        await until(`document.querySelectorAll('${gantt} [data-testid="bx-gantt-bar"]').length === 1`, 5000);
        // A bar's click opens that step's panel.
        await evaluate(`${q(`${gantt} [data-testid="bx-gantt-bar"]`)}.click()`);
        await until(`${q('[data-testid="wg-detail"]')}?.innerText.includes('Invented step 3')`, 5000);
        await evaluate(
          `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );

        // Batches: one row per queue; Day view: today, Previous, Today and Next in the page's words.
        await evaluate(rows('queue'));
        await until(`${q(gantt)}.innerText.includes(${JSON.stringify(words.queue)})`, 5000);
        await evaluate(`${q(`${gantt} [data-gantt-zoom="day"]`)}.click()`);
        await until(`${q(`${gantt} [data-gantt-zoom="day"]`)}.getAttribute('aria-pressed') === 'true'`, 5000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('${gantt} [data-gantt-nav]')].map((b) => b.textContent.trim())`,
          ),
          words.nav,
        );
        // The first step starts at the pinned clock's time, not at 00:00: its bar sits right of the day's start.
        const left = await evaluate(`parseFloat(${q(`${gantt} .bx-gantt-bar-host`)}.style.left)`);
        assert.ok(left > 0, `a bar starts within the day: ${left}%`);

        // Kept on the device: after a reload the rows are Batches and the zoom Day.
        await open(evaluate, until, page);
        await until(`${q('[data-testid="tl-rows"] select')}.value === 'queue'`, 5000);
        assert.equal(await evaluate(`${q(`${gantt} [data-gantt-zoom="day"]`)}.getAttribute('aria-pressed')`), 'true');

        await evaluate(AXE_SOURCE);
        const MEASURED = 'textContrast(nerv-timeline)';
        assert.deepEqual(await evaluate(textContrast('nerv-timeline bx-gantt')), [], 'text contrast');
        const ax = await evaluate(
          axeRun('nerv-timeline bx-gantt', { '.bx-gantt-tick': MEASURED, 'button[data-gantt-group]': MEASURED }),
        );
        assert.deepEqual(ax.violations, [], 'axe');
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
