// @ts-check
// F-164-T05 (owner 2026-12-05: "will a 'working on this' status on the working cards be useful? updated? honest?"):
// a step being worked on shows a marker naming its evidence (a NERV job, a live claim, an open PR), never a bare
// "working on"; an expired claim shows nothing; the legend says what is not shown; Italian and English. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: { job: 'running in NERV, job job-7 (claude)', claim: 'claimed by session-a', pr: 'PR #9', legend: 'not shown' },
  it: { job: 'in corso in NERV, job job-7 (claude)', claim: 'preso da session-a', pr: 'PR #9', legend: 'non si vede' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a step being worked on names its evidence: job, claim or PR (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-working-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-working-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (n, extra = {}) => ({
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
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const lease = (expires) => ({ owner: 'session-a', branch: null, since: '2026-12-08T11:55:00Z', expires });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step(1),
        step(2, { claim: lease('2099-01-01T00:00:00Z') }),
        step(3, { claim: { ...lease('2020-01-01T00:00:00Z'), owner: 'session-old' } }),
        step(4, { prs: [{ number: 9, state: 'open', ci: 'pending' }] }),
        step(5),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      codingJobList: async () => [
        {
          jobId: 'job-7',
          worktreeJob: 'job-7',
          repoId: 'alpha',
          agent: 'claude',
          model: null,
          stepId: 'F-001-T01',
          started: '2026-12-08T10:42:00Z',
          state: 'running',
        },
      ],
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const marker = (n) =>
      `document.querySelector('.wg-node[data-node-id="alpha:F-001-T0${n}"] [data-testid="wg-working"]')`;
    const w = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token },
          })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'state'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`!!${marker(1)}`, 15000);
        assert.ok(
          (await evaluate(`${marker(1)}.title`)).startsWith(w.job),
          'the job names itself, its agent and start',
        );
        assert.ok((await evaluate(`${marker(1)}.textContent`)).includes('claude'), 'the card shows the agent');
        assert.ok((await evaluate(`${marker(2)}.title`)).startsWith(w.claim), 'a live claim names its owner');
        assert.equal(await evaluate(`${marker(3)}`), null, 'an expired claim shows nothing');
        assert.equal(await evaluate(`${marker(4)}`), null, 'an open PR adds no second line to its card');
        assert.ok(
          (await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T04"]').textContent`)).includes(
            w.pr,
          ),
          'the card already says its PR',
        );
        assert.equal(await evaluate(`${marker(5)}`), null, 'no evidence, no marker');
        assert.ok(
          (await evaluate(`document.querySelector('[data-testid="wg-working-legend"]').textContent`)).includes(
            w.legend,
          ),
          'the legend says what is not shown',
        );
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-working-full"]')`, 10000);
        assert.ok(
          (await evaluate(`document.querySelector('[data-testid="wg-working-full"]').textContent`)).includes(w.job),
          'the step panel says it in words',
        );
        await evaluate(AXE_SOURCE);
        // B-221: axe reads the hours line's own ⏱ icon span as covering it; textContrast measures the line instead.
        assert.deepEqual(
          await evaluate(
            axeRun('nerv-live-index-card', {
              '.wg-node-meta': 'measured with textContrast below',
              '.wg-node-box.waiting':
                'striped card, measured in workshop-verify.browser.mjs; its marker by textContrast below',
            }),
          ),
          { violations: [], undecided: [] },
          'axe',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-live-index-card .wg-working')), [], 'marker contrast');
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
