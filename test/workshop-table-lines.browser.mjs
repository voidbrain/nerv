// @ts-check
// B-339-T01 (owner 2026-12-12: "avoid the fucking breaks in tables!"): at 1440 px no short cell of a NERV table (an
// ID with its icon, a count, a number, a day, a state) spans two lines, however long the titles beside it; only the
// one column marked `wrap` (a title or description, 🧱 Bricks:B-046) wraps. Checked on the Backlog's All projects
// records table, the Timeline's Not scheduled table and the Summary's areas table. In Chrome (run `npm run build`
// first), Italian and English. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

const LONG = 'an invented title long enough to take most of a wide table and push every other column narrow';
const title = (what) => `${what}: ${LONG}, ${LONG}`;

/** The text of each cell of the table outside its wrap column whose boxes sit on more than one line. */
const broken = (table) => `[...document.querySelectorAll('${table} tbody tr:not(.panel-row) td:not([data-wrap])')]
  .filter((td) => {
    const range = document.createRange();
    range.selectNodeContents(td);
    const boxes = [...range.getClientRects()].filter((b) => b.width > 0 && b.height > 0);
    if (!boxes.length) return false;
    const top = Math.min(...boxes.map((b) => b.top));
    const line = parseFloat(getComputedStyle(td).fontSize) * 1.2;
    return boxes.some((b) => b.top > top + line * 0.75);
  })
  .map((td) => td.textContent.replace(/\\s+/g, ' ').trim())`;
/** Whether the cell holding this text is the table's wrap column. */
const wraps = (table, text) =>
  `[...document.querySelectorAll('${table} tbody td')].find((td) => td.textContent.includes(${JSON.stringify(text)}))?.hasAttribute('data-wrap')`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`no short table cell breaks over two lines at 1440 px (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-table-lines-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-table-lines-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, extra = {}) => ({
      id: `alpha:F-141-T0${n}`,
      repo: 'alpha',
      stepId: `F-141-T0${n}`,
      parent: 'F-141',
      kind: 'step',
      title: title(`Step ${n}`),
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      placement: n,
      areaRank: 0,
      remainingHours: 2,
      dependsOn: [],
      macroArea: 'ui-bricks',
      source: { file: `docs/work/tasks/F-141-T0${n}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        node(1),
        node(2, { ownerKind: 'check', ownerHours: 0.25, agentHours: 0, remainingHours: 0.25 }),
        node(3, { status: 'done', state: 'done', remainingHours: 0 }),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🌱', label: 'Alpha' },
        { id: 'beta', emoji: '🪨', label: 'Beta' },
      ],
      records: [
        {
          id: 'alpha:F-141',
          repo: 'alpha',
          recordId: 'F-141',
          title: title('Record'),
          kind: 'F',
          priority: 'P1',
          status: 'Open',
          steps: 3,
          stepsDone: 1,
        },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:core',
            repo: 'alpha',
            id: 'core',
            title: title('Area'),
            known: true,
            done: 1,
            implemented: 0,
            open: 2,
            hoursLeft: 2.25,
          },
        ],
      }),
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (id) => `document.querySelector('[data-testid="${id}"] button')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('wg-view-backlog')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);

        // The Backlog's records table, All projects (the owner's screenshot: "F- / 141", "1 of 3 / steps").
        await evaluate(`${button('wg-view-backlog')}.click()`);
        const view = `document.querySelector('[data-testid="wg-backlog"]')`;
        await until(`!!${view}?.querySelector('select')`, 10000);
        await evaluate(
          `(() => { const s = ${view}.querySelector('select'); s.value = '*'; s.dispatchEvent(new Event('change')); })()`,
        );
        const records = '[data-testid="bl-table"]';
        await until(`document.querySelectorAll('${records} tbody tr').length === 1`, 10000);
        assert.deepEqual(await evaluate(broken(records)), [], 'records table');
        assert.equal(await evaluate(wraps(records, 'Record:')), true, 'the record title wraps');

        // The Timeline's Not scheduled table.
        await evaluate(`${button('wg-view-timeline')}.click()`);
        const unscheduled = '[data-testid="tl-unscheduled"]';
        await until(`document.querySelector('${unscheduled}')?.innerText.includes('Step 2')`, 10000);
        assert.deepEqual(await evaluate(broken(unscheduled)), [], 'Not scheduled table');
        assert.equal(await evaluate(wraps(unscheduled, 'Step 2:')), true, 'the step title wraps');

        // The Summary's areas table.
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        const areas = '[data-testid="li-summary-areas"]';
        await until(`document.querySelectorAll('${areas} tbody tr').length === 2`, 15000);
        assert.deepEqual(await evaluate(broken(areas)), [], 'areas table');
        assert.equal(await evaluate(wraps(areas, 'Area:')), true, 'the area title wraps');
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
