// @ts-check
// F-268-T03: a queue the owner saved before its Save was the approval waits for one Save, and the River says so in one
// line with the button; a press approves it with no card, and the line goes. A Save on queues that changed elsewhere
// saves nothing and says so. In Chrome (run `npm run build` first), 1440 and 390 px, Italian and English. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      credit: 'API credit: at most $5.00 a day, $1.00 per job',
      wait: 'Save approves Q-01 (28 jobs, then it stops) and Q-02 (no job limit, up to $20.00 in all).',
      day: 'at most $5.00 a day for all queues and lanes together',
      until: 'Save approves Q-01 (until 18:00) and Q-02 (no job limit).',
      used: 'Q-01 (28 jobs, then it stops) and Q-02 (no job limit) have used up their jobs. Save approves them all again.',
      one: 'Q-02 (no job limit) has used up its jobs. Save approves it again.',
      tiers: "a step's tier picks the model: Q-01 up to claude-opus-5-6, Q-02 up to claude-sonnet-5-5.",
      note: 'claude has no current model for the strong tier, so its default runs',
      save: 'Save',
      changed: 'changed elsewhere',
    },
  ],
  [
    'it',
    {
      credit: 'Credito API: al massimo $5.00 al giorno, $1.00 per job',
      wait: 'Salva approva Q-01 (28 job, poi si ferma) e Q-02 (nessun limite di job, fino a $20.00 in tutto).',
      day: 'al massimo $5.00 al giorno per tutte le code e le corsie insieme',
      until: 'Salva approva Q-01 (fino alle 18:00) e Q-02 (nessun limite di job).',
      used: 'Q-01 (28 job, poi si ferma) e Q-02 (nessun limite di job) hanno finito i loro job. Salva le approva tutte di nuovo.',
      one: 'Q-02 (nessun limite di job) ha finito i suoi job. Salva la approva di nuovo.',
      tiers: 'il livello di un passo sceglie il modello: Q-01 fino a claude-opus-5-6, Q-02 fino a claude-sonnet-5-5.',
      note: 'claude non ha un modello attuale per il livello forte, quindi gira il suo predefinito',
      save: 'Salva',
      changed: 'cambiate altrove',
    },
  ],
])) {
  test(`the River asks for one Save, and a press approves the queues (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-needs-save-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-needs-save-home-'));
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
          state: 'available',
          areas: ['core'],
          area: 'core',
          placement: 1,
          remainingHours: 2,
          dependsOn: [],
          category: 'code',
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    const start = /** @type {const} */ ('now');
    const run = { runner: /** @type {const} */ ('claude'), model: 'default', start, until: { steps: 28 } };
    const second = { model: 'default', start };
    // B-604: the queues' jobs, once used up.
    let used = false;
    store
      .forecastSettings()
      .save({ queues: 2, runs: [run, { ...second, runner: 'claude-sdk', capUsd: 20, capSince: Date.now() }] });
    const live = (/** @type {number} */ q) => store.queues().grants.standingLive(store.queues().grants.standing(q));
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      creditLimits: () => ({ jobUsd: 1, dayUsd: 5 }),
      queueControls: () => [],
      queueControl: async () => [],
      queueHealth: () =>
        [1, 2].map((queue) => ({
          queue,
          state: 'waiting',
          batch: null,
          wait: live(queue) ? null : 'waits for your Save',
          causes: used && !live(queue) ? ['approval-limit'] : live(queue) ? [] : ['needs-save'],
          noEnd: null,
          since: null,
          action: null,
          standing: store.queues().grants.standing(queue)?.id ?? null,
          ...(queue === 1 ? { tierNote: words.note } : {}),
        })),
    });
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
    const text = (/** @type {string} */ id) => `(${q(id)}?.textContent ?? '').replace(/\\s+/g, ' ')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('wg-view-river')}?.querySelector('button')`, 30000);
        await evaluate(`${q('wg-view-river')}.querySelector('button').click()`);
        await evaluate(AXE_SOURCE);
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await until(`${text('rv-needs-save')}.includes(${JSON.stringify(words.wait)})`, 15000);
          assert.ok((await evaluate(text('rv-needs-save'))).includes(words.day), 'the daily limit all share');
          // F-185-T25: before the press, that a step's tier picks the model, and up to which one.
          assert.ok(
            (await evaluate(text('rv-needs-save'))).includes(words.tiers),
            await evaluate(text('rv-needs-save')),
          );
          assert.equal((await evaluate(text('rv-save-queues'))).trim(), words.save);
          if (width === 1440) {
            // One press away in the queue's head, with the other reasons.
            await until(`!!document.querySelector('.bx-rv-head .bx-rv-status')`, 15000);
            await evaluate(`document.querySelector('.bx-rv-head .bx-rv-status').click()`);
            await until(
              `[...document.querySelectorAll('.bx-rv-status-pop')].some((p) => p.textContent.includes(${JSON.stringify(words.note)}))`,
              5000,
            );
            await evaluate(`document.querySelector('.bx-rv-head .bx-rv-status').click()`);
          }
          if (width === 1440)
            assert.ok(
              (await evaluate(text('rv-credit'))).includes(words.credit),
              'the limits in force, not the ones meant',
            );
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="rv-needs-save"]')),
            { violations: [], undecided: [] },
            `axe on the line at ${width}`,
          );
          if (process.env.NEEDS_SAVE_SHOTS) {
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(process.env.NEEDS_SAVE_SHOTS, `paid-${width}-${language}.png`),
              Buffer.from(data, 'base64'),
            );
          }
        }
        // The queues change elsewhere: the press reads them again. The first one now ends today at 18:00, none is paid.
        const at = new Date().setHours(18, 0, 0, 0);
        store.forecastSettings().save({
          queues: 2,
          runs: [
            { ...run, until: { at } },
            { ...second, runner: 'codex' },
          ],
        });
        await evaluate(`${q('rv-save-queues')}.querySelector('button').click()`);
        await until(`${text('rv-needs-save')}.includes(${JSON.stringify(words.until)})`, 10000);
        assert.ok(!(await evaluate(text('rv-needs-save'))).includes('$'), 'no money for subscriptions');
        await until(`!!${q('rv-queues-refused')}`, 5000);
        await evaluate(`${q('rv-queues-refused')}.querySelector('button').click()`);
        await until(`!${q('rv-queues-refused')}`, 5000);
        for (const width of process.env.NEEDS_SAVE_SHOTS ? [1440, 390] : []) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(
            join(process.env.NEEDS_SAVE_SHOTS ?? '', `until-18-${width}-${language}.png`),
            Buffer.from(data, 'base64'),
          );
        }
        // They change again after the page read them: the press saves nothing, and the page says so.
        store.forecastSettings().save({ queues: 2, runs: [run, { ...second, runner: 'codex' }] });
        // The page's read of the current ones is slow: it says so only when it shows them, so the next press counts.
        await evaluate(`{
          const ask = window.fetch;
          window.fetch = async (url, init) => {
            if (String(url?.url ?? url).includes('live-index/forecast-settings') && (init?.method ?? 'GET') === 'GET')
              await new Promise((done) => setTimeout(done, 1500));
            return ask(url, init);
          };
        }`);
        await evaluate(`${q('rv-save-queues')}.querySelector('button').click()`);
        await until(`${text('rv-queues-refused')}.includes(${JSON.stringify(words.changed)})`, 10000);
        assert.deepEqual([live(1), live(2)], [false, false], 'nothing was approved');
        // Now the page shows the current ones: the same press approves them, with no card.
        await evaluate(`${q('rv-save-queues')}.querySelector('button').click()`);
        await until(`!${q('rv-needs-save')} && !${q('rv-queues-refused')}`, 15000);
        assert.deepEqual([live(1), live(2)], [true, true]);
        assert.equal(store.queues().grants.standing(2)?.runner, 'codex');
        assert.deepEqual(
          [1, 2].map((n) => store.queues().grants.standing(n)?.told),
          ['claude-opus-5-6', 'gpt-6-luna'],
          'the approval keeps what the line said',
        );
        assert.deepEqual(store.ledger.pendingApprovals(), []);
        // F-185-T31: both use up their jobs: one line and one Save for both, or one queue's own.
        const ids = () => [1, 2].map((n) => store.queues().grants.standing(n)?.id);
        const useUp = () => [1, 2].forEach((n) => store.queues().grants.endStanding(n, 'used up'));
        const press = (/** @type {string} */ id) =>
          evaluate(`${q('rv-jobs-used')}.querySelector('[data-testid="${id}"] button').click()`);
        used = true;
        let before = ids();
        useUp();
        // The River reads the queues' health every 30 seconds.
        await until(`${text('rv-jobs-used')}.includes(${JSON.stringify(words.used)})`, 60000);
        assert.equal(await evaluate(`!!${q('rv-needs-save')}`), false);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-jobs-used"]')), { violations: [], undecided: [] });
        // B-635: at 390 px a queue's name stays on one line.
        assert.deepEqual(
          await evaluate(
            `[...${q('rv-jobs-used')}.querySelectorAll('.whole')].map((e) => [e.textContent, e.getClientRects().length])`,
          ),
          [
            ['Q-01', 1],
            ['Q-02', 1],
            // Again in the words about the tiers.
            ['Q-01', 1],
            ['Q-02', 1],
          ],
        );
        if (process.env.NEEDS_SAVE_SHOTS) {
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(
            join(process.env.NEEDS_SAVE_SHOTS, `jobs-used-390-${language}.png`),
            Buffer.from(data, 'base64'),
          );
        }
        await press('rv-save-queues');
        await until(`!${q('rv-jobs-used')}`, 15000);
        assert.deepEqual([live(1), live(2)], [true, true], 'one press starts both again');
        assert.ok(
          ids().every((id, i) => id !== before[i]),
          'each has a new approval',
        );
        before = ids();
        useUp();
        await until(`!!${q('rv-jobs-used')}`, 60000);
        await press('rv-save-1');
        await until(`${text('rv-jobs-used')}.includes(${JSON.stringify(words.one)})`, 15000);
        assert.deepEqual([live(1), live(2)], [true, false], 'a queue can be saved alone');
        assert.equal(ids()[1], before[1]);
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
}
