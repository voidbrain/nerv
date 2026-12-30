// @ts-check
// F-186-T02: days and evenings off on the Timeline's calendar: a day marked off or a holiday on bx-calendar (both
// ways), the weekly pattern of evenings off, all kept in NERV's SQLite with the forecast settings. Italian and English;
// axe clean; no sideways scroll at phone width. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

const WORDS = { en: 'Evenings off every week', it: 'Sere libere ogni settimana' };
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline's calendar keeps days off, holidays and a weekly pattern (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-days-off-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-days-off-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
          {
            id: 'alpha:F-001-T01',
            repo: 'alpha',
            stepId: 'F-001-T01',
            parent: 'F-001',
            kind: 'step',
            title: 'Invented owner check',
            status: 'planned',
            state: 'available',
            ownerKind: 'check',
            ownerHours: 0.5,
            agentHours: 0,
            areas: ['core'],
            area: 'core',
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const saved = `fetch('/api/live-index/forecast-settings', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${q('[data-testid="tl-weekly-off"]')}`, 10000);
          assert.equal(
            await evaluate(`${q('[data-testid="tl-weekly-off"] legend')}.textContent.trim()`),
            WORDS[language],
          );

          // A day off, both ways, on the calendar's own mark mode.
          const day = await evaluate(`${q('nerv-timeline [data-cal-day]:not(.outside)')}.dataset.calDay`);
          await evaluate(`${q('nerv-timeline [data-cal-mark-mode="off"]')}.click()`);
          await until(`!!${q(`nerv-timeline [data-cal-toggle="${day}"]`)}`, 5000);
          await evaluate(`${q(`nerv-timeline [data-cal-toggle="${day}"]`)}.click()`);
          await until(`/off/.test(${q(`nerv-timeline [data-cal-day="${day}"]`)}.dataset.calMarks ?? '')`, 5000);
          // The page shows the mark at once; the save to NERV's SQLite lands a moment later.
          await until(`${saved}.then((s) => JSON.stringify(s.off) === '{"${day}":true}')`, 5000);
          await evaluate(`${q(`nerv-timeline [data-cal-toggle="${day}"]`)}.click()`);
          await until(`!/off/.test(${q(`nerv-timeline [data-cal-day="${day}"]`)}.dataset.calMarks ?? '')`, 5000);

          // Any day can be marked a holiday (or a public one unmarked): shown, not a day off.
          const holiday = `/holiday/.test(${q(`nerv-timeline [data-cal-day="${day}"]`)}.dataset.calMarks ?? '')`;
          const was = await evaluate(holiday);
          await evaluate(`${q('nerv-timeline [data-cal-mark-mode="holiday"]')}.click()`);
          await until(`!!${q(`nerv-timeline [data-cal-toggle="${day}"]`)}`, 5000);
          await evaluate(`${q(`nerv-timeline [data-cal-toggle="${day}"]`)}.click()`);
          await until(`${holiday} !== ${was}`, 5000);
          await until(`${saved}.then((s) => JSON.stringify(s.holidays) === '{"${day}":${!was}}')`, 5000);
          await evaluate(`${q('nerv-timeline [data-cal-mark-mode="holiday"]')}.click()`);

          // The weekly pattern: Sunday evenings off.
          await evaluate(`document.querySelectorAll('[data-testid="tl-weekly-off"] input')[6].click()`);
          await until(`${saved}.then((s) => JSON.stringify(s.weeklyOff) === '[0]')`, 5000);

          await evaluate(AXE_SOURCE);
          const ax = await evaluate(axeRun('[data-testid="tl-sec-calendar"]'));
          assert.deepEqual(ax.violations, [], 'axe');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 740,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 120));
          assert.equal(
            await evaluate(`${q('[data-testid="tl-weekly-off"]')}.getBoundingClientRect().right <= window.innerWidth`),
            true,
            'the weekly pattern wraps at phone width',
          );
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
