// @ts-check
// F-170-T09: the Timeline marks the goal at its forecast landing (bx-gantt markers). Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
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

const WORDS = { en: 'Goal: Invented goal', it: 'Obiettivo: Invented goal' };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline marks the goal at its forecast landing (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-tl-goal-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-tl-goal-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n) => ({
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
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [...measuredSteps(), node(1), node(2)],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      goal: {
        target: 'alpha:F-001',
        title: 'Invented goal',
        openSteps: ['alpha:F-001-T01', 'alpha:F-001-T02'],
        agentHours: 4,
        ownerHours: 0,
        criticalPathHours: 4,
      },
    });
    assert.ok(graph.goal, 'the fixture has a goal');
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'g'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);

        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        await until(`!!${q('nerv-timeline bx-gantt .bx-gantt-marker-line')}`, 10000);
        assert.match(await evaluate(`${q('nerv-timeline bx-gantt')}.innerText`), new RegExp(WORDS[language]));

        await evaluate(AXE_SOURCE);
        const ax = await evaluate(
          axeRun('nerv-timeline bx-gantt', {
            '.bx-gantt-tick': 'covered by bars',
            'button[data-gantt-group]': 'glyph',
          }),
        );
        assert.deepEqual(ax.violations, [], 'axe');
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
