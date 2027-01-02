// @ts-check
// F-170-T30 (owner 2026-12-11: "plan F-171-T03 for tomorrow at 9am"): keeping one of the owner's steps under the
// Timeline's Not scheduled takes a time of day too (19:00 by default); the kept time is saved in NERV's SQLite and the
// calendar draws the session at that time. Italian and English; axe clean. In Chrome (run `npm run build` first).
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
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

const WORDS = {
  en: { time: 'Session time', keep: 'Keep', session: 'Session' },
  it: { time: 'Ora della sessione', keep: 'Tieni', session: 'Sessione' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a step kept at 09:00 is saved with its time and drawn at that time (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-keep-time-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-keep-time-home-'));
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
            title: 'Invented owner check',
            status: 'planned',
            state: 'available',
            areas: ['core'],
            area: 'core',
            ownerKind: 'check',
            ownerHours: 0.25,
            agentHours: 0,
            remainingHours: 0.25,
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
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          const row = `[...document.querySelectorAll('[data-testid="tl-unscheduled"] tbody tr')].find((r) => r.textContent.includes('F-001-T01'))`;
          await until(`!!${row}`, 10000);

          // The time box is named, 19:00 by default; set to 09:00, then Keep on the step's row.
          const box = '[data-testid="tl-keep-time"] input';
          assert.equal(await evaluate(`${q(box)}.value`), '19:00');
          assert.equal(await evaluate(`${q(box)}.labels[0].textContent.trim()`), w.time);
          await evaluate(`{const b=${q(box)};b.value='09:00';b.dispatchEvent(new Event('change',{bubbles:true}))}`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="tl-sec-unscheduled"]')), {
            violations: [],
            undecided: [],
          });
          await evaluate(
            `[...${row}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(w.keep)}).click()`,
          );
          await until(`!${row}`, 10000);
          // The row goes at once; the save reaches the service a moment later.
          for (let i = 0; i < 50 && !store.forecastSettings().get().times; i++)
            await new Promise((r) => setTimeout(r, 100));
          const saved = store.forecastSettings().get();
          assert.equal(saved.times?.['alpha:F-001-T01'], '09:00');
          assert.ok(saved.confirmed?.['alpha:F-001-T01']);

          // The calendar draws the kept session at 09:00, in its words.
          const calendar = '[data-testid="tl-sec-calendar"]';
          await until(`(${text(calendar)}).includes(${JSON.stringify(w.session + ' 09:00')})`, 10000);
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
