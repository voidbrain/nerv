// @ts-check
// F-181-T19 (found in the river v2 review's 390 px screenshot, docs/design/river-v2.md): on a phone the Workshop's
// side sections (Now, Done, Areas, Arrange, Agent runway) came before the river, about one screen of scrolling. While
// the river shows they are not drawn (F-181-T35: the River has the panel's width) and the view picker (B-381) leads
// back to the step view with them. No horizontal scroll at 390 px; Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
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
  en: { hide: 'Hide the side column' },
  it: { hide: 'Nascondi la colonna laterale' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`on a phone the side sections fold while the river shows (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-river-phone-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-river-phone-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const ids = Array.from({ length: 4 }, (_, i) => `alpha:F-001-T0${i + 1}`);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: ids.map((id, i) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${i + 1}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        agentHours: 1,
        remainingHours: 1,
        placement: i + 1,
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
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const toggle = `document.querySelector('[data-testid="wg-side-toggle"] button')`;
    const side = `(() => { const s = document.querySelector('nerv-areas-panel'); return !!s && s.getBoundingClientRect().width > 0; })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${toggle}`, 30000);
        assert.equal(await evaluate(`${toggle}.getAttribute('aria-expanded')`), 'true', 'the Graph shows the side');
        await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
        await until(`!!document.querySelector('[data-testid="wg-river"] bx-river')`, 10000);
        // F-181-T35 (the mock): the River draws no side column and no toggle; the view picker leads back (B-381).
        await until(`!${toggle}`, 5000);
        assert.equal(await evaluate(side), false, 'the side sections are not drawn while the river shows');
        const riverTop = await evaluate(
          `Math.round(document.querySelector('[data-testid="wg-river"]').getBoundingClientRect().top + scrollY)`,
        );
        assert.ok(riverTop < 844, `the river starts on the first screen: ${riverTop}`);
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card', { 'bx-river': 'textContrast(nerv-river)' })), {
          violations: [],
          undecided: [],
        });
        // The Graph brings the step view back with its side sections.
        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        await until(`${toggle}?.getAttribute('aria-expanded') === 'true'`, 5000);
        assert.equal(await evaluate(side), true, 'the Graph brings the side sections back');
        assert.equal(await evaluate(`${toggle}.getAttribute('aria-label')`), w.hide);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= 391`), true, 'no horizontal scroll');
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
