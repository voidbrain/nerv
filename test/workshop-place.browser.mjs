// @ts-check
// F-205-T02 (review of 2026-12-27): the reader keeps their place in the Workshop. The card with the focus stays when the
// pointer passes over another, the cards stay under the reader when a refresh takes steps away above, arrow keys walk
// over a folded area, a link to a hidden step says so and never jumps later, and one line says which steps or records
// are drawn, in the Tree and the Backlog too, and how many are folded. In Chrome (run `npm run build` first). Italian
// and English. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

const OPEN = 300;
const WORDS = {
  en: {
    steps: 'Steps',
    to: 'to',
    of: 'of',
    records: 'Records',
    folded: 'in folded groups',
    hidden: 'is not in this view',
  },
  it: {
    steps: 'Passi da',
    to: 'a',
    of: 'di',
    records: 'Record da',
    folded: 'nei gruppi chiusi',
    hidden: 'non è in questa vista',
  },
};
const record = (/** @type {number} */ n) => `F-${String(n).padStart(4, '0')}`;
const id = (/** @type {number} */ n) => `alpha:${record(n)}-T01`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Workshop keeps the reader's place and says what is drawn (${language})`, { timeout: 180000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-place-home-'));
    // Five areas in turn; the last step is done.
    const node = (/** @type {number} */ n) => ({
      id: id(n),
      repo: 'alpha',
      stepId: `${record(n)}-T01`,
      parent: record(n),
      kind: 'step',
      title: `Invented step ${n}`,
      status: n > OPEN ? 'closed' : 'planned',
      state: n > OPEN ? 'done' : 'available',
      areas: [`area-${n % 5}`],
      area: `area-${n % 5}`,
      remainingHours: n > OPEN ? 0 : 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${record(n)}-T01.json`, url: null },
    });
    const numbers = Array.from({ length: OPEN + 1 }, (_, i) => i + 1);
    // As many open records as open steps, and 20 done ones.
    const records = Array.from({ length: OPEN + 20 }, (_, i) => i + 1).map((n) => ({
      id: `alpha:${record(n)}`,
      repo: 'alpha',
      recordId: record(n),
      kind: 'F',
      title: `Invented record ${n}`,
      priority: n % 2 ? 'P2' : 'P1',
      status: n > OPEN ? 'Closed' : 'Open',
      steps: 1,
      stepsDone: n > OPEN ? 1 : 0,
    }));
    let gone = 0;
    const answer = () => {
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: numbers.slice(gone).map(node),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
        records,
      });
      return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
    };
    let views = { showDone: false, expanded: false };
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: answer,
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexOrder: () => ({ state: 'ready', order: numbers.map(id) }),
      workshopViews: () => ({
        get: () => views,
        save: (/** @type {object} */ v) => (views = { ...views, ...v }),
      }),
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: resolve('dist/web/browser'),
      language,
      timeZone: 'Europe/Rome',
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const w = WORDS[language];
    const q = (/** @type {string} */ x) => `document.querySelector('[data-testid="${x}"]')`;
    const text = (/** @type {string} */ x) => `(${q(x)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
    const line = text('wg-window-pos');
    const range = (/** @type {number | string} */ to, /** @type {number} */ total, folded = 0, noun = w.steps) =>
      `${noun} 1 ${w.to} ${to} ${w.of} ${total}${folded ? ` · ${folded} ${w.folded}` : ''}`;
    const card = (/** @type {number} */ n) => `document.querySelector('.wg-node-box[data-node-id="${id(n)}"]')`;
    const focused = `(document.activeElement?.dataset.nodeId ?? document.activeElement?.dataset.areaHead ?? '')`;
    const box = `(() => {
      let box = ${q('wg-svg-wrap')};
      while (box && !(box.scrollHeight > box.clientHeight + 4 && getComputedStyle(box).overflowY !== 'visible')) box = box.parentElement;
      return box ?? document.scrollingElement;
    })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const open = async (/** @type {string} */ path) => {
          const headers = { authorization: 'Bearer ' + token };
          const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
        };
        const press = (/** @type {string} */ x) => evaluate(`(${q(x)}.querySelector('button') ?? ${q(x)}).click()`);
        const says = (/** @type {string} */ words, ms = 10000) => until(`${line} === ${JSON.stringify(words)}`, ms);
        const key = (/** @type {string} */ k) =>
          evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`,
          );
        await open('/workshop');
        await says(range(50, OPEN), 30000);

        // The card with the focus stays, also when the pointer has passed over another and the reader scrolls away.
        await evaluate(`${card(1)}.focus()`);
        await evaluate(`${card(8)}.dispatchEvent(new MouseEvent('mouseenter'))`);
        await evaluate(`${card(8)}.dispatchEvent(new MouseEvent('mouseleave'))`);
        await evaluate(`${box}.scrollTop = 1e9`);
        await until(`!!${card(OPEN)} && !${card(30)}`, 10000);
        assert.equal(await evaluate(focused), id(1), 'the focus stays on its card');

        // A refresh that takes 20 steps away above leaves the cards where they are on screen.
        await evaluate(`${box}.scrollTop = 3000`);
        await until(`${line} !== '' && !${card(OPEN)}`, 10000);
        await new Promise((done) => setTimeout(done, 300));
        const seen = await evaluate(`(() => {
          const top = ${box}.getBoundingClientRect().top;
          const c = [...document.querySelectorAll('.wg-node-box[data-node-id]')].find((e) => e.getBoundingClientRect().top >= top);
          return { id: c.dataset.nodeId, top: c.getBoundingClientRect().top };
        })()`);
        gone = 20;
        await press('ws-refresh');
        await until(`${line}.includes(' ${w.of} ${OPEN - 20}')`, 15000);
        await new Promise((done) => setTimeout(done, 300));
        const now = await evaluate(
          `document.querySelector('[data-node-id="${seen.id}"]')?.getBoundingClientRect().top ?? null`,
        );
        assert.ok(now !== null && Math.abs(now - seen.top) < 2, `${seen.id} was at ${seen.top}, is at ${now}`);
        gone = 0;
        await press('ws-refresh');
        await until(`${line}.includes(' ${w.of} ${OPEN}')`, 15000);

        // Folded: the line counts what is drawn and says how many are folded.
        await press('wg-collapse-all');
        await says(`${OPEN} ${w.folded}`);
        await evaluate(`document.querySelector('[data-testid="wg-area-head"]').click()`);
        await until(`${focused} === '${id(1)}'`, 5000);
        const drawn = await evaluate(`document.querySelectorAll('.wg-node-box[data-node-id]').length`);
        assert.equal(await evaluate(line), range(drawn, 60, 240));

        // Arrow keys walk over the folded areas beside it, there and back.
        await key('ArrowRight');
        await until(`${focused}.includes('area-2')`, 5000);
        await key('ArrowRight');
        await until(`${focused}.includes('area-3')`, 5000);
        await key('ArrowLeft');
        await key('ArrowLeft');
        await until(`${focused} === '${id(1)}'`, 5000);
        await press('wg-expand-all');

        await press('wg-layout-matrix');
        await until(`${line}.includes('${OPEN}') && !${line}.includes('${w.folded}')`, 10000);
        await press('wg-collapse-all');
        await says(`${OPEN} ${w.folded}`);
        await press('wg-expand-all');

        // The Tree lists the done step too.
        await press('wg-view-tree');
        await press('wg-collapse-all');
        await says(`${OPEN + 1} ${w.folded}`);
        await press('wg-expand-all');
        const rows = `document.querySelectorAll('.wg-tree-card').length`;
        // Rows are added by themselves until the last is out of sight: the line and the rows are read together.
        const says1to = (/** @type {number | string} */ to) => range(to, OPEN + 1).replace(String(to), `\${${rows}}`);
        await until(`${rows} > 0 && ${line} === \`${says1to('ROWS')}\``, 5000);
        const first50 = await evaluate(rows);
        assert.ok(first50 < OPEN, `${first50} of ${OPEN + 1} rows`);
        await evaluate(`[...document.querySelectorAll('.wg-tree-row')].at(-1).scrollIntoView()`);
        await until(`${rows} > ${first50} && ${line} === \`${says1to('ROWS')}\``, 5000);

        // The Backlog: 50 records, then more near the last; its done ones are a group.
        const table = `document.querySelectorAll('[data-testid="bl-table"] tbody tr:not(.bx-data-table-panel-row)')`;
        await press('wg-view-backlog');
        const drawnRecords = `${table}.length`;
        const lineAndRows = `${line} === \`${range('ROWS', OPEN, 20, w.records).replace('ROWS', `\${${drawnRecords}}`)}\``;
        await until(`${drawnRecords} >= 50 && ${lineAndRows}`, 10000);
        await new Promise((done) => setTimeout(done, 500));
        const firstRecords = await evaluate(drawnRecords);
        assert.ok(firstRecords < OPEN && firstRecords % 50 === 0, `${firstRecords} of ${OPEN} records`);
        await evaluate(`[...${table}].at(-1).scrollIntoView()`);
        await until(`${drawnRecords} > ${firstRecords} && ${lineAndRows}`, 5000);
        await press('wg-expand-all');
        await until(`${line}.includes(' ${w.of} ${OPEN + 20}') && !${line}.includes('${w.folded}')`, 5000);

        // Sorted, then a phone's width and back: the new table's heading and rows agree again.
        const first = `${table}[0].textContent`;
        const sorted = `document.querySelectorAll('[data-testid="bl-table"] th[aria-sort="ascending"], [data-testid="bl-table"] th[aria-sort="descending"]').length`;
        const [before, heads] = await evaluate(`[${first}, ${sorted}]`);
        await evaluate(
          `[...document.querySelectorAll('[data-testid="bl-table"] th button')].find((b) => /Priorit/.test(b.textContent)).click()`,
        );
        await until(`${first}.includes('${record(2)}')`, 5000);
        const wide = { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false };
        await page('Emulation.setDeviceMetricsOverride', { ...wide, width: 390 });
        await until(`document.querySelectorAll('[data-testid="bl-record"]').length > 0`, 5000);
        await page('Emulation.setDeviceMetricsOverride', wide);
        await until(`${table}.length > 0`, 5000);
        assert.deepEqual(await evaluate(`[${first}, ${sorted}]`), [before, heads]);

        // A link to a done step while done ones are hidden says so, and nothing jumps when they are shown.
        await evaluate(`localStorage.clear()`);
        await open(`/workshop?step=${id(OPEN + 1)}`);
        await until(`${text('wg-not-shown')}.includes(${JSON.stringify(w.hidden)})`, 30000);
        assert.ok((await evaluate(text('wg-not-shown'))).includes(`${record(OPEN + 1)}-T01`));
        await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
        await until(`!${q('wg-not-shown')}`, 5000);
        await press('wg-show-done');
        await until(`${line}.includes(' ${w.of} ${OPEN + 1}')`, 5000);
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(await evaluate(`${box}.scrollTop`), 0);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(() => done(undefined)));
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
