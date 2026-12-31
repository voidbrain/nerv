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
import { browser } from './fixtures/browser.mjs';

const TITLES = [
  'The calendar shows week numbers',
  'The list keeps its order',
  'A photo opens at full size',
  'The search finds a name without accents',
  'A reminder can be moved to tomorrow',
  'The page says when it was last read',
];
const WORDS = {
  en: { draft: 'draft: starts after Save', show: 'Show the draft', todo: 'to do' },
  it: { draft: 'bozza: parte dopo Salva', show: 'Mostra la bozza', todo: 'da fare' },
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
    const until = { steps: 6 };
    const run = {
      runner: /** @type {const} */ ('claude'),
      model: 'default',
      start: /** @type {const} */ ('now'),
      until,
    };
    store.forecastSettings().save({ queues: 1, runs: [run] });
    let used = true;
    /** @returns {any} */
    const health = () => [
      {
        queue: 1,
        state: 'waiting',
        batch: null,
        wait: used ? 'its jobs are used up' : null,
        causes: used ? ['approval-limit'] : [],
        since: null,
        action: null,
        noEnd: null,
        standing: null,
        agent: 'claude',
      },
    ];
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      queueControls: () => [],
      queueHealth: health,
      queuesSaved: () => (used = false),
    });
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
        await wait(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
        await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
        const line = `document.querySelector('[data-testid="rv-jobs-used"]')`;
        const band = `document.querySelector('[data-batch-id="q1-draft"]')`;
        const said = `(${band}?.textContent ?? '').replace(/\\s+/g, ' ')`;
        await wait(`!!${line} && !!${band}`, 30000);
        const show = `${line}.querySelector('[data-testid="rv-show-draft"] button')`;
        assert.equal(await evaluate(`${show}.textContent.trim()`), w.show);
        await evaluate(`${show}.click()`);
        await wait(`${said}.includes(${JSON.stringify(TITLES[0])})`, 5000);
        const words = String(await evaluate(said));
        for (const title of TITLES) assert.ok(words.includes(title), title);
        assert.equal(words.split(w.draft).length - 1 >= TITLES.length, true, words);
        assert.doesNotMatch(words, /~\d|\d\d:\d\d/, 'no time and no day');

        await evaluate(readFileSync(resolve('node_modules/axe-core/axe.min.js'), 'utf8') + ';void 0');
        for (const [width, height] of [
          [1440, 900],
          [390, 844],
        ])
          for (const theme of ['dark', 'light']) {
            await size(width ?? 0, height ?? 0);
            await evaluate(`document.documentElement.dataset.theme = '${theme}'`);
            await new Promise((done) => setTimeout(done, 400));
            await evaluate(`${show}.click()`);
            await wait(
              `(() => { const r = ${band}?.getBoundingClientRect(); return !!r && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth; })()`,
              5000,
            );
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
        await wait(`!${band} && !!document.querySelector('[data-batch-id="q1-b1"]')`, 30000);
        const after = String(
          await evaluate(`document.querySelector('[data-batch-id="q1-b1"]').textContent.replace(/\\s+/g, ' ')`),
        );
        assert.ok(!after.includes(w.draft), after);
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
