// @ts-check
// F-185-T19: Your turn flags a step skipped twice in a row by its queue ("skipped twice: <reason>"): the freeze left it
// out (QueueStore.next), so it waits on the owner. Italian and English; axe clean. In Chrome (run `npm run build`
// first). Neutral invented data.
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

const WORDS = {
  en: { head: /^Skipped twice \(1\)/, why: /F-002-T01.*skipped twice: needs a design decision/ },
  it: { head: /^Saltati due volte \(1\)/, why: /F-002-T01.*saltato due volte: needs a design decision/ },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Your turn flags a step skipped twice (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-turn-skip-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-turn-skip-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (/** @type {string} */ id, extra = {}) => ({
      id,
      repo: 'alpha',
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { ownerKind: 'decision', ownerHours: 1, title: 'Choose the paint colour' }),
        step('alpha:F-002-T01', { title: 'Paint the hall' }),
        step('alpha:F-002-T02', { title: 'Paint the porch' }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    // Queue 1 skipped alpha:F-002-T01 in batch 1 and again in batch 2; alpha:F-002-T02 only once.
    const q = store.queues();
    const at = new Date(Date.now() - 3_600_000);
    q.freeze(1, ['alpha:F-002-T01', 'alpha:F-002-T02'], at);
    q.progress(1, 'alpha:F-002-T01', { state: 'skipped', note: 'waits on a design' }, at);
    q.progress(1, 'alpha:F-002-T02', { state: 'skipped', note: 'flaky test' }, at);
    q.sweep(1, 'skipped', 'nothing landed', at);
    q.report(1, 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: none', at);
    q.freeze(1, ['alpha:F-002-T01', 'alpha:F-002-T02'], at);
    q.progress(1, 'alpha:F-002-T01', { state: 'skipped', note: 'needs a design decision' }, at);
    q.progress(1, 'alpha:F-002-T02', { state: 'done', pr: 4 }, at);
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const todoTab = `document.querySelector('[data-testid="li-tab-todo"]')`;
        await until(`!!${todoTab}`, 30000);
        await evaluate(`${todoTab}.click()`);
        const group = `document.querySelector('[data-testid="wg-turn-skipped"]')`;
        await until(`!!${group}`, 10000);
        assert.match(await evaluate(`${group}.textContent.replace(/\\s+/g, ' ').trim()`), w.head);
        // Open by default: the owner decides what happens to it.
        assert.equal(await evaluate(`${group}.querySelector('details').open`), true);
        const rows = await evaluate(
          `[...${group}.querySelectorAll('[data-testid="wg-list-row"]')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`,
        );
        assert.equal(rows.length, 1, 'only the step skipped twice in a row');
        assert.match(rows[0], w.why);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] });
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
