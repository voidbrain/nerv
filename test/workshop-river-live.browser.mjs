// @ts-check
// B-368-T01, B-368-T02 (owner 2026-12-13, "i think i still dont see situation real time"): the River shows the work
// that really runs. Queue A's batch has every step done or skipped: not Running, before its sweep; F-238-T02 (owner
// 2026-12-17): Finished only once its PRs merged, so while the lander holds its PR it says "Steps finished". Queue B's
// agent runs outside NERV's runner and said so with `nerv queue 2 start STEP --runner claude`: its head names claude
// (not the opencode-local + Queue set for it) and its step runs now. A lander holding PRs (merge-when-green's lock)
// lands in the Landing zone before any train branch exists. Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { databasePath } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// F-181-T33 (the mock, 🧱 Bricks 0.32.0): a queue head is its name with the runner muted beside it, no middle dot.
const WORDS = {
  en: { finished: 'Steps finished', head: 'Q-02 claude', now: 'running now', lander: 'Lander', started: 'started ' },
  it: {
    finished: 'Passi finiti',
    head: 'Q-02 claude',
    now: 'in corso ora',
    lander: 'Lander',
    started: 'partito alle ',
  },
};
const id = (n) => `F-001-T0${n}`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River shows a finished batch, an agent outside NERV and a running lander (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-live-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-live-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, over = {}) => ({
        id: `alpha:${id(n)}`,
        repo: 'alpha',
        stepId: id(n),
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        placement: n,
        source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
        ...over,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        // Step 1 merged, only its closing left; step 2 skipped: queue A's batch is finished.
        nodes: [node(1, { status: 'implemented', remainingHours: 0 }), node(2), node(3), node(4)],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      // As the main session's agents do, through the CLI, in the data folder the served store then reads.
      const cli = (...a) => {
        const r = spawnSync(process.execPath, ['src/cli.ts', 'queue', ...a], {
          env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' },
          encoding: 'utf8',
        });
        assert.equal(r.status, 0, r.stderr);
      };
      cli('1', 'freeze', `alpha:${id(1)}`, `alpha:${id(2)}`);
      cli('1', 'done', `alpha:${id(1)}`, '--pr', '7');
      cli('1', 'skip', `alpha:${id(2)}`, '--note', 'invented reason');
      cli('2', 'freeze', `alpha:${id(3)}`, `alpha:${id(4)}`);
      cli('2', 'start', `alpha:${id(3)}`, '--runner', 'claude');
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({
        queues: 2,
        hoursPerDay: 4,
        runs: [{ runner: 'opencode-local', model: 'default', start: 'now' }],
      });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        landingZone: async () => ({
          state: 'ready',
          // F-238-T02: the PR of queue A's done step, its checks running in the lander.
          prs: [
            {
              repo: 'alpha',
              number: 7,
              status: 'pending',
              checks: { passed: 1, total: 2 },
              failed: [],
              mergedAt: null,
              train: null,
            },
          ],
          trains: [
            {
              repo: 'alpha',
              number: null,
              members: [7, 8],
              checks: 'running',
              failed: [],
              landed: false,
              mergedAt: null,
              startedAt: new Date(Date.now() - 600_000).toISOString(),
              prs: [7, 8].map((number) => ({ number, title: null, checks: 'running', merged: false })),
            },
          ],
        }),
      });
      const token = 'v'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      const river = '[data-testid="wg-river"]';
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
          await until(`${text(river)}.includes(${JSON.stringify(w.head)})`, 10000);
          const all = await evaluate(text(river));
          // A stacked band draws no note since 🧱 Bricks 0.37.0 (F-033-T30): fold every queue to read the batches'
          // lines (its stacked card said it runs now).
          await evaluate(
            `(() => { const all = document.querySelector('[data-testid="rv-stack-all"]'); if (all?.getAttribute('aria-pressed') === 'true') all.click(); })()`,
          );
          await until(`!document.querySelector('${river} .bx-bb-stack-toggle')`, 5000);
          // The Run block still shows what + Queue set; the queue heads name who ran.
          const heads = await evaluate(
            `[...document.querySelectorAll('${river} .bx-rv-head')].map((h) => h.textContent).join(' | ')`,
          );
          assert.ok(heads.includes('claude') && !heads.includes('opencode-local'), heads);
          const folded = await evaluate(text(river));
          assert.ok(folded.includes(w.finished), folded);
          assert.ok(all.includes(w.now), 'the reported step runs now');
          const landing = await evaluate(text(`${river} [data-zone="landing"]`));
          assert.ok(landing.includes(w.lander), landing);
          // F-181-T42: the start follows the train's name in its head (🧱 Bricks F-033-T27), no longer inside the name.
          assert.ok(landing.includes(w.started), landing);
          assert.ok(landing.includes('#7') && landing.includes('#8'), landing);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun(`${river} bx-river`, { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            'axe',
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
