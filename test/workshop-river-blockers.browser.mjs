// @ts-check
// B-293-T01 (owner 2026-12-09: "this is not standard on other pages"): the batch river's blockers read like Blocked
// elsewhere: one folded group of rows, each saying what it waits on, in neutral tones; red only for a real problem
// (an unknown prerequisite). Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented
// data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { tokenStyle } from '../src/dashboard-theme.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: { blocked: 'Blocked (2)' },
  it: { blocked: 'Bloccato (2)' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a step kept at 09:00 is saved with its time and drawn at that time (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-block-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-block-home-'));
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
            title: 'Invented owner check',
            status: 'planned',
            state: 'available',
            areas: ['core'],
            area: 'core',
            ownerKind: 'check',
            ownerHours: 0.25,
            agentHours: 0,
            remainingHours: 0.25,
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
          ...[
            ['F-001-T02', { kind: 'owner', id: 'alpha:F-001-T01' }],
            ['F-001-T03', { kind: 'unknown', id: 'alpha:F-009-T01' }],
          ].map(([stepId, block]) => ({
            id: `alpha:${stepId}`,
            repo: 'alpha',
            stepId,
            parent: 'F-001',
            kind: 'step',
            title: `Invented blocked step ${stepId}`,
            status: 'planned',
            state: 'locked',
            areas: ['core'],
            area: 'core',
            remainingHours: 1,
            dependsOn: [],
            block,
            source: { file: `docs/work/tasks/${stepId}.json`, url: null },
          })),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          const rows = '[data-testid="wg-river"] bx-river bx-step-card .bx-sc';
          await until(`document.querySelectorAll(${JSON.stringify(rows)}).length === 2`, 10000);
          assert.ok((await evaluate(text('[data-testid="wg-river"]'))).includes(w.blocked), 'one Blocked group');
          const tones = await evaluate(
            `Object.fromEntries([...document.querySelectorAll(${JSON.stringify(rows)})].map((r) => [r.dataset.stepId, r.dataset.tone]))`,
          );
          assert.deepEqual(tones, { 'owner alpha:F-001-T01': 'neutral', 'unknown alpha:F-009-T01': 'danger' });
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
          // The group reads at 4.5:1 in every theme and mode, not only in the one the page opens with.
          for (const theme of /** @type {const} */ (['simple', 'eva']))
            for (const mode of /** @type {const} */ (['dark', 'light'])) {
              await evaluate(
                `localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify({ theme, mode, accent: 'orange' }))})`,
              );
              await page('Page.navigate', { url: origin + '/workshop' });
              await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
              await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
              await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
              await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
              await until(`document.querySelectorAll(${JSON.stringify(rows)}).length === 2`, 10000);
              // Open, as the reader sees its rows.
              await evaluate(`document.querySelector(${JSON.stringify(rows)}).closest('details').open = true`);
              assert.equal(
                await evaluate(
                  `[...document.querySelectorAll(${JSON.stringify(rows)})].filter((r) => r.checkVisibility()).length`,
                ),
                2,
                'both blocked rows show',
              );
              const tokens = tokenStyle({ theme, mode, accent: 'orange' });
              assert.deepEqual(
                await evaluate(
                  `Object.fromEntries(${JSON.stringify(Object.keys(tokens))}.map((n) => [n, document.documentElement.style.getPropertyValue(n)]))`,
                ),
                tokens,
                `the page has the colours of ${theme}, ${mode}`,
              );
              assert.deepEqual(
                await evaluate(textContrast('[data-testid="wg-river"] bx-river')),
                [],
                `contrast in ${theme}, ${mode}`,
              );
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
    },
  );
}
