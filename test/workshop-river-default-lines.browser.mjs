// @ts-check
// F-238-T08 (owner 2026-12-22: the approved return-lines drawing has no grey lines): on a fresh device the River draws
// no dependency line, except those of the card picked, focused or under the pointer; the toolbar's dependency-lines
// switch, off there, draws them all, and the choice stays after a reload. The Graph keeps its own default (on).
// Changed with F-238-T11: the line from a batch to the next of its queue is always drawn (🧱 Bricks B-105-T01: the
// drawing the owner approved that day), so it is the one kind there at rest.
// Italian and English. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
const step = (n, over = {}) => ({
  id: `alpha:${id(n)}`,
  repo: 'alpha',
  stepId: id(n),
  parent: 'F-001',
  kind: 'step',
  title: `Invented step ${n}`,
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement: n,
  source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
  ...over,
});
const waits = (n, on) => step(n, { state: 'locked', agentReady: false, dependsOn: on.map((m) => `alpha:${id(m)}`) });
const owner = (n, on = []) =>
  step(n, {
    title: `Invented owner check ${n}`,
    ownerKind: 'check',
    ownerHours: 0.25,
    agentHours: 0,
    remainingHours: 0.25,
    ...(on.length ? { state: 'locked', agentReady: false, dependsOn: on.map((m) => `alpha:${id(m)}`) } : {}),
  });

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River opens with no dependency line but those of the card looked at (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-default-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-default-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          // 80 hours of agent work: two queues of four batches; later batches wait on earlier ones across the queues.
          ...Array.from({ length: 80 }, (_, i) => {
            const n = i + 1;
            const on = { 25: [3], 33: [12, 14], 47: [5], 52: [21], 61: [44], 68: [27], 74: [58, 60] }[n];
            return on ? waits(n, on) : step(n);
          }),
          // The pool below: owner checks after batch steps, and agent steps after the checks.
          owner(81, [9]),
          owner(82, [36]),
          owner(83),
          waits(84, [81]),
          waits(85, [82, 83]),
          waits(86, [70]),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4 });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'l'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const kinds = `JSON.stringify([...new Set([...document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-wg-line')].map((g) => g.dataset.edgeKind))].sort())`;
      const deps = `${q('[data-testid="wg-lines-deps"] button')}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const river = async () => {
            await until(`!!${q('[data-testid="wg-view-river"] button')}`, 30000);
            await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
            await until(`!!${q('[data-testid="wg-river"] bx-river bx-batch-band')}`, 15000);
            await new Promise((done) => setTimeout(done, 700));
          };
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-graph"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-graph"] button')}.click()`);
          await until(`!!${deps}`, 15000);
          assert.equal(await evaluate(`${deps}.getAttribute('aria-checked')`), 'true', 'the Graph keeps its lines on');
          await river();
          assert.equal(await evaluate(`${deps}.disabled`), false, 'the switch works on the River');
          assert.equal(await evaluate(`${deps}.getAttribute('aria-checked')`), 'false', 'the switch shows them off');
          assert.equal(await evaluate(kinds), '["queue"]', 'only the lines from batch to batch');
          // The focus on a card draws its own lines, and only those.
          const card = `document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"]')`;
          await evaluate(`${card}.querySelector('button').focus()`);
          await until(`${kinds} === '["needs","queue"]'`, 15000);
          const ends = await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-wg-line[data-edge-kind="needs"]')].map((g) => g.dataset.line)`,
          );
          assert.ok(
            ends.every((/** @type {string} */ l) => l.split('->').includes('q1-b1')),
            ends.join(),
          );
          // A step in no batch shows what it needs in the same way.
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-river"] [data-pool-step]')].find((c) => /T8[12456]$/.test(c.dataset.poolStep)).focus()`,
          );
          await until(`${kinds} === '["needs","queue"]'`, 15000);
          await evaluate(`document.activeElement.blur()`);
          await until(`${kinds} === '["queue"]'`, 15000);
          await evaluate(`${deps}.click()`);
          await until(`${kinds} === '["needs","queue"]'`, 15000);
          await page('Page.reload');
          await river();
          await until(`${kinds} === '["needs","queue"]'`, 15000);
          assert.equal(await evaluate(`${deps}.getAttribute('aria-checked')`), 'true', 'the choice is kept');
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
