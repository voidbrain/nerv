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
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parseReorderRequest } from '../src/solution-order.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import {
  advanceRemoteOrder,
  fakeLiveIndexOrder,
  makeFakeCoordinator,
  orderJson,
  writeSolutionHome,
} from './fixtures/solution-order.ts';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const PR_URL = 'https://github.com/example/solution/pull/7';

const text = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.textContent.replace(/\\s+/g, ' ').trim()`;
const rows = () => `[...document.querySelectorAll('bx-sortable-list li[data-item-id]')].map(li => li.dataset.itemId)`;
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
        ...measuredSteps(),
        { id: 'alpha:F-001', repo: 'alpha', dependsOn: [] },
        { id: 'alpha:F-003', repo: 'alpha', dependsOn: ['alpha:F-001'] },
        // B-197: open work the order does not place (one record, two steps) and a done record never listed.
        {
          id: 'alpha:F-009-T01',
          repo: 'alpha',
          parent: 'alpha:F-009',
          kind: 'step',
          state: 'available',
          dependsOn: [],
        },
        { id: 'alpha:F-009-T02', repo: 'alpha', parent: 'alpha:F-009', kind: 'step', state: 'locked', dependsOn: [] },
        { id: 'alpha:F-010-T01', repo: 'alpha', parent: 'alpha:F-010', kind: 'step', state: 'done', dependsOn: [] },
      ],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => PR_URL;
    Object.assign(store, {
      // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
      setLanguage: async (language) => ({ language }),
      liveIndexOrder: () => fakeLiveIndexOrder(fake.checkout),
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      proposeOrder: (input) => {
        return proposeFromOrigin({ checkout: fake.checkout, ...parseReorderRequest(input) });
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
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('nerv-live-index-card [data-testid="li-tab-order"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-order"]'));
          await until(`document.querySelectorAll('bx-sortable-list li[data-item-id]').length === 3`, 30000);
        };
        await open();
        assert.deepEqual(await evaluate(rows()), ['alpha:F-001', 'beta:F-002', 'alpha:F-003']);
        assert.match(
          await evaluate(`document.querySelector('bx-sortable-list li .bx-sortable-list-detail')?.textContent`),
          /^first note — \d+\. alpha:F-001/,
        );
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"] button').disabled`), true);
        // B-197 (b): a disabled Commit order says why.
        assert.match(await evaluate(text('[data-testid="li-order-commit-note"]')), /Nothing to commit/);

        // B-197 (c): a pointer drag moves the rows it passes out of the way live, before the drop.
        const rowBox = (id) =>
          evaluate(
            `JSON.stringify(document.querySelector('bx-sortable-list li[data-item-id="${id}"] .bx-sortable-list-handle').getBoundingClientRect())`,
          ).then((j) => JSON.parse(j));
        const h1 = await rowBox('alpha:F-001');
        const midBeta = (await rowBox('beta:F-002')).top + 30;
        const ptr = (type, y) =>
          `document.querySelector('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle').dispatchEvent(new PointerEvent('${type}', { bubbles: true, pointerId: 7, button: 0, clientX: ${h1.left + 4}, clientY: ${y} }))`;
        const betaTop = (await rowBox('beta:F-002')).top;
        await evaluate(
          `(() => { const h = document.querySelector('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle'); h.setPointerCapture = () => {}; })()`,
        );
        await evaluate(ptr('pointerdown', h1.top + 4));
        await evaluate(ptr('pointermove', midBeta + 20));
        await until(
          `document.querySelector('bx-sortable-list li[data-item-id="beta:F-002"]').style.transform.startsWith('translateY(-')`,
          5000,
        );
        // The passed row slid up to open the gap (after its short transition).
        await until(
          `document.querySelector('bx-sortable-list li[data-item-id="beta:F-002"] .bx-sortable-list-handle').getBoundingClientRect().top < ${betaTop} - 10`,
          5000,
        );
        await evaluate(ptr('pointercancel', midBeta + 20));
        await until(`!document.querySelector('bx-sortable-list li[data-item-id="beta:F-002"]').style.transform`, 5000);
        assert.deepEqual(await evaluate(rows()), ['alpha:F-001', 'beta:F-002', 'alpha:F-003']);

        // B-206 (owner 2026-12-04, "object behind blinks"): quick moves inside one slot, while the passed row is still
        // sliding, must not flip the gap back and forth; a placeholder the size of the dragged row marks the landing.
        const liBox = (id) =>
          evaluate(
            `JSON.stringify(document.querySelector('bx-sortable-list li[data-item-id="${id}"]').getBoundingClientRect())`,
          ).then((j) => JSON.parse(j));
        const dragged = await liBox('alpha:F-001');
        const beta = await liBox('beta:F-002');
        const justPast = beta.top + beta.height / 2 + 3;
        await evaluate(
          `(() => { window.__b206 = 0; new MutationObserver((m) => { window.__b206 += m.length; }).observe(document.querySelector('bx-sortable-list li[data-item-id="beta:F-002"]'), { attributes: true, attributeFilter: ['style'] }); })()`,
        );
        await evaluate(ptr('pointerdown', h1.top + 4));
        for (let i = 0; i < 8; i++) await evaluate(ptr('pointermove', justPast + (i % 2)));
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(await evaluate('window.__b206'), 1, 'the passed row moves once, never back and forth');
        const holder = await evaluate(
          `(() => { const p = document.querySelector('bx-sortable-list .bx-sortable-list-placeholder'); if (!p) return null; const r = p.getBoundingClientRect(); return { top: r.top, height: r.height }; })()`,
        );
        assert.ok(holder, 'a placeholder marks where the row lands');
        assert.ok(Math.abs(holder.height - dragged.height) <= 1, 'the placeholder has the dragged row height');
        assert.ok(Math.abs(holder.top - (beta.top + beta.height - dragged.height)) <= 2, 'it sits in the landing slot');
        await evaluate(ptr('pointercancel', justPast));
        await until(`!document.querySelector('bx-sortable-list .bx-sortable-list-placeholder')`, 5000);
        await until(`!document.querySelector('bx-sortable-list li[data-item-id="beta:F-002"]').style.transform`, 5000);

        // Keyboard grab: Space grabs, ArrowDown moves, Space drops; the live region announces every step.
        await evaluate(key('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle', ' '));
        await until(
          `document.querySelector('bx-sortable-list [role="status"]')?.textContent.includes('grabbed')`,
          5000,
        );
        await evaluate(key('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle', 'ArrowDown'));
        await until(
          `document.querySelector('bx-sortable-list [role="status"]')?.textContent.includes('position 2 of 3')`,
          5000,
        );
        await evaluate(key('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle', ' '));
        await until(
          `document.querySelector('bx-sortable-list [role="status"]')?.textContent.includes('dropped')`,
          5000,
        );
        assert.deepEqual(await evaluate(rows()), ['beta:F-002', 'alpha:F-001', 'alpha:F-003']);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"] button').disabled`), false);

        // B-194: a pointer drag keeps the dragged row under the pointer and shows where it will drop; then a touch drag.
        // The dragged step has no prerequisite, so the always-valid order (F-164) keeps exactly the dropped position.
        const box = (sel) =>
          evaluate(
            `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom }; })()`,
          );
        const item = (id) => `bx-sortable-list li[data-item-id="${id}"]`;
        const inRow = (id, y) =>
          `(() => { const r = document.querySelector('${item(id)}').getBoundingClientRect(); return r.top <= ${y} && r.bottom >= ${y}; })()`;
        // The keyboard move above saved a draft; its note appears above the list. Wait for it so the list does not move
        // under the pointer mid-drag (that race made the gap check flaky).
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        const start = await box(item('beta:F-002') + ' .bx-sortable-list-handle');
        const last = await box(item('alpha:F-003'));
        const mouse = (type, x, y) =>
          page('Input.dispatchMouseEvent', {
            type,
            x,
            y,
            button: 'left',
            buttons: type === 'mouseReleased' ? 0 : 1,
            clickCount: 1,
          });
        await mouse('mousePressed', start.x, start.y);
        for (const y of [start.y + 10, (start.y + last.y) / 2, last.bottom - 2]) await mouse('mouseMoved', start.x, y);
        await until(inRow('beta:F-002', last.bottom - 2), 5000); // the dragged row stays under the pointer
        // B-197 (owner 2026-12-03, replaces the drop line): the passed row slides out of the way to open the gap.
        await until(
          `document.querySelector('${item('alpha:F-003')}').style.transform.startsWith('translateY(-')`,
          5000,
        );
        await mouse('mouseReleased', start.x, last.bottom - 2);
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['alpha:F-001','alpha:F-003','beta:F-002'])`, 5000);
        assert.equal(await evaluate(`document.querySelector('${item('alpha:F-003')}').style.transform`), '');
        const back = await box(item('beta:F-002') + ' .bx-sortable-list-handle');
        const first = await box(item('alpha:F-001'));
        const touch = (type, y) =>
          page('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: back.x, y }] });
        await touch('touchStart', back.y);
        for (const y of [back.y - 10, (back.y + first.y) / 2, first.top + 2]) await touch('touchMove', y);
        await until(inRow('beta:F-002', first.top + 2), 5000); // the row follows the finger
        await touch('touchEnd', first.top + 2);
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['beta:F-002','alpha:F-001','alpha:F-003'])`, 5000);

        // B-197 (a): Commit order and Drop the draft sit on one line, aligned.
        await until(`!!document.querySelector('[data-testid="li-order-drop"] button')`, 5000);
        assert.equal(
          await evaluate(
            `Math.abs(document.querySelector('[data-testid="li-order-save"] button').getBoundingClientRect().top - document.querySelector('[data-testid="li-order-drop"] button').getBoundingClientRect().top) < 1`,
          ),
          true,
        );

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
        // B-197 (b): the outcome is said right beside the button, never only far above the list.
        await evaluate(click('[data-testid="li-order-save"] button'));
        await until(
          `document.querySelector('[data-testid="li-order-commit-note"]')?.textContent.includes('approval card')`,
          30000,
        );
        await approve();
        await until(`document.querySelector('[data-testid="li-order-pr"]')?.href === '${PR_URL}'`, 30000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-pr"]').target`), '_blank');
        await until(`!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.equal(store.orderDrafts().get(), null);
        // F-170-T04 (owner decision 3, 2026-12-07): the committed reorder saved the forecast as a baseline.
        for (let i = 0; i < 100 && !store.baselines().list().length; i++)
          await new Promise((done) => setTimeout(done, 100));
        assert.deepEqual(
          store
            .baselines()
            .list()
            .map((b) => b.reason),
          ['reorder'],
        );

        // A move ahead of a prerequisite moves the prerequisite ahead too, and says why.
        const handle = 'bx-sortable-list li[data-item-id="alpha:F-003"] .bx-sortable-list-handle';
        for (const k of [' ', 'ArrowUp', 'ArrowUp', ' ']) await evaluate(key(handle, k));
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['alpha:F-001','alpha:F-003','beta:F-002'])`, 5000);
        await until(
          `document.querySelector('bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-detail')?.textContent.includes('moved ahead because alpha:F-003 needs it')`,
          5000,
        );

        // The order changed on origin under the draft: it shows as conflicting; Re-apply puts it on the new base.
        advanceRemoteOrder(
          fake,
          orderJson([
            { ref: 'alpha:F-001', note: 'first note' },
            { ref: 'beta:F-002', note: 'changed' },
            { ref: 'alpha:F-003', note: 'third note' },
          ]),
        );
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        // F-169-T10 moved Refresh from the card's title line into the Workshop page header.
        await evaluate(`document.querySelector('[data-testid="ws-refresh"] button')?.click()`);
        await until(`!!document.querySelector('[data-testid="li-order-conflict"]')`, 30000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"] button')`), null);
        await evaluate(click('[data-testid="li-order-reapply"] button'));
        await until(`!document.querySelector('[data-testid="li-order-conflict"]')`, 5000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="li-order-save"] button').disabled`), false);

        // Drop the draft: the list is the committed order again.
        await evaluate(click('[data-testid="li-order-drop"] button'));
        await until(`JSON.stringify(${rows()}) === JSON.stringify(['alpha:F-001','beta:F-002','alpha:F-003'])`, 5000);
        await until(`!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.equal(store.orderDrafts().get(), null);

        // B-197: unranked work is one folded stack per solution (records, not a wall of steps; done never listed),
        // a record is ranked into the draft (B-197-T02: Commit order sends it as added, checked in Italian below).
        assert.match(
          await evaluate(text('[data-testid="li-order-unranked"] summary')),
          /Not ranked · 1 records · 2 steps/,
        );
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="li-order-unranked"] li').length`), 0);
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="li-order-unranked"]').compareDocumentPosition(document.querySelector('bx-sortable-list')) & Node.DOCUMENT_POSITION_FOLLOWING`,
          ),
          4,
        );
        await evaluate(click('[data-testid="li-order-unranked"] summary'));
        await until(`document.querySelectorAll('[data-testid="li-order-unranked"] li').length === 1`, 5000);
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="li-order-unranked"] li[data-ref="alpha:F-010"]')`),
          false,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the unranked stack open');
        await evaluate(click('[data-testid="li-order-unranked"] li[data-ref="alpha:F-009"] .rank button'));
        await until(`JSON.stringify(${rows()}).includes('alpha:F-009')`, 5000);
        await until(`!document.querySelector('[data-testid="li-order-unranked"]')`, 5000);
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.ok(store.orderDrafts().get()?.refs.includes('alpha:F-009'));
        await evaluate(click('[data-testid="li-order-drop"] button'));
        await until(`!JSON.stringify(${rows()}).includes('alpha:F-009')`, 5000);

        // Italian voice.
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${SELECT.lang}]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
        );
        await new Promise((done) => setTimeout(done, 100));
        assert.equal(await evaluate(text('[data-testid="li-tab-order"]')), 'Ordine');
        assert.equal(await evaluate(text('[data-testid="li-order-save"] button')), 'Conferma ordine');
        // F-164: the Order tab's new text in Italian: the folded unranked line, its rank action, the reason a disabled
        // Commit order gives, and (B-197-T02) the approval card a newly ranked record now goes to.
        assert.match(
          await evaluate(text('[data-testid="li-order-unranked"] summary')),
          /Non in ordine · 1 schede · 2 passi · \d+ h/,
        );
        assert.match(await evaluate(text('[data-testid="li-order-commit-note"]')), /^Niente da confermare/);
        await evaluate(
          `(() => { const d = document.querySelector('[data-testid="li-order-unranked"] details'); if (!d.open) d.querySelector('summary').click(); })()`,
        );
        await until(`!!document.querySelector('[data-testid="li-order-unranked"] li .rank')`, 5000);
        assert.match(await evaluate(text('[data-testid="li-order-unranked"] li .rank')), /^Aggiungi in fondo/);
        await evaluate(click('[data-testid="li-order-unranked"] li .rank button'));
        await until(`!!document.querySelector('[data-testid="li-order-draft"]')`, 5000);
        assert.match(await evaluate(text('[data-testid="li-order-draft"]')), /^Bozza salvata, non ancora confermata/);
        assert.equal(await evaluate(text('[data-testid="li-order-drop"] button')), 'Scarta la bozza');
        await evaluate(click('[data-testid="li-order-save"] button'));
        await until(
          `document.querySelector('[data-testid="li-order-commit-note"]')?.textContent.includes('scheda di approvazione')`,
          30000,
        );
        assert.match(JSON.stringify(store.ledger.pendingApprovals()), /alpha:F-009/);
        await approve();
        await until(`!document.querySelector('[data-testid="li-order-draft"]')`, 30000);
        assert.equal(store.orderDrafts().get(), null);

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
