// @ts-check
// B-232: hovering or focusing a card dims the cards outside its lineage: their title and ID turn muted, with no
// underline (the accent underline marks a search match only; a merge had given dimmed cards the same rule).
// In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('a dimmed card is muted, never underlined like a search match', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-dim-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-dim-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = ['F-001-T01', 'F-002-T01', 'F-003-T01'];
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
      dependsOn: i === 1 ? ['alpha:F-001-T01'] : [],
      source: { file: `docs/work/tasks/${id}.json`, url: null },
    })),
    edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-002-T01', kind: 'depends' }],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  let views = { showDone: false, expanded: false, hideOthers: false };
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    liveIndexOrder: () => ({ state: 'ready', order: ids.map((id) => `alpha:${id}`) }),
    workshopViews: () => ({ get: () => views, save: (v) => (views = { ...views, ...v }) }),
  });
  const token = 'd'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = (id) => `document.querySelector('.wg-node-box[data-node-id="alpha:${id}"]')`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${card('F-003-T01')}`, 30000);
      await evaluate(`${card('F-001-T01')}.focus()`);
      await until(`${card('F-003-T01')}.classList.contains('dim')`, 5000);
      // The colour changes over a 100 ms transition: wait for it to end.
      await new Promise((done) => setTimeout(done, 300));
      const look = (id) =>
        evaluate(
          `(() => { const t = getComputedStyle(${card(id)}.querySelector('.wg-node-title')); return JSON.stringify({ line: t.textDecorationLine, color: t.color }); })()`,
        );
      const dimmed = JSON.parse(await look('F-003-T01'));
      const lineage = JSON.parse(await look('F-002-T01'));
      assert.equal(dimmed.line, 'none', 'a dimmed title has no underline');
      assert.notEqual(dimmed.color, lineage.color, 'a dimmed title is muted, unlike a card in the lineage');
      assert.equal(lineage.line, 'none', 'a card in the lineage has no underline either');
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
