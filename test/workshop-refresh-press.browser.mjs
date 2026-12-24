// @ts-check
// B-609: Refresh pressed on the Workshop while a read still runs is not lost: one more refresh follows it, so the
// "older index" line goes once the Coordinator is back, not at the next read five minutes later. One answer is held open
// to make that moment, during a refresh and during the first load; the button shows that the press was taken. In Chrome (run `npm run build` first). Invented data.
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

const TAKEN = {
  en: 'Request taken: one more read follows this one',
  it: 'Richiesta presa: dopo questa lettura ne segue un’altra',
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `a press on Refresh while a read runs makes one more read after it (${language})`,
    { timeout: 120000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-refresh-press-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-refresh-press-home-'));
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
            areas: [],
            remainingHours: 1,
            dependsOn: [],
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const screen = 'http://127.0.0.1/';
      const REASON = 'MCP server 127.0.0.1:1 is unreachable';
      let up = true;
      const reads = { graph: 0, merged: 0 };
      /** The answers held open now, by the read they belong to; each was given before it is let go. */
      let held = '';
      let letGo = () => {};
      let gate = Promise.resolve();
      const hold = (/** @type {string} */ read) => {
        held = read;
        gate = new Promise((done) => (letGo = () => ((held = ''), done(undefined))));
      };
      const answer = async (/** @type {string} */ read, /** @type {object} */ good) => {
        const given = up ? { state: 'ready', ...good } : { state: 'offline', screen, reason: REASON };
        if (held === read) await gate;
        return given;
      };
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndex: () => answer('index', { screen, snapshot, unknown }),
        liveIndexGraph: () => (reads.graph++, answer('graph', { screen, snapshot, unknown, graph })),
        liveIndexAreas: () => answer('areas', { problems: [], areas: [] }),
        liveIndexRunway: () => answer('runway', { runway: [], nothingToDo: [], unknown: [] }),
        liveIndexHealth: () => answer('health', { projects: [], solution: [] }),
        liveIndexGaps: () => answer('gaps', { gaps: [] }),
        liveIndexMerged: () => (reads.merged++, answer('merged', { weeks: [], repos: [] })),
        workshopViews: () => ({ showDone: false, expanded: true }),
      });
      const token = 'r'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const stale = `!!document.querySelector('[data-testid="li-stale"]')`;
      const button = `document.querySelector('[data-testid="ws-refresh"]')`;
      const taken = `${button}.hasAttribute('data-again') && document.querySelector('[data-testid="ws-again"]').textContent.trim() === ${JSON.stringify(TAKEN[language])}`;
      const reading = `!!document.querySelector('.ws-status bx-spinner')`;
      /** Waits until the service was asked `n` times, and a moment more for a read too many. */
      const asked = async (/** @type {'graph' | 'merged'} */ read, /** @type {number} */ n) => {
        for (let i = 0; i < 50 && reads[read] < n; i++) await new Promise((done) => setTimeout(done, 100));
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(reads[read], n, `${read} read ${n} times`);
      };
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const press = () => evaluate(`${button}.click()`);
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();

          // The first load, its graph held open: the press is kept until it is answered.
          hold('graph');
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="ws-refresh"]')`, 30000);
          for (let i = 0; i < 100 && !reads.graph; i++) await new Promise((done) => setTimeout(done, 100));
          await press();
          await until(taken, 5000);
          const [graphs, merged] = [reads.graph, reads.merged];
          letGo();
          await asked('merged', merged + 1);
          assert.ok(reads.graph > graphs, 'the graph is read again');
          await until(`!${reading}`, 10000);

          // The Coordinator goes away; one read of the refresh that finds out is still running when it is back.
          up = false;
          hold('merged');
          await press();
          await until(`${stale} && ${reading}`, 10000);
          const before = reads.merged;
          up = true;
          assert.equal(await evaluate(taken), false, 'nothing taken yet');
          await press();
          await press();
          await until(taken, 5000);
          assert.equal(await evaluate(`${button}.title`), TAKEN[language]);
          await evaluate(AXE_SOURCE);
          const axe = await evaluate(axeRun('header.dash-head'));
          assert.deepEqual(axe, { violations: [], undecided: [] }, `axe: ${JSON.stringify(axe)}`);
          letGo();
          await until(`!${stale}`, 10000);
          await until(`!(${taken})`, 5000);
          await until(`!${reading}`, 10000);
          await asked('merged', before + 1);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        letGo();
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
