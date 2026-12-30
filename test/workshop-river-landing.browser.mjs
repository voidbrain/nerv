// @ts-check
// F-191-T03, F-238-T04: the River's merge trains, from GET /api/landing-zone: one in flight on the landing board, named
// by its number, with its PRs as links, its checks in words and each failed check by name; its panel opens the failed
// run; a train merged in the last day in the past. Italian and English; axe clean at 1440 and 320 px. In Chrome (run `npm run build` first). Neutral invented
// data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { stackAll } from './fixtures/river-mock.mjs';
import { AXE_SOURCE, axeAlone, axeRun } from './fixtures/axe.mjs';

const RUN = 'https://github.com/voidbrain/alpha/actions/runs/7/job/8';
const WORDS = {
  en: {
    train: 'Train #101',
    failed: '1 check failed',
    checksOf: 'checks 4/6',
    waiting: 'waiting',
    landed: '✓ Train Alpha#99 · landed ',
    newTab: 'opens in a new tab',
    panelPrs: 'Pull requests',
    panelChecks: 'Checks',
  },
  it: {
    train: 'Treno #101',
    failed: '1 controllo fallito',
    checksOf: 'controlli 4/6',
    waiting: 'in attesa',
    landed: '✓ Treno Alpha#99 · atterrato alle ',
    newTab: 'si apre in una nuova scheda',
    panelPrs: 'Pull request',
    panelChecks: 'Controlli',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the landing board draws each train in flight, the past the landed ones (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-landing-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-landing-home-'));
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
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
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
              // Today, also when the test runs in the first hour of the day.
              mergedAt: new Date(Math.max(Date.now() - 3600_000, new Date().setHours(0, 0, 0, 0))).toISOString(),
              startedAt: null,
              prs: [7, 8].map((number) => ({ number, title: null, checks: 'passed', merged: true })),
            },
            {
              repo: 'alpha',
              number: 101,
              members: [11, 12],
              checks: 'failed',
              failed: [{ name: 'browser (it)', url: RUN }],
              landed: false,
              mergedAt: null,
              startedAt: null,
              prs: [11, 12].map((number) => ({ number, title: null, checks: 'failed', merged: false })),
            },
            {
              // F-181-T46: a train with CI jobs: its running PR says its checks done of total, a waiting one 'waiting'.
              repo: 'alpha',
              number: 102,
              members: [13, 14],
              checks: 'running',
              failed: [],
              landed: false,
              mergedAt: null,
              startedAt: null,
              prs: [
                { number: 13, title: 'Invented records', checks: 'running', merged: false },
                { number: 14, title: 'Invented batch', checks: 'waiting', merged: false },
              ],
              jobs: ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => ({
                name,
                state: i < 4 ? 'passed' : 'running',
                url: '',
              })),
            },
          ],
        }),
      });
      const token = 'l'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      const zone = '[data-testid="wg-river"] [data-testid="rv-board"]';
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          await until(`!!${q(zone + ' .bx-lb-train')}`, 10000);
          await stackAll({ evaluate, until });
          const landing = await evaluate(text(zone));
          assert.ok(landing.includes(w.train), landing);
          assert.ok(landing.includes('#11') && landing.includes('#12'), landing);
          assert.ok(landing.includes(w.failed) && landing.includes('browser (it)'), landing);
          assert.ok(landing.includes(w.checksOf) && landing.includes(w.waiting), landing);
          assert.ok(!landing.includes(w.landed), 'a landed train is not landing');
          // 🧱 Bricks 0.34.0 (B-055-T01): a PR link opens a new tab and says so in the page's words.
          assert.deepEqual(
            await evaluate(
              `(() => { const a = document.querySelector(${JSON.stringify(zone + ' li a[href*="/pull/"]')}); return [a.href, a.target, a.querySelector('.bx-sr-only').textContent.trim()]; })()`,
            ),
            ['https://github.com/voidbrain/alpha/pull/11', '_blank', w.newTab],
          );
          // F-181-T46: each PR starts with its state icon, one shape per state, so none is told by colour alone.
          const rows = await evaluate(
            `[...document.querySelectorAll(${JSON.stringify(zone + ' .bx-lb-train li')})].map((li) => [li.dataset.state, li.firstElementChild?.querySelector('svg')?.innerHTML ?? 'no icon'])`,
          );
          assert.deepEqual(rows.map(([state]) => state).sort(), ['failed', 'failed', 'running', 'waiting']);
          assert.ok(!rows.some(([, icon]) => icon === 'no icon'), 'each PR starts with its state icon');
          assert.equal(new Set(rows.map(([, icon]) => icon)).size, 3, 'each state its own icon');
          const pastText = await evaluate(text('[data-testid="wg-river"] [data-zone="past"]'));
          assert.ok(pastText.includes(w.landed), pastText);
          // F-181-T18: the past is grouped by train, and a train of today has no day line (F-238-T04).
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-river"] [data-zone="past"] .bx-rv-dayline')].map((l) => [!!l.querySelector('bx-icon[name="calendar"] svg'), l.textContent.trim().length > 0])`,
            ),
            [],
          );
          await evaluate(AXE_SOURCE);
          for (const width of [1440, 320]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await new Promise((done) => setTimeout(done, 300));
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe at ${width} px`,
            );
          }
          // B-356-T01: a train's head is a button that opens its panel (🧱 Bricks bx-train-panel): its PRs as links in a
          // new tab, its checks, and focus back on the head when it closes.
          const head = `${zone} [data-train-id="alpha#101"] button.bx-lb-train-open`;
          const panel = '[data-testid="wg-river"] bx-train-panel';
          assert.equal(await evaluate(`!!${q(panel)}`), false, 'the panel is closed until a head is pressed');
          await evaluate(`${q(head)}.click()`);
          await until(`!!${q(panel)}`, 10000);
          const detail = await evaluate(text(panel));
          assert.ok(detail.includes(w.train) && detail.includes(w.panelPrs) && detail.includes(w.panelChecks), detail);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll(${JSON.stringify(panel + ' a')})].map((a) => [a.textContent.includes('#1'), a.target])`,
            ),
            [
              [true, '_blank'],
              [true, '_blank'],
            ],
            'each PR is a link that opens a new tab',
          );
          assert.ok(
            await evaluate(
              `[...document.querySelectorAll(${JSON.stringify(panel + ' a')})].some((a) => a.href === ${JSON.stringify(RUN)})`,
            ),
            'the failed check opens its run',
          );
          // Review of #1925: the panel takes focus on its heading, not its close button, whose tooltip covered the facts
          // below it; axe measures the panel as it opens, with no blur. F-261-T02: here, at 320 px, it is a sheet over the page.
          assert.equal(
            await evaluate(`document.activeElement === ${q(panel + ' .bx-tp-title')}`),
            true,
            'the panel heading takes the focus on open',
          );
          assert.deepEqual(
            await evaluate(axeAlone(panel)),
            { violations: [], undecided: [] },
            'axe on the train panel',
          );
          await evaluate(`${q(panel + ' button')}.click()`);
          await until(`!${q(panel)}`, 10000);
          assert.equal(
            await evaluate(`document.activeElement === ${q(head)}`),
            true,
            'focus goes back to the train head on close',
          );
          await evaluate(`${q(head)}.click()`);
          await until(`!!${q(panel)}`, 10000);
          await evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))`,
          );
          await until(`!${q(panel)}`, 10000);
          assert.equal(await evaluate(`document.activeElement === ${q(head)}`), true, 'Escape also returns focus');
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
