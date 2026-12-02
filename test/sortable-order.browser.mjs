// @ts-check
// F-150-T01, F-164: the live index card's Order tab end to end in Chrome (run `npm run build` first): the mirrored
// bricks sortable list shows the coordinator's solution order read through the fake reorder job; a keyboard grab and
// the move buttons reorder it; every move saves at once as a draft in NERV's SQLite that survives a reload; Commit
// order proposes, waits for the owner's Orange card, shows the PR link once approved and drops the draft; a move ahead
// of a prerequisite moves the prerequisite too; a draft on an old base shows as conflicting and is re-applied or
// dropped; Italian, axe and phone width. Neutral invented data. (F-164 changed the requirement: a prerequisite flip is
// no longer refused by the job, the order keeps itself valid before it is sent.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parseReorderRequest } from '../src/solution-order.ts';
import { proposeSolutionOrder, readSolutionOrder } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { makeFakeCoordinator, ORDER_TEXT, writeSolutionHome } from './fixtures/solution-order.ts';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const PR_URL = 'https://github.com/example/solution/pull/7';

const text = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.textContent.replace(/\\s+/g, ' ').trim()`;
const rows = () => `[...document.querySelectorAll('nerv-sortable-list li[data-item-id]')].map(li => li.dataset.itemId)`;
const click = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.click()`;
const key = (sel, k) =>
  `document.querySelector('nerv-live-index-card ${sel}')?.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`;

test(
  'the Order tab reorders the solution order and ends as a PR link behind the approval card',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-sortable-order-web-'));
    const fake = makeFakeCoordinator();
    const home = writeSolutionHome(fake.root, fake.checkout);
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        { id: 'alpha:F-001', repo: 'alpha', dependsOn: [] },
        { id: 'alpha:F-003', repo: 'alpha', dependsOn: ['alpha:F-001'] },
      ],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => PR_URL;
    Object.assign(store, {
      liveIndexOrder: () => readSolutionOrder({ checkout: fake.checkout }),
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      proposeOrder: (input) => {
        const { refs, base, deps } = parseReorderRequest(input);
        return proposeSolutionOrder({ checkout: fake.checkout, refs, base, deps });
      },
      act: (action) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'o'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const approve = async () => {
      const [card] = store.ledger.pendingApprovals();
      assert.ok(card, 'the reorder waits on an approval card');
      const res = await fetch(`${origin}/api/approvals/${card.id}`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      });
      assert.equal(res.status, 200);
      return card.id;
    };
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`!!document.querySelector('nerv-live-index-card [data-testid="li-tab-order"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-order"]'));
          await until(`document.querySelectorAll('nerv-sortable-list li[data-item-id]').length === 3`, 30000);
        };
        await open();
        assert.deepEqual(await evaluate(rows()), ['alpha:F-001', 'beta:F-002', 'alpha:F-003']);
        assert.match(
          await evaluate(`document.querySelector('nerv-sortable-list li .detail')?.textContent`),
          /^first note — 1\. alpha:F-001/,
        );
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"]').disabled`), true);

        // Keyboard grab: Space grabs, ArrowDown moves, Space drops; the live region announces every step.
        await evaluate(key('nerv-sortable-list li[data-item-id="alpha:F-001"] .handle', ' '));
        await until(
          `document.querySelector('nerv-sortable-list [role="status"]')?.textContent.includes('grabbed')`,
          5000,
        );
        await evaluate(key('nerv-sortable-list li[data-item-id="alpha:F-001"] .handle', 'ArrowDown'));
        await until(
          `document.querySelector('nerv-sortable-list [role="status"]')?.textContent.includes('position 2 of 3')`,
          5000,
        );
        await evaluate(key('nerv-sortable-list li[data-item-id="alpha:F-001"] .handle', ' '));
        await until(
          `document.querySelector('nerv-sortable-list [role="status"]')?.textContent.includes('dropped')`,
          5000,
        );
        assert.deepEqual(await evaluate(rows()), ['beta:F-002', 'alpha:F-001', 'alpha:F-003']);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"]').disabled`), false);

        // The move is a draft in NERV's SQLite at once, and a reload shows it again, not yet committed.
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.deepEqual(store.orderDrafts().get()?.refs, ['beta:F-002', 'alpha:F-001', 'alpha:F-003']);
        await open();
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 30000);
        assert.deepEqual(await evaluate(rows()), ['beta:F-002', 'alpha:F-001', 'alpha:F-003']);

        await evaluate(AXE_SOURCE);
        for (const mode of ['dark', 'light']) {
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${SELECT.mode}]; s.value = '${mode}'; s.dispatchEvent(new Event('change')); })()`,
          );
          await new Promise((done) => setTimeout(done, 100));
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe order tab · ${mode}`);
        }

        // Commit order: propose, wait for the owner's card, then the PR link appears once approved; the draft is gone.
        await evaluate(click('[data-testid="li-order-save"]'));
        await until(
          `document.querySelector('[data-testid="li-order-status"]')?.textContent.includes('approval card')`,
          30000,
        );
        await approve();
        await until(`document.querySelector('[data-testid="li-order-pr"]')?.href === '${PR_URL}'`, 30000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-pr"]').target`), '_blank');
        await until(`!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.equal(store.orderDrafts().get(), null);

        // A move ahead of a prerequisite moves the prerequisite ahead too, and says why.
        const handle = 'nerv-sortable-list li[data-item-id="alpha:F-003"] .handle';
        for (const k of [' ', 'ArrowUp', 'ArrowUp', ' ']) await evaluate(key(handle, k));
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['alpha:F-001','alpha:F-003','beta:F-002'])`, 5000);
        await until(
          `document.querySelector('nerv-sortable-list li[data-item-id="alpha:F-001"] .detail')?.textContent.includes('moved ahead because alpha:F-003 needs it')`,
          5000,
        );

        // The order file changed under the draft: it shows as conflicting; Re-apply puts it on the new base.
        writeFileSync(fake.orderFile, ORDER_TEXT.replace('2. beta:F-002', '2. beta:F-002 — changed'));
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        await evaluate(`document.querySelector('nerv-live-index-card [panel-meta] button')?.click()`);
        await until(`!!document.querySelector('[data-testid="li-order-conflict"]')`, 30000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"]')`), null);
        await evaluate(click('[data-testid="li-order-reapply"]'));
        await until(`!document.querySelector('[data-testid="li-order-conflict"]')`, 5000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"]').disabled`), false);

        // Drop the draft: the list is the committed order again.
        await evaluate(click('[data-testid="li-order-drop"]'));
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['alpha:F-001','beta:F-002','alpha:F-003'])`, 5000);
        await until(`!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.equal(store.orderDrafts().get(), null);

        // Italian voice.
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${SELECT.lang}]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
        );
        await new Promise((done) => setTimeout(done, 100));
        assert.equal(await evaluate(text('[data-testid="li-tab-order"]')), 'Ordine');
        assert.equal(await evaluate(text('[data-testid="li-order-save"]')), 'Conferma ordine');

        // Phone width: no horizontal scroll, axe clean.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 320'),
          true,
          'no horizontal scroll at 320 px',
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(fake.root, { recursive: true, force: true });
    }
  },
);
