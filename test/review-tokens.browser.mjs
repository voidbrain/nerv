// @ts-check
// F-166-T21: an accepted review result (F-166-T36: an accepted finding) measured by tokens per session shows the average tokens per review job of the
// accepted run against the next run's, read from this Mac's work-usage store (an invented one in a throwaway folder).
// In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

for (const [language, words, big] of /** @type {const} */ ([
  ['en', 'Adoption (Tokens per session): worked, 1800 → 1000', 'A review used 3.5 million tokens: alpha#7'],
  [
    'it',
    'Adozione (Token per sessione): ha funzionato, 1800 → 1000',
    'Una revisione ha usato 3,5 milioni di token: alpha#7',
  ],
])) {
  test(`tokens per session for an accepted result (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-adopt-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-adopt-home-'));
    const usage = join(home, 'work-usage');
    mkdirSync(join(usage, 'jobs'), { recursive: true });
    mkdirSync(join(usage, 'events'));
    for (const [id, started, inputTokens, outputTokens] of [
      ['r1', '2026-11-24T09:00:00.000Z', 1500, 300],
      ['r2', '2026-12-01T09:00:00.000Z', 900, 100],
    ]) {
      const job = { version: 1, id, repository: 'alpha', item: null, task: null, agent: 'claude', model: null };
      writeFileSync(join(usage, 'jobs', `${id}.json`), JSON.stringify({ ...job, activity: 'review', started }));
      const delta = { version: 1, kind: 'delta', source: 's', eventId: id, activity: 'review', provider: null };
      writeFileSync(
        join(usage, 'events', `${String(id).padStart(64, 'a')}.json`),
        JSON.stringify({ job: id, usage: { ...delta, model: null, inputTokens, outputTokens } }),
      );
    }
    // F-192-T24: a review of 3.5 million tokens, after the next run so the average above stays; it is named with its change.
    writeFileSync(
      join(usage, 'jobs', 'big.json'),
      JSON.stringify({
        version: 1,
        id: 'big',
        repository: 'alpha',
        item: 'alpha#7',
        task: null,
        agent: 'claude',
        model: null,
        activity: 'review',
        started: '2026-12-10T09:00:00.000Z',
      }),
    );
    writeFileSync(
      join(usage, 'events', 'b'.repeat(64) + '.json'),
      JSON.stringify({
        job: 'big',
        usage: { version: 1, kind: 'delta', inputTokens: 3_000_000, outputTokens: 500_000 },
      }),
    );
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
                runs: [run('2026-11-25', 4), run('2026-12-02', 1)],
              },
            ],
          },
        ],
      }),
    });
    const token = 'a'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', usageStore: usage });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    // F-166-T36: an accepted finding of the earlier run, measured by tokens per session (approved before).
    store
      .findingDecisions()
      .accepted(
        'alpha',
        [{ key: '0123456789abcdef', review: 'audit', last: '2026-11-25', measure: 'tokens' }],
        'https://github.com/example/alpha/pull/7',
      );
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
        assert.equal(await evaluate(effect), words);
        const large = `[...document.querySelectorAll('[data-testid="li-summary-large"]')].map((e) => e.textContent.trim())`;
        assert.deepEqual(await evaluate(large), [big]);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');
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
