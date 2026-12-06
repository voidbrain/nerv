// @ts-check
// B-238 (owner 2026-12-06, screenshots of the List view): the rows start at one left edge whatever is shown, each row
// two lines with the whole title, the lines in a gutter on the right, drawn sharp on a high-density screen. In Chrome
// (run `npm run build` first); Italian and English; axe clean. Neutral invented data.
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

// The step in an open PR is a striped card; its text contrast on both stripes is measured in workshop-verify.
const AXE_ROWS = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card, measured in workshop-verify.browser.mjs',
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the List keeps its rows at the left with the lines on the right (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-list-lines-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-list-lines-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const ids = Array.from({ length: 14 }, (_, i) => `alpha:F-0${20 + i}-T01`);
      const edges = [
        { from: ids[0], to: ids[1], crossRepo: false },
        { from: ids[0], to: ids[5], crossRepo: false },
        { from: ids[2], to: ids[12], crossRepo: false },
      ];
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: ids.map((id, i) => ({
          id,
          repo: 'alpha',
          stepId: id.split(':')[1],
          parent: id.split(':')[1].slice(0, 5),
          kind: 'step',
          title:
            i === 2
              ? 'An invented step whose title is long enough to wrap onto more lines. '.repeat(4)
              : `Invented step ${i}`,
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: edges.filter((e) => e.to === id).map((e) => e.from),
        })),
        edges,
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const rows = `[...document.querySelectorAll('.wg-node.wg-row')]`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 2,
            mobile: false,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-layout-list"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-layout-list"] button').click()`);
          await until(`${rows}.length > 0 && !!document.querySelector('[data-testid="wg-stack"]')`, 10000);
          const edge = `(() => { const r = ${rows}[0].getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })()`;
          const before = await evaluate(edge);
          await evaluate(`document.querySelector('[data-testid="wg-stack"]').click()`);
          await until(`${rows}.length === 14`, 10000);
          assert.deepEqual(
            await evaluate(edge),
            before,
            'the first row keeps its left edge and width with every step shown',
          );

          // Two lines a row, the whole title shown: nothing hidden in a row.
          const cut = await evaluate(
            `${rows}.filter((r) => r.scrollHeight > r.clientHeight + 1 || r.querySelector('.wg-node-title').scrollWidth > r.querySelector('.wg-node-title').clientWidth + 1).map((r) => r.dataset.nodeId)`,
          );
          assert.deepEqual(cut, [], 'no row cuts its text');
          const tops = await evaluate(
            `${rows}.slice(0, 2).map((r) => [r.querySelector('.wg-rank').getBoundingClientRect().top, r.querySelector('.wg-node-title').getBoundingClientRect().top])`,
          );
          for (const [rank, title] of tops) assert.ok(title > rank + 8, 'the title on a line of its own');

          // The lines' canvas holds two pixels per CSS pixel on this screen, so thin lines stay whole.
          await until(
            `(() => { const c = document.querySelector('canvas.wg-svg'); return c && c.width > 0 && c.width === Math.round(parseFloat(c.style.width) * 2); })()`,
            5000,
          );
          // Lines in the gutter right of the rows: the canvas reaches past the rows' right edge.
          assert.ok(
            await evaluate(
              `(() => { const c = document.querySelector('canvas.wg-svg').getBoundingClientRect(); const r = ${rows}[0].getBoundingClientRect(); return c.right > r.right + 40; })()`,
            ),
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE_ROWS), NO_FINDINGS, 'axe on the list');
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
