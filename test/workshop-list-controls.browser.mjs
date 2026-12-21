// @ts-check
// Owner 2026-12-14, two screenshots of the Workshop List in Select mode. B-395: a row's state word and title sit
// clear of its move and menu buttons. B-396: each pick checkbox sits inside its card. B-398: a card button's tooltip
// passes axe colour contrast, dark and light. B-399: an unticked pick checkbox is drawn in the page's mode. B-400: the same row
// checks on a touch screen (coarse pointer, 390 px). B-402: a tooltip stays inside the page. In Chrome (run `npm run build` first). Neutral invented data.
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

/** Whether two client rects overlap by more than a pixel. */
const OVERLAP = `((a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)`;
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [scheme, touch] of /** @type {const} */ ([
  ['dark', false],
  ['light', false],
  ['dark', true],
  ['light', true],
])) {
  test(
    `the List keeps its row controls inside the row and clear of its text, tooltips readable (${scheme}, ${touch ? 'touch' : 'desktop'})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-list-controls-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-list-controls-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const ids = Array.from({ length: 4 }, (_, i) => `alpha:F-0${30 + i}-T01`);
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: ids.map((id, i) => ({
          id,
          repo: 'alpha',
          stepId: id.split(':')[1],
          parent: id.split(':')[1].slice(0, 5),
          kind: 'step',
          title:
            i === 0
              ? 'An invented step whose title is long enough to reach the right end of a wide row. '.repeat(3)
              : `Invented step ${i}`,
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
          if (touch) {
            // B-400: a phone, with a coarse pointer, so Bricks grows its small icon buttons to 44 px.
            await page('Emulation.setDeviceMetricsOverride', {
              width: 390,
              height: 844,
              deviceScaleFactor: 2,
              mobile: true,
            });
            await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
          }
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-layout-list"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-layout-list"] button').click()`);
          await until(`document.querySelectorAll('.wg-node.wg-row').length === 4`, 10000);
          await evaluate(
            `document.querySelector('[data-testid="wg-pick-mode"] button, button[data-testid="wg-pick-mode"]').click()`,
          );
          await until(`document.querySelectorAll('[data-testid="wg-pick"]').length === 4`, 10000);
          // A picked step shows its number beside the checkbox: it must stay clear of the buttons too.
          await evaluate(`document.querySelector('[data-testid="wg-pick"] input').click()`);
          await until(`!!document.querySelector('[data-testid="wg-pick-n"]')`, 5000);

          const rows = await evaluate(`[...document.querySelectorAll('.wg-node.wg-row')].map((card) => {
          const stepId = card.dataset.nodeId.split(':')[1];
          const box = (e) => e && e.getBoundingClientRect();
          const move = box([...document.querySelectorAll('[data-testid="wg-move"]')].find((m) => m.getAttribute('aria-label').endsWith(' ' + stepId)));
          const pick = box([...document.querySelectorAll('[data-testid="wg-pick"]')].find((m) => m.querySelector('input').getAttribute('aria-label').endsWith(' ' + stepId)));
          const c = box(card);
          const inside = (b) => b.left >= c.left && b.right <= c.right && b.top >= c.top && b.bottom <= c.bottom;
          const words = [card.querySelector('.wg-row-state'), card.querySelector('.wg-node-title')].flatMap((e) => [...e.getClientRects()]);
          return {
            stepId,
            stateClear: !${OVERLAP}(box(card.querySelector('.wg-row-state')), move),
            textClear: words.every((w) => !${OVERLAP}(w, move) && !${OVERLAP}(w, pick)),
            pickClear: !${OVERLAP}(pick, move),
            moveInside: inside(move),
            pickInside: inside(pick),
          };
        })`);
          for (const r of rows) {
            assert.ok(r.stateClear, `B-395: ${r.stepId}'s state word is clear of its buttons`);
            assert.ok(r.textClear, `B-395: ${r.stepId}'s title is clear of its buttons and checkbox`);
            assert.ok(r.moveInside, `B-395: ${r.stepId}'s buttons are inside the row`);
            assert.ok(r.pickClear, `B-396: ${r.stepId}'s checkbox and number are clear of its buttons`);
            assert.ok(r.pickInside, `B-396: ${r.stepId}'s checkbox is inside the row`);
          }

          assert.equal(await evaluate(`matchMedia('(pointer: coarse)').matches`), touch, 'the pointer is as emulated');
          // B-399: an unticked checkbox is drawn in the page's mode (the native control follows color-scheme), so in
          // light mode it is a light box, not a dark filled square that reads as ticked.
          const pickScheme = await evaluate(
            `(() => { const i = [...document.querySelectorAll('[data-testid="wg-pick"] input')].find((x) => !x.checked); return getComputedStyle(i).colorScheme; })()`,
          );
          assert.equal(pickScheme, scheme, `B-399: an unticked checkbox is drawn ${scheme} in ${scheme} mode`);

          // B-398: a card's menu button and a toolbar button: each tooltip, shown on hover, reads against its background.
          await evaluate(AXE_SOURCE);
          for (const id of ['wg-menu', 'wg-expand-all']) {
            const at = await evaluate(
              `(() => { const b = document.querySelector('[data-testid="${id}"] button').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
            );
            // A touch screen has no hover: Bricks shows the tooltip on keyboard focus too. Since Bricks 0.39.0
            // (F-033-T39) focus by script shows nothing; a key-up on the focused button stands for keyboard focus.
            if (touch) {
              await evaluate(`document.querySelector('[data-testid="${id}"] button').focus()`);
              await page('Input.dispatchKeyEvent', {
                type: 'rawKeyDown',
                key: 'Shift',
                code: 'ShiftLeft',
                windowsVirtualKeyCode: 16,
              });
              await page('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'Shift',
                code: 'ShiftLeft',
                windowsVirtualKeyCode: 16,
              });
            } else await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
            const tip = `[data-testid="${id}"] [role="tooltip"]:not([hidden])`;
            await until(`!!document.querySelector('${tip}')`, 5000);
            assert.deepEqual(await evaluate(axeRun(tip)), NO_FINDINGS, `B-398: axe on ${id}'s tooltip`);
            // B-402: the tooltip stays inside the page, whatever its button's place.
            const box = await evaluate(
              `(() => { const r = document.querySelector('${tip}').getBoundingClientRect(); return { left: r.left, right: r.right, width: innerWidth }; })()`,
            );
            assert.ok(
              box.left >= 0 && box.right <= box.width,
              `B-402: ${id}'s tooltip is inside the page ${JSON.stringify(box)}`,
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
