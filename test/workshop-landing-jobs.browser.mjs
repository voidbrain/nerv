// @ts-check
// F-191-T13, F-238-T04: a train in flight names its failed CI job, a link to its run, on the landing board, and in
// its panel its expected merge time (its start plus the measured landing time, F-170-T24); F-238-T10: the panel names
// every CI job with its state in words, and the reruns; the PR of NERV's own landing waits on
// its repository's lander card; the home Agenda card has one line per train in flight, and the line opens the Workshop's
// river at the landing board. Italian and English; axe clean. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const RUN = 'https://github.com/voidbrain/alpha/actions/runs/9/job/10';
const WORDS = {
  en: {
    expected: 'merge expected',
    agenda: 'Train #101',
    nerv: 'NERV landing',
    progress: 'In progress',
    jobs: [
      'CI jobs',
      'unit · passed',
      'build · running',
      'lint · queued',
      'pages · cancelled with no runner',
      '2 reruns',
    ],
    failed: /^browser \(it\).*· failed$/,
  },
  it: {
    expected: 'merge previsto',
    agenda: 'Treno #101',
    nerv: 'Atterraggio NERV',
    progress: 'In corso',
    jobs: [
      'Job della CI',
      'unit · superato',
      'build · in corso',
      'lint · in coda',
      'pages · annullato senza runner',
      '2 rilanci',
    ],
    failed: /^browser \(it\).*· fallito$/,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a train names its failed CI job, its panel the expected merge; the Agenda opens the landing board (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-landing-jobs-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-landing-jobs-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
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
      const startedAt = new Date(Date.now() - 10 * 60_000).toISOString();
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexLanding: async () => ({ state: 'ready', hours: 0.5 }),
        agenda: async () => ({
          state: 'ready',
          agenda: { day: '2026-12-15', todo: [], done: [], merged: [], running: [], inReview: [], next: [] },
          repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
          commands: [],
        }),
        landingZone: async () => ({
          state: 'ready',
          prs: [],
          trains: [
            {
              repo: 'alpha',
              number: null,
              members: [61],
              checks: 'waiting',
              failed: [],
              landed: false,
              mergedAt: null,
              startedAt,
              prs: [{ number: 61, title: 'Invented feature', checks: 'waiting', merged: false }],
              nerv: true,
            },
            {
              repo: 'alpha',
              number: 101,
              members: [11, 12],
              checks: 'failed',
              failed: [{ name: 'browser (it)', url: RUN }],
              landed: false,
              mergedAt: null,
              startedAt,
              prs: [11, 12].map((number) => ({
                number,
                title: `Invented PR ${number}`,
                checks: 'failed',
                merged: false,
              })),
              reruns: 2,
              jobs: [
                { name: 'unit', state: 'passed', url: '' },
                { name: 'browser (it)', state: 'failed', url: RUN },
                { name: 'build', state: 'running', url: '' },
                { name: 'lint', state: 'queued', url: '' },
                { name: 'pages', state: 'cancelled', url: '' },
              ],
            },
          ],
        }),
      });
      const token = 'j'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      const zone = '[data-testid="wg-river"] [data-testid="rv-board"]';
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          // The Agenda: one line per train in flight, in In progress, a link to the river's landing board.
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`!!${q('[data-testid="ag-train"]')}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          const lines = await evaluate(
            `[...document.querySelectorAll('[data-testid="ag-progress"] [data-testid="ag-train"]')].map((a) => [a.textContent.replace(/\\s+/g, ' ').trim(), new URL(a.href).pathname + new URL(a.href).search])`,
          );
          assert.equal(lines.length, 2, JSON.stringify(lines));
          assert.ok(
            lines.some(([t]) => t.includes(w.agenda)),
            JSON.stringify(lines),
          );
          assert.ok(
            lines.some(([t]) => t.includes(w.nerv)),
            JSON.stringify(lines),
          );
          assert.ok(
            lines.every(([, href]) => href === '/workshop?river=landing'),
            JSON.stringify(lines),
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-agenda-card')), { violations: [], undecided: [] }, 'agenda axe');

          // Following the line opens the river with the landing board in view.
          await evaluate(`${q('[data-testid="ag-train"]')}.click()`);
          await until(`!!${q(zone)}`, 30000);
          await until(
            `(() => { const r = ${q(zone)}.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })()`,
            10000,
          );
          assert.match(await evaluate(text(zone + ' [data-row="landers"]')), /#61/, "NERV's own landing waits");
          await evaluate(`${q(zone + ' [data-train-id="alpha#101"] button')}.click()`);
          const panel = '[data-testid="wg-river"] bx-train-panel';
          await until(`!!${q(panel)}`, 10000);
          const landing = await evaluate(text(panel));
          assert.ok(landing.includes('Invented PR 11'), 'a PR cell names its title');
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll(${JSON.stringify(zone + ' a')})].find((a) => a.textContent.trim().startsWith('browser (it)'))?.href ?? null`,
            ),
            RUN,
            'the failed job opens its run',
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            'river axe',
          );
          // B-510: the train's panel says merge once: its Merge fact, then the time.
          const facts = await evaluate(text(panel));
          assert.match(facts, /Merge \S/);
          assert.ok(!facts.includes(w.expected), `the panel does not repeat merge: ${facts}`);
          assert.doesNotMatch(facts, /merge\s+merge/i);
          for (const said of w.jobs) assert.ok(facts.includes(said), `${said}: ${facts}`);
          const failed = await evaluate(
            `(() => { const a = [...document.querySelectorAll(${JSON.stringify(panel + ' a')})].find((x) => x.textContent.startsWith('browser (it)')); return a && [a.href, a.closest('li').textContent.replace(/\\s+/g, ' ').trim()]; })()`,
          );
          assert.equal(failed?.[0], RUN, 'the failed job opens its run from the panel');
          assert.match(failed[1], w.failed);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun(panel)), { violations: [], undecided: [] }, 'panel axe');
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
