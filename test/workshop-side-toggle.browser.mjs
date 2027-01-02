// @ts-check
// F-164-T72 (owner 2026-12-05): "left panel hide show btn?": one button at the top of the side column hides it and the
// steps view takes the width; the same button, in place, brings it back; remembered on this device; aria-expanded and
// a name; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

test(
  'one button hides and shows the Workshop side column, remembered on this device',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-side-toggle-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-side-toggle-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const ids = Array.from({ length: 10 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: ids.map((id) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: 'F-001',
        kind: 'step',
        title: id.endsWith('T01')
          ? 'Invented step whose title is as long as a typical one, about eighty characters'
          : `Invented step ${id}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      workshopViews: () => ({ showDone: false, expanded: true }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 10`, 30000);
        const state = `(() => { const b = document.querySelector('[data-testid="wg-side-toggle"] button'); const g = document.querySelector('nerv-work-graph').getBoundingClientRect(); const side = document.querySelector('nerv-areas-panel'); return { expanded: b.getAttribute('aria-expanded'), name: b.getAttribute('aria-label') || b.textContent.trim(), left: Math.round(b.getBoundingClientRect().left), top: Math.round(b.getBoundingClientRect().top), graphWidth: Math.round(g.width), areas: !!side && side.getBoundingClientRect().width > 0 }; })()`;
        await until(`!!document.querySelector('[data-testid="wg-side-toggle"] button')`, 10000);
        const open = await evaluate(state);
        assert.equal(open.expanded, 'true');
        assert.equal(open.name, 'Hide the side column');
        assert.equal(open.areas, true);
        await evaluate(`document.querySelector('[data-testid="wg-side-toggle"] button').click()`);
        await until(
          `document.querySelector('[data-testid="wg-side-toggle"] button').getAttribute('aria-expanded') === 'false'`,
          5000,
        );
        const hidden = await evaluate(state);
        assert.equal(hidden.name, 'Show the side column');
        assert.equal(hidden.areas, false, 'the side column is hidden');
        assert.ok(
          hidden.graphWidth > open.graphWidth + 150,
          `the steps take the width: ${open.graphWidth} -> ${hidden.graphWidth}`,
        );
        assert.deepEqual([hidden.left, hidden.top], [open.left, open.top], 'the button stays in place');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the side column hidden');
        // Remembered on this device: a reload keeps it hidden; the same button brings it back.
        await page('Page.reload', {});
        await until(
          `document.querySelector('[data-testid="wg-side-toggle"] button')?.getAttribute('aria-expanded') === 'false'`,
          30000,
        );
        await evaluate(`document.querySelector('[data-testid="wg-side-toggle"] button').click()`);
        await until(
          `document.querySelector('[data-testid="wg-side-toggle"] button').getAttribute('aria-expanded') === 'true'`,
          5000,
        );
        assert.equal((await evaluate(state)).areas, true);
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
