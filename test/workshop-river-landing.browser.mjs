// @ts-check
// F-191-T03: the batch river's Landing zone. The merge trains from GET /api/landing-zone are drawn by 🧱 Bricks
// bx-river: an open train in the Landing zone between Running and the now line, named by its project and number, its
// PRs and its checks in words, each failed check a link that opens its run; a train merged in the last day in the
// past. Italian and English; axe clean at 1440 and 320 px. In Chrome (run `npm run build` first). Neutral invented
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const RUN = 'https://github.com/voidbrain/alpha/actions/runs/7/job/8';
const WORDS = {
  en: {
    landing: 'Landing',
    train: 'Train #101',
    // The train head says its failed check, then the chip's word: 🧱 Bricks 0.36.0 words the landing head and the
    // chips from one `checks` map; trainChecks ('checks {state}') words the past rows only.
    failed: 'browser (it) failed',
    checksOf: 'checks 4 of 6',
    chipWaiting: 'waiting',
    chipFailed: 'failed',
    landed: 'Train #99 · landed ',
    newTab: 'opens in a new tab',
    panelPrs: 'Pull requests',
    panelChecks: 'Checks',
  },
  it: {
    landing: 'Atterraggio',
    train: 'Treno #101',
    failed: 'browser (it) falliti',
    checksOf: 'controlli 4 di 6',
    chipWaiting: 'in attesa',
    chipFailed: 'falliti',
    landed: 'Treno #99 · atterrato alle ',
    newTab: 'si apre in una nuova scheda',
    panelPrs: 'Pull request',
    panelChecks: 'Controlli',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Landing zone draws each train in flight and the landed ones in the past (${language})`,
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
          trains: [
            {
              repo: 'alpha',
              number: 99,
              members: [7, 8],
              checks: 'passed',
              failed: [],
              landed: true,
              mergedAt: new Date(Date.now() - 3600_000).toISOString(),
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
      const zone = '[data-testid="wg-river"] [data-zone="landing"]';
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
          await until(`!!${q(zone)}`, 10000);
          const landing = await evaluate(text(zone));
          assert.ok(landing.includes(w.landing), landing);
          assert.ok(landing.includes(w.train), landing);
          assert.ok(landing.includes('#11') && landing.includes('#12'), landing);
          assert.ok(landing.includes(w.failed), landing);
          assert.ok(!landing.includes(w.landed), 'a landed train is not landing');
          assert.ok(landing.includes('browser (it)'), 'the train names its failed check');
          assert.ok(landing.includes(language === 'it' ? '0 di 2 unite' : '0 of 2 merged'), landing);
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll(${JSON.stringify(zone + ' a')})].find((a) => a.textContent.includes('#11'))?.href ?? null`,
            ),
            RUN,
            'the failed check opens its run',
          );
          // 🧱 Bricks 0.34.0 (B-055-T01): a PR link opens a new tab and says so in the page's words.
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll(${JSON.stringify(zone + ' a[target="_blank"] .bx-sr-only')})][0]?.textContent.trim() ?? null`,
            ),
            w.newTab,
          );
          // F-181-T46: the mock's chips: a state icon first, then the PR, then ' · ' and the state word; a running PR
          // counts its checks from the train's jobs, a waiting one says so, a failed one is not told by colour alone.
          assert.ok(landing.includes(` · ${w.checksOf}`), landing);
          assert.ok(landing.includes(` · ${w.chipWaiting}`), landing);
          assert.ok(landing.includes(` · ${w.chipFailed}`), landing);
          // bx-icon's name is an input, not an attribute: each chip's first child is its icon, one shape per state.
          const chips = await evaluate(
            `[...document.querySelectorAll(${JSON.stringify(zone + ' li.bx-rv-pr')})].map((li) => [li.dataset.state, li.firstElementChild?.matches('.bx-rv-pr-state') ? (li.firstElementChild.querySelector('svg')?.innerHTML ?? 'no icon') : 'no icon first'])`,
          );
          assert.deepEqual(chips.map(([state]) => state).sort(), ['failed', 'failed', 'running', 'waiting']);
          assert.ok(!chips.some(([, icon]) => icon.startsWith('no icon')), 'each PR chip starts with its state icon');
          assert.equal(new Set(chips.map(([, icon]) => icon)).size, 3, 'each state its own icon');
          assert.ok((await evaluate(text('[data-testid="wg-river"] [data-zone="past"]'))).includes(w.landed));
          // F-181-T18: the past is grouped by train, each day line starting with a calendar icon before its day in words.
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-river"] [data-zone="past"] .bx-rv-dayline')].map((l) => [!!l.querySelector('bx-icon[name="calendar"] svg'), l.textContent.trim().length > 0])`,
            ),
            [[true, true]],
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
          const head = `${zone} [data-train-id="alpha#101"] button.bx-rv-train-open`;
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
          // Review of #1925: the panel takes focus on its heading, not its close button, whose tooltip covered the facts
          // below it; axe measures the panel as it opens, with no blur.
          assert.equal(
            await evaluate(`document.activeElement === ${q(panel + ' .bx-tp-title')}`),
            true,
            'the panel heading takes the focus on open',
          );
          assert.deepEqual(await evaluate(axeRun(panel)), { violations: [], undecided: [] }, 'axe on the train panel');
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
