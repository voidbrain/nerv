// @ts-check
// Batch 56 (F-181-T33): the River against the mock the owner approved (docs/design/river-v2/mock2-1440.png, "Second
// pass" in docs/design/river-v2.md), zone by zone on a live-shaped fixture: real store batches with running steps, a
// landing train with its PRs, a queue set for later. The toolbar is one row (Find a step, Zoom, Stack all, Now,
// + Queue); queues are named by letter with their runner; a folded queue shows one icon per step; the Landing zone's
// cells name each PR's project, number, title and its own checks; the Run block lists each queue with its runner and
// step now. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    find: 'Find a step…',
    stackAll: 'Stack all',
    queueA: 'Queue A · claude',
    queueB: 'Queue B · antigravity',
    train: /^Train #78 · started \d\d:\d\d$/,
    landed: /^Train #71 · landed \d\d:\d\d · 2 PRs$/,
    cell: /Alpha.*Alpha#73.*Queue B batch 6/,
    lands: 'lands with the next train',
    run: 'Run 2 agents',
    agent: /^Queue A · claude · A·1, Alpha:F-001-T04 now$/,
    ask: 'Ask Misato',
    addRun: '+ Add a run',
    plan: 'A plan, set here or in the Timeline: the running agents do not read it yet.',
  },
  it: {
    find: 'Trova un passo…',
    stackAll: 'Impila tutto',
    queueA: 'Coda A · claude',
    queueB: 'Coda B · antigravity',
    train: /^Treno #78 · partito alle \d\d:\d\d$/,
    landed: /^Treno #71 · atterrato alle \d\d:\d\d · 2 PR$/,
    cell: /Alpha.*Alpha#73.*Queue B batch 6/,
    lands: 'atterra col prossimo treno',
    run: 'Esegui 2 agenti',
    agent: /^Coda A · claude · A·1, Alpha:F-001-T04 ora$/,
    ask: 'Chiedi a Misato',
    addRun: "+ Aggiungi un'esecuzione",
    plan: 'Un piano, impostato qui o nella Timeline: gli agenti in esecuzione non lo leggono ancora.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River matches the approved mock's toolbar, heads, bands, Landing zone and Run block (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-mock-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-mock-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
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
      const claim = { owner: 'agent-x', since: new Date().toISOString(), expires: null };
      const nodes = Array.from({ length: 30 }, (_, i) =>
        i === 3 || i === 13
          ? node(i + 1, { claim })
          : i === 5
            ? node(i + 1, { title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.5, agentHours: 0 })
            : node(i + 1),
      );
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes,
        edges: [],
        repos: [{ id: 'alpha', emoji: '🅰', label: 'Alpha' }],
      });
      const cli = (q, ...a) => {
        const r = spawnSync(
          process.execPath,
          ['--import', 'data:text/javascript,' + encodeURIComponent(CLOCK), 'src/cli.ts', 'queue', String(q), ...a],
          { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        );
        assert.equal(r.status, 0, r.stderr);
      };
      cli(1, 'freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 1)}`));
      for (const n of [1, 2, 3]) cli(1, 'done', `alpha:${id(n)}`, '--pr', '9');
      cli(2, 'freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 11)}`));
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({
        queues: 2,
        hoursPerDay: 4,
        night: { hours: 3, model: 'local' },
        runs: [
          { runner: 'claude', model: 'default', start: 'now' },
          { runner: 'antigravity', model: 'default', start: 'now' },
          { runner: 'claude', model: 'default', start: Date.now() + 14 * 3_600_000 },
        ],
      });
      const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        landingZone: async () => ({
          state: 'ready',
          trains: [
            {
              repo: 'alpha',
              number: 71,
              members: [66, 68],
              checks: 'passed',
              failed: [],
              landed: true,
              mergedAt: at(170),
              startedAt: at(200),
              prs: [
                { number: 66, title: 'Queue A batch 12', checks: 'passed', merged: true },
                { number: 68, title: 'Records', checks: 'passed', merged: true },
              ],
            },
            {
              repo: 'alpha',
              number: 78,
              members: [73, 76, 77],
              checks: 'running',
              failed: [],
              landed: false,
              mergedAt: null,
              startedAt: at(20),
              prs: [
                { number: 73, title: 'Queue B batch 6', checks: 'passed', merged: true },
                { number: 76, title: 'Records', checks: 'running', merged: false },
                { number: 77, title: 'Queue A batch 13', checks: 'waiting', merged: false },
              ],
            },
          ],
        }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      try {
        await browser(async ({ page, evaluate, until }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
          await until(`!!${river}?.querySelector('bx-river bx-batch-band')`, 10000);
          await until(`${river}.querySelectorAll('.bx-rv-pr').length === 5`, 10000);

          // Zone 1: one toolbar row: Find a step (its words in the field), Zoom, Stack all, + Queue.
          assert.equal(await evaluate(`document.querySelector('[data-testid="rv-search"]').placeholder`), w.find);
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="rv-search"]').getAttribute('aria-label')`),
            w.find.replace('…', ''),
          );
          const stackAll = `document.querySelector('[data-testid="rv-stack-all"]')`;
          assert.equal(await evaluate(`${stackAll}.tagName`), 'BUTTON');
          assert.equal(await evaluate(`${stackAll}.textContent.trim()`), w.stackAll);
          assert.equal(await evaluate(`${stackAll}.getAttribute('aria-pressed')`), 'true');
          const mid = (sel) =>
            `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); })()`;
          const row = await evaluate(mid('[data-testid="rv-search"]'));
          for (const sel of [
            '[data-testid="rv-zoom"]',
            '[data-testid="rv-stack-all"]',
            '.rv-tools [data-testid="qf-open"]',
          ])
            assert.ok(Math.abs((await evaluate(mid(sel))) - row) < 8, `${sel} on the Find row`);
          // The Run block's own button adds a run (the mock's "+ Add a run").
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="rv-run"] [data-testid="qf-open"]').textContent.trim()`,
            ),
            w.addRun,
          );

          // Zone 3: the Landing zone's train and the past's: each cell names project, number, title and its own checks.
          const trains = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-train-label')].map((e) => e.textContent.trim())`,
          );
          assert.ok(
            trains.some((t) => w.train.test(t)),
            JSON.stringify(trains),
          );
          assert.ok(
            trains.some((t) => w.landed.test(t)),
            JSON.stringify(trains),
          );
          const cells = await evaluate(
            `[...${river}.querySelectorAll('[data-train-id=\"alpha#78\"] .bx-rv-pr')].map((c) => [c.dataset.state, c.textContent.replace(/\\s+/g, ' ').trim()])`,
          );
          assert.deepEqual(
            cells.map(([s]) => s),
            ['passed', 'running', 'waiting'],
          );
          assert.match(cells[0][1], w.cell);

          // Zone 4: queues named by letter with their runner; the running band says it lands with the next train.
          const heads = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-head .bx-rv-head-name')].map((h) => h.textContent.replace(/\\u00a0/g, ' ').trim())`,
          );
          assert.deepEqual(heads.slice(0, 2), [w.queueA, w.queueB]);
          assert.match(await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"]').textContent`), /A·1\b/);
          assert.equal(
            await evaluate(`${river}.querySelector('[data-lands-for="q1-b1"]')?.textContent.trim()`),
            `↑ ${w.lands}`,
          );

          // Zone 5: a folded queue shows one icon per step: done, running now, to do, the owner's.
          await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack')[0].click()`);
          await until(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li').length === 10`, 5000);
          const icons = await evaluate(
            `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li')].map((l) => l.dataset.state + (l.hasAttribute('data-owner') ? '+owner' : ''))`,
          );
          assert.deepEqual(icons.slice(0, 6), ['done', 'done', 'done', 'running', 'todo', 'todo+owner']);
          assert.equal(
            await evaluate(`${river}.querySelectorAll('[data-batch-id="q2-b1"] .bx-bb-steps li').length`),
            0,
            'a stacked queue shows its cards',
          );

          // Zone 8: the Run block: each queue with its runner and step now, Ask Misato, + Add a run, the plan line.
          const run = `document.querySelector('[data-testid="rv-run"]')`;
          assert.equal(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-row"] summary').textContent.trim()`),
            w.run,
          );
          assert.match(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-agent"]').textContent.trim()`),
            w.agent,
          );
          assert.equal(await evaluate(`${run}.querySelector('[data-testid="rv-ask"]').textContent.trim()`), w.ask);
          assert.equal(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-plan"]').textContent.trim()`),
            w.plan,
          );
          await evaluate(`${run}.querySelector('[data-testid="rv-ask"]').click()`);
          await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-panel')`, 5000);
          await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );
        });
      } finally {
        server.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
