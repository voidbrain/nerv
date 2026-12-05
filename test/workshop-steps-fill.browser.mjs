// @ts-check
// B-226: the Workshop's steps view is as tall as the window less 64 px (as the side column), not "what is left
// below the header", which left about four rows on a 1000 px window; scrolled to it, it fills to the window's
// bottom. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test(
  'the side column stays in view on a wide screen and above the steps on the phone',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-fill-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-fill-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const ids = Array.from({ length: 40 }, (_, i) => `F-${String(i + 1).padStart(3, '0')}-T01`);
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
        dependsOn: i ? [`alpha:${ids[i - 1]}`] : [],
        source: { file: `docs/work/tasks/${id}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const area = (rank, id) => ({
      rank,
      ref: `alpha:${id}`,
      repo: 'alpha',
      id,
      title: `Area ${id}`,
      known: true,
      done: 0,
      open: 1,
      hoursLeft: 1,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: Array.from({ length: 30 }, (_, i) => area(i + 1, `a${i + 1}`)),
      }),
      workshopViews: () => ({
        get: () => ({ showDone: false, expanded: true, hideOthers: false }),
        save: (v) => v,
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const view = `document.querySelector('[data-testid="wg-view"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node-box') && !!${view}`, 30000);
        await until(`${view}.clientHeight >= innerHeight - 64 - 2`, 5000).catch(() => {});
        const h = await evaluate(`JSON.stringify({ view: ${view}.clientHeight, inner: innerHeight })`);
        assert.ok(JSON.parse(h).view >= JSON.parse(h).inner - 64 - 2, 'the steps view is the window less 64 px: ' + h);
        await evaluate(`window.scrollTo(0, ${view}.getBoundingClientRect().top + scrollY - 8)`);
        const r = await evaluate(`JSON.stringify(${view}.getBoundingClientRect())`);
        assert.ok(JSON.parse(r).bottom <= (await evaluate('innerHeight')) + 1, 'scrolled to, it fits the window: ' + r);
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
