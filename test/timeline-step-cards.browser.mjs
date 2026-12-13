// @ts-check
// F-170-T16 (owner 2026-12-07: "card format, project, title, duration, desc, more on click"): in the Timeline's
// calendar a session is a container card (its kind, time and length) and each of its steps is a card of its own with
// the project's icon, the title, the hours and one line; a click or Enter on a step card opens the step's panel. Axe
// in every theme, en and it. In Chrome (run `npm run build` first). Neutral invented data.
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

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
// The page's clock starts on a fixed Monday morning, so the week view holds the week's sessions (B-347).
const MONDAY_MORNING = Date.parse('2026-12-07T08:00:00Z');
const PIN_CLOCK = `(() => {
  const RealDate = Date;
  const shift = ${MONDAY_MORNING} - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + shift); else super(...a); }
    static now() { return RealDate.now() + shift; }
  };
})();`;
const select = (index, value) =>
  `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-170-T16: session steps are cards that open their step (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-step-cards-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-step-cards-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: Array.from({ length: 3 }, (_, i) => ({
        id: `alpha:${id(i + 1)}`,
        repo: 'alpha',
        stepId: id(i + 1),
        parent: 'F-001',
        kind: 'step',
        title: `Invented check ${i + 1}`,
        status: 'planned',
        state: 'available',
        ownerKind: 'check',
        ownerHours: 0.25,
        agentHours: 0,
        areas: ['core'],
        area: 'core',
        dependsOn: [],
        placement: i + 1,
        source: { file: `docs/work/tasks/${id(i + 1)}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: '🧪', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        await until(`!!${q('nerv-timeline [data-cal-view="week"]')}`, 10000);
        await evaluate(`${q('nerv-timeline [data-cal-view="week"]')}.click()`);
        await until(`!!${q('nerv-timeline bx-step-card[data-cal-item] button')}`, 10000);

        // The session's own card names its kind and length, never the run-on list of its steps.
        const session = await evaluate(`${q('nerv-timeline bx-step-card[data-cal-session]')}.innerText`);
        assert.match(session, /\d+ min/);
        assert.doesNotMatch(session, /F-001-T/, 'the steps are cards of their own, not words in the session');
        // Each step's card: project icon, title, hours and one line.
        const card = await evaluate(`${q('nerv-timeline bx-step-card[data-cal-item="alpha:F-001-T01"]')}.innerText`);
        for (const part of ['🧪', 'Invented check 1', '0.25 h', 'Alpha:F-001-T01 · core'])
          assert.ok(card.includes(part), `the card shows ${part}: ${card}`);

        // A click opens the step's panel.
        await evaluate(`${q('nerv-timeline bx-step-card[data-cal-item="alpha:F-001-T01"] button')}.click()`);
        await until(`${q('#wg-panel-title')}?.textContent.trim() === 'Invented check 1'`, 10000);
        // Enter on another step's card opens that one.
        await evaluate(`${q('nerv-timeline bx-step-card[data-cal-item="alpha:F-001-T02"] button')}.focus()`);
        await page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          text: '\r',
          windowsVirtualKeyCode: 13,
        });
        await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await until(`${q('#wg-panel-title')}?.textContent.trim() === 'Invented check 2'`, 10000);

        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await evaluate(select(1, theme));
            await evaluate(select(2, mode));
            await new Promise((done) => setTimeout(done, 150));
            assert.deepEqual(
              await evaluate(axeRun('nerv-timeline bx-calendar')),
              { violations: [], undecided: [] },
              `axe ${theme} · ${mode}`,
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
