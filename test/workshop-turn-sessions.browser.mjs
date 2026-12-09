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
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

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
    const kept = `JSON.parse(localStorage.getItem('nerv.workshop.forecast') ?? '{}').confirmed?.['alpha:F-001-T02'] ?? null`;
    const turnSession = '[data-testid="wg-turn-session"]';
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`!!${q(turnSession)}`, 10000);

        // Not kept yet: the row says Not scheduled with the session the forecast proposes, and offers Keep.
        assert.match(await evaluate(text(turnSession)), new RegExp(`^${w.unscheduled}`));
        assert.match(await evaluate(text(turnSession)), /19:00/);
        const proposed = await evaluate(`${q(turnSession + ' input[type="date"]')}.value`);
        assert.match(proposed, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(await evaluate(kept), null);

        // Keep in Your turn: the row says Session, and the calendar's session is kept.
        await evaluate(`${q(turnSession + ' [data-testid="wg-turn-keep"]')}.click()`);
        await until(`(${text(turnSession)}).startsWith(${JSON.stringify(w.session)})`, 5000);
        assert.equal(await evaluate(kept), proposed);
        assert.equal(await evaluate(`!!${q(turnSession + ' [data-testid="wg-turn-keep"]')}`), false);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]')), { violations: [], undecided: [] });

        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        const calSession = 'nerv-timeline bx-calendar button[draggable="true"]';
        await until(`!!${q(calSession)}`, 10000);
        assert.match(await evaluate(text(calSession)), new RegExp(`^${w.session} ·.*F-001-T02`));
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
        await until(`${kept} === ${JSON.stringify(moved)}`, 5000);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`${q(turnSession + ' input[type="date"]')}?.value === ${JSON.stringify(moved)}`, 10000);
        assert.match(await evaluate(text(turnSession)), new RegExp(`^${w.session}`));

        // A day picked in Your turn is kept, and the calendar has it.
        const picked = nextDay(moved);
        await evaluate(
          `(() => { const i = ${q(turnSession + ' input[type="date"]')}; i.value = ${JSON.stringify(picked)}; i.dispatchEvent(new Event('change')); })()`,
        );
        await until(`${kept} === ${JSON.stringify(picked)}`, 5000);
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
