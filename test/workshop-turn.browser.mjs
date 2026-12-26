// @ts-check
// F-164-T75 (owner 2026-12-05, on the Your turn tab: "are all the 98 items waiting for me or some in queue / blocked
// from other?", "maybe here the slack is useful?"): three groups with their counts, Now, Waiting (each names what it
// waits on) and Blocked, the last two folded; Now most urgent first by slack; the tab counts Now. In Chrome (run
// `npm run build` first); axe clean. Neutral invented data.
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

test('Your turn: Now, Waiting and Blocked, Now by slack', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-turn-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-turn-home-'));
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
    source: {
      file: `docs/work/tasks/${id.split(':')[1]}.json`,
      url: `https://github.com/example/${id.split(':')[0]}/blob/abc1234/docs/work/tasks/${id.split(':')[1]}.json`,
    },
    ...extra,
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01', { ownerKind: 'decision', ownerHours: 1, slack: 10, title: 'Choose the paint colour' }),
      step('alpha:F-001-T02', {
        ownerKind: 'procedure',
        ownerHours: 0.5,
        onCriticalPath: true,
        slack: 0,
        title: 'Check the hall lights',
      }),
      // B-587-T01: available, but not before a far day: in neither the tab's number nor the list below.
      step('alpha:F-001-T03', {
        ownerKind: 'procedure',
        ownerHours: 1,
        notBefore: '2999-01-01',
        title: 'Renew the key',
      }),
      step('beta:F-010-T01', { title: 'Agent work first' }),
      step('beta:F-010-T02', {
        ownerKind: 'procedure',
        ownerHours: 1,
        state: 'locked',
        dependsOn: ['beta:F-010-T01'],
        title: 'Try the new lamp',
      }),
      step('beta:F-010-T03', { ownerKind: 'decision', ownerHours: 1, state: 'blocked', title: 'Pick a supplier' }),
    ],
    edges: [],
    repos: [
      { id: 'alpha', emoji: '🚦', label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    // B-245: the graph answers late, as it can in CI; the page must wait for the counts, not read them once.
    liveIndexGraph: async () => {
      await new Promise((done) => setTimeout(done, 1000));
      return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
    },
    liveIndexAreas: () => ({
      state: 'ready',
      problems: [],
      areas: [
        {
          rank: 1,
          ref: 'alpha:core',
          repo: 'alpha',
          id: 'core',
          title: 'Garden core',
          known: true,
          done: 0,
          open: 2,
          hoursLeft: 4,
        },
      ],
    }),
    liveIndexRecord: (ref) => ({
      state: 'ready',
      html: `<p>Record ${ref}</p>`,
      truncated: false,
      ownerLink: ref === 'beta:F-010-T01' ? 'docs/acceptance/hall-lights.md' : null,
    }),
    workshopDoc: (repo, file) => ({ state: 'ready', html: `<h1>Procedure ${repo} ${file}</h1>` }),
  });
  const token = 'q'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      const todoTab = `document.querySelector('[data-testid="li-tab-todo"]')`;
      await until(`!!${todoTab}`, 30000);
      // The tab's count is Now's: two of the four open owner steps can be done now.
      await until(`${todoTab}.textContent.replace(/\\s+/g, ' ').trim() === 'Your turn (2)'`, 10000);
      await evaluate(`${todoTab}.click()`);
      await until(`!!document.querySelector('[data-testid="wg-turn-now"]')`, 10000);
      const head = (id) => `document.querySelector('[data-testid="${id}"]').textContent.replace(/\\s+/g, ' ').trim()`;
      // F-164-T97: the group is a disclosure open by default, foldable and remembered on the device;
      // B-296-T03 renamed it from Now to Ready for you (owner 2026-12-09), so it is not a third "Now".
      assert.match(await evaluate(head('wg-turn-now')), /^Ready for you \(2\)/);
      assert.equal(await evaluate(`document.querySelector('[data-testid="wg-turn-now"] details').open`), true);
      // Most urgent first: the critical path, then the least slack.
      const now = await evaluate(
        `[...document.querySelectorAll('[data-testid="wg-turn-now-list"] [data-testid="wg-list-row"]')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`,
      );
      assert.equal(now.length, 2);
      assert.match(now[0], /F-001-T02.*critical path/);
      assert.match(now[1], /F-001-T01.*can wait 10 h/);
      // Waiting and Blocked are folded, each with its count; Waiting names what it waits on.
      assert.match(await evaluate(head('wg-turn-waiting')), /^Waiting \(1\)/);
      assert.match(await evaluate(head('wg-turn-blocked')), /^Blocked \(1\)/);
      assert.equal(await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"] details').open`), false);
      assert.equal(await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] details').open`), false);
      await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"] summary').click()`);
      assert.match(
        await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"]').textContent`),
        /Try the new lamp[\s\S]*after Beta F-010-T01/,
      );
      // B-233 (owner 2026-12-05: "remaining estimate not readable", "area still id"): the hours whole, on the row's
      // first line at desktop width; the area by its name, the ID only when the areas list has no name for it.
      const rowParts = `(() => {
        const rows = [...document.querySelectorAll('[data-testid="wg-turn-now-list"] [data-testid="wg-list-row"]')];
        return rows.map((r) => {
          const hours = r.querySelector('.wg-node-meta');
          const id = r.querySelector('.wg-node-id');
          return {
            hours: hours.textContent.trim(),
            whole: hours.scrollWidth <= hours.clientWidth,
            firstLine: Math.abs(hours.getBoundingClientRect().top - id.getBoundingClientRect().top) < 8,
            area: r.querySelector('.wg-list-area').textContent.trim(),
          };
        });
      })()`;
      assert.deepEqual(await evaluate(rowParts), [
        { hours: '0.5 h', whole: true, firstLine: true, area: 'Garden core' },
        { hours: '1 h', whole: true, firstLine: true, area: 'Garden core' },
      ]);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Your turn');
      // The phone: the hours still whole.
      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await until(`innerWidth === 390`, 10000);
      assert.deepEqual(
        (await evaluate(rowParts)).map((r) => [r.hours, r.whole]),
        [
          ['0.5 h', true],
          ['1 h', true],
        ],
      );
      // Beta's area has no name in the areas list: its ID stands in.
      await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] summary').click()`);
      assert.equal(
        await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] .wg-list-area').textContent.trim()`),
        'core',
      );
      // F-164-T97: folding Now is remembered across reload.
      await evaluate(`document.querySelector('[data-testid="wg-turn-now"] summary').click()`);
      await until(`document.querySelector('[data-testid="wg-turn-now"] details').open === false`, 5000);
      await page('Page.reload', {});
      await until(`!!document.querySelector('[data-testid="li-tab-todo"]')`, 30000);
      await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
      await until(`!!document.querySelector('[data-testid="wg-turn-now"] details')`, 10000);
      assert.equal(await evaluate(`document.querySelector('[data-testid="wg-turn-now"] details').open`), false);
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
