// @ts-check
// F-185-T12 (split from F-185-T11): the River's running batch and the Timeline's queue rows say when a queue takes no
// new step while merging catches up (its next step's repository and its open PR count against the limit), or that the
// count cannot be read and why, in Chrome (run `npm run build` first). Italian and English; axe at 1440 and 390 px.
// Neutral invented data.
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
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      counted: 'Waiting: merging catches up · Alpha has 23 ready PRs (limit 10)',
      unknown: 'Waiting: the open PRs of Beta cannot be counted (gh failed: offline)',
    },
  ],
  [
    'it',
    {
      counted: 'In attesa: le unioni recuperano · Alpha ha 23 PR pronte (limite 10)',
      unknown: 'In attesa: le PR aperte di Beta non si possono contare (gh failed: offline)',
    },
  ],
])) {
  test(`the River and the Timeline queue rows say the open PR wait (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-pr-wait-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-pr-wait-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, placement) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      placement,
      remainingHours: 2,
      dependsOn: [],
      category: 'code',
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [...measuredSteps(), step('alpha:F-001-T01', 1), step('beta:F-010-T01', 2)],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
    store.queues().freeze(1, ['alpha:F-001-T01']);
    store.queues().freeze(2, ['beta:F-010-T01']);
    const waits = {
      alpha: { repo: 'alpha', open: 23, limit: 10 },
      beta: { repo: 'beta', open: null, limit: 10, why: 'gh failed: offline' },
    };
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      queuePrWait: (/** @type {{ steps: { step: string }[] }} */ b) =>
        waits[/** @type {'alpha' | 'beta'} */ (b.steps[0].step.split(':')[0])],
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const gantt = `(document.querySelector('[data-testid="wg-timeline"] bx-gantt')?.textContent ?? '').replace(/\\s+/g, ' ')`;
    const pick = (sel, value) =>
      `(() => { const s = document.querySelector('${sel}'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('wg-view-river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(AXE_SOURCE);
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          // The River: each running batch's head says its queue's wait.
          await evaluate(`${button('wg-view-river')}.click()`);
          await until(`(${river}?.textContent ?? '').includes(${JSON.stringify(words.counted)})`, 15000);
          // At 390 the 1440 px River is still up for a moment: read it once it has its phone form, a tab per queue.
          if (width === 390) await until(`!${river}.querySelector('.bx-rv-head-name')`, 10000);
          // On the phone the River shows one queue at a time: Queue 2's wait is read at 1440.
          if (width === 1440) assert.ok((await evaluate(`${river}.textContent`)).includes(words.unknown));
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            NO_FINDINGS,
            `axe on the River at ${width}`,
          );
          assert.deepEqual(await evaluate(textContrast('nerv-river')), [], `River text contrast at ${width}`);
          // The Timeline's rows by queue: a queue's heading says its wait (the forecast runs this fixture on Queue 1
          // and the night, so Queue 2's row is not drawn; the River said its uncountable wait above).
          await evaluate(`${button('wg-view-timeline')}.click()`);
          await until(`!!document.querySelector('[data-testid="tl-rows"] select')`, 10000);
          await evaluate(pick('[data-testid="tl-rows"] select', 'queue'));
          await until(`${gantt}.includes(${JSON.stringify(words.counted)})`, 15000);
          // On the phone the page's sticky toolbar covers what is scrolled under it: axe reads the rows themselves.
          await evaluate(
            `document.querySelector('nerv-timeline bx-gantt .bx-gantt-group-row')?.scrollIntoView({ block: 'center' })`,
          );
          assert.deepEqual(
            // The fold glyph and the ticks bars cover, as the Timeline's other tests name them.
            await evaluate(
              axeRun('nerv-timeline bx-gantt', {
                '.bx-gantt-tick': 'covered by bars',
                '.bx-gantt-group-btn': 'glyph',
              }),
            ),
            NO_FINDINGS,
            `axe on the Timeline at ${width}`,
          );
        }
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
