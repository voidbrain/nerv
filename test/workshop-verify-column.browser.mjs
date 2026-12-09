// @ts-check
// F-164-T94 (owner 2026-12-07, "why bricks a lot of to verify but nothing in to verify of kanban?"): with Hide to verify
// on, the To verify column says how many steps it hides and offers Show in place, and the counter says they are hidden,
// in Italian and English. In Chrome (run `npm run build` first). Neutral invented data.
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
  en: { hidden: '3 hidden', show: 'Show to verify', counter: '3 to verify (hidden)' },
  it: { hidden: '3 nascosti', show: 'Mostra da verificare', counter: '3 da verificare (nascosti)' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the To verify column says how many steps Hide to verify hides and offers Show (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-verify-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-verify-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (n, state) => ({
        id: `alpha:F-001-T${String(n).padStart(2, '0')}`,
        repo: 'alpha',
        stepId: `F-001-T${String(n).padStart(2, '0')}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: state === 'done' ? 'closed' : state === 'verify' ? 'implemented' : 'planned',
        state: state === 'verify' ? 'available' : state,
        areas: ['core'],
        area: 'core',
        remainingHours: state === 'available' ? 1 : 0,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step(1, 'available'), ...[2, 3, 4].map((n) => step(n, 'verify')), step(5, 'done')],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const click = (sel) => `document.querySelector('${sel}').click()`;
      // The state columns: available, verify, locked, blocked, done.
      const verifyHead = `document.querySelectorAll('[data-testid="wg-head-col"]')[1]`;
      const cards = `document.querySelectorAll('.wg-node[data-node-id^="alpha:F-001-T"]').length`;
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
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
          await evaluate(click('[data-testid="wg-layout-matrix"] button'));
          await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'state'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${cards} === 4`, 10000);
          assert.ok(!(await evaluate(`${verifyHead}.textContent`)).includes(w.hidden), 'nothing hidden yet');
          await evaluate(click('[data-testid="wg-hide-verify"] button'));
          await until(`${cards} === 1`, 10000);
          await until(`(${verifyHead}?.textContent ?? '').includes(${JSON.stringify(w.hidden)})`, 10000);
          assert.ok(
            (await evaluate(`document.querySelector('[data-testid="wg-counts"]').textContent`)).includes(w.counter),
            'the counter says the steps to verify are hidden',
          );
          const show = `${verifyHead}.querySelector('[data-testid="wg-verify-show"]')`;
          assert.equal(await evaluate(`${show}?.textContent.trim()`), w.show, 'Show in place');
          await evaluate(AXE_SOURCE);
          // B-221: axe reads the hours line's own ⏱ icon span as covering it; textContrast measures the line instead.
          assert.deepEqual(
            await evaluate(axeRun('nerv-live-index-card', { '.wg-node-meta': 'measured with textContrast below' })),
            { violations: [], undecided: [] },
            'axe',
          );
          await evaluate(`${show}.click()`);
          await until(`${cards} === 4`, 10000);
          assert.ok(!(await evaluate(`${verifyHead}.textContent`)).includes(w.hidden), 'nothing hidden once shown');
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-hide-verify"] button').getAttribute('aria-checked')`,
            ),
            'false',
            'Show turns Hide to verify off',
          );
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
