// @ts-check
// F-164-T84 (owner 2026-12-06; rule from the Coordinator the same day): the treemap's boxes are filled, not striped.
// The top level is always filled with each project's colour, NERV purple (F-164-T85); inside a project each box takes
// its area's own colour, the one the Areas panel shows. Text keeps its contrast (axe). In Chrome (run `npm run build`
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const mode of /** @type {const} */ (['dark', 'light'])) {
  test(
    `treemap boxes are filled: projects in their colour, areas in the Areas panel's (${mode})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-tmfill-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-tmfill-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, area, extra = {}) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: [area],
        area,
        remainingHours: 2,
        dependsOn: [],
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('beta:F-010-T01', 'wiring', { remainingHours: 4 }),
          step('nerv:F-001-T01', 'core'),
          step('nerv:F-002-T01', 'docs'),
        ],
        edges: [],
        repos: [
          { id: 'beta', emoji: null, label: 'Beta' },
          { id: 'nerv', emoji: null, label: 'NERV' },
        ],
      });
      const area = (repo, id, rank) => ({
        rank,
        ref: `${repo}:${id}`,
        repo,
        id,
        title: id,
        known: true,
        done: 0,
        open: 1,
        hoursLeft: 2,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({
          state: 'ready',
          problems: [],
          areas: [area('nerv', 'core', 1), area('nerv', 'docs', 2), area('beta', 'wiring', 3)],
        }),
      });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const heads = (kind) => `[...document.querySelectorAll('[data-testid="wg-head-${kind}"]')]`;
      // A box's fill, and whether it differs from the panel behind it.
      const fills = (kind) =>
        `${heads(kind)}.map((h) => [h.dataset.key, h.style.getPropertyValue('--wg-tm-colour'), getComputedStyle(h).backgroundColor])`;
      const panel = `getComputedStyle(document.querySelector('[data-testid="wg-svg-wrap"]')).backgroundColor`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-layout-treemap"] button')`, 30000);
          // The workspace mode is kept in this browser; a reload keeps the session.
          await evaluate(
            `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ mode: ${JSON.stringify(mode)} }))`,
          );
          await page('Page.reload', {});
          await until(`!!document.querySelector('[data-testid="wg-layout-treemap"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-layout-treemap"] button').click()`);
          await until(`${heads('project')}.length === 2`, 10000);
          await until(
            `!!document.querySelector('bx-button.area[data-area="nerv:docs"] [data-testid="wg-area-swatch"]')`,
            10000,
          );

          // The top level: each project filled with its colour; NERV is orange (owner 2026-12-06).
          const top = await evaluate(fills('project'));
          const behind = await evaluate(panel);
          assert.deepEqual(
            top.map(([key, colour]) => [key, colour]),
            [
              ['beta', top[0][1]],
              ['nerv', 'var(--orange)'],
            ],
          );
          assert.ok(top[0][1] && top[0][1] !== 'var(--orange)', 'Beta has a colour of its own');
          for (const [key, , bg] of top) assert.notEqual(bg, behind, `${key} is filled`);
          // Labels sit at the bottom-left as a compact pill, never a full-width band across the top.
          const labels = await evaluate(
            `${heads('project')}.map((h) => {
              const box = h.getBoundingClientRect();
              const label = h.querySelector('.wg-head-text').getBoundingClientRect();
              return {
                key: h.dataset.key,
                boxWidth: Math.round(box.width),
                labelWidth: Math.round(label.width),
                topGap: Math.round(label.top - box.top),
                bottomGap: Math.round(box.bottom - label.bottom),
                leftGap: Math.round(label.left - box.left),
              };
            })`,
          );
          for (const l of labels) {
            assert.ok(l.bottomGap <= 10, `${l.key} label sits near bottom edge (${JSON.stringify(l)})`);
            assert.ok(l.topGap > l.bottomGap, `${l.key} label is at bottom, not top (${JSON.stringify(l)})`);
            assert.ok(l.leftGap <= 10, `${l.key} label sits at left edge (${JSON.stringify(l)})`);
            assert.ok(
              l.labelWidth < l.boxWidth * 0.6,
              `${l.key} label is compact, not full-width (${JSON.stringify(l)})`,
            );
          }
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the filled projects');

          // Size by Hours (the default: Beta's 4 h outweigh NERV's 2 + 2) or Steps (NERV's two outweigh Beta's one).
          const share = `(() => { const size = (k) => ${heads('project')}.filter((h) => h.dataset.key === k).map((h) => h.offsetWidth * h.offsetHeight)[0]; return size('nerv') / size('beta'); })()`;
          assert.equal(await evaluate(`document.querySelector('[data-testid="wg-tm-size"]').value`), 'hours');
          assert.ok((await evaluate(share)) < 1.2, 'by hours NERV is about as large as Beta');
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="wg-tm-size"]'); s.value = 'steps'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${share} > 1.5`, 5000);
          assert.equal(JSON.parse(await evaluate(`localStorage.getItem('nerv.workshop.layout')`)).size, 'steps');

          // Inside NERV: each area box in its own colour, the Areas panel's swatch.
          await evaluate(`${heads('project')}.find((h) => h.dataset.key === 'nerv').click()`);
          await until(`${heads('area')}.length === 2`, 10000);
          const inside = await evaluate(fills('area'));
          const swatch = (ref) =>
            `document.querySelector('bx-button.area[data-area="${ref}"] [data-testid="wg-area-swatch"]').style.background`;
          assert.deepEqual(
            inside.map(([key, colour]) => [key, colour]),
            [
              ['nerv:core', await evaluate(swatch('nerv:core'))],
              ['nerv:docs', await evaluate(swatch('nerv:docs'))],
            ],
          );
          assert.notEqual(inside[0][2], inside[1][2], 'two areas, two fills');
          for (const [key, , bg] of inside) assert.notEqual(bg, behind, `${key} is filled`);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the filled areas');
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
