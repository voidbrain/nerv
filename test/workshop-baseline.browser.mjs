// @ts-check
// F-170-T04 (docs/decisions/forecast.md, "Baseline"): the Timeline's Plan versus actual: a saved baseline against the
// steps that landed, by goal, by project and by step, the drift in words; Save baseline keeps today's forecast in
// NERV's SQLite. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { late: '2 d late', notYet: 'not yet', saved: 'Baseline saved', outside: 'Outside the goal' },
  it: { late: '2 g di ritardo', notYet: 'non ancora', saved: 'Baseline salvata', outside: 'Fuori obiettivo' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline compares a baseline with what landed (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-baseline-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-baseline-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, extra = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        node(1, { status: 'closed', state: 'done', closedOn: '2030-01-10', actualHours: 3 }),
        node(2),
        node(3),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    store.baselines().save(
      {
        reason: 'manual',
        items: [
          { id: 'alpha:F-001-T01', repo: 'alpha', end: '2030-01-08', hours: 2, goal: null },
          { id: 'alpha:F-001-T02', repo: 'alpha', end: '2030-01-09', hours: 2, goal: null },
        ],
      },
      new Date('2030-01-07T09:00:00Z'),
    );
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        await until(`!!${q('[data-testid="tl-pva-steps"]')}`, 10000);

        // The saved baseline against what landed: the closed step 2 days late, the open one not yet.
        const steps = await evaluate(text('[data-testid="tl-pva-steps"]'));
        assert.match(steps, new RegExp(`alpha:F-001-T01 .*${w.late}`));
        assert.match(steps, new RegExp(`alpha:F-001-T02 .*${w.notYet}`));
        assert.match(await evaluate(text('[data-testid="tl-pva-repo"]')), /alpha 2 1 1/);
        assert.match(await evaluate(text('[data-testid="tl-pva-goal"]')), new RegExp(w.outside));
        assert.equal(await evaluate(`${q('[data-testid="tl-baseline"] select')}.options.length`), 1);

        // Save baseline keeps today's forecast: the newest one is chosen, its open steps not landed yet.
        await evaluate(`${q('[data-testid="tl-save-baseline"] button')}.click()`);
        await until(`${text('[data-testid="tl-baseline-note"]')}.includes(${JSON.stringify(w.saved)})`, 10000);
        await until(`${q('[data-testid="tl-baseline"] select')}.options.length === 2`, 10000);
        assert.deepEqual(
          store
            .baselines()
            .list()
            .map((b) => [b.reason, b.count]),
          [
            ['manual', 2],
            ['manual', 2],
          ],
        );
        await until(`!${text('[data-testid="tl-pva-steps"]')}.includes('alpha:F-001-T01')`, 10000);

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="tl-sec-baseline"]')), { violations: [], undecided: [] });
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
