// @ts-check
// F-164-T34: Workshop cards in Chrome (run `npm run build` first): the repository as its icon (the label for screen
// readers) and the full step ID, never truncated; the rank in a badge on the card's top-left corner, labelled Rank
// with a tooltip; the title on up to two lines, in full on hover and on keyboard focus; one height per row; axe clean;
// phone width. Neutral invented data.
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
import { measuredSteps } from './fixtures/measured-steps.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const LONG =
  'An invented step title long enough to need more than one line on a Workshop card, and then some more words';

test(
  'cards: icon and full step ID, rank badge in the corner, two-line title in full on focus',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-cards-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-cards-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, title) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps('coordinator'), // F-258-T13: a day needs five measured steps
        // F-170-T29 (deliberate): 8 h at the assumed 4 h a day cannot land today, so this Ready step may wait and reads
        // "ready" at any hour; one sure to start would read "starts now" (test/forecast.test.ts, fixed clock).
        { ...step('coordinator:F-035-T03', LONG), remainingHours: 8, earliestStart: 0, slack: 10 },
        {
          ...step('gamma-project:F-104-T12', 'Short'),
          state: 'locked',
          earliestStart: 6.5,
          earliestStartAtLeast: true,
          onCriticalPath: true,
        },
      ],
      edges: [],
      repos: [
        { id: 'coordinator', emoji: '🚦', label: 'Coordinator' },
        { id: 'gamma-project', emoji: null, label: 'Gamma' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const card = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!${card('coordinator:F-035-T03')}`, 30000);

        const check = async () => {
          // The icon and the full step ID; the label read aloud; the ID never cut.
          const c = card('coordinator:F-035-T03');
          assert.equal(await evaluate(`${c}.querySelector('.wg-repo').textContent.trim()`), '🚦');
          assert.equal(await evaluate(`${c}.querySelector('.wg-node-id').textContent.trim()`), 'F-035-T03');
          assert.match(await evaluate(`${c}.querySelector('.wg-sr').textContent`), /Coordinator/);
          assert.equal(
            await evaluate(
              `(() => { const e = ${c}.querySelector('.wg-node-id'); return e.scrollWidth <= e.clientWidth; })()`,
            ),
            true,
          );
          // No icon in the manifest: the label stands in.
          assert.equal(
            await evaluate(`${card('gamma-project:F-104-T12')}.querySelector('.wg-repo').textContent.trim()`),
            'Gamma',
          );
          // The rank: a badge on the top-left corner, Rank for screen readers and as its tooltip.
          const corner = await evaluate(
            `(() => { const b = ${c}.querySelector('.wg-rank').getBoundingClientRect(), r = ${c}.getBoundingClientRect(); return [Math.abs(b.left - r.left), Math.abs(b.top - r.top)]; })()`,
          );
          assert.ok(corner[0] < 16 && corner[1] < 16, JSON.stringify(corner));
          assert.match(await evaluate(`${c}.querySelector('.wg-rank').getAttribute('title')`), /^Rank \d+$/);
          // The title: three lines at most (F-164-T67, owner 2026-12-05: was two), its full text as the tooltip; one
          // height for every card of a row.
          assert.equal(await evaluate(`getComputedStyle(${c}.querySelector('.wg-node-title')).webkitLineClamp`), '3');
          assert.equal(await evaluate(`${c}.querySelector('.wg-node-title').getAttribute('title')`), LONG);
          assert.equal(
            await evaluate(
              `new Set([...document.querySelectorAll('nerv-work-graph .wg-node-box')].map((n) => n.getBoundingClientRect().height)).size`,
            ),
            1,
          );
        };
        await check();
        // F-164-T35: when each step can start, on the card and in its panel. F-164-T59 (owner 2026-12-05, deliberate):
        // "ready" instead of "now".
        assert.equal(
          await evaluate(`${card('coordinator:F-035-T03')}.querySelector('.wg-starts').textContent.trim()`),
          'ready',
        );
        // F-164-T77 (owner 2026-12-05, deliberate): "⏱ 4 h · 9 h before it": the clock named for screen readers, then
        // the slack ("can wait 10 h") or "critical path".
        // B-236 (deliberate): on a line of its own, so no leading separator. F-170-T23 (owner 2026-12-10, deliberate):
        // the forecast start from the queues and the order first, then the prerequisites' hours.
        assert.match(
          await evaluate(`${card('gamma-project:F-104-T12')}.querySelector('.wg-starts').textContent.trim()`),
          /^starts \S/,
        );
        assert.equal(
          await evaluate(`${card('gamma-project:F-104-T12')}.querySelector('.wg-prereq').textContent.trim()`),
          'after ≥6.5 h of prerequisites',
        );
        assert.equal(
          await evaluate(
            `${card('gamma-project:F-104-T12')}.querySelector('.wg-node-meta').textContent.replace(/\\s+/g, ' ').trim()`,
          ),
          '⏱ 2h',
        );
        assert.equal(
          await evaluate(
            `${card('gamma-project:F-104-T12')}.querySelector('.wg-node-meta [role="img"]').getAttribute('aria-label')`,
          ),
          'Time',
        );
        assert.equal(
          await evaluate(`${card('gamma-project:F-104-T12')}.querySelector('.wg-slack').textContent.trim()`),
          'critical path',
        );
        assert.equal(
          await evaluate(`${card('coordinator:F-035-T03')}.querySelector('.wg-slack').textContent.trim()`),
          'can wait 10 h',
        );
        assert.match(
          await evaluate(`${card('coordinator:F-035-T03')}.textContent`),
          /Can wait 10 h before it delays the longest chain/,
        );
        await evaluate(`${card('gamma-project:F-104-T12')}.click()`);
        await until(`!!document.querySelector('[data-testid="wg-starts"]')`, 10000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-starts"]').textContent`),
          /Starts after at least 6\.5 h of unfinished work/,
        );
        // F-164-T37, F-170-T23: the forecast start (F-170's forecast, weekends counted), date and time in full, in the
        // panel and the tooltip.
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-starts"]').textContent.replace(/\\s+/g, ' ')`),
          /Starts \w+day.*queues in the forecast: \d, a plan until the real queues drive it/,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-starts"] time')?.getAttribute('datetime') ?? ''`),
          /^\d{4}-\d{2}-\d{2}T/,
        );
        assert.match(await evaluate(`${card('gamma-project:F-104-T12')}.getAttribute('title') ?? ''`), /Starts \w+day/);
        // A Ready step starts now at the head of the queue, or later behind the steps ahead of it (F-170-T23).
        assert.match(
          await evaluate(`${card('coordinator:F-035-T03')}.getAttribute('title') ?? ''`),
          /Can start now|Starts \w+day/,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the panel open');
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
        // F-164-T37, F-170-T23: a Ready step reads "can start now", or its forecast start behind the steps ahead of it.
        await evaluate(`${card('coordinator:F-035-T03')}.click()`);
        await until(`!!document.querySelector('[data-testid="wg-starts"]')`, 10000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-starts"]').textContent.trim()`),
          /^(Can start now|Starts \w+day)/,
        );
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the cards');

        // Keyboard focus shows the whole title, as hover does.
        await evaluate(`${card('coordinator:F-035-T03')}.focus()`);
        await until(
          `getComputedStyle(${card('coordinator:F-035-T03')}.querySelector('.wg-node-title')).webkitLineClamp === 'none'`,
          5000,
        );
        await evaluate(`document.activeElement?.blur()`);

        // Phone width: one column, the same card format.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(
          `new Set([...document.querySelectorAll('nerv-work-graph .wg-node')].map((el) => el.style.left)).size === 1`,
          10000,
        );
        await check();
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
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
