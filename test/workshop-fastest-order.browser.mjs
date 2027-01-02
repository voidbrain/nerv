// @ts-check
// F-170-T20: the Timeline's Fastest order in Chrome (run `npm run build` first), across the panel and the coordinator's
// reorder job: everything with the area order free to move puts the area with the longest chain first, pins each
// area's chain head in Now (F-170-T28), saves it as the positions draft, shows the days each area gains, and Confirm
// ends as the reorder PR behind the Orange card.
// Italian and English; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parsePositionsRequest } from '../src/workshop-positions.ts';
import { proposePositionsFromOrigin, showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const PR_URL = 'https://github.com/example/solution/pull/9';
const WORDS = {
  en: {
    title: 'Fastest order',
    sooner: 'days sooner',
    draft: /Draft saved/,
    pins: 'Pins: F-002-T01, F-001-T01.',
  },
  it: {
    title: 'Ordine più rapido',
    sooner: 'giorni prima',
    draft: /Bozza salvata/,
    pins: 'Fissa: F-002-T01, F-001-T01.',
  },
};
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline proposes the fastest order as a draft and Confirm sends it (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-fastest-web-'));
      const fake = makeFakeCoordinator();
      const home = writeSolutionHome(fake.root, fake.checkout);
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, area, hours, more = {}) => ({
        id,
        repo: 'alpha',
        stepId: id.slice(6),
        parent: id.slice(6, 11),
        kind: 'step',
        title: `Invented step ${id.slice(6)}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        remainingHours: hours,
        dependsOn: [],
        unlocks: [],
        source: { file: `docs/work/tasks/${id.slice(6)}.json`, url: null },
        ...more,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
          step('alpha:F-001-T01', 'core', 2),
          step('alpha:F-001-T02', 'core', 2),
          step('alpha:F-002-T01', 'docs', 4, { unlocks: ['alpha:F-002-T02'] }),
          step('alpha:F-002-T02', 'docs', 4, { dependsOn: ['alpha:F-002-T01'] }),
        ],
        edges: [{ from: 'alpha:F-002-T01', to: 'alpha:F-002-T02' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      store.codingPrOpener = () => PR_URL;
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
        proposePositions: (input) =>
          proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
        act: (action) => {
          const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
          return store.runAction(sortieId, {
            tool: action.tool,
            args: action.args,
            stage: action.stage ?? 'production',
          });
        },
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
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
          // B-327: the controls sit in the Gantt's bar as a group named with the title, no longer a folded section.
          await until(`!!${q('bx-gantt [data-testid="tl-sec-fastest"]')}`, 10000);
          assert.equal(
            await evaluate(`${q('[data-testid="tl-sec-fastest"]')}.getAttribute('aria-label')`),
            WORDS[language].title,
          );

          await evaluate(`${q('[data-testid="ff-move-areas"] input')}.click()`);
          await evaluate(`${q('[data-testid="ff-run"] button')}.click()`);
          await until(`!!${q('[data-testid="ff-gains"]')}`, 30000);
          const status = await evaluate(`${q('[data-testid="ff-status"]')}.textContent`);
          assert.match(status, WORDS[language].draft);
          // F-170-T28: the head of each area's longest chain is pinned in Now, the longest chain first.
          assert.ok(status.includes(WORDS[language].pins), status);
          assert.match(
            await evaluate(`${q('[data-testid="ff-gains"]')}.innerText`),
            new RegExp(WORDS[language].sooner),
          );
          // The proposal is the Workshop's positions draft: the area with the longest chain first.
          await until(
            `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.areaOrder.join() === 'alpha:docs,alpha:core,beta:core' && d.draft.request.positions.now.join() === 'alpha:F-002-T01,alpha:F-001-T01')`,
            10000,
          );

          await evaluate(AXE_SOURCE);
          const ax = await evaluate(axeRun('nerv-fastest-order'));
          assert.deepEqual(ax.violations, [], 'axe');

          // Confirm sends the reorder proposal: it waits on the Orange card; approved, the PR link shows.
          await evaluate(`${q('[data-testid="ff-confirm"] button')}.click()`);
          let card;
          for (let i = 0; i < 100 && !card; i++) {
            [card] = store.ledger.pendingApprovals();
            if (!card) await new Promise((done) => setTimeout(done, 200));
          }
          assert.ok(card, 'the change waits on an approval card');
          await fetch(`${origin}/api/approvals/${card.id}`, {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify({ decision: 'approve' }),
          });
          await until(`${q('[data-testid="ff-pr"]')}?.href === '${PR_URL}'`, 30000);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(fake.root, { recursive: true, force: true });
      }
    },
  );
}
