// @ts-check
// F-170-T09: on the Timeline a folded area shows its forecast end as a marker, in words of the page's language, and the
// search's project toggles scope the Timeline to the projects left on. Italian and English; axe clean. In Chrome (run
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
  en: { end: /^garden ends \d{1,2} [A-Z][a-z]{2} \d{4}$/, projects: 'Projects' },
  it: { end: /^garden finisce il \d{1,2} [a-z]{3} \d{4}$/, projects: 'Progetti' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline marks a folded area's end and follows the project toggles (${language})`,
    { timeout: 180000 },
    async () => {
      const words = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-tl-scope-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-tl-scope-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (repo, n, area) => ({
        id: `${repo}:F-001-T0${n}`,
        repo,
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        remainingHours: 2,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node('alpha', 1, 'garden'), node('alpha', 2, 'garden'), node('beta', 3, 'hall')],
        edges: [],
        repos: [
          { id: 'alpha', emoji: null, label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const group = (name) => q(`nerv-timeline bx-gantt button[data-gantt-group="${name}"]`);
      const type = (text) =>
        `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
      const beta = `[...document.querySelectorAll('[data-testid="li-search"] [role="group"][aria-label="${words.projects}"] button')].find((b) => b.title === 'Beta')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${group('garden')} && !!${group('hall')}`, 10000);

          // A folded area shows where it ends, in words of the page's language.
          await evaluate(`${group('garden')}.click()`);
          await until(`!!${q('nerv-timeline bx-gantt [data-testid="bx-gantt-group-end"]')}`, 5000);
          const end = await evaluate(
            `${q('nerv-timeline bx-gantt [data-testid="bx-gantt-group-end"]')}.getAttribute('aria-label')`,
          );
          assert.match(end, words.end);

          await evaluate(AXE_SOURCE);
          const ax = await evaluate(
            axeRun('nerv-timeline bx-gantt', {
              '.bx-gantt-tick': 'covered by bars',
              'button[data-gantt-group]': 'glyph',
            }),
          );
          assert.deepEqual(ax.violations, [], 'axe with a folded area');

          // Scope: a project toggled off in the search leaves the Timeline; on again, it comes back.
          await evaluate(type('Invented'));
          await until(`!!(${beta})`, 10000);
          await evaluate(`${beta}.click()`);
          await until(`${beta}.getAttribute('aria-pressed') === 'false'`, 5000);
          await until(`!${group('hall')} && !!${group('garden')}`, 5000);
          await evaluate(`${beta}.click()`);
          await until(`!!${group('hall')}`, 5000);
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
