// @ts-check
// F-164-T17: the Workshop graph fits as many cards per row as the canvas holds, and the count follows the zoom: at
// 80% a row holds more cards than at 100%; the phone keeps one. In Chrome (run `npm run build` first). Neutral
// invented data.
// F-164-T67 (owner 2026-12-05): narrower, taller cards: at 1440 px a row holds four cards where it held three, and a
// typical title (about 80 characters) shows whole on its card, on up to three lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('the Workshop rows hold as many cards as fit at the current zoom', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-columns-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-columns-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = Array.from({ length: 10 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((id) => ({
      id,
      repo: 'alpha',
      stepId: id.split(':')[1],
      parent: 'F-001',
      kind: 'step',
      title: id.endsWith('T01')
        ? 'Invented step whose title is as long as a typical one, about eighty characters'
        : `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    })),
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    workshopViews: () => ({ showDone: false, expanded: true }),
  });
  const token = 'c'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  // cards whose top matches the first card's top, measured in layout units (the stage scales them together)
  const firstRow = `(() => { const tops = [...document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]')].map((n) => Math.round(n.getBoundingClientRect().top)); return tops.filter((t) => t === tops[0]).length; })()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 10`, 30000);
      const atFull = await evaluate(firstRow);
      assert.ok(atFull > 1 && atFull < 10, `a row at 100% holds some cards: ${atFull}`);
      assert.ok(atFull >= 4, `at 1440 px a row holds four cards or more (three before): ${atFull}`);
      const cut = await evaluate(
        `(() => { const t = document.querySelector('nerv-work-graph .wg-node[data-node-id$="T01"] .wg-node-title'); return t.scrollHeight - t.clientHeight; })()`,
      );
      assert.ok(cut <= 1, `a typical title is not cut: ${cut} px hidden`);
      // F-205-T03: the zoom keys on a focused card (the percent buttons are gone).
      const key = (k) =>
        `(() => { const c = document.querySelector('nerv-work-graph .wg-node[data-node-id]'); c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); })()`;
      await evaluate(key('-'));
      await until(`document.querySelector('[data-testid="wg-stage"]').style.transform === 'scale(0.8)'`, 5000);
      await until(`${firstRow} > ${atFull}`, 5000);
      await evaluate(key('0'));
      await until(`${firstRow} === ${atFull}`, 5000);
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
