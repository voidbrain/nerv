// @ts-check
// F-166-T12: did adoption work? F-166-T36: accepting a finding names how it is measured (Measured by: findings still
// open, a skill used, tokens per session), on the card the owner approves; the review then shows the effect of the
// newest measure against the next run: worked, no change or worse with the numbers. In Chrome (run `npm run build`
// first), Italian and English, axe clean. Neutral invented data.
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

const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  // F-166-T14: a mark glyph beside its screen-reader word; axe cannot decide symbols, textContrast measures them.
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',

  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});

for (const [language, words] of /** @type {const} */ ([
  ['en', { worked: 'Adoption (Findings still open): worked, 4 → 1', accept: 'Accept' }],
  ['it', { worked: 'Adozione (Rilievi ancora aperti): ha funzionato, 4 → 1', accept: 'Accetta' }],
])) {
  test(`an accepted finding's measure and its effect at the next run (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-adopt-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-adopt-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          state: 'available',
          areas: [],
          remainingHours: 1,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const run = (date, openFindings) => ({ date, result: `docs/audits/${date}.md`, skills: null, openFindings });
    const finding = { id: 'A1', text: 'Invented finding: backups are never restore-tested', evidence: null };
    /** @type {{ tool: string; args: any }[]} */
    const acted = [];
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      workshopDoc: () => ({ state: 'ready', html: '<h1>Invented audit</h1><p>Two findings.</p>' }),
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
                result: 'docs/audits/2026-12-02.md',
                runs: [run('2026-11-25', 4), { ...run('2026-12-02', 1), findings: [finding] }],
              },
            ],
          },
        ],
      }),
      proposeNewRecord: () => ({ ok: true, id: 'F-002', title: 'docs(F-002): new record from a NERV review finding' }),
      act: (/** @type {{ tool: string; args: any }} */ action) => {
        acted.push(action);
        return { outcome: 'approval', approvalId: 'a1', pattern: 'orange' };
      },
    });
    // An accepted finding of the earlier run, measured by the findings still open (approved before).
    store
      .findingDecisions()
      .accepted(
        'alpha',
        [{ key: '0123456789abcdef', review: 'audit', last: '2026-11-25', measure: 'findings' }],
        'https://github.com/example/alpha/pull/7',
      );
    const token = 'a'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const effect = `document.querySelector('[data-testid="li-summary-effect"]')?.textContent.trim()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        await new Promise((done) => setTimeout(done, 500));
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        const choose = `[...document.querySelectorAll('[data-testid="li-summary-projects"] tbody tr')].find((r) => r.textContent.includes('Alpha'))?.querySelector('button')`;
        await until(`!!${choose}`, 10000);
        await evaluate(`${choose}.click()`);
        await until(`!!(${effect})`, 10000);
        assert.equal(await evaluate(effect), words.worked);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');

        // Accept the newest run's finding, measured by a skill used: the measure goes on the card.
        const row = `document.querySelector('[data-testid="li-summary-finding"][data-finding="A1"]')`;
        await evaluate(
          `[...${row}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(words.accept)}).click()`,
        );
        const select = `${row}.querySelector('[data-testid="li-summary-finding-measure"] select')`;
        await until(`!!${select}`, 10000);
        await evaluate(`${select}.value = 'skill'; ${select}.dispatchEvent(new Event('change'))`);
        const skill = `${row}.querySelector('[data-testid="li-summary-finding-measure-skill"] input')`;
        await until(`!!${skill}`, 5000);
        await evaluate(
          `(() => { const i = ${skill}; i.value = 'tidy-records'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await evaluate(
          `(() => { for (let e = document.querySelector('[data-testid="li-summary"]'); e; e = e.parentElement) e.scrollTop = 0; })()`,
        );
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe with a measure chosen');
        const send = `document.querySelector('[data-testid="li-summary-send-decisions"]')`;
        await evaluate(`(${send}.querySelector('button') ?? ${send}).click()`);
        await until(
          `!!document.querySelector('[data-testid="li-summary-finding"][data-finding="A1"] [role="status"]')`,
          10000,
        );
        assert.equal(acted.length, 1, 'one approval card');
        assert.deepEqual(acted[0].args.findings[0], {
          key: acted[0].args.findings[0].key,
          review: 'audit',
          text: finding.text,
          evidence: null,
          measure: 'skill',
          skill: 'tidy-records',
          last: '2026-12-02',
        });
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
