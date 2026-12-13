// @ts-check
// F-185-T03: a step's runner from the Workshop card menu: Runner ▸ on one of two picked cards posts one
// solution.runner_pr card with both steps; Suggest runner shows the evidence and posts the card; a card shows the
// runner the index carries. In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented
// data with the fake coordinator.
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`;
const EVIDENCE =
  'coding pack: coder:30b 0.90, 2026-12-10, pilot-choice table; the same for every step until steps carry a tier';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      select: 'Select',
      runner: 'Runner ▸',
      suggest: 'Suggest runner',
      none: 'No runner',
      waiting: 'Waiting on your approval',
    },
  ],
  [
    'it',
    {
      select: 'Seleziona',
      runner: 'Esecutore ▸',
      suggest: 'Proponi esecutore',
      none: 'Nessun esecutore',
      waiting: 'In attesa della tua approvazione',
    },
  ],
])) {
  test(`a runner from the card menu goes to one owner card (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-runner-web-'));
    const fake = makeFakeCoordinator();
    const home = writeSolutionHome(fake.root, fake.checkout);
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, runner) => ({
      id,
      repo: 'alpha',
      parent: id.slice(6, 11),
      stepId: id.slice(6),
      kind: 'step',
      state: 'available',
      areas: ['core'],
      area: 'core',
      dependsOn: [],
      ...(runner ? { runner } : {}),
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step('alpha:F-001-T01', 'codex'), step('alpha:F-001-T02'), step('alpha:F-002-T01')],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    /** @type {{ tool: string, args: { runners: { ref: string, runner: string | null, evidence?: string }[] } }[]} */
    const acted = [];
    /** @type {unknown[]} */
    const suggested = [];
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
      suggestRunners: async (input) => {
        suggested.push(input);
        return {
          ok: true,
          runners: input.refs.map((ref) => ({ ref, runner: 'opencode-local', evidence: EVIDENCE })),
        };
      },
      act: (action) => {
        acted.push(action);
        return { outcome: 'approval', sortieId: 's1', actionId: 'a1', approvalId: 'p1' };
      },
    });
    const token = 'u'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const menu = `document.querySelector('[role="menu"]')`;
    const items = `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
    const choose = (label) =>
      `(() => { const i = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(label)}); i?.click(); return !!i; })()`;
    const more = (id) =>
      `document.querySelector('[data-testid="wg-menu"] button[aria-label$=${JSON.stringify(id.slice(6))}]')`;
    const state = `(document.querySelector('[data-testid="wg-runner-state"]')?.textContent ?? '')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await evaluate(click('[data-testid="wg-view-graph"]'));
        await until(`!!${more('alpha:F-001-T01')}`, 30000);

        // The card shows the runner the index carries, and only that one.
        const label = (id) =>
          `document.querySelector('.wg-node-box[data-node-id="${id}"] [data-testid="wg-runner"]')?.textContent.trim() ?? null`;
        assert.equal(await evaluate(label('alpha:F-001-T01')), 'codex');
        assert.equal(await evaluate(label('alpha:F-001-T02')), null);

        // Pick two cards with the menu's Select.
        for (const id of ['alpha:F-001-T01', 'alpha:F-001-T02']) {
          await evaluate(`${more(id)}.click()`);
          await until(`!!${menu}`, 10000);
          await until(choose(words.select), 10000);
          await until(`!${menu}`, 5000);
        }

        // Runner ▸ opens the runner list with the current runner ticked; codex goes to one card with both steps.
        await evaluate(`${more('alpha:F-001-T01')}.click()`);
        await until(`!!${menu}`, 10000);
        await until(choose(words.runner), 10000);
        await until(`${items}.includes(${JSON.stringify(words.none)})`, 10000);
        assert.deepEqual(await evaluate(items), ['claude', 'antigravity', '✓ codex', 'opencode-local', words.none]);
        assert.equal(await evaluate(`document.activeElement?.getAttribute('role')`), 'menuitem');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the runner list open');
        await until(choose('claude'), 10000);
        await until(`${state}.includes(${JSON.stringify(words.waiting)})`, 10000);
        assert.equal(acted.length, 1);
        assert.equal(acted[0].tool, 'solution.runner_pr');
        assert.deepEqual(acted[0].args, {
          runners: [
            { ref: 'alpha:F-001-T01', runner: 'claude' },
            { ref: 'alpha:F-001-T02', runner: 'claude' },
          ],
        });

        // Suggest runner on an unpicked card: the evidence shows and the card is posted with it.
        await evaluate(`${more('alpha:F-002-T01')}.click()`);
        await until(`!!${menu}`, 10000);
        await until(choose(words.suggest), 10000);
        await until(`${state}.includes('coder:30b 0.90')`, 10000);
        assert.deepEqual(suggested, [{ refs: ['alpha:F-002-T01'] }]);
        assert.equal(acted.length, 2);
        assert.deepEqual(acted[1].args, {
          runners: [{ ref: 'alpha:F-002-T01', runner: 'opencode-local', evidence: EVIDENCE }],
        });
        assert.deepEqual(errors, []);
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
  });
}
