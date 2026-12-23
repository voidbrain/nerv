// @ts-check
// F-185-T03: a step's runner from the Workshop card menu: Runner ▸ on one of two picked cards posts one
// solution.runner_pr card with both steps; Suggest runner shows the evidence and posts the card; a card shows the
// runner the index carries. F-185-T28: the suggestion is read when the menu opens (a loader, then the runner with its
// coding cases), disabled with its reason when no Gauntlet run exists, an error beside it, a check that opens the
// posted card, and a 'runner pending ok' mark on the card until the owner decides. In Chrome (run `npm run build`
// first), Italian and English, axe clean; NERV_SHOTS=<dir> saves screenshots of the menu. Neutral invented data with
// the fake coordinator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
      loading: 'Suggest runner …',
      ready: 'Suggest: opencode-local (9/10 coding cases)',
      noRuns: 'Suggest runner · No Gauntlet runs yet',
      runPack: 'Run the coding pack ↗',
      posted: '✓ Card posted · open',
      pending: 'runner pending ok',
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
      loading: 'Proponi esecutore …',
      ready: 'Proponi: opencode-local (9/10 casi coding)',
      noRuns: 'Proponi esecutore · Ancora nessuna prova Gauntlet',
      runPack: 'Esegui il pack coding ↗',
      posted: '✓ Scheda inviata · apri',
      pending: 'esecutore in attesa di ok',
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
    /** The suggestion the next request answers: ok, a thrown error, or no runs; the first is held until `release`. */
    /** @type {'ok' | 'noRuns' | 'throw'} */
    let answer = 'ok';
    let held = true;
    /** @type {() => void} */
    let release = () => {};
    let decided = false;
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
      suggestRunners: async (input) => {
        suggested.push(input);
        if (held) {
          held = false;
          await new Promise((done) => (release = () => done(undefined)));
        }
        if (answer === 'throw') throw new Error('ledger unreadable');
        if (answer === 'noRuns')
          return { ok: false, message: 'No Gauntlet runs yet on the coding pack.', noRuns: true };
        return {
          ok: true,
          runners: input.refs.map((ref) => ({ ref, runner: 'opencode-local', evidence: EVIDENCE })),
          passed: 9,
          cases: 10,
        };
      },
      act: (action) => {
        acted.push(action);
        const n = acted.length;
        return { outcome: 'approval', sortieId: `5${n}`, actionId: `a${n}`, approvalId: `p${n}` };
      },
      // The first card (Runner ▸) is decided once `decided` is set; the second (Suggest) still waits.
      events: (sortieId) =>
        decided && sortieId === '51'
          ? [{ sequence: 1, kind: 'approval.reject', actionId: null, payload: { approvalId: 'p1' } }]
          : [],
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
    const disabled = `[...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-disabled]')].map((i) => i.textContent.trim())`;
    const pending = (id) =>
      `(document.querySelector('.wg-node-box[data-node-id="${id}"] [data-testid="wg-runner-pending"]')?.textContent.trim() ?? null)`;
    const shots = process.env.NERV_SHOTS;
    /** @param {(method: string, params?: object) => Promise<any>} page @param {string} name */
    const shot = async (page, name) => {
      if (!shots) return;
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `${name}-${language}.png`), Buffer.from(data, 'base64'));
    };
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

        // F-185-T28: the menu shows a loader while the suggestion is read, then the runner and its coding cases.
        await evaluate(`${more('alpha:F-002-T01')}.click()`);
        await until(`!!${menu}`, 10000);
        await until(`${disabled}.includes(${JSON.stringify(words.loading)})`, 10000);
        await shot(page, 'suggest-loading');
        while (!suggested.length) await new Promise((done) => setTimeout(done, 20));
        release();
        await until(`${items}.includes(${JSON.stringify(words.ready)})`, 10000);
        assert.deepEqual(suggested.at(-1), { refs: ['alpha:F-002-T01'] });
        await shot(page, 'suggest-ready');
        await evaluate(
          `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await until(`!${menu}`, 5000);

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
        assert.deepEqual(await evaluate(items), [
          'claude',
          'claude-sdk',
          'antigravity',
          '✓ codex',
          'opencode-local',
          words.none,
        ]);
        assert.equal(await evaluate(`document.activeElement?.getAttribute('role')`), 'menuitem');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the runner list open');
        await until(choose('claude'), 10000);
        await until(`${state}.includes(${JSON.stringify(words.waiting)})`, 10000);
        // Both steps' cards say their runner waits on the owner.
        await until(`${JSON.stringify(words.pending)} === ${pending('alpha:F-001-T02')}`, 10000);
        assert.equal(await evaluate(pending('alpha:F-001-T01')), words.pending);
        assert.equal(acted.length, 1);
        assert.equal(acted[0].tool, 'solution.runner_pr');
        assert.deepEqual(acted[0].args, {
          runners: [
            { ref: 'alpha:F-001-T01', runner: 'claude' },
            { ref: 'alpha:F-001-T02', runner: 'claude' },
          ],
        });

        const openOn = async (id) => {
          await evaluate(`${more(id)}.click()`);
          await until(`!!${menu}`, 10000);
        };
        const escape = async () => {
          await evaluate(
            `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!${menu}`, 5000);
        };

        // No Gauntlet run: the item is disabled with its reason, and the coding pack's guide is offered.
        answer = 'noRuns';
        await openOn('alpha:F-002-T01');
        await until(`${disabled}.includes(${JSON.stringify(words.noRuns)})`, 10000);
        assert.ok((await evaluate(items)).includes(words.runPack));
        await shot(page, 'suggest-no-runs');
        await escape();

        // An error shows beside the item, with the item to try again.
        answer = 'throw';
        await openOn('alpha:F-002-T01');
        await until(`${disabled}.some((l) => l.startsWith('⚠'))`, 10000);
        assert.ok((await evaluate(items)).includes(words.suggest));
        await shot(page, 'suggest-error');

        // Try again, then one click posts the card with the evidence; the item turns into a check that opens it.
        answer = 'ok';
        await until(choose(words.suggest), 10000);
        await until(`${items}.includes(${JSON.stringify(words.ready)})`, 10000);
        await until(choose(words.ready), 10000);
        await until(`${items}.includes(${JSON.stringify(words.posted)})`, 10000);
        await shot(page, 'suggest-posted');
        assert.equal(acted.length, 2);
        assert.deepEqual(acted[1].args, {
          runners: [{ ref: 'alpha:F-002-T01', runner: 'opencode-local', evidence: EVIDENCE }],
        });
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the posted check open');
        await until(`${JSON.stringify(words.pending)} === ${pending('alpha:F-002-T01')}`, 10000);

        // The mark stays until the owner decides: the Runner ▸ card is rejected, its two marks go; Suggest's stays.
        decided = true;
        await until(`${pending('alpha:F-001-T01')} === null && ${pending('alpha:F-001-T02')} === null`, 15000);
        assert.equal(await evaluate(pending('alpha:F-002-T01')), words.pending);

        // B-549: the waiting sentence wraps on a phone: the page is no wider than the screen.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`innerWidth === 390`, 10000);
        assert.ok((await evaluate(state)).includes(words.waiting));
        await evaluate(`document.querySelector('[data-testid="wg-runner-state"]').scrollIntoView({ block: 'center' })`);
        await shot(page, 'runner-state-390');
        assert.equal(
          await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`),
          0,
          'the page fits 390 px',
        );
        await page('Emulation.clearDeviceMetricsOverride');

        // The check opens the owner's card in Needs.
        await until(choose(words.posted), 10000);
        await until(`location.pathname === '/full' && location.hash === '#needs'`, 10000);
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
