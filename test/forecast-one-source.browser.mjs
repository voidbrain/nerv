// @ts-check
// F-170-T34: every view reads the same forecast. With Claude's week used up (F-170-T25), the Timeline's last landing
// and the Backlog view's forecast end of the same record name the same day, after the week resets: both forecasts are
// capped by the provider's allowance. Across the join: the service's usage snapshot and jobs, the ForecastStore and two
// views. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
const DAY = 86_400_000;

test('the Timeline and the Backlog view land a record on the same capped day', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-one-fc-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-one-fc-home-'));
  const usage = mkdtempSync(join(tmpdir(), 'nerv-one-fc-usage-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const now = Date.now();
  const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, '.000Z');
  // Claude's week is 80% used and resets in two days.
  mkdirSync(join(usage, 'allowances'));
  writeFileSync(
    join(usage, 'allowances', 'a'.repeat(64) + '.json'),
    JSON.stringify({
      version: 1,
      provider: 'claude',
      observedAt: iso(now - 60_000),
      buckets: [{ bucket: 'week', usedPercent: 80, windowMinutes: 10080, resetsAt: iso(now + 2 * DAY) }],
    }),
  );
  const node = (n, hours, over = {}) => ({
    id: `alpha:F-001-T0${n}`,
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    parent: 'F-001',
    kind: 'step',
    title: `Invented step ${n}`,
    status: 'planned',
    state: 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: hours,
    agentHours: hours,
    dependsOn: [],
    source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
    ...over,
  });
  const yesterday = new Date(now - DAY).toISOString().slice(0, 10);
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      ...measuredSteps(),
      // 8 h landed yesterday by no NERV job: it counts for Claude (owner 2026-12-14); at 80% of its week, 10 h a week.
      node(9, 8, { status: 'closed', state: 'done', closedOn: yesterday, actualHours: 8 }),
      ...[1, 2, 3, 4, 5, 6].map((n) => node(n, 4)),
    ],
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    records: [
      {
        id: 'alpha:F-001',
        repo: 'alpha',
        recordId: 'F-001',
        title: 'Invented record',
        kind: 'F',
        priority: 'P1',
        status: 'Open',
        steps: 7,
        stepsDone: 1,
      },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    codingJobList: async () => [],
  });
  store.forecastSettings().save({ queues: 1, hoursPerDay: 8 });
  const token = 'o'.repeat(32);
  const server = makeServer(store, token, {
    webRoot: root,
    language: 'en',
    timeZone: 'Europe/Rome',
    usageStore: usage,
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
      await page('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
      await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
      // The Timeline reads the allowance once the usage answer is in.
      await until(`!!${q('[data-testid="tl-sec-providers"]')}`, 10000);
      await evaluate(`${q('[data-testid="tl-sec-providers"] summary')}.click()`);
      await until(`document.querySelectorAll('[data-testid="tl-allowance"]').length === 1`, 10000);
      const timeline = await evaluate(`${q('[data-testid="tl-summary"] b')}.textContent.trim()`);

      await evaluate(`${q('[data-testid="wg-view-backlog"] button')}.click()`);
      const row = `${q('[data-testid="bl-table"]')}?.querySelector('tbody tr')`;
      await until(`!!${row}`, 10000);
      const backlog = await evaluate(`[...${row}.cells].at(-1).textContent.trim()`);
      assert.equal(backlog, timeline, 'the Backlog view ends the record on the Timeline’s last landing');

      // The cap bites: Queue A on a local model (no allowance) would land sooner than both.
      await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
      await until(`!!${q('[data-testid="tl-agent"][data-queue="1"]')}`, 10000);
      await evaluate(
        `(() => { const e = ${q('[data-testid="tl-agent"][data-queue="1"] select')}; e.value = 'opencode-local'; e.dispatchEvent(new Event('change')); })()`,
      );
      await until(`!!${q('[data-testid="tl-whatif"]')}`, 5000);
      assert.notEqual(await evaluate(`${q('[data-testid="tl-whatif"]')}.textContent.trim()`), timeline, 'capped');
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const dir of [root, home, usage]) rmSync(dir, { recursive: true, force: true });
  }
});
