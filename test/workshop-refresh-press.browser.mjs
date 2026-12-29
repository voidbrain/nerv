// @ts-check
// B-609: Refresh pressed on the Workshop while a read still runs is not lost: one more refresh follows it, so the
// "older index" line goes once the Coordinator is back, not at the next read five minutes later. One answer is held open
// to make that moment, during a refresh and during the first load; the button shows that the press was taken. A filter
// changed during a read of the graph is not lost either, and an answer that never comes does not stop the next read. In Chrome (run `npm run build` first). Invented data.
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
        facets: { repos: ['alpha'], lanes: ['agent'], areas: [] },
      });
      const screen = 'http://127.0.0.1/';
      const REASON = 'MCP server 127.0.0.1:1 is unreachable';
      let up = true;
      const reads = { graph: 0, merged: 0 };
      /** The lane each read of the open steps asked for. */
      const lanes = /** @type {string[]} */ ([]);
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
        liveIndexGraph: (/** @type {{ lane?: string }} */ query, /** @type {string} */ part) => (
          reads.graph++,
          part === 'open' && lanes.push(query?.lane ?? ''),
          answer('graph', { screen, snapshot, unknown, graph })
        ),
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
      const button = `document.querySelector('[data-testid="ws-refresh"] button')`;
      const taken = `document.querySelector('[data-testid="ws-refresh"]').hasAttribute('data-again') && document.querySelector('[data-testid="ws-again"]').textContent.trim() === ${JSON.stringify(TAKEN[language])}`;
      const reading = `!!document.querySelector('.ws-status bx-spinner')`;
      /** Waits until the service was asked `n` times: the page can show what it waits for before it has asked for all. */
      const arrived = async (/** @type {'graph' | 'merged'} */ read, /** @type {number} */ n) => {
        for (let i = 0; i < 100 && reads[read] < n; i++) await new Promise((done) => setTimeout(done, 100));
        assert.ok(reads[read] >= n, `${read} read ${reads[read]} times, not ${n}`);
      };
      /** The same, and a moment more for a read too many. */
      const asked = async (/** @type {'graph' | 'merged'} */ read, /** @type {number} */ n) => {
        await arrived(read, n);
        await new Promise((done) => setTimeout(done, 900));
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

          // In Italian the merged PRs are asked 400 ms late, as on a slow machine.
          if (language === 'it')
            await page('Page.addScriptToEvaluateOnNewDocument', {
              source: `{
                const ask = window.fetch.bind(window);
                window.fetch = async (url, init) => {
                  if (String(url).includes('live-index/merged')) await new Promise((done) => setTimeout(done, 400));
                  return ask(url, init);
                };
              }`,
            });

          // The first load, its graph held open: the press is kept until it is answered.
          hold('graph');
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="ws-refresh"] button')`, 30000);
          await arrived('graph', 1);
          await arrived('merged', 1);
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
          const before = reads.merged + 1;
          await press();
          await until(`${stale} && ${reading}`, 10000);
          await arrived('merged', before);
          up = true;
          assert.equal(await evaluate(taken), false, 'nothing taken yet');
          await press();
          await press();
          await until(taken, 5000);
          assert.equal(await evaluate(`${button}.getAttribute('aria-label')`), TAKEN[language]);
          await evaluate(AXE_SOURCE);
          const axe = await evaluate(axeRun('nerv-page-header'));
          assert.deepEqual(axe, { violations: [], undecided: [] }, `axe: ${JSON.stringify(axe)}`);
          letGo();
          await until(`!${stale}`, 10000);
          await until(`!(${taken})`, 5000);
          await until(`!${reading}`, 10000);
          await asked('merged', before + 1);

          // A filter chosen while the graph is read: that read answers without it, so one more follows with it.
          const read = lanes.length;
          hold('graph');
          await press();
          for (let i = 0; i < 100 && lanes.length === read; i++) await new Promise((done) => setTimeout(done, 100));
          await evaluate(
            `(() => { const i = document.querySelector('[data-testid="wg-filter-lane"] input'); i.focus(); i.select(); })()`,
          );
          await page('Input.insertText', { text: 'agent' });
          await until(`document.querySelectorAll('[role="option"]').length === 1`, 5000);
          await evaluate(`document.querySelector('[role="option"]').click()`);
          await until(`document.querySelector('[data-testid="wg-filter-lane"] input').value === 'agent'`, 5000);
          assert.deepEqual(lanes.slice(read), [''], 'the read held open');
          letGo();
          for (let i = 0; i < 100 && lanes.length < read + 2; i++) await new Promise((done) => setTimeout(done, 100));
          await until(`!${reading}`, 10000);
          assert.deepEqual(lanes.slice(read), ['', 'agent'], 'read once more, with the filter');

          // One answer never comes: past its limit the page reads on every few minutes, and a press is not kept for ever.
          // The page's 2 and 5 minutes are 1.5 and 3 seconds here.
          await page('Page.addScriptToEvaluateOnNewDocument', {
            source: `{
              const [limit, every] = [AbortSignal.timeout.bind(AbortSignal), setInterval.bind(window)];
              AbortSignal.timeout = (ms) => limit(ms === 120000 ? 1500 : ms);
              window.setInterval = (run, ms, ...more) => every(run, ms === 300000 ? 3000 : ms, ...more);
            }`,
          });
          hold('merged');
          await page('Page.reload');
          await until(`!!document.querySelector('[data-testid="ws-refresh"] button')`, 30000);
          const first = reads.merged;
          for (let i = 0; i < 300 && reads.merged < first + 3; i++) await new Promise((done) => setTimeout(done, 100));
          assert.ok(reads.merged >= first + 3, `the page reads on: ${reads.merged - first} times`);
          await until(reading, 10000);
          await press();
          await until(taken, 5000);
          await until(`!(${taken})`, 10000);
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
