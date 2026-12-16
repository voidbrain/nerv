// @ts-check
// B-391: in the Kanban with done steps hidden, the Done column head keeps its whole name beside the hidden count and
// Show done, at 1440 and 1024 px, in Italian and English; axe. In Chrome (run `npm run build` first). Neutral invented data.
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

const WORDS = {
  en: { name: 'Done', hidden: '3 hidden', show: 'Show done' },
  it: { name: 'Fatto', hidden: '3 nascosti', show: 'Mostra fatti' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  for (const width of [1440, 1024]) {
    test(
      `the Done head keeps its whole name beside 3 hidden and Show done (${language}, ${width} px)`,
      { timeout: 180000 },
      async () => {
        const root = mkdtempSync(join(tmpdir(), 'nerv-done-head-web-'));
        const home = mkdtempSync(join(tmpdir(), 'nerv-done-head-home-'));
        cpSync(resolve('dist/web/browser'), root, { recursive: true });
        const step = (n, state) => ({
          id: `alpha:F-001-T0${n}`,
          repo: 'alpha',
          stepId: `F-001-T0${n}`,
          parent: 'F-001',
          kind: 'step',
          title: `Invented step ${n}`,
          status: state === 'done' ? 'closed' : 'planned',
          state,
          areas: ['core'],
          area: 'core',
          remainingHours: state === 'done' ? 0 : 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
        });
        const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
          version: 1,
          nodes: [step(1, 'available'), step(2, 'done'), step(3, 'done'), step(4, 'done')],
          edges: [],
          repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
        });
        const store = new Store(':memory:', undefined, { home });
        Object.assign(store, {
          liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
          liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        });
        const token = 'e'.repeat(32);
        const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
        await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
        const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
        const w = WORDS[language];
        const doneHead = `document.querySelector('[data-testid="wg-head-col"][data-key="done"]')`;
        try {
          await browser(async ({ page, evaluate, until, errors }) => {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
            await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
            await evaluate(`document.querySelector('[data-testid="wg-layout-matrix"] button').click()`);
            await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
            await evaluate(
              `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'kanban'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
            );
            await until(`(${doneHead}?.textContent ?? '').includes(${JSON.stringify(w.hidden)})`, 10000);
            const head = await evaluate(`(() => {
            const h = ${doneHead};
            const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
            const name = h.querySelector('.wg-head-text');
            return {
              name: name.textContent.trim(),
              cut: name.scrollWidth > name.clientWidth,
              head: box(h),
              name_: box(name),
              hidden: box(h.querySelector('.wg-done-hidden')),
              show: box(h.querySelector('[data-testid="wg-done-show"]')),
              showText: h.querySelector('[data-testid="wg-done-show"]').textContent.trim(),
            };
          })()`);
            assert.equal(head.name, w.name, 'the column name');
            assert.equal(head.cut, false, `the name is whole, no ellipsis: ${JSON.stringify(head)}`);
            assert.equal(head.showText, w.show, 'Show done in place');
            const inside = (/** @type {{l:number,r:number,t:number,b:number}} */ b) =>
              b.l >= head.head.l - 0.5 &&
              b.r <= head.head.r + 0.5 &&
              b.t >= head.head.t - 0.5 &&
              b.b <= head.head.b + 0.5;
            assert.ok(inside(head.name_), `the name sits in the head: ${JSON.stringify(head)}`);
            assert.ok(inside(head.hidden), `the hidden count sits in the head: ${JSON.stringify(head)}`);
            assert.ok(inside(head.show), `Show done sits in the head: ${JSON.stringify(head)}`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-live-index-card', { '.wg-node-meta': 'measured with textContrast below' })),
              { violations: [], undecided: [] },
              'axe',
            );
            assert.deepEqual(await evaluate(textContrast('nerv-live-index-card .wg-node')), [], 'card text contrast');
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
      },
    );
  }
}
