// @ts-check
// B-285: the Steps card whose index read failed says why and has a Try again button that reads it again; the steps
// then load. In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card', {});
const BUSY = 'MCP server 127.0.0.1:1 did not answer in time.';

for (const [language, again] of /** @type {const} */ ([
  ['en', 'Try again'],
  ['it', 'Riprova'],
])) {
  test(`a failed Steps card says why and Try again loads it (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-steps-retry-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-steps-retry-home-'));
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
    // The read fails the first time, as when the index is busy, and answers the next.
    let reads = 0;
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () =>
        reads++
          ? { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }
          : { state: 'failed', reason: BUSY },
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = `document.querySelector('[data-testid="li-graph-retry"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button}`, 30000);
        // In its language, which can reach the page after the failed read.
        await until(`${button}?.textContent.trim() === ${JSON.stringify(again)}`, 10000);
        assert.ok(
          await evaluate(
            `document.querySelector('[data-testid="wg-status"]').textContent.includes(${JSON.stringify(BUSY)})`,
          ),
          'the card says why',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');
        await evaluate(`${button}.querySelector('button').click()`);
        await until(`!${button}`, 10000);
        await until(`document.body.textContent.includes('Invented step')`, 10000);
        assert.equal(reads, 2, 'read again once');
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
