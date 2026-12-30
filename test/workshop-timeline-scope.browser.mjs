// @ts-check
// F-170-T09: on the Timeline a folded area shows its forecast end as a marker, in words of the page's language.
// F-217-T04: the Timeline's project scope is the one project filter: the panel-head chip (F-217-T01) turns a project
// off and it leaves the Timeline; there is no second picker. Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { end: /^garden ends \d{1,2} [A-Z][a-z]{2} \d{4}$/, all: 'All projects', one: '1 of 2 projects' },
  it: { end: /^garden finisce il \d{1,2} [a-z]{3} \d{4}$/, all: 'Tutti i progetti', one: '1 di 2 progetti' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline marks a folded area's end and follows the project filter chip (${language})`,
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
        nodes: [...measuredSteps(), node('alpha', 1, 'garden'), node('alpha', 2, 'garden'), node('beta', 3, 'hall')],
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
      const chip = q('[data-testid="li-project-chip"]');
      const chipButton = `${chip}?.querySelector('.bx-fc-chip button')`;
      const chipText = `${chipButton}?.textContent.trim()`;
      const beta = `${chip}?.querySelector('bx-button[title="Beta"] button')`;
      const toggleBeta = async (evaluate, until, to) => {
        await evaluate(`${chipButton}.click()`);
        await until(`${chipButton}.getAttribute('aria-expanded') === 'true'`, 5000);
        await evaluate(`${beta}.click()`);
        await until(`${chipText} === ${JSON.stringify(to)}`, 5000);
        await evaluate(`document.body.click()`);
      };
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

          // A folded area shows where it ends, in words of the page's language (F-170-T11: areas start folded).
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

          // Scope: a project turned off in the chip leaves the Timeline; on again, it comes back. No second picker.
          assert.equal(await evaluate(`document.querySelectorAll('nerv-timeline [data-testid*="project"]').length`), 0);
          await toggleBeta(evaluate, until, words.one);
          await until(`!${group('hall')} && !!${group('garden')}`, 5000);
          assert.deepEqual(
            (
              await evaluate(
                axeRun('nerv-timeline bx-gantt', {
                  '.bx-gantt-tick': 'covered by bars',
                  'button[data-gantt-group]': 'glyph',
                }),
              )
            ).violations,
            [],
            'axe with Beta off',
          );
          await toggleBeta(evaluate, until, words.all);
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
