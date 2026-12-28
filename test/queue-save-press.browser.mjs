// @ts-check
// B-604, review of the Save line: with the real supervisor's passes behind the page (only the job itself is faked), a
// press approves a queue once. A second press after its job started, and a line another page has pressed since, approve
// nothing; the page says so and reads its line again. In Chrome (run `npm run build` first). Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readConfig } from '../src/config.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { startQueueStep } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { browser } from './fixtures/browser.mjs';

const ids = [1, 2, 3, 4].map((n) => `alpha:F-001-T0${n}`);

test('a press approves a queue once, with a real pass behind the page', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-save-press-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-save-press-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((id, i) => ({
      id,
      repo: 'alpha',
      stepId: id.slice(6),
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${i + 1}`,
      state: 'available',
      status: 'planned',
      areas: ['core'],
      area: 'core',
      placement: i + 1,
      remainingHours: 1,
      dependsOn: [],
      category: 'code',
    })),
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  const queues = store.queues();
  const runs = [
    {
      runner: /** @type {const} */ ('claude'),
      model: 'default',
      start: /** @type {const} */ ('now'),
      until: { steps: 1 },
    },
  ];
  store.forecastSettings().save({ queues: 1, runs });
  queues.freeze(1, ids);
  /** @type {string[]} */
  const starts = [];
  const supervisor = new QueueSupervisor({
    db: store.db,
    base: readConfig(home).base.id,
    settings: () => store.forecastSettings().get(),
    nodes: async () => graph.nodes,
    repos: () => ['alpha'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (id) =>
      /** @type {any} */ (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id)) ?? null,
    act: async () => assert.fail('no card is made'),
    cancelCard: async () => undefined,
    startStep: async (p) =>
      startQueueStep(
        {
          db: store.db,
          grants: queues.grants,
          queues,
          count: 1,
          start: () => ({ jobId: `job-${starts.push(p.step)}` }),
        },
        p,
      ),
    coverBatch: async (p) => store.queueCoverBatch(p),
  });
  const finish = async () => {
    queues.grants.endJob(`job-${starts.length}`, 'ended', 'done');
    queues.progress(1, starts.at(-1) ?? '', { state: 'done', pr: 9 }, new Date(), graph.nodes);
    await supervisor.tick();
  };
  const approvals = () => store.db.prepare('SELECT id FROM queue_standing').all().length;
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    queueControls: () => [],
    queueHealth: () => supervisor.health(),
    queuesSaved: (/** @type {boolean} */ changed) => supervisor.settingsSaved(changed),
  });
  await supervisor.tick();
  const token = 'n'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
  const text = (/** @type {string} */ id) => `(${q(id)}?.textContent ?? '').replace(/\\s+/g, ' ')`;
  const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${q('wg-view-river')}?.querySelector('button')`, 30000);
      await evaluate(`${q('wg-view-river')}.querySelector('button').click()`);
      // Every Save the page sends, to be sent again as an old page would.
      await evaluate(`{
        const ask = window.fetch;
        window.saves = [];
        window.fetch = (url, init) => {
          if (String(url?.url ?? url).includes('live-index/queue-setting')) window.saves.push([url, init]);
          return ask(url, init);
        };
        window.again = (i) => ask(...window.saves[i]).then((r) => (window.answer = r.status));
      }`);
      const press = `${q('rv-save-queues')}?.querySelector('button')?.click()`;

      await until(`${text('rv-needs-save')}.includes('Save approves Q-01 (1 job, then it stops).')`, 15000);
      await evaluate(press);
      await until(`!${q('rv-needs-save')}`, 5000);
      await pause(500);
      await evaluate(press);
      await pause(500);
      assert.deepEqual([starts.length, approvals()], [1, 1], 'the second press, half a second later, is no Save');

      // Its job ends: the line for used-up jobs, pressed twice, gives one more job.
      await finish();
      await until(`${text('rv-jobs-used')}.includes('Q-01 (1 job, then it stops) has used up its jobs.')`, 45000);
      await evaluate(press);
      await until(`!${q('rv-jobs-used')}`, 5000);
      await pause(500);
      await evaluate(press);
      await pause(500);
      assert.deepEqual([starts.length, approvals()], [2, 2]);
      // The same Save sent again, as from a page that still shows the line.
      assert.equal(await evaluate('window.saves.length'), 2);
      await evaluate('window.again(1)');
      await until('window.answer === 409', 5000);
      assert.equal(approvals(), 2);

      // Another page presses first: this one saves nothing, says so, and its line goes once it is read again.
      await finish();
      await until(`${text('rv-jobs-used')}.includes('Q-01 (1 job, then it stops) has used up its jobs.')`, 45000);
      const seen = store.forecastSettings().get();
      store.saveQueueSetting(
        {
          queues: 1,
          runs: seen.runs ?? [],
          seen,
          save: [{ queue: 1, grant: queues.grants.standing(1)?.id ?? null, agent: 'claude' }],
        },
        'phone',
      );
      await supervisor.tick();
      await evaluate(press);
      await until(`${text('rv-queues-refused')}.includes('nothing was saved')`, 5000);
      await until(`!${q('rv-jobs-used')}`, 15000);
      assert.deepEqual([starts.length, approvals()], [3, 3]);
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    supervisor.stop();
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
