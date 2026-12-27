// @ts-check
// F-170-T17 (owner 2026-12-07: "should be connected with your turn?"): Your turn and the Timeline's calendar read one
// list of the owner's steps, each with its session. Keep in Your turn, see it on the calendar; move it on the
// calendar, see it in Your turn; pick a day in Your turn. Italian and English; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

const WORDS = {
  en: { unscheduled: 'Not scheduled', session: 'Session', keep: 'Keep' },
  it: { unscheduled: 'Non programmato', session: 'Sessione', keep: 'Tieni' },
};

/** The day after a YYYY-MM-DD day. */
const nextDay = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(y, m - 1, d + 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Your turn and the calendar share each owner step's session (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-turn-sessions-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-turn-sessions-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, extra = {}) => ({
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
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [node(1), node(2, { title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.25, agentHours: 0 })],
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
    // F-170-T10: kept sessions live in NERV's SQLite.
    const kept = () => store.forecastSettings().get().confirmed?.['alpha:F-001-T02'] ?? null;
    const keptBecomes = async (day) => {
      for (let i = 0; i < 50 && kept() !== day; i++) await new Promise((done) => setTimeout(done, 100));
      assert.equal(kept(), day);
    };
    const turnSession = '[data-testid="wg-turn-session"]';
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        // The page is English until NERV's language arrives.
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`!!${q(turnSession)}`, 10000);

        // Not kept yet: the row says Not scheduled with the session the forecast proposes, and offers Keep.
        assert.match(await evaluate(text(turnSession)), new RegExp(`^${w.unscheduled}`));
        assert.match(await evaluate(text(turnSession)), /19:00/);
        const proposed = await evaluate(`${q(turnSession + ' input[type="date"]')}.value`);
        assert.match(proposed, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(kept(), null);

        // Keep in Your turn: the row says Session, and the calendar's session is kept.
        await evaluate(`${q(turnSession + ' [data-testid="wg-turn-keep"]')}.click()`);
        await until(`(${text(turnSession)}).startsWith(${JSON.stringify(w.session)})`, 5000);
        await keptBecomes(proposed);
        assert.equal(await evaluate(`!!${q(turnSession + ' [data-testid="wg-turn-keep"]')}`), false);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]')), { violations: [], undecided: [] });

        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        const calSession = 'nerv-timeline bx-calendar button[draggable="true"]';
        await until(`!!${q(calSession)}`, 10000);
        // F-170-T16 (deliberate change, owner 2026-12-07 "card format"): the session's card names its kind and length,
        // and its step is a card of its own beside it in the same day, no longer words in the session's label.
        assert.match(await evaluate(text(calSession)), new RegExp(`^${w.session} ·`));
        assert.equal(
          await evaluate(
            `${q(calSession)}.closest('[data-cal-day], [data-cal-at]').querySelector('bx-step-card[data-cal-item="alpha:F-001-T02"]')?.innerText.includes('Invented owner check') ?? false`,
          ),
          true,
          "the session's step is a card in its day",
        );
        assert.equal(
          (await evaluate(text('[data-testid="tl-unscheduled"]'))).includes('Invented owner check'),
          false,
          'a kept step is no longer under Not scheduled',
        );

        // Move it on the calendar (arrow key, as a drag): Your turn shows the new day.
        await evaluate(
          `${q(calSession)}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`,
        );
        const moved = nextDay(proposed);
        await keptBecomes(moved);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`${q(turnSession + ' input[type="date"]')}?.value === ${JSON.stringify(moved)}`, 10000);
        assert.match(await evaluate(text(turnSession)), new RegExp(`^${w.session}`));

        // A day picked in Your turn is kept, and the calendar has it.
        const picked = nextDay(moved);
        await evaluate(
          `(() => { const i = ${q(turnSession + ' input[type="date"]')}; i.value = ${JSON.stringify(picked)}; i.dispatchEvent(new Event('change')); })()`,
        );
        await keptBecomes(picked);

        // F-170-T10: Not scheduled is a filter of the list; a kept step leaves it. The settings survive a reload,
        // and settings left on this device by an older page move to the service once. Requirement changed (F-268-T03): not
        // its queues, as only the owner's own Save sets those.
        const kind = q('[data-testid="wg-list-kind"]');
        const pick = (v) =>
          `(() => { const s = ${kind}; s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })()`;
        await evaluate(pick('not-scheduled'));
        await until(`!${q(turnSession)}`, 5000);
        await evaluate(pick(''));
        await until(`!!${q(turnSession)}`, 5000);
        await evaluate(`localStorage.setItem('nerv.workshop.forecast', JSON.stringify({ queues: 3, hoursPerDay: 6 }))`);
        store.forecastSettings().save({});
        // A fragment-only change does not reload the page: navigate away first, then sign in again.
        const again = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/workshop#code=' + again.code });
        for (let i = 0; i < 100 && store.forecastSettings().get().hoursPerDay !== 6; i++)
          await new Promise((done) => setTimeout(done, 100));
        assert.deepEqual(store.forecastSettings().get(), { hoursPerDay: 6 });
        await until(`localStorage.getItem('nerv.workshop.forecast') === null`, 5000);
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
