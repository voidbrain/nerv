// @ts-check
// F-164-T26: the Workshop's arrange mode end to end in Chrome (run `npm run build` first), across the panel and the
// coordinator's reorder job: the lane shows Now, the line and the picked area's steps; a keyboard-free move (the
// move buttons) pins a step above the line and reorders the areas; each move saves a draft in NERV's SQLite that
// survives a reload; Commit positions proposes, waits for the owner's Orange card, and once approved shows the PR
// link and drops the draft; the PR holds both coordinator files; axe clean and no sideways scroll at 320 px.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parsePositionsRequest } from '../src/workshop-positions.ts';
import { proposePositionsFromOrigin, showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';
import { holdRequests } from './fixtures/hold-requests.mjs';

const AXE = axeRun('nerv-live-index-card');
// On the phone the side column scrolls inside the page, and axe cannot place the sections' muted line that says what each
// lists when the scroll box clips it; textContrast measures those lines in the same step.
const AXE_PHONE = axeRun('nerv-live-index-card', { '.wg-side .what': 'measured by textContrast in the same step' });
const NO_FINDINGS = { violations: [], undecided: [] };
const PR_URL = 'https://github.com/example/solution/pull/9';
const lane = `[...document.querySelectorAll('[data-testid="wg-arrange-lane"] li[data-item-id]')].map(li => li.dataset.itemId)`;
const areas = `[...document.querySelectorAll('[data-testid="wg-arrange-areas"] li[data-item-id]')].map(li => li.dataset.itemId)`;
const click = (sel) => `document.querySelector('${sel}')?.click()`;

test(
  'the arrange mode pins a step, reorders the areas and ends as one PR behind the approval card',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-arrange-web-'));
    const fake = makeFakeCoordinator();
    const home = writeSolutionHome(fake.root, fake.checkout);
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, area) => ({
      id,
      repo: 'alpha',
      parent: id.slice(0, 11),
      kind: 'step',
      state: 'available',
      areas: [area],
      area,
      dependsOn: [],
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step('alpha:F-001-T01', 'core'), step('alpha:F-001-T02', 'core'), step('alpha:F-002-T01', 'docs')],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => PR_URL;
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
            open: 2,
            hoursLeft: 2,
          },
          {
            rank: 2,
            ref: 'beta:core',
            repo: 'beta',
            id: 'core',
            title: 'Beta core',
            known: true,
            done: 0,
            open: 0,
            hoursLeft: 0,
          },
          {
            rank: 3,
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
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
      act: (action) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    // B-320: the first draft save is answered late, as under load; a later save must not overtake it.
    let draftPuts = 0;
    const firstSave = holdRequests(
      server,
      (req) => req.method === 'PUT' && req.url === '/api/live-index/positions/draft' && ++draftPuts === 1,
    );
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          // A real reload: navigating to the same page with only a new hash would keep the app's state.
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`!!document.querySelector('[data-testid="wg-arrange"] .toggle')`, 30000);
          // F-164-T42: Arrange is kept as it was left on this device: open it only when it is folded.
          await evaluate(
            `document.querySelector('[data-testid="wg-arrange"] .toggle[aria-expanded="false"]')?.click()`,
          );
          await until(
            `document.querySelectorAll('[data-testid="wg-arrange-areas"] li[data-item-id]').length === 3`,
            30000,
          );
        };
        await open();
        assert.deepEqual(await evaluate(lane), ['now:divider']);
        // Picking an area in arrange mode filters the Workshop to it and lists its open steps below the line.
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-arrange-area"]'); s.value = 'alpha:core'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(
          `document.querySelectorAll('[data-testid="wg-arrange-lane"] li[data-item-id]').length === 3`,
          30000,
        );
        assert.deepEqual(await evaluate(lane), ['now:divider', 'alpha:F-001-T01', 'alpha:F-001-T02']);

        // Moving a step above the line pins it in Now; moving an area down reorders the areas. Each saves the draft.
        await evaluate(
          click('[data-testid="wg-arrange-lane"] li[data-item-id="alpha:F-001-T01"] .bx-sortable-list-move-up'),
        );
        await until(`!!document.querySelector('[data-testid="wg-arrange-draft"]')`, 10000);
        assert.deepEqual(await evaluate(lane), ['alpha:F-001-T01', 'now:divider', 'alpha:F-001-T02']);
        await evaluate(
          click('[data-testid="wg-arrange-areas"] li[data-item-id="alpha:core"] .bx-sortable-list-move-down'),
        );
        await until(`(${areas}).join() === 'beta:core,alpha:core,alpha:docs'`, 10000);
        await until(`!!document.querySelector('[data-testid="wg-arrange-draft"]')`, 10000);
        // The second save reaches the service before the first is answered, or never does while it waits.
        for (const end = Date.now() + 2000; draftPuts < 2 && Date.now() < end;)
          await new Promise((done) => setTimeout(done, 50));
        await firstSave.release();
        // The page shows the draft at once; the save to NERV's SQLite lands a moment later.
        await until(
          `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.areaOrder.join() === 'beta:core,alpha:core,alpha:docs')`,
          10000,
        );

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe in arrange mode with a draft');

        // The draft survives a reload.
        await open();
        assert.deepEqual(await evaluate(areas), ['beta:core', 'alpha:core', 'alpha:docs']);
        assert.ok(await evaluate(`!!document.querySelector('[data-testid="wg-arrange-draft"]')`));

        // Commit positions waits on the Orange card; approving opens one PR with both files and drops the draft.
        await evaluate(click('[data-testid="wg-pos-commit"] button'));
        await until(
          `/approval card/.test(document.querySelector('[data-testid="wg-arrange-note"]')?.textContent ?? '')`,
          30000,
        );
        const [card] = store.ledger.pendingApprovals();
        assert.ok(card, 'the change waits on an approval card');
        const res = await fetch(`${origin}/api/approvals/${card.id}`, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'approve' }),
        });
        const branch = /** @type {{ result: { branch: string } }} */ (await res.json()).result.branch;
        await until(`document.querySelector('[data-testid="wg-arrange-note"] a')?.href === '${PR_URL}'`, 30000);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-arrange-draft"]')`), false);
        const files = execFileSync('git', ['-C', fake.remote, 'show', '--name-only', '--format=', branch], {
          encoding: 'utf8',
        });
        assert.deepEqual(files.trim().split('\n').sort(), ['docs/solution-areas.json', 'docs/solution-positions.json']);

        // The phone: one column, no sideways scroll, axe clean.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 740,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 120));
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
        await evaluate(AXE_SOURCE); // the reload above dropped it
        assert.deepEqual(await evaluate(AXE_PHONE), NO_FINDINGS, 'phone axe in arrange mode');
        assert.deepEqual(
          await evaluate(textContrast('.wg-side .what')),
          [],
          'the sections say what they list, legibly',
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
      rmSync(fake.root, { recursive: true, force: true });
    }
  },
);
