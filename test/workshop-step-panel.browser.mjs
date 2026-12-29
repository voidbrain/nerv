// @ts-check
// B-237 (owner 2026-12-05, a screenshot of the step panel: "details panel scrolls. adapt text to panel and make it
// resizable. reopen on default size"): the step panel never scrolls sideways, shows the record rendered and refs as
// project icon, name and ID, and resizes by its leading edge (pointer and keys), back to its default width on reopen.
// In Chrome (run `npm run build` first); Italian and English; axe clean; phone keeps the full-screen panel. Neutral
// invented data.
// F-178-T04 (owner choice A in F-208-T02, 2026-12-11): the panel is Bricks' side sheet on the right, full height,
// resized by its leading edge; it replaced the bottom sheet these checks measured before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { renderMarkdown } from '../src/coding-job-view.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

// The step in an open PR is a striped card; its text contrast on both stripes is measured in workshop-verify.
const AXE_ROWS = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card, measured in workshop-verify.browser.mjs',
  // over the page the fixed panel covers, axe cannot tell the title's background; textContrast measures it below
  '#wg-panel-title': 'measured with textContrast in this test',
});
const NO_FINDINGS = { violations: [], undecided: [] };

const RECORD = [
  '### F-001',
  '',
  '| | |',
  '|---|---|',
  '| **Issue** | A long invented description of the problem that fills several lines in the value column beside the short label column, so the browser lays out the table across the narrow details panel. |',
  '| **Reproduce** | Open the Workshop step panel at 1440 px and on a 390 px phone and read the record table under the step fields. |',
  '| **Check** | The label column stays readable on one line and never squeezes into one letter per line while the value column wraps cleanly without sideways scroll. |',
  '',
  '| Field | Value |',
  '|---|---|',
  '| Path | docs/a/very/long/path/that/keeps/going/without/any/space/to/break/it/invented-file-name-for-the-test.md |',
  '',
  'First line<br />second line',
].join('\n');

