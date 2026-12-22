// @ts-check
// F-166-T03 (from the F-166-T06 test): Launch on the Summary tab proposes the review as a coding job, in Chrome (run `npm run build` first): one card per project with its label,
// open steps (yours among them), agent runway, harness version and last audit, then its periodic reviews with last
// and next run, an overdue one said in words; Italian and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  // F-166-T14: a mark glyph beside its screen-reader word; axe cannot decide symbols, textContrast measures them.
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  // F-166-T24: the project panel's table of procedures takes the same marks.
  '[data-testid="li-summary-procedures"] .bx-data-table-mark':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      overdue: 'overdue',
      kind: 'Keep the rules working', // F-166-T09 (deliberate): reviews named by what they do
      auditName: 'Health check', // F-166-T09: the audit review's name
      result: 'Open result',
      close: 'Close',
      launch: 'Launch',
      proposed: 'Proposed',
      proposing: 'Proposing…',
      refused: 'Not proposed: Repository "alpha" is not in codingRepos',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      overdue: 'in ritardo',
      kind: 'Regole in ordine',
      auditName: 'Controllo generale',
      result: 'Apri risultato',
      close: 'Chiudi',
      launch: 'Avvia',
      proposed: 'Proposto',
      proposing: 'Proposta in corso…',
      refused: 'Non proposto: Repository "alpha" is not in codingRepos',
    },
  ],
])) {
  test(`Launch on the Summary tab proposes the review as a coding job (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-summary-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-summary-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (id, state, /** @type {string | null} */ ownerKind = null) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state,
      ownerKind,
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        node('alpha:F-001-T01', 'available'),
        node('alpha:F-001-T02', 'locked', 'decision'),
        node('beta:F-002-T01', 'done'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🅰️', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    /** @type {any[]} */
    const acted = [];
    // B-228: the first proposal waits until the test lets it through; the second is refused by the gate.
    /** @type {(value?: unknown) => void} */
    let letThrough = () => {};
    const held = new Promise((done) => (letThrough = done));
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRunway: () => ({
        state: 'ready',
        runway: [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 1 }],
        nothingToDo: [],
        unknown: [],
      }),
      act: async (input) => {
        acted.push(input);
        if (acted.length > 1) throw new Error('Repository "alpha" is not in codingRepos');
        await held;
        return { status: 'waiting', card: { id: 'c1', tool: input.tool } };
      },
      workshopDoc: (repo, file) =>
        repo === 'alpha' && file === 'docs/audits/2026-12-02-full.md'
          ? { state: 'ready', html: '<h1>Invented audit</h1><p>Nothing found.</p>' }
          : { state: 'missing', reason: 'no such file' },
      liveIndexHealth: () => ({
        state: 'ready',
        projects: [
          {
            repo: 'alpha',
            harnessVersion: '11.1.0',
            lastAudit: '2026-12-02',
            reviews: [
              {
                kind: 'audit',
                last: '2026-12-02',
                days: 7,
                due: '2026-12-09',
                overdue: false,
                result: 'docs/audits/2026-12-02-full.md',
              },
              { kind: 'maintenance', last: '2026-11-20', days: 7, due: '2026-11-27', overdue: true },
            ],
          },
          { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [] },
        ],
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const card = (repo) => `document.querySelector('[data-testid="li-summary-project"][data-repo="${repo}"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        // the language arrives from the service just after the first render
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]').textContent.trim() === ${JSON.stringify(words.tab)}`,
          10000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        // F-166-T07 (deliberate, owner 2026-12-05): the numbers moved to one table; a project's reviews open when chosen
        const choose = `[...document.querySelectorAll('[data-testid="li-summary-projects"] tbody tr')].find((r) => r.textContent.includes('Alpha'))?.querySelector('button')`;
        await until(`!!${choose}`, 10000);
        await evaluate(`${choose}.click()`);
        await until(`!!${card('alpha')}`, 10000);
        const alpha = await evaluate(`${card('alpha')}.textContent.replace(/\\s+/g, ' ')`);
        for (const part of ['🅰️ Alpha', words.kind]) assert.ok(alpha.includes(part), `${part} in "${alpha}"`);
        // F-166-T15 (deliberate, owner 2026-12-05): the next date as NERV writes it, not ISO
        assert.match(alpha, /\b27 (Nov|nov)/, alpha);
        // F-166-T24 (deliberate, owner 2026-12-08): the panel is a table; an overdue review is its mark, said in words.
        assert.ok(
          (
            await evaluate(
              `${card('alpha')}.querySelector('[data-testid="li-summary-procedures"] [data-state="overdue"]')?.textContent ?? ''`,
            )
          ).includes(words.overdue),
          'an overdue review is said in words',
        );
        // F-166-T24: Launch is an action in the panel table's Actions column.
        const launch = `[...${card('alpha')}.querySelectorAll('[data-testid="li-summary-procedures"] button.bx-data-table-action')].filter((b) => b.textContent.trim() === ${JSON.stringify(words.launch)})`;
        assert.equal(await evaluate(`${launch}.length`), 2, 'each review with a known procedure has Launch');
        assert.equal(await evaluate(`${launch}[0].textContent.trim()`), words.launch);
        // F-166-T42: each Launch and Open result names its procedure and project (Bricks TableActionItem.name).
        const named = (label) =>
          `[...${card('alpha')}.querySelectorAll('[data-testid="li-summary-procedures"] button.bx-data-table-action')].filter((b) => b.textContent.trim() === ${JSON.stringify(label)}).map((b) => b.getAttribute('aria-label'))`;
        const launchNames = await evaluate(named(words.launch));
        assert.equal(launchNames.length, 2);
        for (const n of launchNames)
          assert.match(n, new RegExp(`^${words.launch} · .+ · Alpha$`), `Launch named: ${n}`);
        assert.equal(new Set(launchNames).size, 2, 'each Launch has its own name');
        assert.deepEqual(await evaluate(named(words.result)), [`${words.result} · ${words.auditName} · Alpha`]);
        await evaluate(`${launch}[0].click()`);
        const said = `${card('alpha')}.querySelector('[data-testid="li-summary-launched"]')?.textContent.trim()`;
        await until(`${said} === ${JSON.stringify(words.proposing)}`, 10000);
        letThrough();
        await until(
          `${card('alpha')}.querySelector('[data-testid="li-summary-launched"]')?.textContent.includes(${JSON.stringify(words.proposed)})`,
          10000,
        );
        assert.match(
          await evaluate(`${card('alpha')}.querySelector('[data-testid="li-summary-launched"]').textContent`),
          new RegExp(words.proposed),
        );
        assert.equal(acted.length, 1, 'one proposal reached the gate');
        assert.equal(acted[0].tool, 'coding.start_job');
        assert.equal(acted[0].args.repoId, 'alpha');
        assert.match(acted[0].args.prompt, /docs\/agents\/audit\.md/);
        // B-228: a refusal says the job was not proposed, with the gate's reason.
        await evaluate(`${launch}[0].click()`);
        await until(
          `[...${card('alpha')}.querySelectorAll('[data-testid="li-summary-launched"]')].some((e) => e.textContent.trim() === ${JSON.stringify(words.refused)})`,
          10000,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe after a launch');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Summary tab');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        await svgStill(evaluate, 'nerv-live-index-card');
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
  });
}
