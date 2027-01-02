// @ts-check
// F-185-T78: + Queue and a queue's Change projects… set a queue to the projects chosen, or to all that nobody works on,
// which are named before the Save; the form says how many steps it takes now and what it leaves out. Italian and English
// at 1440 and 390 px; axe clean. In Chrome (run `npm run build` first). Invented data.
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
    none: 'Choose at least one project.',
    alpha:
      'It takes 1 step now, and the others of these projects as they become ready. Left out: waiting: 1, over 3 h (to split first): 1, for you: 1.',
    found: 'Nobody works on these now: Alpha, Beta.',
    only: /· only Alpha, Beta/,
    change: 'Change projects…',
    heading: 'Projects of Q-02',
  },
  it: {
    none: 'Scegli almeno un progetto.',
    alpha:
      'Prende 1 passo ora, e gli altri di questi progetti quando diventano pronti. Restano fuori: in attesa: 1, oltre le 3 h (da dividere prima): 1, per te: 1.',
    found: 'Su questi non lavora nessuno ora: Alpha, Beta.',
    only: /· solo Alpha, Beta/,
    change: 'Cambia progetti…',
    heading: 'Progetti di Q-02',
  },
};

/** @param {string} repo @param {string} stepId @param {number} placement @param {object} [over] */
const step = (repo, stepId, placement, over) => ({
  id: `${repo}:${stepId}`,
  repo,
  stepId,
  parent: stepId.slice(0, 5),
  title: `Invented ${stepId}`,
  kind: 'step',
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement,
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});

