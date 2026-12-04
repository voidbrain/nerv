// @ts-check
// B-214: in the Eva theme every card keeps its area colour on its leading edge, in Simple and Eva, in Chrome (run
// `npm run build` first); the Eva state frame colours only the other sides. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('every card keeps its area colour on its leading edge, in Simple and Eva', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-placement-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-placement-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const step = (id, placement, extra = {}) => ({
    id,
    repo: id.split(':')[0],
    stepId: id.split(':')[1],
    parent: id.split(':')[1].slice(0, 5),
    kind: 'step',
    title: `Invented step ${id}`,
    state: 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: 2,
    dependsOn: [],
    placement,
    ownerKind: 'procedure',
    ownerHours: 1,
    source: { file: 'docs/work/tasks/x.json', url: 'https://github.com/example/x/blob/abc1234/x.json' },
    ...extra,
  });
  // Placement differs from ID order: a pinned step first, then the docs area before core.
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01', 4),
      step('alpha:F-001-T02', 3),
      step('beta:F-010-T01', 2, { area: 'docs', areas: ['docs'] }),
      step('beta:F-010-T02', 1, { pinned: true }),
    ],
    edges: [],
    repos: [
      { id: 'alpha', emoji: null, label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    // The old solution order names the steps by ID: the numbers must not follow it.
    liveIndexOrder: async () => ({
      state: 'ready',
      base: 'b'.repeat(64),
      refs: ['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:F-010-T01', 'beta:F-010-T02'].map((ref) => ({
        ref,
        note: '',
      })),
    }),
  });
  const token = 'q'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`document.querySelectorAll('nerv-work-graph .wg-node .wg-rank').length === 4`, 30000);
      // Each card's leading edge against the colour its area token resolves to.
      const edges = `JSON.stringify([...document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]')].map((n) => { const probe = document.createElement('span'); probe.style.color = n.style.getPropertyValue('--wg-area'); n.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove(); return [n.dataset.nodeId, getComputedStyle(n).borderInlineStartColor === want, want]; }))`;
      for (const theme of ['simple', 'eva']) {
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[1]; s.value = '${theme}'; s.dispatchEvent(new Event('change')); })()`,
        );
        await new Promise((done) => setTimeout(done, 300));
        const got = JSON.parse(await evaluate(edges));
        assert.equal(got.length, 4, theme);
        for (const [id, same] of got) assert.equal(same, true, `${theme}: ${id} shows its area colour`);
        assert.ok(new Set(got.map((g) => g[2])).size >= 2, `${theme}: two areas, two colours`);
      }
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
