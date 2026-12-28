// @ts-check
// F-207-T01: on a 320 px phone the Today card and the Your turn rows keep each "To paste" block inside the screen: the
// page never scrolls sideways (a long text scrolls inside its block) and the copy button stays on screen and copies.
// Italian and English; axe. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { buildAgenda } from '../src/agenda.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const LONG = 'nerv invented-command --with-a-very-long-option=' + 'x'.repeat(80);

/** The page does not scroll sideways; each block and its copy button sit inside the 320 px screen and copy. */
const fits = (blocks) => `(() => {
  const page = document.documentElement.scrollWidth <= innerWidth + 1;
  const all = [...document.querySelectorAll(${JSON.stringify(blocks)})];
  const inside = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= -0.5 && r.right <= innerWidth + 0.5; };
  return { page, blocks: all.length, inside: all.every((b) => inside(b) && inside(b.querySelector('button'))) };
})()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the To paste blocks fit a 320 px phone on the Today card and Your turn (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-paste-phone-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-paste-phone-home-'));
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
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      });
      const agenda = buildAgenda({ day: '2026-12-06', nodes: graph.nodes, merged: [], jobs: [] });
      agenda.todo[0].paste = ['nerv doctor', LONG];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        agenda: () => ({ state: 'ready', agenda, repos: graph.repos, snapshot, commands: [] }),
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 700,
            deviceScaleFactor: 2,
            mobile: true,
          });
          const login = async () =>
            (
              await (
                await fetch(origin + '/api/session/codes', {
                  method: 'POST',
                  headers: { authorization: 'Bearer ' + token },
                })
              ).json()
            ).code;

          // The Today card.
          await page('Page.navigate', { url: origin + '/full#code=' + (await login()) });
          await until(`!!${q('[data-testid="ag-paste"] summary')}`, 30000);
          await evaluate(`${q('[data-testid="ag-paste"] summary')}.click()`);
          await until(`document.querySelectorAll('[data-testid="ag-paste"] bx-copy-block').length === 2`, 10000);
          assert.deepEqual(await evaluate(fits('[data-testid="ag-paste"] bx-copy-block')), {
            page: true,
            blocks: 2,
            inside: true,
          });
          await evaluate(
            `window.__copied = []; navigator.clipboard.writeText = (t) => { window.__copied.push(t); return Promise.resolve(); }`,
          );
          await evaluate(`document.querySelectorAll('[data-testid="ag-paste"] bx-copy-block button')[1].click()`);
          assert.deepEqual(await evaluate('window.__copied'), [LONG]);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-agenda-card')), NO_FINDINGS, 'axe on the Today card');

          // The Your turn row.
          await page('Page.navigate', { url: origin + '/workshop#code=' + (await login()) });
          await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
          await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
          await until(`!!${q('[data-testid="wg-turn-paste"] summary')}`, 10000);
          await evaluate(`${q('[data-testid="wg-turn-paste"] summary')}.click()`);
          await until(`document.querySelectorAll('[data-testid="wg-turn-paste"] bx-copy-block').length === 2`, 10000);
          assert.deepEqual(await evaluate(fits('[data-testid="wg-turn-paste"] bx-copy-block')), {
            page: true,
            blocks: 2,
            inside: true,
          });
          await evaluate(
            `window.__copied = []; navigator.clipboard.writeText = (t) => { window.__copied.push(t); return Promise.resolve(); }`,
          );
          await evaluate(`document.querySelectorAll('[data-testid="wg-turn-paste"] bx-copy-block button')[1].click()`);
          assert.deepEqual(await evaluate('window.__copied'), [LONG]);
          // The round chat button floats over the page's end: bring the copied note out from under it.
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-turn-paste"] .bx-copy-note')].at(-1).scrollIntoView({ block: 'center' })`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]')), NO_FINDINGS, 'axe on Your turn');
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