for (const language of /** @type {const} */ (['en', 'it']))
  for (const width of [1440, 390])
    test(`a queue takes whole projects (${language}, ${width} px)`, { timeout: 180000 }, async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-queue-projects-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-queue-projects-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha', 'F-001-T01', 1),
          step('alpha', 'F-001-T02', 2, { agentHours: 5, remainingHours: 5 }),
          step('alpha', 'F-001-T03', 3, { ownerKind: 'decision' }),
          step('alpha', 'F-001-T04', 4, { state: 'locked', dependsOn: ['alpha:F-001-T01'] }),
          step('beta', 'F-002-T01', 5),
          step('gamma', 'F-003-T01', 6),
          step('delta', 'F-004-T01', 7, { status: 'implemented' }),
        ],
        edges: [],
        repos: ['alpha', 'beta', 'gamma', 'delta'].map((id) => ({
          id,
          emoji: null,
          label: id[0].toUpperCase() + id.slice(1),
        })),
      });
      const store = new Store(':memory:', undefined, { home });
      store.queues().freeze(1, ['gamma:F-003-T01']);
      Object.assign(store, {
        queueBatches: () => store.queues().served(),
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const runs = () => store.forecastSettings().get().runs ?? [];
      const savedAs = async (/** @type {(r: readonly any[]) => boolean} */ ok) => {
        for (const end = Date.now() + 5000; !ok(runs()) && Date.now() < end;)
          await new Promise((r) => setTimeout(r, 50));
        return runs();
      };
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 641,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 10000);
          await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
          const open = `document.querySelector('.rv-tools nerv-queue-form [data-testid="qf-open"] button')`;
          await until(`!!${open}`, 10000);
          if (width < 641) await evaluate(`document.querySelector('[data-testid="rv-more"] button').click()`);
          await evaluate(`${open}.click()`);
          const dialog = `document.querySelector('.rv-tools nerv-queue-form bx-dialog dialog[open]')`;
          await until(`!!${dialog}`, 5000);
          const what = (/** @type {string} */ value) =>
            `(() => { const s = document.querySelector('[data-testid="qp-what"] select'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
          const text = (/** @type {string} */ id) =>
            `document.querySelector('[data-testid="${id}"]')?.textContent.replace(/\\s+/g, ' ').trim()`;
          const box = (/** @type {string} */ name) =>
            `[...document.querySelectorAll('[data-testid="qp-projects"] bx-checkbox')].find((c) => c.textContent.trim().startsWith('${name}')).querySelector('input')`;

          // Only the projects chosen: none yet is refused in the page's words, and the form stays.
          await evaluate(what('some'));
          await until(`document.querySelectorAll('[data-testid="qp-projects"] bx-checkbox').length === 3`, 10000);
          await evaluate(`document.querySelector('[data-testid="qf-save"] button').click()`);
          await until(`${text('qf-error')} === ${JSON.stringify(w.none)}`, 5000);
          await evaluate(`${box('Alpha')}.click()`);
          await until(`${text('qp-takes')} === ${JSON.stringify(w.alpha)}`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('.rv-tools nerv-queue-form bx-dialog')), {
            violations: [],
            undecided: [],
          });
          const fits = await evaluate(
            `(() => { const d = ${dialog}; return d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth + 1; })()`,
          );
          assert.ok(fits, 'nothing is cut at the side');

          // All that nobody works on: a queue holds Gamma's step, so Alpha and Beta are named before the Save.
          await evaluate(what('free'));
          await until(`${text('qp-found')} === ${JSON.stringify(w.found)}`, 5000);
          await evaluate(`document.querySelector('[data-testid="qf-save"] button').click()`);
          await until(`!${dialog}`, 5000);
          const added = await savedAs((r) => r.length === 1);
          assert.deepEqual(added, [
            { runner: 'claude', model: 'default', start: 'now', projects: ['alpha', 'beta'], queue: 2 },
          ]);

          if (width > 640) {
            await until(
              `[...document.querySelectorAll('[data-testid="rv-run-agent"]')].some((r) => ${w.only}.test(r.textContent))`,
              5000,
            );
            // Its plan holds no step of Gamma; Change projects… shows its projects and keeps what is chosen there.
            const more = `document.querySelectorAll('[data-testid="wg-river"] .bx-rv-head .bx-rv-more')[1]`;
            await until(`!!${more}`, 5000);
            await evaluate(`${more}.click()`);
            const item = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(w.change)})`;
            await until(`!!${item}`, 5000);
            await evaluate(`${item}.click()`);
            await until(
              `document.querySelector('[data-testid="rv-projects-dialog"]')?.textContent.includes(${JSON.stringify(w.heading)})`,
              5000,
            );
            await until(`${box('Alpha')}?.checked && ${box('Beta')}.checked && !${box('Gamma')}.checked`, 5000);
            assert.deepEqual(await evaluate(axeRun('[data-testid="rv-projects-dialog"]')), {
              violations: [],
              undecided: [],
            });
            await evaluate(`${box('Alpha')}.click()`);
            await evaluate(`document.querySelector('[data-testid="rv-projects-save"] button').click()`);
            await until(`!document.querySelector('[data-testid="rv-projects-dialog"]')`, 5000);
            const changed = await savedAs((r) => r[0]?.projects?.length === 1);
            assert.deepEqual(changed, [{ ...added[0], projects: ['beta'] }]);

            // A project the queue has with nothing to start now keeps its box, and a Save keeps it.
            const settings = store.forecastSettings();
            settings.save({ ...settings.get(), runs: [{ ...changed[0], projects: ['alpha', 'delta'] }] });
            await page('Page.reload');
            await until(`!${more} && !!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
            await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
            await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 10000);
            await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
            await until(`!!${more}`, 10000);
            await evaluate(`${more}.click()`);
            await until(`!!${item}`, 5000);
            await evaluate(`${item}.click()`);
            await until(
              `!!document.querySelector('[data-testid="qp-projects"]') && ${box('Alpha')}?.checked && ${box('Delta')}.checked && !${box('Beta')}.checked`,
              5000,
            );
            await evaluate(`${box('Beta')}.click()`);
            await evaluate(`document.querySelector('[data-testid="rv-projects-save"] button').click()`);
            await until(`!document.querySelector('[data-testid="rv-projects-dialog"]')`, 5000);
            const kept = await savedAs((r) => r[0]?.projects?.length === 3);
            assert.deepEqual(kept, [{ ...added[0], projects: ['alpha', 'beta', 'delta'] }]);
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
