// @ts-check
// F-166-T05: the Summary tab's Gap review, in Chrome (run `npm run build` first): each coordinator gap_review proposal
// with its kind, where (a link to the step when the graph knows it), evidence, proposal and owning repository; the
// repositories it could not read; Not set up shows the grant command. Italian and English; axe clean; phone width.
// F-166-T17 (owner 2026-12-05: "Gap review all project together?", "maybe a accept button?"): one table for every
// project with a project filter; Accept proposes the record in the owning project behind the approval card, Decline
// takes an optional reason and hides the proposal; an accepted proposal shows its PR. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { readGapAnswer } from '../src/workshop-gaps.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      title: 'Gap review',
      all: 'All projects',
      waiting: /Waiting on your approval/,
      explain: 'Explain',
      accept: 'Accept',
      decline: 'Decline',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      title: 'Revisione delle lacune',
      all: 'Tutti i progetti',
      waiting: /In attesa della tua approvazione/,
      explain: 'Spiega',
      accept: 'Accetta',
      decline: 'Rifiuta',
    },
  ],
])) {
  test(`the Summary tab lists the Gap review proposals (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-gaps-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-gaps-home-'));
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
      source: {
        repo: id.split(':')[0],
        file: `docs/work/tasks/${id.split(':')[1]}.json`,
        commit: null,
        url: `https://github.com/example/${id.split(':')[0]}/blob/main/docs/work/tasks/${id.split(':')[1]}.json`,
      },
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
    const proposed = [];
    const acted = [];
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
      liveIndexHealth: () => ({
        state: 'ready',
        projects: [{ repo: 'alpha', harnessVersion: '11.1.0', lastAudit: '2026-12-02', reviews: [] }],
      }),
      liveIndexGaps: () => ({
        state: 'ready',
        ...readGapAnswer({
          version: 1,
          gaps: [
            {
              kind: 'No estimate',
              where: 'alpha:F-001-T02',
              evidence: 'F-001-T02 has no estimate',
              proposal: 'alpha: estimate F-001-T02',
            },
            {
              kind: 'Behind the harness',
              where: 'beta .harness.json',
              evidence: 'beta follows 11.1.0; 11.2.0 is out',
              proposal: 'beta: reconcile to harness v11.2.0',
            },
            {
              kind: 'No check',
              where: 'beta:F-002',
              evidence: 'F-002 has no Check line',
              proposal: 'beta: write the Check of F-002',
            },
          ],
          notServed: ['gamma: no local clone, so the kinds that read record text skip it'],
        }),
      }),
      proposeNewRecord: (input) => {
        proposed.push(input);
        return { ok: true, id: 'F-002', title: `docs(F-002): new record from the NERV Workshop: ${input.title}` };
      },
      act: (action) => {
        acted.push(action);
        return { outcome: 'approval', approvalId: 'a1', pattern: 'orange' };
      },
      explainGap: () => ({ state: 'ready', text: 'F-001-T02 needs an estimate before planning.', cached: false }),
      liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Rendered ${ref}</p>`, truncated: false, ownerLink: null }),
    });
    // the third proposal was accepted before: its row shows the PR
    const accepted = readGapAnswer({
      version: 1,
      gaps: [{ kind: 'No check', where: 'beta:F-002', evidence: 'F-002 has no Check line', proposal: 'x' }],
    }).gaps[0].key;
    store.gapDecisions().accepted(accepted, 'https://github.com/example/beta/pull/7');
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const gaps = `document.querySelector('[data-testid="li-summary-gaps"]')`;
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
        // F-166-T20: the review is Bricks' bx-data-table; its row panel holds the IDs, Explain's answer and the reason.
        const rows = `[...${gaps}.querySelectorAll('[data-testid="li-gap-table"] tbody tr:not(.bx-data-table-panel-row)')]`;
        const gapPanel = `${gaps}.querySelector('[data-testid="li-gap-panel"]')`;
        const action = (/** @type {number} */ i, /** @type {string} */ label) =>
          `[...${rows}[${i}].querySelectorAll('button.bx-data-table-action')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
        await until(`${rows}.length === 3`, 10000);
        assert.equal(await evaluate(`${gaps}.querySelector('h3').textContent.trim()`), words.title);
        const first = await evaluate(`${rows}[0].textContent.replace(/\\s+/g, ' ')`);
        for (const part of ['Alpha', 'No estimate', 'estimate F-001-T02', 'F-001-T02 has no estimate', '🅰️'])
          assert.ok(first.includes(part), `${part} in "${first}"`);
        // B-292-T02 (owner 2026-12-09: "keep the evidence, just not all link"): the evidence is plain text; its IDs
        // are links in the row's panel.
        assert.equal(await evaluate(`${rows}[0].querySelector('a')`), null, 'the evidence is plain text');
        assert.equal(await evaluate(`${rows}[1].querySelector('a')`), null, 'a place the graph does not know is text');
        // an accepted proposal shows its PR instead of the buttons
        assert.equal(
          await evaluate(
            `${rows}[2].querySelector('a[href="https://github.com/example/beta/pull/7"]')?.textContent.trim()`,
          ),
          '#7',
        );
        assert.equal(await evaluate(`${rows}[2].querySelectorAll('button.bx-data-table-action').length`), 0);

        // Explain asks Misato on the local model and shows the answer in the row's panel.
        await evaluate(`${action(0, words.explain)}.click()`);
        await until(`!!${gapPanel}?.querySelector('[data-testid="li-gap-explain-text"]')`, 10000);
        assert.match(
          await evaluate(`${gapPanel}.querySelector('[data-testid="li-gap-explain-text"]').textContent`),
          /needs an estimate/,
        );

        // Clicking a record ID opens the record in the Workshop task panel.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the explain panel open');
        await evaluate(`${gapPanel}.querySelector('[data-testid="li-gap-record"] button').click()`);
        await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        await until(`${rows}.length === 3`, 10000);

        // The project filter: Beta alone, then every project again.
        const filter = `document.querySelector('[data-testid="li-gap-filter"] select')`;
        assert.equal(await evaluate(`${filter}.options[0].textContent.trim()`), words.all);
        await evaluate(`${filter}.value = 'beta'; ${filter}.dispatchEvent(new Event('change'))`);
        await until(`${rows}.length === 2`, 5000);
        await evaluate(`${filter}.value = ''; ${filter}.dispatchEvent(new Event('change'))`);
        await until(`${rows}.length === 3`, 5000);

        // Accept: the record proposed in the owning project, behind the approval card, with the gap's key and evidence.
        await evaluate(`${action(0, words.accept)}.click()`);
        await until(`${words.waiting}.test(${rows}[0].textContent)`, 10000);
        assert.deepEqual(proposed, [{ repo: 'alpha', title: 'estimate F-001-T02' }]);
        assert.equal(acted[0].tool, 'solution.new_record_pr');
        assert.deepEqual(Object.keys(acted[0].args.gap), ['key', 'evidence']);
        assert.equal(acted[0].args.gap.evidence, 'F-001-T02 has no estimate');

        // Decline: an optional reason, then the proposal is gone and stays declined.
        await evaluate(`${action(1, words.decline)}.click()`);
        await until(`!!${gapPanel}?.querySelector('[data-testid="li-gap-reason"] input')`, 5000);
        await evaluate(
          `(() => { const i = ${gapPanel}.querySelector('[data-testid="li-gap-reason"] input'); i.value = 'not ours'; i.dispatchEvent(new Event('input')); })()`,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the reason open');
        await evaluate(`${gapPanel}.querySelector('[data-testid="li-gap-decline-send"] button').click()`);
        await until(`${rows}.length === 2`, 10000);
        assert.deepEqual(
          store
            .gapDecisions()
            .list()
            .map((d) => [d.decision, d.reason])
            .sort(),
          [
            ['accepted', ''],
            ['declined', 'not ours'],
          ].sort(),
        );
        assert.match(await evaluate(`${gaps}.textContent`), /gamma: no local clone/);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Gap review');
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
