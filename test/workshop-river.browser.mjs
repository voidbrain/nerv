// @ts-check
// F-181-T03: the batch river, a Workshop Steps view (layout A, F-181-T04, 🧱 Bricks bx-river): one column per queue,
// its closed batch running now and the batches its refill makes after it from the Workshop order, each with its
// forecast start; night runs and owner sessions as lanes in the future, blockers across the river; a batch click
// opens its steps in a side panel, a step there opens the task panel. Italian and English; axe clean; no horizontal
// scroll at 390 px. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { dayLabel } from '../src/dates.ts';
import { isoDay } from '../src/forecast.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    queue: 'Queue 2',
    now: /^now \d\d:\d\d$/,
    from: 'from',
    session: 'Owner session',
    blocked: 'Blocked',
    free: '3 h free',
    freeAny: /· [\d.]+ h free$/,
    zoom: 'Zoom out',
    day: 'Day',
    planned: 'Planned: 2 queues (set here, not read from running agents)',
  },
  it: {
    queue: 'Coda 2',
    now: /^adesso \d\d:\d\d$/,
    from: 'dal',
    session: 'Sessione tua',
    blocked: 'Bloccato',
    free: '3 h liberi',
    freeAny: /· [\d.]+ h liberi$/,
    zoom: 'Riduci',
    day: 'Giorno',
    planned: 'Previste: 2 code (impostate qui, non lette dagli agenti in esecuzione)',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the batch river shows each queue's batches and opens their steps (${language})`,
    { timeout: 180000 },
    async () => {
      const words = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-home-'));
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
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          // 22 ready steps: two queues of ten running, and two more for queue 1's next batch.
          ...Array.from({ length: 22 }, (_, i) => node(i + 1)),
          // One waits on step 1, so a later batch takes it.
          node(30, { state: 'locked', dependsOn: ['alpha:F-001-T01'] }),
          { ...node(40), title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.25, agentHours: 0 },
        ],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T30', kind: 'dependency' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      // bx-river draws the selection's lines on an SVG over the whole river, so axe cannot decide the text under it:
      // textContrast measures that text instead.
      // 🧱 bricks:B-013: bx-batch-band's button name lacks its visible text (label-content-name-mismatch); only that rule
      // on the bands is left out until the fix is released.
      const AXE = `${axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })}.then((r) => ({ ...r, violations: r.violations.filter((v) => !(v.id === 'label-content-name-mismatch' && v.targets.every((t) => t.startsWith('bx-batch-band')))) }))`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
          await evaluate(`${button('wg-view-river')}.click()`);
          await until(`!!${river}?.querySelector('bx-river bx-batch-band')`, 10000);

          // One column per queue, the running batches, the queued one and the step a later batch takes.
          const heads = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-head')].map((h) => h.textContent.trim())`,
          );
          assert.equal(heads.length, 2);
          assert.equal(heads[1].replace(/\u00a0/g, ' '), words.queue);
          // F-170-T22: the queue count is a plan, said in words until the running queues drive it.
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="rv-planned"]').textContent.trim()`),
            words.planned,
          );
          const zone = (z) =>
            `[...${river}.querySelectorAll('[data-zone="${z}"] bx-batch-band')].map((b) => b.dataset.batchId)`;
          assert.deepEqual(await evaluate(zone('running')), ['q1-b1', 'q2-b1']);
          assert.deepEqual(await evaluate(zone('queued')), ['q1-b2']);
          assert.match(await evaluate(`${river}.querySelector('.bx-rv-now').textContent.trim()`), words.now);
          // Each batch says when it starts.
          assert.match(
            await evaluate(`${river}.querySelector('[data-batch-id="q1-b2"]').textContent`),
            new RegExp(`Q1·2 · ${words.from} `),
          );
          // F-181-T05: the future zone by day: a date line per day from today, each night a planned band with its free
          // hours, the owner's session a mark on its day; the zoom in the page's words.
          const days = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-day')].map((d) => d.querySelector('.bx-rv-day-line').textContent.trim())`,
          );
          assert.equal(days.length, 7, JSON.stringify(days));
          assert.equal(days[0], dayLabel(isoDay(Date.now()), language));
          const nights = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-night')].map((n) => n.dataset.planned + ' ' + n.textContent.replace(/\\s+/g, ' ').trim())`,
          );
          assert.equal(nights.length, 7, JSON.stringify(nights));
          // The night queue's work fills the first nights; the later ones keep all 3 h free.
          assert.ok(
            nights.every((n) => n.startsWith('true ') && words.freeAny.test(n)),
            JSON.stringify(nights),
          );
          assert.ok(
            nights.some((n) => n.endsWith(words.free)),
            JSON.stringify(nights),
          );
          const marks = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-mark')].map((m) => m.textContent.trim())`,
          );
          assert.ok(
            marks.some((m) => m.startsWith(words.session)),
            JSON.stringify(marks),
          );
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-lane').length`), 0, 'days replace the lanes');
          assert.equal(await evaluate(`${river}.querySelector('.bx-rv-zoom-level').textContent.trim()`), words.day);
          assert.equal(
            await evaluate(`!!${river}.querySelector('.bx-rv-zoom-btn[aria-label="${words.zoom}"]')`),
            true,
            'the zoom buttons in the page words',
          );

          // A batch click opens its steps; a step opens the task panel.
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b2"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          const panel = await evaluate(`document.querySelector('[data-testid="rv-panel"]').innerText`);
          assert.match(panel, /Invented step 21/);
          assert.match(panel, /Invented step 30/);
          // B-295: a step reads as its project's name and its ID (the shared formatter), never the bare repository id.
          assert.match(panel, /Alpha:F-001-T21/);
          assert.doesNotMatch(panel, /alpha:F-001/);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(textContrast('nerv-river')), [], 'every river text reads at WCAG AA');
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`!!${river}.querySelector('bx-river [role="tablist"]')`, 10000);
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe on the phone');

          await evaluate(`document.querySelector('[data-testid="rv-step"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 10000);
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
