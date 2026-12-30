// @ts-check
// F-170-T10: the calendar says in one line what can be dragged, names its weekdays in the page's language, and lists
// each session's text to paste (the owner steps' code spans, from the agenda); F-207-T01: so does each Your turn row. Italian and English; axe clean. In
// Chrome (run `npm run build` first). Neutral invented data.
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

// B-496 (as B-347): one fixed clock (a Monday morning) for this process, the server in it and the page. On the
// machine's clock, a Sunday after the 19:00 session left the Calendar's week with no session to open.
const CLOCK = pinClock();

const WORDS = {
  en: { hint: /^Drag a session to another day/, monday: 'Mon', paste: 'To paste' },
  it: { hint: /^Trascina una sessione su un altro giorno/, monday: 'lun', paste: 'Da incollare' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the calendar's drag hint, weekdays and each session's text to paste, on Your turn too (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-cal-paste-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-cal-paste-home-'));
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
        agenda: async () => ({
          state: 'ready',
          agenda: { todo: [{ id: 'alpha:F-001-T01', paste: ['nerv doctor', 'open the invented page'] }] },
          repos: [],
        }),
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

          const calendar = '[data-testid="tl-sec-calendar"]';
          assert.match(await evaluate(text('[data-testid="tl-cal-hint"]')), w.hint);
          assert.ok((await evaluate(text(calendar))).includes(w.monday), 'weekdays in the page language');
          // F-207-T01: the text to paste lives inside the session's own panel, in each step's "To paste" section,
          // one code block per text with a copy button; the separate "To paste in each session" section is gone.
          assert.equal(await evaluate(q('[data-testid="tl-cal-paste"]') + ' === null'), true, 'no separate section');
          await until(`!!${q('nerv-timeline [data-cal-session]')}`, 10000);
          await evaluate(`${q('nerv-timeline [data-cal-session] button')}.click()`);
          const paste = 'nerv-group-panel [data-testid="gp-paste"]';
          await until(`!!${q(paste)}`, 10000);
          // The heading names the step as the cards do: project, ID, then its title.
          assert.match(
            await evaluate(text(paste + ' summary')),
            new RegExp(`F-001-T01.*Invented owner check.*${w.paste}`),
          );
          await evaluate(`${q(paste + ' summary')}.click()`);
          assert.deepEqual(
            await evaluate(`[...document.querySelectorAll('${paste} bx-copy-block code')].map((c) => c.textContent)`),
            ['nerv doctor', 'open the invented page'],
          );
          // The copy button puts exactly the block's text on the clipboard.
          await evaluate(
            `window.__copied = []; navigator.clipboard.writeText = (t) => { window.__copied.push(t); return Promise.resolve(); }`,
          );
          await evaluate(`document.querySelectorAll('${paste} bx-copy-block button')[1].click()`);
          assert.deepEqual(await evaluate('window.__copied'), ['open the invented page']);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun(calendar)), { violations: [], undecided: [] });
          // The Your turn row keeps the same "To paste" section, one block per text.
          await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
          const turnPaste = '[data-testid="wg-turn-paste"]';
          await until(`!!${q(turnPaste)}`, 10000);
          assert.match(await evaluate(text(turnPaste + ' summary')), new RegExp(w.paste));
          await evaluate(`${q(turnPaste + ' summary')}.click()`);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('${turnPaste} bx-copy-block code')].map((c) => c.textContent)`,
            ),
            ['nerv doctor', 'open the invented page'],
          );
          assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]')), { violations: [], undecided: [] });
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
