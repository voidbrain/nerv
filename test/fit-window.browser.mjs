// @ts-check
// F-130-T22 (owner 2026-12-04: "final version of the four pages will not scroll"): on a desktop window Home, the
// Dashboard (Simple and Eva), the Workshop and Coding are the window's height and stand still; what is longer scrolls
// inside, down to its last part, by the keyboard too. On a phone the page scrolls in one column, never sideways.
// In Chrome (run `npm run build` first), English and Italian, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
/** Each page: its address, its look, what says it is drawn, its scrolling part ('' = its own test covers it), its last part. */
const PAGES = /** @type {const} */ ([
  ['Home', '/', 'light', `[data-inbox-id]`, 'nerv-home .side', 'nerv-home nerv-inbox bx-card'],
  [
    'Dashboard',
    '/full',
    'light',
    'nerv-dashboard .moving li',
    'nerv-dashboard .board',
    '.moving-here .moving li:last-child',
  ],
  [
    'Dashboard, Eva',
    '/full',
    'eva',
    'nerv-dashboard .moving li',
    '.board > .col-right',
    '.moving-here .moving li:last-child',
  ],
  ['Workshop', '/workshop', 'light', 'nerv-work-graph .wg-node[data-node-id]', '', ''],
  [
    'Coding',
    '/coding',
    'light',
    'nerv-coding-jobs-card li[data-job]',
    'nerv-dashboard > main',
    'nerv-coding-jobs-card li[data-job]:last-child',
  ],
]);
/** How much longer than the window the page is, and how much wider. */
const OVER = `[document.scrollingElement.scrollHeight - innerHeight, document.scrollingElement.scrollWidth - innerWidth]`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-130-T22: the four pages fit the window (${language})`, { timeout: 300000 }, () =>
    homeService(async ({ store, origin, api, code }) => {
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: Array.from({ length: 60 }, (_, i) => ({
          id: `alpha:F-001-T${String(i + 1).padStart(2, '0')}`,
          repo: 'alpha',
          stepId: `F-001-T${String(i + 1).padStart(2, '0')}`,
          parent: 'F-001',
          kind: 'step',
          title: `Neutral step ${i + 1}`,
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/neutral.json', url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        codingJobList: async () =>
          Array.from({ length: 40 }, (_, i) => ({
            jobId: `job-${i}`,
            worktreeJob: `job-${i}`,
            repoId: 'nerv',
            agent: 'claude',
            model: null,
            stepId: `F-001-T${String(i + 1).padStart(2, '0')}`,
            started: new Date(Date.UTC(2026, 11, 6, 10, 0, i)).toISOString(),
            state: 'running',
          })),
      });
      const due = (/** @type {number} */ n) => new Date(Date.now() + n * 86_400_000).toISOString();
      for (let n = 1; n <= 9; n++) {
        await api('reminders', {
          method: 'POST',
          body: JSON.stringify({ title: `Neutral reminder ${n}`, due: due(n) }),
        });
        store.runAction(store.ledger.openSortie('owner', `Neutral request ${n}`, 'trusted'), {
          tool: 'reminders.add',
          args: { title: `Neutral errand ${n}`, due: due(40 + n) },
          stage: 'prototype',
        });
        store.db
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run('m' + n, 'Neutral message ' + n, new Date().toISOString());
      }
      await browser(async ({ page, evaluate, until, errors }) => {
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
        const go = async (/** @type {string} */ path, /** @type {string} */ look, /** @type {string} */ drawn) => {
          const theme = look === 'eva' ? 'eva' : 'simple';
          await evaluate(
            `localStorage.setItem('nerv.workspace.theme', '${JSON.stringify({ theme, mode: 'dark', accent: 'orange' })}')`,
          );
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + path + '#code=' + (await code()) });
          await until(`document.querySelectorAll(${JSON.stringify(drawn)}).length > 0`, 30000);
          // The panels that answer last are drawn: nothing grows any more.
          await until(
            `(() => { const n = document.body.innerText.length, w = window; const same = w.said === n; w.said = n; return same; })()`,
            10000,
          );
        };
        await size(1440, 900);
        await page('Page.navigate', { url: origin + '/' });
        await until(`document.readyState === 'complete'`);
        for (const [name, path, look, drawn, scroller, last] of PAGES) {
          await size(1440, 900);
          await go(path, look, drawn);
          assert.deepEqual(await evaluate(OVER), [0, 0], `${name}: the page is the window`);
          if (scroller) {
            const at = `document.querySelector(${JSON.stringify(scroller)})`;
            assert.ok(await evaluate(`${at}.scrollHeight > ${at}.clientHeight + 100`), `${name}: holds more than fits`);
            // The header stays, and the last part comes whole into the window.
            await evaluate(`document.querySelector(${JSON.stringify(last)}).scrollIntoView({ block: 'end' })`);
            assert.deepEqual(
              await evaluate(
                `(() => { const b = document.querySelector(${JSON.stringify(last)}).getBoundingClientRect(), s = ${at}.getBoundingClientRect(); return [scrollY, b.bottom <= s.bottom + 1 && s.bottom <= innerHeight, document.querySelector('header').getBoundingClientRect().top >= 0]; })()`,
              ),
              [0, true, true],
              `${name}: its last part is reached inside`,
            );
            // Nothing hidden stretches the frame: a jump that asks for more than the end does not move the header away.
            await evaluate(`document.querySelector(${JSON.stringify(last)}).scrollIntoView({ block: 'start' })`);
            assert.ok(
              await evaluate(`document.querySelector('header').getBoundingClientRect().top >= 0`),
              `${name}: the header stays after a jump`,
            );
            // By the keyboard: End goes to the end.
            await evaluate(`(${at}.scrollTo({ top: 0, behavior: 'instant' }), ${at}.focus({ preventScroll: true }))`);
            if (await evaluate(`document.activeElement === ${at}`)) {
              await page('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'End',
                code: 'End',
                windowsVirtualKeyCode: 35,
              });
              await until(`${at}.scrollTop > 100`, 5000);
              // The very end, where the round chat button lies over nothing, also when a panel grew on the way there.
              await until(
                `(${at}.scrollTo({ top: ${at}.scrollHeight, behavior: 'instant' }), ${at}.scrollTop + ${at}.clientHeight >= ${at}.scrollHeight - 1)`,
                5000,
              );
            } else assert.equal(name, 'Home', `${name}: the keyboard scrolls it`);
          }
          await evaluate(AXE_SOURCE);
          if (look !== 'eva' && name !== 'Workshop')
            assert.deepEqual(await evaluate(axeRun('main')), NO_FINDINGS, `axe: ${name}`);

          // A lower window, and a wider one.
          for (const [w, h] of [
            [1280, 720],
            [1920, 1080],
          ]) {
            await size(w, h);
            await until(`JSON.stringify(${OVER}) === '[0,0]'`, 5000).catch(async () =>
              assert.fail(`${name} at ${w}x${h}: ${await evaluate(OVER)}`),
            );
          }
          await size(390, 844);
          await until(`${OVER}[1] <= 0`, 5000).catch(async () =>
            assert.fail(`${name} on a phone is wider: ${await evaluate(OVER)}`),
          );
          if (name !== 'Workshop') await until(`${OVER}[0] > 0`, 5000);
        }

        // A link to a panel brings it to the top of the panels, not the page.
        await size(1440, 900);
        await go('/', 'light', '.state a');
        await evaluate(`document.querySelector('.state a').click()`);
        await until(
          `(() => { const p = document.querySelector('nerv-dashboard #health'), b = document.querySelector('nerv-dashboard .board'); return !!p && b.scrollTop > 0 && scrollY === 0 && p.getBoundingClientRect().top < innerHeight - 100 && p.getBoundingClientRect().top >= b.getBoundingClientRect().top - 1; })()`,
          15000,
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    }, language),
  );
}
