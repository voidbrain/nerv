// @ts-check
// F-164-T19: hovering or focusing a card in Chrome (run `npm run build` first) lights the lines to and from its
// connected cards, blockers and blocked in two styles with a text tag each ("needed", "waits"), never colour alone;
// the other lines dim. Axe clean while highlighted. Neutral invented data.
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

test('hover lights the connected lines: needed and waits, tagged in words', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-highlight-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-highlight-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const step = (id, dependsOn = []) => ({
    id,
    repo: 'alpha',
    stepId: id.split(':')[1],
    parent: id.split(':')[1].slice(0, 5),
    kind: 'step',
    title: `Invented step ${id}`,
    state: dependsOn.length ? 'locked' : 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: 2,
    dependsOn,
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01'),
      step('alpha:F-001-T02', ['alpha:F-001-T01']),
      step('alpha:F-001-T03', ['alpha:F-001-T02']),
      step('alpha:F-002-T01'),
    ],
    edges: [
      { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
      { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', crossRepo: false },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
  });
  const token = 'h'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
  const tag = (id) => `${card(id)}.querySelector('[data-testid="wg-role"]')?.textContent.trim() ?? ''`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
      await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
      await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
      await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
      await until(`!!${card('alpha:F-001-T02')}`, 10000);
      // Nothing focused: no tags, no highlight count.
      assert.equal(await evaluate(tag('alpha:F-001-T01')), '');
      assert.equal(await evaluate(`document.querySelector('[data-testid="wg-stage"]').dataset.highlight ?? ''`), '');

      // Hover the middle step: its prerequisite is tagged "needed", its dependent "waits"; the lines follow.
      await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseenter'))`);
      await until(`${tag('alpha:F-001-T01')} === 'needed'`, 5000);
      assert.equal(await evaluate(tag('alpha:F-001-T03')), 'waits');
      assert.equal(await evaluate(tag('alpha:F-001-T02')), '');
      assert.equal(await evaluate(tag('alpha:F-002-T01')), '');
      assert.ok(await evaluate(`${card('alpha:F-001-T01')}.classList.contains('needs')`));
      assert.ok(await evaluate(`${card('alpha:F-001-T03')}.classList.contains('waits')`));
      assert.match(
        await evaluate(`document.querySelector('[data-testid="wg-stage"]').dataset.highlight`),
        /^1 needs · 1 waits · [12] order$/,
      );
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe while highlighted');

      // Keyboard focus does the same; leaving clears it.
      await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseleave'))`);
      await until(`${tag('alpha:F-001-T01')} === ''`, 5000);
      await evaluate(`${card('alpha:F-001-T03')}.focus()`);
      await until(`${tag('alpha:F-001-T01')} === 'needed'`, 5000);
      assert.equal(await evaluate(tag('alpha:F-001-T02')), 'needed');

      // B-634: a tag covers no word of its own card or of another one, in each view of cards, on the Mac and the phone.
      const covered = `(() => {
        const box = (e) => e.getBoundingClientRect();
        const words = [...document.querySelectorAll('.wg-node-box')].flatMap((c) =>
          [...c.querySelectorAll('.wg-node-meta, .wg-node-id, .wg-node-title, .wg-rank, .wg-node-time')].filter((e) => box(e).width));
        return [...document.querySelectorAll('.wg-node-box [data-testid="wg-role"]')].flatMap((tag) => {
          const t = box(tag);
          return words
            .filter((w) => { const r = box(w); return r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top; })
            .map((w) => tag.closest('[data-node-id]').dataset.nodeId + ' over ' + w.className + ' of ' + w.closest('[data-node-id]').dataset.nodeId);
        });
      })()`;
      // The chat's button, round in a square place, floats over whatever is scrolled under it, so it does not count.
      const hidden = `[...document.querySelectorAll('.wg-node-box [data-testid="wg-role"]')].flatMap((tag) => {
        tag.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r = tag.getBoundingClientRect();
        return [[r.left + 4, r.top + 2], [r.right - 4, r.top + 2], [r.left + 4, r.bottom - 2], [r.right - 4, r.bottom - 2]]
          .map(([x, y]) => [x, y, document.elementFromPoint(x, y)])
          .filter(([, , top]) => top !== tag && !top?.closest('bx-chat-popover'))
          .map(([x, y, top]) => tag.closest('[data-node-id]').dataset.nodeId + ' at ' + Math.round(x) + ',' + Math.round(y) + ' under ' + (top?.outerHTML.slice(0, 80) ?? 'nothing'));
      })`;
      for (const [width, height] of [
        [1440, 1000],
        [390, 844],
      ]) {
        await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
        for (const view of ['wg-view-graph', 'wg-layout-matrix', 'wg-layout-list']) {
          await evaluate(`document.querySelector('[data-testid="${view}"] button').click()`);
          await until(`!!${card('alpha:F-001-T02')}`, 10000);
          await evaluate(`${card('alpha:F-001-T02')}.focus()`);
          await until(`(${tag('alpha:F-001-T01')}) === 'needed' && (${tag('alpha:F-001-T03')}) === 'waits'`, 5000);
          assert.deepEqual(await evaluate(covered), [], `${view} at ${width} px`);
          assert.deepEqual(await evaluate(hidden), [], `every tag shows whole: ${view} at ${width} px`);
        }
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
