// @ts-check
// B-224 (owner 2026-12-05: "when i click left card area, content is filter. why area dropdown menu ... not updated?"):
// picking an area in the side column sets the toolbar Area filter to it, clearing it clears both, and choosing in the
// Area filter picks the area in the side column; in Steps and in Your turn. In Chrome (run `npm run build` first);
// Italian and English. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the side column's area and the Area filter follow each other (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-area-sync-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-area-sync-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const steps = [
      ['alpha:F-001-T01', 'api'],
      ['alpha:F-002-T01', 'ui'],
      ['beta:F-003-T01', 'docs'],
    ];
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: steps.map(([id, area]) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: [area],
        area,
        remainingHours: 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
      })),
      edges: [],
      facets: { repos: ['alpha', 'beta'], lanes: [], areas: ['api', 'ui', 'docs'] },
      repos: [
        { id: 'alpha', emoji: null, label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const area = (ref, title) => ({
      rank: 1,
      ref,
      repo: ref.split(':')[0],
      id: ref.split(':')[1],
      title,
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
        areas: [area('alpha:api', 'Invented API'), area('alpha:ui', 'Invented UI'), area('beta:docs', 'Invented docs')],
      }),
      liveIndexOrder: () => ({ state: 'ready', order: steps.map(([id]) => id) }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (ref) => `document.querySelector('[data-testid="wg-areas"] button[data-area="${ref}"]')`;
    const click = (ref, shift = false) =>
      `${button(ref)}.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: ${shift} }))`;
    const filter = `document.querySelector('[data-testid="wg-filter-area"] input')`;
    const allWord = language === 'it' ? 'Tutti' : 'All';
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('alpha:api')} && !!${filter}`, 30000);
        for (const tab of ['graph', 'todo']) {
          if (tab === 'todo') await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
          await until(`!!${button('alpha:api')} && !!${filter}`, 10000);
          // the side column sets the filter, and clearing it clears the filter
          await evaluate(click('alpha:api'));
          await until(`${filter}.value === 'Invented API'`, 5000);
          await evaluate(click('alpha:api'));
          await until(`${filter}.value === ${JSON.stringify(allWord)}`, 5000);
          // the filter picks the area in the side column
          await evaluate(`${filter}.focus(); ${filter}.select()`);
          await page('Input.insertText', { text: 'Invented UI' });
          await until(`!!document.querySelector('[data-testid="wg-filter-area"] [role="option"]')`, 5000);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'ArrowDown',
            code: 'ArrowDown',
            windowsVirtualKeyCode: 40,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await until(`${button('alpha:ui')}.getAttribute('aria-pressed') === 'true'`, 5000);
          assert.equal(await evaluate(`${button('alpha:api')}.getAttribute('aria-pressed')`), 'false', tab);
          // All in the filter clears the side column's pick
          await evaluate(click('alpha:ui'));
          await until(
            `${filter}.value === ${JSON.stringify(allWord)} && ${button('alpha:ui')}.getAttribute('aria-pressed') === 'false'`,
            5000,
          );
        }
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
