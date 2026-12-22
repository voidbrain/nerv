// @ts-check
// F-164-T99: a card's menu (Bricks bx-menu) on the Graph and Tree: its ⋯ button, a right click, the Menu key, Shift+F10
// and a long touch each open it with Select, Prioritise this, Pin to Now, Add to new queue and Park; focus moves into it and back, Escape
// closes it, and each item acts (Select picks the step in Select mode, the other two save the positions draft). In
// Chrome (run `npm run build` first), Italian and English, axe clean, at 390 px. Neutral invented data with the fake
// coordinator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parsePositionsRequest } from '../src/workshop-positions.ts';
import { proposePositionsFromOrigin, showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`;
const card = (id) => `[data-node-id="${id}"]`;

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      menu: 'Actions for F-001-T01',
      // F-185-T28 (requirement changed: Suggest runner reads its evidence when the menu opens; none here).
      items: [
        'Select',
        'Prioritise this',
        'Pin',
        'Add to new queue',
        'Park',
        'Runner ▸',
        'Suggest runner · No Gauntlet runs yet',
        'Run the coding pack ↗',
      ],
      deselect: 'Deselect',
      unpark: 'Unpark',
    },
  ],
  [
    'it',
    {
      menu: 'Azioni per F-001-T01',
      items: [
        'Seleziona',
        'Dai priorità a questo',
        'Fissa',
        'Aggiungi a una nuova coda',
        'Parcheggia',
        'Esecutore ▸',
        'Proponi esecutore · Ancora nessuna prova Gauntlet',
        'Esegui il pack coding ↗',
      ],
      deselect: 'Deseleziona',
      unpark: 'Togli dal parcheggio',
    },
  ],
])) {
  test(
    `a card menu opens from its button, a right click, the keys and a long press (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-cardmenu-web-'));
      const fake = makeFakeCoordinator();
      const home = writeSolutionHome(fake.root, fake.checkout);
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, area) => ({
        id,
        repo: 'alpha',
        parent: id.slice(6, 11),
        stepId: id.slice(6),
        kind: 'step',
        state: 'available',
        areas: [area],
        area,
        dependsOn: [],
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step('alpha:F-001-T01', 'core'), step('alpha:F-001-T02', 'core'), step('alpha:F-002-T01', 'docs')],
        edges: [],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
        proposePositions: (input) =>
          proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
        suggestRunners: async () => ({ ok: false, message: 'No Gauntlet runs yet on the coding pack.', noRuns: true }),
        act: (action) => {
          const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
          return store.runAction(sortieId, {
            tool: action.tool,
            args: action.args,
            stage: action.stage ?? 'production',
          });
        },
      });
      const token = 'q'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.positions ?? null)`;
      const menu = `document.querySelector('[role="menu"]')`;
      const items = `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
      const item = (n) => `document.querySelectorAll('[role="menu"] [role="menuitem"]')[${n}]`;
      const inMenu = `document.activeElement?.getAttribute('role') === 'menuitem'`;
      // F-185-T28: Suggest runner's item changes when its answer comes (B-548: in the open menu, which bx-menu places
      // again), so a click or key waits for the settled item, not only for the open menu.
      const settled = `${items}.includes(${JSON.stringify(words.items[6])})`;
      const open = `!!${menu} && ${inMenu} && ${settled}`;
      const key = (target, k, shift = false) =>
        `${target}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, shiftKey: ${shift}, bubbles: true, cancelable: true }))`;
      const node = (id) => `document.querySelector('nerv-work-graph ${card(id)}')`;
      const more = (id) =>
        `document.querySelector('[data-testid="wg-menu"] button[aria-label$=${JSON.stringify(id.slice(6))}]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await evaluate(click('[data-testid="wg-view-graph"]'));
          await until(`!!${more('alpha:F-001-T01')}`, 30000);

          // The ⋯ button: the menu opens with the three items, focus moves in; Escape closes it and focus comes back.
          await evaluate(`${more('alpha:F-001-T01')}.focus(); ${more('alpha:F-001-T01')}.click()`);
          await until(open, 10000);
          assert.equal(await evaluate(`${menu}.getAttribute('aria-label')`), words.menu);
          await until(`${items}.length === ${words.items.length}`, 10000);
          assert.deepEqual(await evaluate(items), words.items);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the menu open');
          await evaluate(key('document.activeElement', 'Escape'));
          await until(`!${menu}`, 5000);
          assert.equal(
            await evaluate(`document.activeElement === ${more('alpha:F-001-T01')}`),
            true,
            'focus back on ⋯',
          );

          // B-548: a key pressed in the moment Suggest runner's answer arrives counts, before the menu draws it: Escape
          // closes the menu for good, and an arrow's move stays where it is.
          const keyAsAnswerArrives = async (k) => {
            await evaluate(`(() => {
              const json = Response.prototype.json;
              window.answered = 0;
              Response.prototype.json = async function () {
                const value = await json.call(this);
                if (this.url.endsWith('/live-index/runners/suggest')) {
                  Response.prototype.json = json;
                  setTimeout(() => { ${key('document.activeElement', k)}; window.answered = performance.now(); });
                }
                return value;
              };
            })()`);
            await evaluate(`${more('alpha:F-001-T01')}.click()`);
            await until(`window.answered && performance.now() - window.answered > 500`, 10000);
          };
          await keyAsAnswerArrives('Escape');
          assert.equal(await evaluate(`!!${menu}`), false, 'Escape closed the menu, and it stays closed');
          await keyAsAnswerArrives('ArrowDown');
          assert.equal(await evaluate(settled), true, 'the answer is shown');
          assert.equal(
            await evaluate(`document.activeElement === ${item(1)}`),
            true,
            'the arrow moved to the second item',
          );
          await evaluate(key('document.activeElement', 'Escape'));
          await until(`!${menu}`, 5000);

          // A right click opens it at the pointer; Pin to Now saves the draft.
          await evaluate(
            `${node('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`,
          );
          await until(open, 10000);
          await evaluate(`${item(2)}.click()`);
          await until(`!${menu}`, 5000);
          await until(`${draft}.then((p) => p?.now.join() === 'alpha:F-001-T02')`, 10000);

          // The Menu key on a focused card; Prioritise this puts the step first in Now.
          await evaluate(`${node('alpha:F-002-T01')}.focus()`);
          await evaluate(key(node('alpha:F-002-T01'), 'ContextMenu'));
          await until(open, 10000);
          await evaluate(`${item(1)}.click()`);
          await until(`${draft}.then((p) => p?.now[0] === 'alpha:F-002-T01')`, 10000);
          assert.equal(
            await evaluate(`document.activeElement === ${node('alpha:F-002-T01')}`),
            true,
            'focus back on the card',
          );

          // F-185-T02 (requirement changed: the menu also queues and parks): Add to new queue puts the step in queue 1;
          // Park takes it out of the queue and Now, and its menu then offers only Select and Unpark.
          await evaluate(`${more('alpha:F-002-T01')}.click()`);
          await until(open, 10000);
          await evaluate(`${item(3)}.click()`);
          await until(`${draft}.then((p) => p?.queues?.[0]?.join() === 'alpha:F-002-T01')`, 10000);
          await evaluate(`${more('alpha:F-002-T01')}.click()`);
          await until(open, 10000);
          await evaluate(`${item(4)}.click()`);
          await until(
            `${draft}.then((p) => p?.parked?.join() === 'alpha:F-002-T01' && !p.queues.length && !p.now.includes('alpha:F-002-T01'))`,
            10000,
          );
          await evaluate(`${more('alpha:F-002-T01')}.click()`);
          await until(open, 10000);
          // F-185-T03 (requirement changed: the menu also sets a runner, parked steps included).
          await until(`${items}.length === ${words.items.length - 3}`, 10000);
          assert.deepEqual(await evaluate(items), [words.items[0], words.unpark, ...words.items.slice(5)]);
          await evaluate(key('document.activeElement', 'Escape'));
          await until(`!${menu}`, 5000);

          // A long touch opens it; Select turns Select mode on with the step picked, and the item then reads Deselect.
          await evaluate(
            `${node('alpha:F-001-T01')}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 20, clientY: 20 }))`,
          );
          await until(`!!${menu}`, 5000);
          await evaluate(
            `${node('alpha:F-001-T01')}.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))`,
          );
          await evaluate(`${item(0)}.click()`);
          await until(`document.querySelector('[data-testid="wg-pick-n"]')?.textContent.trim() === '1'`, 5000);
          assert.equal(
            await evaluate(`!!document.querySelector('#wg-panel-title')`),
            false,
            'the long press opened no panel',
          );
          await evaluate(`${more('alpha:F-001-T01')}.click()`);
          await until(`!!${menu}`, 5000);
          assert.equal(await evaluate(`${item(0)}.textContent.trim()`), words.deselect);
          await evaluate(key('document.activeElement', 'Escape'));
          await until(`!${menu}`, 5000);

          // Shift+F10 on a Tree row.
          await evaluate(click('[data-testid="wg-view-tree"] button'));
          const row = `document.querySelector('.wg-tree .wg-tree-card:not([data-state="done"])')`;
          // F-197-T01 (requirement changed: the Tree starts folded): open folded rows until a step row shows.
          await until(
            `(() => { if (!${row}) document.querySelector('.wg-tree-group[aria-expanded="false"]')?.click(); return !!${row}; })()`,
            10000,
          );
          await evaluate(`${row}.focus()`);
          await evaluate(key(row, 'F10', true));
          await until(open, 10000);
          await evaluate(key('document.activeElement', 'Escape'));
          await until(`!${menu}`, 5000);
          assert.equal(await evaluate(`document.activeElement === ${row}`), true, 'focus back on the row');

          // At 390 px the menu stays inside the screen.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`innerWidth === 390`, 10000);
          await evaluate(click('[data-testid="wg-view-graph"] button'));
          await until(`!!${more('alpha:F-002-T01')}`, 10000);
          await evaluate(`${more('alpha:F-002-T01')}.click()`);
          await until(`!!${menu} && ${settled}`, 5000);
          const box = await evaluate(
            `(() => { const r = ${menu}.getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth]; })()`,
          );
          assert.deepEqual(box, [true, true], 'the menu inside the screen');
          // B-313: opened right of centre, the menu keeps its natural width, so no label wraps and no item overlaps
          // the next (Italian wrapped on macOS fonts while bx-menu shrank to the room left of its anchor).
          const rows = await evaluate(
            `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((i) => { const r = i.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(i).lineHeight) || 0; return { top: r.top, bottom: r.bottom, oneLine: i.scrollWidth <= i.clientWidth && (!lh || r.height < lh * 2) }; })`,
          );
          assert.ok(rows.length > 1, 'menu items at 390 px');
          assert.deepEqual(
            rows.map((r) => r.oneLine),
            rows.map(() => true),
            'every menu label on one line at 390 px',
          );
          for (let n = 1; n < rows.length; n += 1) {
            assert.ok(rows[n].top >= rows[n - 1].bottom - 0.5, `menu item ${n + 1} clear of item ${n} at 390 px`);
          }
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the menu open at 390 px');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(fake.root, { recursive: true, force: true });
      }
    },
  );
}