for (const [language, handleName, closeLabel] of /** @type {const} */ ([
  ['en', /Resize the panel/, 'Close detail'],
  ['it', /Ridimensiona il pannello/, 'Chiudi dettaglio'],
])) {
  test(
    `the step panel opens as a resizable side sheet with X close and outside click (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-step-panel-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-step-panel-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, extra = {}) => ({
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
        ...extra,
      });
      const mediumTitle = 'A realistic lineage step title that fits cleanly across the full-width bottom sheet';
      const hugeTitle =
        'An extraordinarily long invented lineage step title '.repeat(4) +
        'that truly overflows even a full-width sheet';
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', { title: mediumTitle }),
          step('alpha:F-001-T02', { title: hugeTitle }),
          step('beta:F-010-T01', {
            title: 'A_title_with_one_very_long_word_that_never_has_a_space_to_wrap_at_in_the_invented_panel_text',
            dependsOn: ['alpha:F-001-T01', 'alpha:F-001-T02'],
          }),
        ],
        edges: [
          { from: 'alpha:F-001-T01', to: 'beta:F-010-T01', crossRepo: true },
          { from: 'alpha:F-001-T02', to: 'beta:F-010-T01', crossRepo: true },
        ],
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'beta', emoji: '🧱', label: 'Beta' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: () => ({ state: 'ready', html: renderMarkdown(RECORD), truncated: false, ownerLink: null }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('[data-testid="wg-detail"]')`;
      const sheet = `${panel}.closest('dialog')`;
      const open = `document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]').click()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]')`, 30000);
          await evaluate(open);
          await until(`!!document.querySelector('[data-testid="wg-doc-body"] table')`, 10000);

          // Text fits: nothing scrolls sideways; the record reads as a table, no raw pipes or tags.
          assert.equal(await evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth`), true, 'no sideways scroll');
          assert.doesNotMatch(
            await evaluate(`document.querySelector('[data-testid="wg-doc-body"]').textContent`),
            /\||<br/,
          );
          // Record table label cells stay readable on one line (never squeezed to 1 letter per line).
          const labelCheck = `(() => {
          const cells = [...document.querySelectorAll('[data-testid="wg-doc-body"] table tbody tr > td:first-child')];
          return cells.map((c) => {
            const range = document.createRange();
            range.selectNodeContents(c);
            const r = range.getBoundingClientRect();
            return { text: c.textContent.trim(), width: Math.round(r.width), height: Math.round(r.height) };
          });
        })()`;
          const desktopLabels = await evaluate(labelCheck);
          assert.ok(desktopLabels.length >= 4, 'label cells rendered');
          for (const cell of desktopLabels) {
            assert.ok(
              cell.height <= 26,
              `desktop label cell "${cell.text}" wrapped vertically (${cell.width}x${cell.height})`,
            );
          }
          // Refs as project icon, name and ID, never the repository slug.
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-dep"]').textContent.replace(/\\s+/g, ' ').trim().split(' ').slice(0, 2).join(' ')`,
            ),
            '🚦 Alpha:F-001-T01',
          );

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE_ROWS), NO_FINDINGS, 'axe on the panel');
          assert.deepEqual(await evaluate(textContrast('#wg-panel-title')), [], 'the panel title contrast');

          // Side sheet geometry: docked to the right, full height, narrower than the window.
          const geom = await evaluate(`(() => {
          const r = ${sheet}.getBoundingClientRect();
          return {
            width: Math.round(r.width),
            top: Math.round(r.top),
            right: Math.round(r.right),
            bottom: Math.round(r.bottom),
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        })()`);
          assert.ok(geom.width < geom.vw && geom.width >= 280, `side sheet beside the graph (${JSON.stringify(geom)})`);
          assert.ok(Math.abs(geom.right - geom.vw) <= 2, `side sheet docked right (${JSON.stringify(geom)})`);
          assert.ok(
            geom.top <= 2 && Math.abs(geom.bottom - geom.vh) <= 2,
            `side sheet full height (${JSON.stringify(geom)})`,
          );

          // Owner 2026-12-16 ("room"): the page sits beside the open sheet: the top bar, the counts and the graph end
          // left of the sheet's leading edge, so nothing is under it; the room follows the sheet's resize (below).
          const beside = `(() => {
          const left = ${sheet}.getBoundingClientRect().left;
          return ['nerv-page-header', '[data-testid="wg-bar"]', '[data-testid="wg-counts"]', '.wg-counts > span', '.wg-view']
            .map((q) => [q, document.querySelector(q)])
            .filter(([q, el]) => !el || el.getBoundingClientRect().right > left + 0.5)
            .map(([q, el]) => q + (el ? ' ends at ' + Math.round(el.getBoundingClientRect().right) : ' missing') + ', sheet at ' + Math.round(left));
        })()`;
          await until(`${beside}.length === 0`, 5000).catch(() => undefined);
          assert.deepEqual(await evaluate(beside), [], 'the page sits beside the open sheet');

          // Close button is an X icon at the top right of the header, never wrapping onto a second line.
          const closeInfo = await evaluate(`(() => {
          const btn = document.querySelector('[data-testid="wg-panel-close"]');
          const id = document.querySelector('[data-testid="wg-copy-id"]');
          const head = document.querySelector('[data-testid="wg-detail-head"]');
          const br = btn.getBoundingClientRect();
          const ir = id.getBoundingClientRect();
          const hr = head.getBoundingClientRect();
          return {
            text: btn.textContent.trim(),
            ariaLabel: btn.getAttribute('aria-label'),
            rightGap: Math.round(hr.right - br.right),
            sameRow: Math.abs(br.top - ir.top) <= 10,
          };
        })()`);
          assert.equal(closeInfo.text, '×', 'close button shows X');
          assert.equal(closeInfo.ariaLabel, closeLabel, 'close button has accessible label');
          assert.ok(closeInfo.rightGap <= 20, `close button sits at top right (${JSON.stringify(closeInfo)})`);
          assert.equal(closeInfo.sameRow, true, `close button stays on top row (${JSON.stringify(closeInfo)})`);

          // Resizable by its leading edge: a named, focusable vertical handle; Left arrow and a drag to the left widen it; reopening restores the default width.
          const width = `Math.round(${sheet}.getBoundingClientRect().width)`;
          const start = await evaluate(width);
          const handle = `${sheet}.querySelector('[role="separator"]')`;
          assert.equal(await evaluate(`${handle}.getAttribute('aria-orientation')`), 'vertical');
          assert.match(await evaluate(`${handle}.getAttribute('aria-label')`), handleName);
          await evaluate(`${handle}.focus()`);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'ArrowLeft',
            code: 'ArrowLeft',
            windowsVirtualKeyCode: 37,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'ArrowLeft',
            code: 'ArrowLeft',
            windowsVirtualKeyCode: 37,
          });
          await until(`${width} > ${start}`, 5000);
          const keyed = await evaluate(width);
          const box = await evaluate(
            `(() => { const r = ${handle}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
          );
          await page('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: box.x,
            y: box.y,
            button: 'left',
            clickCount: 1,
          });
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x - 120, y: box.y, button: 'left' });
          await page('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: box.x - 120,
            y: box.y,
            button: 'left',
            clickCount: 1,
          });
          await until(`${width} >= ${keyed + 100}`, 5000);
          await until(`${beside}.length === 0`, 5000).catch(() => undefined);
          assert.deepEqual(await evaluate(beside), [], 'the page stays beside the widened sheet');
          assert.equal(
            await evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth`),
            true,
            'no sideways scroll when tall',
          );

          // Clicking outside the sheet closes it and returns focus to the opener step.
          await evaluate(`document.querySelector('h1, h2, .wg-bar, header')?.click()`);
          await until(`!${panel}`, 5000);
          assert.equal(
            await evaluate(`document.activeElement?.dataset?.nodeId`),
            'beta:F-010-T01',
            'outside click returns focus to opener',
          );

          // Reopening restores default height; Escape closes and returns focus to opener.
          await evaluate(open);
          await until(`!!${panel}`, 5000);
          assert.equal(await evaluate(width), start, 'reopens at the default width');
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await until(`!${panel}`, 5000);
          assert.equal(
            await evaluate(`document.activeElement?.dataset?.nodeId`),
            'beta:F-010-T01',
            'Escape returns focus to opener',
          );

          // Reopen and verify phone keeps the full-screen panel, still without sideways scroll.
          await evaluate(open);
          await until(`!!${panel}`, 5000);
          const height = `Math.round(${sheet}.getBoundingClientRect().height)`;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`${width} === 390 && ${height} === 844`, 10000);
          assert.equal(
            await evaluate(`getComputedStyle(document.querySelector('nerv-dashboard')).marginRight`),
            '0px',
            'below 480 px the sheet is full screen and the page keeps its width',
          );
          assert.equal(
            await evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth`),
            true,
            'no sideways scroll on the phone',
          );
          const phoneLabels = await evaluate(labelCheck);
          for (const cell of phoneLabels) {
            assert.ok(
              cell.height <= 26,
              `phone label cell "${cell.text}" wrapped vertically (${cell.width}x${cell.height})`,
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

const LONG_RECORD = [
  RECORD,
  '',
  ...Array.from(
    { length: 24 },
    (_, i) =>
      `Paragraph ${i + 1}: invented detail text so the step panel overflows vertically and scrolls to verify the sticky header.`,
  ),
].join('\n');

for (const [language, copiedWord] of /** @type {const} */ ([
  ['en', 'Copied'],
  ['it', 'Copiato'],
])) {
  test(
    `the step panel top bar shows the project icon, copies the ID and stays visible on scroll (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-step-panel-head-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-step-panel-head-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          {
            id: 'beta:F-010-T01',
            repo: 'beta',
            stepId: 'F-010-T01',
            parent: 'F-010',
            kind: 'step',
            title: 'Invented step for header test',
            state: 'locked',
            areas: ['core'],
            area: 'core',
            remainingHours: 2,
            dependsOn: [],
          },
        ],
        edges: [],
        repos: [{ id: 'beta', emoji: '🧱', label: 'Beta' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: () => ({
          state: 'ready',
          html: renderMarkdown(LONG_RECORD),
          truncated: false,
          ownerLink: null,
        }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]')`, 30000);
          await evaluate(`document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-doc-body"] table')`, 10000);

          // Project icon precedes the step ID inside the copy button.
          const idText = await evaluate(
            `document.querySelector('[data-testid="wg-copy-id"]').textContent.replace(/\\s+/g, ' ').trim()`,
          );
          assert.equal(idText, '🧱beta:F-010-T01');

          // Clicking the ID copies the plain ID (without emoji) and announces Copied/Copiato.
          await evaluate(`(() => {
          window.__copied = [];
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
          });
          document.querySelector('[data-testid="wg-copy-id"]').click();
        })()`);
          await until(
            `document.querySelector('[data-testid="wg-copied"]').textContent.trim() === ${JSON.stringify(copiedWord)}`,
            5000,
          );
          assert.deepEqual(await evaluate(`window.__copied`), ['beta:F-010-T01']);

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE_ROWS), NO_FINDINGS, 'axe on step panel');

          // Scrolling the details panel keeps the top bar and X close pinned at the top right.
          const sticky = await evaluate(`(() => {
          // The sheet scrolls (F-178-T04: Bricks' side sheet), so the scroller is the panel's nearest scrolling box.
          let panel = document.querySelector('[data-testid="wg-detail"]');
          while (panel && panel.scrollHeight <= panel.clientHeight) panel = panel.parentElement;
          panel.scrollTop = 400;
          const pr = panel.getBoundingClientRect();
          const hr = document.querySelector('[data-testid="wg-detail-head"]').getBoundingClientRect();
          const cr = document.querySelector('[data-testid="wg-panel-close"]').getBoundingClientRect();
          return {
            scrollTop: panel.scrollTop,
            panelTop: Math.round(pr.top),
            headTop: Math.round(hr.top),
            headHeight: Math.round(hr.height),
            closeRightGap: Math.round(hr.right - cr.right),
            closeTopGap: Math.round(cr.top - hr.top),
          };
        })()`);
          assert.ok(sticky.scrollTop > 100, `panel scrolled (${sticky.scrollTop})`);
          assert.ok(
            Math.abs(sticky.headTop - sticky.panelTop) <= 2,
            `header stayed pinned at top (${JSON.stringify(sticky)})`,
          );
          assert.ok(sticky.headHeight >= 24, 'header visible');
          assert.ok(
            sticky.closeRightGap <= 20 && sticky.closeTopGap <= 20,
            `X stayed top right (${JSON.stringify(sticky)})`,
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
    },
  );
}
