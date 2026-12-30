// @ts-check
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

// B-223 (owner 2026-12-05: "F-164-T59 is to verify, is still in the active tasks, details says Available"): a pinned
// step that only waits to be verified leaves the Now lane, and its task panel says To verify. In Chrome (run
// `npm run build` first); Italian and English; axe clean. Neutral invented data.
for (const language of ['en', 'it']) {
  test(`a step to verify leaves Now and its panel says To verify (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-verify-now-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-verify-now-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        { n: 1, status: 'implemented' },
        { n: 2, status: 'planned' },
      ].map(({ n, status }) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn: [],
        pinned: true,
        placement: n,
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const verify = language === 'it' ? 'Da verificare' : 'To verify';
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T01"]')`, 30000);
        await until(`document.querySelectorAll('[data-testid="wg-now"] li [data-step-id]').length > 0`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-now"] li [data-step-id]')].map((e) => e.dataset.stepId)`,
          ),
          ['alpha:F-001-T02'],
          'only the step to start stays in Now',
        );
        await evaluate(`document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T01"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-detail"] .wg-state-word')`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-detail"] .wg-state-word').textContent.trim()`),
          verify,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(
            axeRun('nerv-live-index-card', {
              '.wg-node-box.waiting': 'striped card, measured in workshop-verify.browser.mjs',
            }),
          ),
          { violations: [], undecided: [] },
          'axe with the panel open',
        );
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
