// @ts-check
// F-164-T20, F-164-T21 (owner 2026-12-05, option A): Previous and Next move a window of 10 steps through the queue
// order, with the position shown and disabled at the ends, remembered on this device; the steps before and after the
// window fold into one inline block each with its count and hours, and a click opens a block in place; Expand all
// shows every step. In Chrome (run `npm run build` first). Italian and English, axe. Neutral invented data.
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

const WORDS = {
  en: {
    pos1: '1–10 of 25',
    pos2: '11–20 of 25',
    pos3: '21–25 of 25',
    before: '10 before · 10 h',
    after: '+ 15 more · 15 h',
  },
  it: {
    pos1: '1–10 di 25',
    pos2: '11–20 di 25',
    pos3: '21–25 di 25',
    before: '10 prima · 10 h',
    after: '+ 15 altri · 15 h',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a window of 10 moves through the order; blocks before and after open in place (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-window-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-window-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const ids = Array.from({ length: 25 }, (_, i) => `F-${String(i + 1).padStart(3, '0')}-T01`);
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: ids.map((id, i) => ({
          id: `alpha:${id}`,
          repo: 'alpha',
          stepId: id,
          parent: id.slice(0, 5),
          kind: 'step',
          title: `Invented step ${i + 1}`,
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/${id}.json`, url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      let views = { showDone: false, expanded: false };
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexOrder: () => ({ state: 'ready', order: ids.map((id) => `alpha:${id}`) }),
        workshopViews: () => ({ get: () => views, save: (v) => (views = { ...views, ...v }) }),
      });
      const token = 'w'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (id) => `document.querySelector('[data-testid="${id}"]')`;
      const text = (id) => `(${q(id)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
      const cards = `[...document.querySelectorAll('.wg-node-box[data-node-id]')].map((e) => e.dataset.nodeId)`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`${text('wg-window-pos')} === ${JSON.stringify(w.pos1)}`, 30000);
          assert.equal((await evaluate(cards)).length, 10);
          assert.equal(await evaluate(`${q('wg-window-prev')}.disabled`), true, 'Previous disabled at the start');
          const prevStyle = await evaluate(
            `(() => { const s = getComputedStyle(${q('wg-window-prev')}); return { opacity: Number(s.opacity), cursor: s.cursor }; })()`,
          );
          assert.ok(prevStyle.opacity < 0.7, `Previous looks disabled at the start (opacity ${prevStyle.opacity})`);
          assert.equal(prevStyle.cursor, 'not-allowed', 'Previous cursor is not-allowed at the start');
          assert.equal(await evaluate(text('wg-stack')), w.after);
          assert.equal(await evaluate(`!!${q('wg-stack-before')}`), false);

          // Next: 11–20, with a block before and a block after.
          await evaluate(`${q('wg-window-next')}.click()`);
          await until(`${text('wg-window-pos')} === ${JSON.stringify(w.pos2)}`, 5000);
          assert.equal((await evaluate(cards))[0], 'alpha:F-011-T01');
          assert.equal(await evaluate(text('wg-stack-before')), w.before);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // Remembered on this device.
          await page('Page.reload', {});
          await until(`${text('wg-window-pos')} === ${JSON.stringify(w.pos2)}`, 30000);

          // A click opens the block before, in place.
          await evaluate(`${q('wg-stack-before')}.click()`);
          await until(`(${cards}).length === 20`, 5000);
          assert.equal((await evaluate(cards))[0], 'alpha:F-001-T01');
          assert.equal(await evaluate(`!!${q('wg-stack-before')}`), false);

          // Next to the end: 21–25, Next disabled, no block after.
          await evaluate(`${q('wg-window-next')}.click()`);
          await until(`${text('wg-window-pos')} === ${JSON.stringify(w.pos3)}`, 5000);
          assert.equal(await evaluate(`${q('wg-window-next')}.disabled`), true, 'Next disabled at the end');
          assert.equal(await evaluate(`!!${q('wg-stack')}`), false);

          // Expand all shows every step, without the window; Collapse all brings it back.
          await evaluate(`${q('wg-expand-all')}.querySelector('button').click()`);
          await until(`(${cards}).length === 25`, 5000);
          assert.equal(await evaluate(`!!${q('wg-window-pos')}`), false);
          await evaluate(`${q('wg-collapse-all')}.querySelector('button').click()`);
          await until(`${text('wg-window-pos')} === ${JSON.stringify(w.pos3)}`, 5000);
          const nextStyle = await evaluate(
            `(() => { const s = getComputedStyle(${q('wg-window-next')}); return { disabled: ${q('wg-window-next')}.disabled, opacity: Number(s.opacity), cursor: s.cursor }; })()`,
          );
          assert.equal(nextStyle.disabled, true, 'Next stays disabled at the end after Collapse all');
          assert.ok(nextStyle.opacity < 0.7, `Next looks disabled at the end (opacity ${nextStyle.opacity})`);
          assert.equal(nextStyle.cursor, 'not-allowed', 'Next cursor is not-allowed at the end');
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
