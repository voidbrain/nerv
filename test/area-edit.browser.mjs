// @ts-check
// F-164-T27: area edits from the Workshop's arrange mode end to end in Chrome (run `npm run build` first), across the
// panel and the coordinator's area-edit job: a pinned step dropped into another area asks "move to area X?" and, once
// the Orange card is approved, opens the retag PR in its own repository; a retitle opens its PR; removing an area that
// still holds open steps shows the job's refusal; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parseAreaEditRequest } from '../src/area-edit.ts';
import { proposeAreaEditFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { makeFakeSolution, writeSolutionHome } from './fixtures/solution-order.ts';

const AXE = axeRun('nerv-live-index-card');
// On the phone axe cannot place the dialog's explanation over the page behind the modal; textContrast measures it.
const AXE_PHONE_DIALOG = axeRun('nerv-live-index-card', {
  '[data-testid="wg-area-dialog"] .meta': 'measured by textContrast in the same step',
});
const NO_FINDINGS = { violations: [], undecided: [] };
const lane = `[...document.querySelectorAll('[data-testid="wg-arrange-lane"] li[data-item-id]')].map(li => li.dataset.itemId)`;
const click = (sel) => `document.querySelector('${sel}')?.click()`;
const note = `document.querySelector('[data-testid="wg-arrange-note"]')?.textContent ?? ''`;

test(
  'area edits: move a pinned step to another area, retitle an area, and see a refused removal',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-area-edit-web-'));
    const fake = makeFakeSolution();
    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, area) => ({
      id,
      repo: 'alpha',
      parent: id.slice(0, 11),
      kind: 'step',
      state: 'available',
      areas: [area],
      area,
      pinned: id === 'alpha:F-001-T01',
      dependsOn: [],
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step('alpha:F-001-T01', 'core'), step('alpha:F-001-T02', 'docs')],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = ({ worktreePath }) => {
      const origin = execFileSync('git', ['-C', worktreePath, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
      return `https://github.com/example/${origin.trim().endsWith('alpha.git') ? 'alpha' : 'solution'}/pull/4`;
    };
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
            title: 'Core',
            known: true,
            done: 0,
            open: 1,
            hoursLeft: 1,
          },
          {
            rank: 2,
            ref: 'alpha:docs',
            repo: 'alpha',
            id: 'docs',
            title: 'Docs',
            known: true,
            done: 0,
            open: 1,
            hoursLeft: 1,
          },
        ],
      }),
      liveIndexPositions: () => ({
        state: 'ready',
        positions: { now: ['alpha:F-001-T01'], areas: {} },
        positionsBase: 'a'.repeat(64),
        areaOrder: ['alpha:core', 'alpha:docs'],
        areasBase: 'b'.repeat(64),
      }),
      proposeAreaEdit: (input) =>
        proposeAreaEditFromOrigin({ checkout: fake.coordinator.dir, ...parseAreaEditRequest(input) }),
      act: (action) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const approve = async () => {
      const [card] = store.ledger.pendingApprovals();
      assert.ok(card, 'the edit waits on an approval card');
      const res = await fetch(`${origin}/api/approvals/${card.id}`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      });
      return /** @type {{ result: { branch: string } }} */ (await res.json()).result.branch;
    };
    const pick = (ref) =>
      `(() => { const s = document.querySelector('[data-testid="wg-arrange-area"] select'); s.value = '${ref}'; s.dispatchEvent(new Event('change')); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('[data-testid="wg-arrange"] summary')`, 30000);
        await evaluate(click('[data-testid="wg-arrange"] summary'));
        await until(`!!document.querySelector('[data-testid="wg-arrange-area"]')`, 30000);
        await evaluate(pick('alpha:docs'));
        await until(`(${lane}).join() === 'alpha:F-001-T01,now:divider,alpha:F-001-T02'`, 30000);

        // The pin from Core dropped below the line of Docs asks first; Move opens the retag PR behind the card.
        await evaluate(
          click('[data-testid="wg-arrange-lane"] li[data-item-id="alpha:F-001-T01"] .bx-sortable-list-move-down'),
        );
        await until(`!!document.querySelector('[data-testid="wg-move-confirm"]')`, 10000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-move-confirm"]').textContent`),
          /Move “alpha:F-001-T01” to area “Docs”\?/,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the move question open');
        await evaluate(click('[data-testid="wg-move-confirm"] .actions button'));
        await until(`/approval card/.test(${note})`, 30000);
        const branch = await approve();
        await until(
          `document.querySelector('[data-testid="wg-arrange-note"] a')?.href === 'https://github.com/example/alpha/pull/4'`,
          30000,
        );
        const moved = execFileSync(
          'git',
          ['-C', fake.alpha.remote, 'show', `${branch}:docs/work/tasks/F-001-T01.json`],
          {
            encoding: 'utf8',
          },
        );
        assert.deepEqual(JSON.parse(moved).areas, ['docs']);

        // F-164-T43 (deliberate): no always-on form; each area has an Edit button opening a dialog.
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="wg-area-title"]')`),
          false,
          'no always-on form',
        );
        const edit = (ref) => click(`[data-testid="wg-area-edit"][data-area="${ref}"] button`);
        const dialogOpen = `!!document.querySelector('[data-testid="wg-area-dialog"] dialog')?.open`;
        await evaluate(edit('alpha:docs'));
        await until(dialogOpen, 10000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-area-dialog"] dialog').textContent`),
          /Move its steps to/,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-area-dialog"] dialog').textContent`),
          /open steps/,
          'removing says in words where the open steps go',
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the edit dialog open');

        // A new title for the area: one PR in the project.
        await evaluate(
          `(() => { const i = document.querySelector('[data-testid="wg-area-title"] input'); i.value = 'Documentation'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await evaluate(click('[data-testid="wg-area-rename"] button'));
        await until(`!(${dialogOpen})`, 10000);
        await until(`/approval card/.test(${note})`, 30000);
        const renamed = await approve();
        await until(`!!document.querySelector('[data-testid="wg-arrange-note"] a')`, 30000);
        assert.match(
          execFileSync('git', ['-C', fake.alpha.remote, 'show', `${renamed}:docs/areas.json`], { encoding: 'utf8' }),
          /"title": "Documentation"/,
        );

        // Removing Core, which still holds an open step, is refused by the job before any card.
        await evaluate(edit('alpha:core'));
        await until(`${dialogOpen} && !!document.querySelector('[data-testid="wg-area-remove"]')`, 10000);
        await evaluate(click('[data-testid="wg-area-remove"] button'));
        await until(`/core still holds open steps: F-001-T01/.test(${note})`, 30000);
        assert.equal(store.ledger.pendingApprovals().length, 0);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe after a refused edit');
        // The phone: the dialog fits the screen.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await evaluate(edit('alpha:core'));
        await until(dialogOpen, 10000);
        assert.ok(
          await evaluate(
            `document.querySelector('[data-testid="wg-area-dialog"] dialog').getBoundingClientRect().width <= 390`,
          ),
        );
        assert.deepEqual(await evaluate(AXE_PHONE_DIALOG), NO_FINDINGS, 'axe with the dialog on the phone');
        assert.deepEqual(await evaluate(textContrast('[data-testid="wg-area-dialog"] .meta')), [], 'its explanation');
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
