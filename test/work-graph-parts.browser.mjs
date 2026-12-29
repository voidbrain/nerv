// @ts-check
// F-214-T02 end to end in Chrome (run `npm run build` first): a fake coordinator index serving work_graph in parts
// (🚦 Coordinator:B-030-T02), read by the real tools process, served by makeServer, drawn by the built Workshop. The
// open part draws before any done page is answered; the done part fills the Done list when it arrives and a status
// line says it is loading meanwhile, in English and Italian; a refresh keeps what is drawn while the done part reloads.
// Neutral invented data: 1200 open and 300 done steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndex, readLiveIndexGraph } from '../src/runtime-tools.ts';
import { DONE_COUNT, WORK_GRAPH_TOOL, partsIndex } from './fixtures/work-graph-parts.ts';
import { browser } from './fixtures/browser.mjs';

const WAITING = {
  name: 'waiting_on_me',
  description: "The owner's turn.",
  inputSchema: { type: 'object' },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const d = new Date();
const TODAY = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const text = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.textContent.replace(/\\s+/g, ' ').trim()`;
const DONE = text('[data-testid="wg-done"] bx-disclosure');
const LOADING = text('[data-testid="wg-done-loading"]');

test(
  'the Workshop draws the open part first and fills the done part in the background, in both languages',
  { timeout: 240000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-parts-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-parts-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const index = await partsIndex({
      today: TODAY,
      extraTools: [WAITING],
      answers: { waiting_on_me: { version: 1, snapshot: new Date().toISOString(), unknown: [], steps: [] } },
    });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url: index.url }],
          grants: [WORK_GRAPH_TOOL, WAITING].map((t) => ({
            server: 'coordinator',
            tool: t.name,
            effect: 'read',
            eva: '00',
            fingerprint: fingerprint(t),
          })),
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:'), {
      setLanguage: async (language) => ({ language }),
      liveIndex: () => readLiveIndex({ home, toolsProcess: () => tools }),
      liveIndexGraph: (q, part) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q, part),
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        let release = index.holdDone();
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });

        // The open part is drawn while the done page is held: the Done list is empty and one line says it loads.
        await until(`!!document.querySelector('nerv-live-index-card [data-testid="wg-done"]')`, 60000);
        await until(`!!document.querySelector('nerv-live-index-card [data-testid="wg-done-loading"]')`, 30000);
        assert.equal(await evaluate(LOADING), 'Reading the done steps…');
        assert.match(String(await evaluate(DONE)), /\(0\)/);
        assert.ok(
          index.calls.filter((c) => c.part === 'open').length >= 2,
          'every open page was read before the Workshop drew',
        );

        // The done part arrives: the Done list fills, the line goes.
        release();
        await until(`/\\(${DONE_COUNT}\\)/.test(${DONE} ?? '')`, 60000);
        await until(`!document.querySelector('nerv-live-index-card [data-testid="wg-done-loading"]')`, 30000);

        // Italian, then a refresh with the done page held again: what is drawn stays, the line says it reloads.
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[0]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
        );
        await new Promise((done) => setTimeout(done, 200));
        release = index.holdDone();
        await evaluate(`document.querySelector('[data-testid="ws-refresh"] button').click()`);
        await until(`!!document.querySelector('nerv-live-index-card [data-testid="wg-done-loading"]')`, 30000);
        assert.equal(await evaluate(LOADING), 'Lettura dei passi fatti…');
        assert.match(String(await evaluate(DONE)), new RegExp(`\\(${DONE_COUNT}\\)`), 'no flicker: done steps stay');
        release();
        await until(`!document.querySelector('nerv-live-index-card [data-testid="wg-done-loading"]')`, 30000);
        assert.match(String(await evaluate(DONE)), new RegExp(`\\(${DONE_COUNT}\\)`));
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      index.server.close();
      index.server.closeAllConnections();
      await tools.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
