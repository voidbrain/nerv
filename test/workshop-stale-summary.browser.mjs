// @ts-check
// F-196-T02, review of #1419: while the Workshop shows an older index, the Summary's two PR actions wait for a fresh
// one and say why, like the others: Accept on a Gap review proposal (Decline stays on), and Send for the accepted
// Health findings (the choices stay). Across the real store, the HTTP API with its last good copy and the page. In
// Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { readHealthAnswer } from '../src/workshop-health.ts';
import { readGapAnswer } from '../src/workshop-gaps.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const REASON = 'MCP server 127.0.0.1:1 is unreachable';
const WORDS = {
  en: { accept: 'Accept', decline: 'Decline', waits: 'Waits for a fresh index: the Coordinator cannot be reached.' },
  it: {
    accept: 'Accetta',
    decline: 'Rifiuta',
    waits: 'Attende un indice aggiornato: il Coordinator non si raggiunge.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `while stale, Gap review Accept and the findings' Send wait and say why (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-stale-sum-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-stale-sum-home-'));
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
      const health = readHealthAnswer({
        version: 1,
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
                runs: [
                  {
                    date: '2026-12-02',
                    result: 'docs/audits/2026-12-02-full.md',
                    skills: null,
                    openFindings: null,
                    findings: [{ id: 'A1', text: 'Two CI jobs are unpinned', evidence: null }],
                  },
                ],
              },
            ],
          },
        ],
      });
      const gaps = readGapAnswer({
        version: 1,
        gaps: [
          {
            kind: 'No estimate',
            where: 'alpha:F-001-T01',
            evidence: 'F-001-T01 has no estimate',
            proposal: 'alpha: estimate F-001-T01',
          },
        ],
      });
      const screen = 'http://127.0.0.1/';
      let up = true;
      const down = { state: 'offline', screen, reason: REASON };
      const failed = { state: 'failed', reason: REASON, failed: true };
      let proposed = 0;
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndex: async () => (up ? { state: 'ready', screen, snapshot, unknown } : down),
        liveIndexGraph: async () => (up ? { state: 'ready', screen, snapshot, unknown, graph } : down),
        liveIndexAreas: async () => (up ? { state: 'ready', problems: [], areas: [] } : failed),
        liveIndexRunway: async () => (up ? { state: 'ready', runway: [], nothingToDo: [], unknown: [] } : failed),
        liveIndexHealth: async () => (up ? { state: 'ready', ...health } : failed),
        liveIndexGaps: async () => (up ? { state: 'ready', ...gaps } : failed),
        liveIndexMerged: async () => (up ? { state: 'ready', weeks: [], repos: [] } : failed),
        proposeNewRecord: async () => (proposed++, { ok: true, id: 'F-002', title: 'feat: invented' }),
        act: () => ({ outcome: 'approval', approvalId: 'a1', pattern: 'orange' }),
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const words = WORDS[language];
      const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
      const card = `document.querySelector('[data-testid="li-summary-project"][data-repo="alpha"]')`;
      const finding = `${card}.querySelector('[data-testid="li-summary-finding"][data-finding="A1"]')`;
      const findingAccept = `${finding}.querySelector('[data-testid="li-summary-finding-accept"]')`;
      const send = `${card}.querySelector('[data-testid="li-summary-send-decisions"]')`;
      const row = `${q('li-gap-table')}.querySelector('tbody tr:not(.bx-data-table-panel-row)')`;
      // The row's action labels, compared here: no label text goes into the page's code.
      const gapActions = `[...(${row}?.querySelectorAll('button.bx-data-table-action') ?? [])].map((b) => b.textContent.trim())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          /** Waits until the gap row's actions do (or do not) offer Accept. */
          const acceptOffered = async (/** @type {boolean} */ offered) => {
            for (let i = 0; i < 50; i++) {
              if ((await evaluate(gapActions)).includes(words.accept) === offered) return;
              await new Promise((done) => setTimeout(done, 200));
            }
            assert.fail(`Accept ${offered ? 'never offered' : 'still offered'}`);
          };
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('li-tab-summary')}`, 30000);
          await evaluate(`${q('li-tab-summary')}.click()`);
          // A fresh index: Accept is offered, and an accepted finding can be sent.
          await until(`!!${row}`, 15000);
          await acceptOffered(true);
          const choose = `[...document.querySelectorAll('[data-testid="li-summary-projects"] tbody tr')].find((r) => r.textContent.includes('Alpha'))?.querySelector('button')`;
          await until(`!!${choose}`, 10000);
          await evaluate(`${choose}.click()`);
          await until(`!!${finding}`, 10000);
          await evaluate(`${findingAccept}.querySelector('button').click()`);
          await until(`!!${send}`, 5000);
          const sendDisabled = `(${send}.querySelector('button') ?? ${send}).disabled`;
          assert.equal(await evaluate(sendDisabled), false);

          // The Coordinator goes away; Refresh shows the older index.
          up = false;
          await evaluate(`${q('ws-refresh')}.querySelector('button').click()`);
          await until(`!!${q('li-stale')}`, 15000);
          // Gap review: Accept waits and says why; Decline stays on.
          await acceptOffered(false);
          assert.ok((await evaluate(gapActions)).includes(words.decline), 'Decline stays on');
          assert.equal(await evaluate(`${q('li-gap-waits')}?.textContent.trim()`), words.waits);
          // The findings: the choice stays, Send waits and says why.
          assert.equal(await evaluate(`${findingAccept}.querySelector('button').getAttribute('aria-pressed')`), 'true');
          assert.equal(await evaluate(sendDisabled), true, 'Send waits');
          assert.ok((await evaluate(`${card}.textContent`)).includes(words.waits), 'Send says why');
          await evaluate(`(${send}.querySelector('button') ?? ${send}).click()`);
          assert.equal(proposed, 0, 'nothing proposed while stale');
          await evaluate(AXE_SOURCE);
          const axe = await evaluate(AXE);
          assert.deepEqual(axe, { violations: [], undecided: [] }, `axe: ${JSON.stringify(axe)}`);

          // Back: Accept returns and Send works again.
          up = true;
          await evaluate(`${q('ws-refresh')}.querySelector('button').click()`);
          await until(`!${q('li-stale')}`, 15000);
          await acceptOffered(true);
          await until(`${sendDisabled} === false`, 5000);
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
    },
  );
}
