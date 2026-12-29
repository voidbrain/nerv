// @ts-check
// F-196-T02 (owner 2026-12-09: "can still see? but not execute/change?", then "how about a mono user sync?"): when the
// Coordinator cannot be reached the Workshop keeps every view from the last good index, says so in one line on top
// (when it was read, how long ago, why, and that it retries), keeps the changes NERV holds itself on (a step note), and
// the actions that open a PR wait for a fresh index, each saying so; when the index is back the line goes and they work
// again. Across the real store, the HTTP API with its last good copy (F-196-T01) and the page. In Chrome (run
// `npm run build` first), Italian and English, at 320 px, axe clean. Neutral invented data.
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

const REASON = 'MCP server 127.0.0.1:1 is unreachable';
const WORDS = {
  en: {
    line: /^Showing the index as of \d{2}:\d{2} \(\d+ min ago\): the Coordinator cannot be reached \(MCP server 127\.0\.0\.1:1 is unreachable\)\. Retrying\.$/,
    waits: 'Waits for a fresh index: the Coordinator cannot be reached.',
  },
  it: {
    line: /^Mostro l’indice delle \d{2}:\d{2} \(\d+ min fa\): il Coordinator non si raggiunge \(MCP server 127\.0\.0\.1:1 is unreachable\)\. Riprovo\.$/,
    waits: 'Attende un indice aggiornato: il Coordinator non si raggiunge.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a stale index keeps the views, says so, and PR actions wait for a fresh one (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-stale-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-stale-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [1, 2].map((n) => ({
          id: `alpha:F-001-T0${n}`,
          repo: 'alpha',
          stepId: `F-001-T0${n}`,
          parent: 'F-001',
          kind: 'step',
          title: `Invented step ${n}`,
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const screen = 'http://127.0.0.1/';
      let up = true;
      const down = { state: 'offline', screen, reason: REASON };
      const proposed = [];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndex: async () => (up ? { state: 'ready', screen, snapshot, unknown } : down),
        liveIndexGraph: async () => (up ? { state: 'ready', screen, snapshot, unknown, graph } : down),
        liveIndexAreas: async () => (up ? { state: 'ready', problems: [], areas: [] } : down),
        liveIndexOrder: async () =>
          up
            ? { state: 'ready', refs: [{ ref: 'alpha:F-001', note: '' }], base: 'a'.repeat(64) }
            : { state: 'failed', reason: REASON, failed: true },
        workshopViews: () => ({ showDone: false, expanded: true }),
        proposeNotes: async (/** @type {unknown} */ input) => {
          proposed.push(input);
          return { ok: true, title: 'docs(F-001-T02): owner notes from the NERV Workshop', repos: ['alpha'] };
        },
        act: () => ({ outcome: 'approval', sortieId: 's1', actionId: 'a1', approvalId: 'p1' }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const words = WORDS[language];
      const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
      const card = `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T02"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${card}`, 30000);
          assert.equal(await evaluate(`!!${q('li-stale')}`), false, 'a fresh index has no stale line');

          // The Coordinator goes away; Refresh reads again.
          up = false;
          await evaluate(`${q('ws-refresh')}.querySelector('button').click()`);
          await until(`!!${q('li-stale')}`, 10000);
          assert.match(await evaluate(`${q('li-stale')}.textContent.trim()`), words.line);
          assert.ok(await evaluate(`!!${card}`), 'the views keep the last good index');
          await evaluate(AXE_SOURCE);
          const axe = await evaluate(axeRun('nerv-live-index-card'));
          assert.deepEqual(axe, { violations: [], undecided: [] }, `axe: ${JSON.stringify(axe)}`);

          // A change NERV keeps itself stays on: a note is saved.
          await evaluate(`${card}.click()`);
          const field = `document.querySelector('[data-testid="wg-note"] input')`;
          await until(`!!${field}`, 10000);
          await evaluate(
            `(() => { const f = ${field}; f.value = 'Use the invented fixture'; f.dispatchEvent(new Event('input', { bubbles: true })); f.form.requestSubmit(); })()`,
          );
          await until(`!!${q('wg-note-text')}`, 10000);
          assert.deepEqual(
            store
              .stepNotes()
              .list()
              .map((/** @type {{ ref: string }} */ n) => n.ref),
            ['alpha:F-001-T02'],
            'saved in NERV while stale',
          );
          // Writing the notes into their records opens a PR: it waits, and says why.
          await until(`!!${q('wg-notes-commit')}`, 10000);
          assert.equal(
            await evaluate(`${q('wg-notes-commit')}.querySelector('button').disabled`),
            true,
            'the notes PR waits',
          );
          assert.equal(await evaluate(`${q('wg-notes-state')}.textContent.trim()`), words.waits);
          await evaluate(`${q('wg-notes-commit')}.querySelector('button').click()`);
          assert.equal(proposed.length, 0, 'nothing is sent or queued');

          // The note goes again (a local change too), so axe reads the page as it was.
          await evaluate(`${q('wg-note-remove')}.querySelector('button').click()`);
          await until(`!${q('wg-note-text')}`, 10000);

          // The order's PR waits too, saying so.
          await evaluate(`${q('li-tab-order')}.click()`);
          await until(`!!${q('li-order-commit-note')}`, 10000);
          assert.equal(await evaluate(`${q('li-order-commit-note')}.textContent.trim()`), words.waits);

          // The phone: the line fits 320 px and axe stays clean.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 720,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`matchMedia('(max-width: 640px)').matches`, 5000);
          const right = await evaluate(`${q('li-stale')}.getBoundingClientRect().right`);
          assert.ok(right <= 320, `the line fits 320 px: ${right}`);
          const phone = await evaluate(axeRun('nerv-live-index-card'));
          assert.deepEqual(phone, { violations: [], undecided: [] }, `axe at 320 px: ${JSON.stringify(phone)}`);

          // The index is back: the line goes and the PR actions work again.
          up = true;
          await evaluate(`${q('ws-refresh')}.querySelector('button').click()`);
          await until(`!${q('li-stale')}`, 10000);
          await until(`${q('li-order-commit-note')}?.textContent.trim() !== ${JSON.stringify(words.waits)}`, 10000);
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
