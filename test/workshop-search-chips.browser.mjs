// @ts-check
// B-225 (owner 2026-12-05: "when i select search, it overlaps chips"): with the search box focused, its focus ring
// leaves the scope chips beside or below it whole and clickable: no chip box meets the focused box with its ring, and
// the point at each chip's centre is the chip. In Chrome (run `npm run build` first), on a wide window and the phone;
// Italian and English; axe clean. Neutral invented data.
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

const CHECK = `(() => {
  const input = document.querySelector('[data-testid="li-search"] input[role="combobox"]');
  input.focus();
  const css = getComputedStyle(input);
  const ring = (css.outlineStyle === 'none' ? 0 : parseFloat(css.outlineWidth) + Math.max(0, parseFloat(css.outlineOffset)))
    + Math.max(0, ...[...css.boxShadow.matchAll(/(-?[\\d.]+)px/g)].map((m) => Math.abs(parseFloat(m[1]))));
  const r = input.getBoundingClientRect();
  const box = { left: r.left - ring, right: r.right + ring, top: r.top - ring, bottom: r.bottom + ring };
  return [...document.querySelectorAll('[data-testid="li-search"] .chip')].flatMap((chip) => {
    const c = chip.getBoundingClientRect();
    const meets = c.left < box.right && c.right > box.left && c.top < box.bottom && c.bottom > box.top;
    const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
    return meets || !chip.contains(hit) ? [chip.dataset.testid + (meets ? ' meets the focused box' : ' is covered')] : [];
  });
})()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the focused search box leaves its scope chips whole (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-search-chips-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-search-chips-home-'));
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
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(
          `!!document.querySelector('[data-testid="li-search"] input[role="combobox"]') && !!document.querySelector('[data-testid="li-search"] .chip')`,
          30000,
        );
        assert.deepEqual(await evaluate(CHECK), [], 'wide window');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="li-search"]')), { violations: [], undecided: [] }, 'axe');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`matchMedia('(max-width: 640px)').matches`, 5000);
        assert.deepEqual(await evaluate(CHECK), [], 'phone');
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
