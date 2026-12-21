// @ts-check
// F-181-T50: a landing train's head shows its CI jobs as a segmented meter (🧱 Bricks bx-meter segments,
// bricks:F-033-T40) beside the merged-PRs meter: one segment per job (passed ok, failed danger, running or rerun
// running, the rest neutral), named "N/M done · failed: <job>" (or "· running: <job>") in English and Italian.
// At 1440 and 390 px; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

const WORDS = {
  en: { failed: '1/4 done · failed: browser (it)', running: '2/4 done · running: test' },
  it: { failed: '1/4 fatti · fallito: browser (it)', running: '2/4 fatti · in corso: test' },
};

/** @param {number} number @param {readonly { name: string, state: string }[]} jobs */
const train = (number, jobs) => ({
  repo: 'alpha',
  number,
  members: [number + 1],
  checks: jobs.some((j) => j.state === 'failed') ? 'failed' : 'running',
  failed: [],
  landed: false,
  mergedAt: null,
  startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  prs: [{ number: number + 1, title: `Invented PR ${number + 1}`, checks: 'running', merged: false }],
  jobs: jobs.map((j) => ({ ...j, url: '' })),
  reruns: 0,
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a landing train's head shows its CI jobs as a segmented meter (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-train-jobs-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-train-jobs-home-'));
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
      liveIndexLanding: async () => ({ state: 'ready', hours: 0.5 }),
      landingZone: async () => ({
        state: 'ready',
        trains: [
          train(100, [
            { name: 'lint', state: 'passed' },
            { name: 'browser (it)', state: 'failed' },
            { name: 'test', state: 'running' },
            { name: 'docs', state: 'queued' },
          ]),
          train(200, [
            { name: 'lint', state: 'passed' },
            { name: 'unit', state: 'passed' },
            { name: 'test', state: 'rerun' },
            { name: 'docs', state: 'queued' },
          ]),
        ],
      }),
    });
    const token = 'm'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const zone = '[data-testid="wg-river"] [data-zone="landing"]';
    const meters = `[...document.querySelectorAll(${JSON.stringify(zone + ' bx-meter.bx-rv-train-jobs')})]`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          if (width === 1440)
            await page('Page.navigate', { url: origin + '/workshop?river=landing#code=' + login.code });
          await until(`${meters}.length === 2`, 30000);
          const read = await evaluate(
            `${meters}.map((m) => ({ label: m.getAttribute('aria-label'), now: m.getAttribute('aria-valuenow'), max: m.getAttribute('aria-valuemax'), segs: [...m.querySelectorAll('.bx-meter-seg')].map((s) => s.getAttribute('data-state')), beside: !!m.parentElement.querySelector('bx-meter.bx-rv-train-progress') }))`,
          );
          assert.deepEqual(
            read,
            [
              { label: w.failed, now: '1', max: '4', segs: ['ok', 'danger', 'running', 'neutral'], beside: true },
              { label: w.running, now: '2', max: '4', segs: ['ok', 'ok', 'running', 'neutral'], beside: true },
            ],
            `at ${width}`,
          );
          // Visible: the meter has room in the train head at both widths.
          const sizes = await evaluate(`${meters}.map((m) => m.getBoundingClientRect().width)`);
          assert.ok(
            sizes.every((s) => s > 40),
            `meters drawn at ${width}: ${JSON.stringify(sizes)}`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            `river axe at ${width}`,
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
