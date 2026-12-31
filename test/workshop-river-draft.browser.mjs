// @ts-check
// F-185-T61: a queue whose jobs are used up shows the steps a Save would start as a draft, and the Save line leads to
// them; after the Save they are planned cards like any other. English and Italian, 1440 and 390 px, both themes, axe. In
// Chrome (run `npm run build` first). Invented data. NERV_DRAFT_PICTURES=<folder> also saves the pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { readConfig } from '../src/config.ts';
import { startQueueStep } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { browser } from './fixtures/browser.mjs';

const TITLES = [
  'The calendar shows week numbers',
  'The list keeps its order',
  'A photo opens at full size',
  'The search finds a name without accents',
  'A reminder can be moved to tomorrow',
  'The page says when it was last read',
];
const ids = TITLES.map((_, i) => `alpha:F-001-T0${i + 1}`);
// The first is done; the others are what a Save would start.
const NEXT = TITLES.slice(1);
const WORDS = {
  en: { draft: 'draft: starts after Save', show: 'Show the draft' },
  it: { draft: 'bozza: parte dopo Salva', show: 'Mostra la bozza' },
};
const pictures = process.env.NERV_DRAFT_PICTURES;

for (const language of /** @type {const} */ (['en', 'it']))
  test(`the steps a Save would start are a draft on the River, in ${language}`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-river-draft-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-river-draft-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: TITLES.map((title, i) => ({
        id: `alpha:F-001-T0${i + 1}`,
        repo: 'alpha',
        stepId: `F-001-T0${i + 1}`,
        parent: 'F-001',
        kind: 'step',
        title,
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
    const run = {
      runner: /** @type {const} */ ('claude'),
      model: 'default',
      start: /** @type {const} */ ('now'),
      until: { steps: 1 },
    };
    store.forecastSettings().save({ queues: 1, runs: [run] });
    queues.freeze(1, [ids[0] ?? '']);
    /** @type {string[]} */
    const starts = [];
    // The real passes of the queue; only the job is a stand-in.
    const supervisor = new QueueSupervisor({
      db: store.db,
      base: readConfig(home).base.id,
      settings: () => store.forecastSettings().get(),
      nodes: async () => graph.nodes,
      repos: () => ['alpha'],
      queueRunner: () => ({ runner: 'claude', model: 'default' }),
      localModel: () => undefined,
      language: () => language,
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
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      queueControls: () => [],
      queueControl: () => assert.fail('no queue is paused'),
      queueHealth: () => supervisor.health(),
      queuesSaved: (/** @type {boolean} */ changed) => supervisor.settingsSaved(changed),
    });
    // The owner's Save gives one job; it ends, and the queue has none left.
    const seen = store.forecastSettings().get();
    await supervisor.tick();
    store.saveQueueSetting(
      { queues: 1, runs: [run], seen, save: [{ queue: 1, grant: null, agent: 'claude' }] },
      'phone',
    );
    await supervisor.tick();
    assert.equal(starts.length, 1);
    Object.assign(graph.nodes[0] ?? {}, { state: 'done', status: 'closed' });
    queues.grants.endJob('job-1', 'ended', 'done');
    queues.progress(1, starts[0] ?? '', { state: 'done', pr: 9 }, new Date(), graph.nodes);
    await supervisor.tick();
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const w = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until: wait, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await size(1440, 900);
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const toRiver = async () => {
          await wait(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
        };
        /** The River has not moved for a second. */
        const atRest = async () => {
          await evaluate('window.moved = null');
          await wait(
            `(() => { const top = document.querySelector('.bx-rv-scroll').scrollTop + scrollY, now = performance.now(); if (!window.moved || window.moved.top !== top) window.moved = { top, now }; return now - window.moved.now > 1000; })()`,
            10000,
          );
        };
        await toRiver();
        const line = `document.querySelector('[data-testid="rv-jobs-used"]')`;
        const band = `document.querySelector('[data-batch-id="q1-draft"]')`;
        const said = `(${band}?.innerText ?? '').replace(/\\s+/g, ' ')`;
        await wait(`!!${line} && !!${band}`, 30000);
        const show = `${line}.querySelector('[data-testid="rv-show-draft"] button')`;
        assert.equal(await evaluate(`${show}.textContent.trim()`), w.show);
        await evaluate(`${show}.click()`);
        await wait(`${said}.includes(${JSON.stringify(NEXT[0])})`, 5000);
        const words = String(await evaluate(said));
        for (const title of NEXT) assert.ok(words.includes(title), title);
        assert.equal(words.split(w.draft).length - 1 >= NEXT.length, true, words);
        assert.match(words, /5 (steps|passi) · 5 h/, 'as many as they are');
        assert.doesNotMatch(words, /~\d|\d\d:\d\d/, 'no time and no day');

        for (const [width, height] of [
          [1440, 900],
          [390, 844],
        ])
          for (const theme of ['dark', 'light']) {
            await size(width ?? 0, height ?? 0);
            const look = JSON.stringify({ theme: 'simple', mode: theme, accent: 'orange' });
            await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(look)})`);
            await evaluate('window.old = true');
            await page('Page.reload');
            await wait('!window.old', 10000);
            await toRiver();
            await wait(`!!${line} && !!${band}`, 30000);
            await evaluate(readFileSync(resolve('node_modules/axe-core/axe.min.js'), 'utf8') + ';void 0');
            // The River goes to its now line once it has drawn; the press comes after.
            await atRest();
            await evaluate(`${show}.click()`);
            // Really in sight, and it stays so: what stands at the head of the band is the band.
            const inSight = `(() => { const r = ${band}?.getBoundingClientRect(); return !!r && ${band}.contains(document.elementFromPoint(r.left + 20, r.top + 20)); })()`;
            await wait(inSight, 5000);
            await atRest();
            assert.equal(await evaluate(inSight), true, `${width} ${theme}: still in sight`);
            const found = await evaluate(
              `axe.run('[data-testid="rv-jobs-used"], [data-batch-id="q1-draft"]', { runOnly: ['wcag2a', 'wcag2aa'] }).then((r) => JSON.stringify(r.violations.map((v) => [v.id, v.nodes.map((n) => n.html.slice(0, 160))])))`,
            );
            assert.equal(found, '[]', `${width} ${theme}`);
            if (pictures) {
              const { data } = await page('Page.captureScreenshot', { format: 'png' });
              writeFileSync(
                join(pictures, `river-draft-${language}-${theme}-${width}.png`),
                Buffer.from(data, 'base64'),
              );
            }
          }

        await size(1440, 900);
        await evaluate(`document.querySelector('[data-testid="rv-save-queues"] button').click()`);
        // Its next pass freezes the batch, and the page reads it.
        await supervisor.tick();
        await wait(`!${band} && !!document.querySelector('[data-batch-id="q1-b1"]')`, 45000);
        const after = String(
          await evaluate(`document.querySelector('[data-batch-id="q1-b1"]').textContent.replace(/\\s+/g, ' ')`),
        );
        assert.ok(!after.includes(w.draft), after);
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
