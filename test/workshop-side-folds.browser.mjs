// @ts-check
// F-164-T69 and F-164-T42: the Workshop's side column sections fold, each under a heading with one line saying what
// it lists, in Chrome (run `npm run build` first): Now and Areas open, Done and Runway folded by default; every choice,
// the Arrange panel's too, is kept on this device. Italian and English; axe clean. Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { now: 'Pinned', areas: 'Areas', runway: 'Agent runway' }],
  ['it', { now: 'Fissati', areas: 'Aree', runway: 'Autonomia degli agenti' }],
])) {
  test(`the side column sections fold and stay as left (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-folds-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-folds-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          state: 'available',
          status: 'planned',
          areas: ['core'],
          area: 'core',
          remainingHours: 2,
          pinned: true,
          placement: 1,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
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
            title: 'Engine room',
            known: true,
            done: 0,
            open: 1,
            hoursLeft: 2,
          },
        ],
      }),
      liveIndexRunway: () => ({ state: 'ready', runway: [], nothingToDo: [], unknown: [] }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const sec = (id) => `document.querySelector('[data-testid="${id}"] details')`;
    const ids = ['wg-sec-now', 'wg-done', 'wg-sec-areas', 'wg-sec-runway'];
    const opens = `[${ids.map((id) => `${sec(id)}?.open`).join(', ')}]`;
    const code = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
        await until(`${ids.map((id) => `!!${sec(id)}`).join(' && ')}`, 30000);

        // Defaults: Now and Areas open, Done and Runway folded; each says what it lists.
        assert.deepEqual(await evaluate(opens), [true, false, true, false]);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-arrange"] .toggle').getAttribute('aria-expanded')`),
          'false',
          'Arrange starts folded',
        );
        assert.ok(
          (await evaluate(
            `document.querySelector('[data-testid="wg-arrange"] .what')?.textContent.trim().length ?? 0`,
          )) > 10,
          'Arrange says what it is for',
        );
        for (const [id, word] of [
          ['wg-sec-now', words.now],
          ['wg-sec-areas', words.areas],
          ['wg-sec-runway', words.runway],
        ]) {
          await until(`${sec(id)}.querySelector('summary').textContent.includes(${JSON.stringify(word)})`, 5000);
          assert.ok(
            (await evaluate(`${sec(id)}.querySelector('.what')?.textContent.trim().length ?? 0`)) > 10,
            `${id} says what it lists`,
          );
        }

        // Fold Areas, open Runway and Arrange; a reload keeps all three.
        await evaluate(`${sec('wg-sec-areas')}.querySelector('summary').click()`);
        await evaluate(`${sec('wg-sec-runway')}.querySelector('summary').click()`);
        await evaluate(`document.querySelector('[data-testid="wg-arrange"] .toggle').click()`);
        await until(`JSON.stringify(${opens}) === '[true,false,false,true]'`, 5000);
        await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
        await until(
          `!!${sec('wg-sec-areas')} && !!document.querySelector('[data-testid="wg-arrange"] .toggle')`,
          30000,
        );
        await until(`JSON.stringify(${opens}) === '[true,false,false,true]'`, 5000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-arrange"] .toggle').getAttribute('aria-expanded')`),
          'true',
          'Arrange stays open',
        );

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the sections');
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
