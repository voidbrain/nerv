// @ts-check
// B-236 (owner screenshot 2026-12-05 of the Graph view: card top lines read "⏱ 2h r… can …"): at 1440 px the card's
// top line keeps the step ID and "⏱ <hours>" whole; the wait before it and "can wait N h" or "critical path" sit on a
// line of their own under the title, never cut; in the Simple and Eva themes; Italian and English; axe clean. In Chrome
// (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';

// B-221: on Linux axe cannot read the background behind a critical card's slack text (the time line overlaps it);
// textContrast measures the card's text instead.
const AXE = axeRun('nerv-live-index-card', { '.wg-node-time': 'measured with textContrast below' });
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  // F-170-T23 (owner 2026-12-10, deliberate): the forecast start first, then the prerequisites' hours.
  ['en', { starts: /^starts \S/, before: 'after ≥16.5 h of prerequisites', wait: 'can wait 120.25 h' }],
  ['it', { starts: /^parte \S/, before: 'dopo ≥16.5 h di prerequisiti', wait: 'può aspettare 120.25 h' }],
])) {
  test(
    `card time: hours whole on the top line, the wait on its own line (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-time-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-time-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, extra = {}) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `An invented step title long enough to wrap on a card ${id}`,
        state: 'locked',
        areas: ['core'],
        area: 'core',
        remainingHours: 12.75,
        dependsOn: [],
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps('gamma-project'), // F-258-T13: a day needs five measured steps
          step('gamma-project:F-104-T12', { earliestStart: 16.5, earliestStartAtLeast: true, slack: 120.25 }),
          step('gamma-project:F-104-T13', { earliestStart: 16.5, earliestStartAtLeast: true, onCriticalPath: true }),
        ],
        edges: [],
        repos: [{ id: 'gamma-project', emoji: '🧪', label: 'Gamma' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'h'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      // Each card: its hours, whether they and the ID are whole, where the wait words sit and whether they are whole.
      const cards = `[...document.querySelectorAll('nerv-work-graph .wg-node-box')].map((c) => {
      const whole = (e) => !!e && e.scrollWidth <= e.clientWidth;
      const top = c.querySelector('.wg-node-top');
      const title = c.querySelector('.wg-node-title').getBoundingClientRect();
      const time = [...c.querySelectorAll('.wg-starts, .wg-prereq, .wg-slack')];
      return {
        id: whole(c.querySelector('.wg-node-id')),
        hours: c.querySelector('.wg-node-meta').textContent.replace(/\\s+/g, ' ').trim(),
        hoursWhole: whole(c.querySelector('.wg-node-meta')),
        time: time.map((e) => e.textContent.trim()).join(' · '),
        timeWhole: time.every(whole),
        ownLine: time.length > 0 && time.every((e) => !top.contains(e) && e.getBoundingClientRect().top >= title.bottom - 1),
        inside: time.every((e) => e.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 0.5),
      };
    })`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page('Page.navigate', { url: origin + '/' });
          for (const theme of ['simple', 'eva']) {
            await evaluate(
              `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: '${theme}', mode: 'dark', accent: 'orange' }))`,
            );
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
            await until(`document.querySelectorAll('nerv-work-graph .wg-node-box').length === 2`, 30000);
            await until(`document.documentElement.lang === '${language}'`, 10000);
            const [waits, critical] = await evaluate(cards);
            const base = {
              id: true,
              hours: '⏱ 12.75h',
              hoursWhole: true,
              timeWhole: true,
              ownLine: true,
              inside: true,
            };
            const [starts, ...rest] = waits.time.split(' · ');
            assert.match(starts, words.starts, `${theme}: the forecast start first`);
            assert.deepEqual(
              { ...waits, time: rest.join(' · ') },
              { ...base, time: `${words.before} · ${words.wait}` },
              `${theme}: a card that can wait`,
            );
            assert.equal(
              critical.ownLine && critical.timeWhole && critical.hoursWhole,
              true,
              `${theme}: a critical card`,
            );
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe in ${theme}`);
            assert.deepEqual(
              await evaluate(textContrast('nerv-live-index-card .wg-node')),
              [],
              `card text contrast in ${theme}`,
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
