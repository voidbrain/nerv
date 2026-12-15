// @ts-check
// F-166-T12: did adoption work? Accepting a result names how it is measured (Measured by: findings still open, a skill
// used, tokens per session); the review then shows the effect of the newest accepted result against the next run:
// worked, no change or worse with the numbers, or that it shows after the next run. In Chrome (run `npm run build`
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
  '[data-testid="li-summary-projects"] .mark-btn': 'measured by textContrast in test/workshop-summary.browser.mjs',

  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});

for (const [language, words] of /** @type {const} */ ([
  ['en', { worked: 'Adoption (Findings still open): worked, 4 → 1', waiting: 'shows after the next run' }],
  [
    'it',
    { worked: 'Adozione (Rilievi ancora aperti): ha funzionato, 4 → 1', waiting: 'si vedrà alla prossima esecuzione' },
  ],
])) {
  test(`an accepted result's measure and its effect at the next run (${language})`, { timeout: 180000 }, async () => {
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
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const api = (method, body) =>
      fetch(origin + '/api/live-index/review-marks', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }).then((r) => r.json());
    // The earlier run was accepted, measured by the findings still open.
    await api('PUT', {
      repo: 'alpha',
      file: 'docs/audits/2026-11-25.md',
      last: '2026-11-25',
      mark: 'accepted',
      measure: 'findings',
    });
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

        // Accept the newest run, measured by a skill used: it shows after the next run.
        // F-166-T24: Open result is an action in the panel table's Actions column.
        await evaluate(
          `[...document.querySelectorAll('[data-testid="li-summary-procedures"] button.action')].find((b) => /^(Open result|Apri risultato)$/.test(b.textContent.trim())).click()`,
        );
        const select = `document.querySelector('dialog[open] [data-testid="li-summary-measure"] select')`;
        await until(`!!${select}`, 10000);
        await evaluate(`${select}.value = 'skill'; ${select}.dispatchEvent(new Event('change'))`);
        const skill = `document.querySelector('dialog[open] [data-testid="li-summary-measure-skill"] input')`;
        await until(`!!${skill}`, 5000);
        await evaluate(
          `(() => { const i = ${skill}; i.value = 'tidy-records'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe with the dialog open');
        await evaluate(`document.querySelector('dialog[open] [data-testid="li-summary-accept"]').click()`);
        await until(`!document.querySelector('dialog[open]')`, 10000);
        await until(`(${effect} ?? '').endsWith(${JSON.stringify(words.waiting)})`, 10000);
        const saved = (await api('GET')).marks.find((m) => m.last === '2026-12-02');
        assert.deepEqual([saved.mark, saved.measure, saved.skill], ['accepted', 'skill', 'tidy-records']);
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
