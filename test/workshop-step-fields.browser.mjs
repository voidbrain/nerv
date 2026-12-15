// @ts-check
// F-164-T10 (owner 2026-12-04, "1y"): a step opens as fields from its JSON: its PRs as links with their state and its
// acceptance list as a checklist, ticked once the step is done. In Chrome (run `npm run build` first). Italian and
// English; axe clean; phone width. Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card (its open PR), measured in workshop-verify.browser.mjs',
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { prs: ['#4 · merged', '#9 · open'], heading: 'Acceptance', open: 'to meet:' }],
  ['it', { prs: ['#4 · unita', '#9 · aperta'], heading: 'Criteri di accettazione', open: 'da soddisfare:' }],
])) {
  test(
    `the task panel shows the step's PRs and its acceptance checklist (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-step-fields-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-step-fields-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, extra = {}) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn: [],
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', {
            prs: [
              { number: 4, state: 'merged', ci: 'success' },
              { number: 9, state: 'open', ci: 'pending' },
            ],
            source: {
              file: 'docs/work/tasks/F-001-T01.json',
              url: 'https://github.com/example/alpha/blob/0123abc/docs/work/tasks/F-001-T01.json',
            },
          }),
        ],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({
          state: 'ready',
          html: `<p>Record ${ref}</p>`,
          truncated: false,
          ownerLink: null,
          nextAction: null,
          acceptance: ref.includes('-T') ? ['First invented check', 'Second invented check'] : [],
        }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const chips = (testid) =>
        `[...document.querySelectorAll('[data-testid="${testid}"]')].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]')`, 30000);
          await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
          await until(`${chips('wg-pr')}.length === 2`, 10000);
          assert.deepEqual(await evaluate(chips('wg-pr')), words.prs, 'each PR with its state');
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="wg-pr"]').getAttribute('href')`),
            'https://github.com/example/alpha/pull/4',
            'a PR links to its page',
          );
          await until(`!!document.querySelector('[data-testid="wg-acceptance"]')`, 10000);
          const list = `[...document.querySelectorAll('[data-testid="wg-acceptance"] li')].map((l) => l.textContent.replace(/\\s+/g, ' ').trim())`;
          assert.deepEqual(await evaluate(list), [
            `${words.open} First invented check`,
            `${words.open} Second invented check`,
          ]);
          // F-208-T01 folds Acceptance under a disclosure: its heading is the summary now, no longer an h4.
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="wg-acceptance"] summary').textContent.trim()`),
            words.heading,
          );
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="wg-acceptance"] .wg-check.on').length`),
            0,
            'not ticked while the step is open',
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the panel open');

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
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
