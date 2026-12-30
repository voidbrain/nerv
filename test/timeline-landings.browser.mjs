// @ts-check
// F-191-T04 (owner 2026-12-10: "will i see landing trains on calendar / river? all the situations?"): the Timeline's
// calendar draws each merge train and single landing PR in its day's landings lane (🧱 Bricks bx-calendar, F-073-T01)
// at its expected merge time: an open one at its start plus the measured landing time (F-170-T24), a landed one at its
// merge time. Picking one names its PRs and its checks in words. Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// The page's clock starts on a fixed Wednesday noon (in any time zone), so every landing falls in the week shown.
const WEDNESDAY_NOON = Date.parse('2026-12-09T12:00:00Z');
const PIN_CLOCK = `(() => {
  const RealDate = Date;
  const shift = ${WEDNESDAY_NOON} - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + shift); else super(...a); }
    static now() { return RealDate.now() + shift; }
  };
})();`;

const WORDS = {
  en: {
    train: 'Train · 2 PRs · running',
    merged: 'Train · 2 PRs · merged',
    pr: 'PR · failed',
    checks: 'checks running',
    expected: 'merge expected',
  },
  it: {
    train: 'Treno · 2 PR · in corso',
    merged: 'Treno · 2 PR · unito',
    pr: 'PR · fallito',
    checks: 'controlli in corso',
    expected: 'merge previsto',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline's calendar draws each train at its expected merge time (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-timeline-landings-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-timeline-landings-home-'));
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
            title: 'Invented step',
            status: 'planned',
            state: 'available',
            areas: ['core'],
            area: 'core',
            remainingHours: 1,
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      // Started half an hour ago with a measured landing time of one hour: expected half an hour from now.
      const started = new Date(WEDNESDAY_NOON - 30 * 60_000);
      const merged = new Date(WEDNESDAY_NOON - 2 * 3600_000);
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexLanding: async () => ({ state: 'ready', hours: 1, repos: {} }),
        landingZone: async () => ({
          state: 'ready',
          prs: [],
          trains: [
            {
              repo: 'alpha',
              number: 99,
              members: [7, 8],
              checks: 'passed',
              failed: [],
              landed: true,
              mergedAt: merged.toISOString(),
              startedAt: null,
              prs: [7, 8].map((number) => ({ number, title: null, checks: 'passed', merged: true })),
            },
            {
              repo: 'alpha',
              number: 101,
              members: [11, 12],
              checks: 'running',
              failed: [],
              landed: false,
              mergedAt: null,
              startedAt: started.toISOString(),
              prs: [
                { number: 11, title: 'Invented records', checks: 'running', merged: false },
                { number: 12, title: 'Invented batch', checks: 'running', merged: false },
              ],
            },
            {
              repo: 'alpha',
              number: 103,
              members: [13],
              checks: 'failed',
              failed: [{ name: 'browser (it)', url: 'https://github.com/voidbrain/alpha/actions/runs/7' }],
              landed: false,
              mergedAt: null,
              startedAt: started.toISOString(),
              prs: [{ number: 13, title: null, checks: 'failed', merged: false }],
            },
          ],
        }),
      });
      const token = 'c'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${q('nerv-timeline [data-cal-view="week"]')}`, 10000);
          await evaluate(`${q('nerv-timeline [data-cal-view="week"]')}.click()`);
          await until(`document.querySelectorAll('nerv-timeline [data-cal-landing]').length === 3`, 10000);
          const chips = await evaluate(
            `[...document.querySelectorAll('nerv-timeline [data-cal-landing]')].map((c) => [c.dataset.calLanding, c.textContent.replace(/\\s+/g, ' ').trim()])`,
          );
          const byId = Object.fromEntries(chips);
          const expected = new Date(started.getTime() + 3600_000);
          assert.equal(
            byId['alpha#101'],
            `${hhmm(expected)} ${w.train}`,
            'an open train at its start plus the landing time',
          );
          assert.equal(byId['alpha#99'], `${hhmm(merged)} ${w.merged}`, 'a landed train at its merge time');
          assert.equal(byId['alpha#103'], `${hhmm(expected)} ${w.pr}`, 'a single PR is a PR, its failed checks said');
          // Picking a train opens the river's train panel (🧱 Bricks bx-train-panel): its PRs, its checks in words and
          // its expected merge.
          await evaluate(`${q('nerv-timeline [data-cal-landing="alpha#101"]')}.click()`);
          await until(`!!${q('nerv-timeline bx-train-panel[data-testid="tl-landing"]')}`, 5000);
          const line = await evaluate(
            `${q('nerv-timeline [data-testid="tl-landing"]')}.textContent.replace(/\\s+/g, ' ')`,
          );
          for (const part of ['#101', 'Alpha#11', 'Alpha#12', 'Invented records', w.checks]) {
            assert.ok(line.includes(part), `the picked train says ${part}: ${line}`);
          }
          // B-510-T01: the panel's Merge fact is followed by the time alone: merge is said once.
          assert.ok(!line.includes(w.expected), `the expected merge does not repeat merge: ${line}`);
          assert.ok(/Merge \S/.test(line) && !/merge\s+merge/i.test(line), `Merge, then its time: ${line}`);
          // The heading took the focus and scrolled the page: bring the section's heading out from under the sticky bar.
          await evaluate(
            `${q('nerv-timeline [data-testid="tl-sec-calendar"] summary')}.scrollIntoView({ block: 'center' })`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('nerv-timeline [data-testid="tl-sec-calendar"]')),
            { violations: [], undecided: [] },
            'axe on the calendar with the train panel open',
          );
          // Close hides the panel and gives the focus back to the train on the calendar.
          await evaluate(`${q('nerv-timeline [data-testid="tl-landing"] bx-icon-button button')}.click()`);
          await until(`!${q('nerv-timeline [data-testid="tl-landing"]')}`, 5000);
          assert.equal(
            await evaluate('document.activeElement?.dataset?.calLanding ?? null'),
            'alpha#101',
            'the focus is back on the train',
          );
          // Review of #2288: from the keyboard, opening moves the focus to the panel's heading (as the River does), and
          // Escape there closes it and gives the focus back to the train.
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Enter',
            code: 'Enter',
            text: '\r',
            windowsVirtualKeyCode: 13,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await until(`!!${q('nerv-timeline [data-testid="tl-landing"]')}`, 5000);
          await until(`document.activeElement?.classList.contains('bx-tp-title') === true`, 5000).catch(() => {});
          assert.ok(
            await evaluate(`!!document.activeElement?.closest('[data-testid="tl-landing"]')`),
            'the focus is in the train panel when it opens',
          );
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await until(`!${q('nerv-timeline [data-testid="tl-landing"]')}`, 5000);
          assert.equal(
            await evaluate('document.activeElement?.dataset?.calLanding ?? null'),
            'alpha#101',
            'Escape gives the focus back to the train',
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
