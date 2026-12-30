// @ts-check
// B-269 (owner 2026-12-08: "calendar, what happens if i plan tasks in a slot but then i can't do them and they pass?"):
// a kept session whose day passed with its step open is marked missed, in words and with an icon, in Your turn and
// under the Timeline's Not scheduled, and the step is proposed for the next free session until the owner keeps one
// again. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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
  en: { missed: 'Missed on', unscheduled: 'Not scheduled', keep: 'Keep', session: 'Session' },
  it: { missed: 'Saltata il', unscheduled: 'Non programmato', keep: 'Tieni', session: 'Sessione' },
};
const PAST = '2020-01-05';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a kept session that passed is missed and its step moves on (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-missed-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-missed-home-'));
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
    store.forecastSettings().save({ confirmed: { 'alpha:F-001-T01': PAST } });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
    const turnSession = '[data-testid="wg-turn-session"]';
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-todo"]')}`, 30000);
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`!!${q(turnSession)}`, 10000);

        // Missed, in words with an icon, then proposed for the next free session with Keep.
        const line = await evaluate(text(turnSession));
        assert.match(line, new RegExp(`^⚠ ${w.missed} `));
        assert.match(line, new RegExp(`${w.unscheduled}`));
        assert.notEqual(await evaluate(`${q(turnSession + ' input[type="date"]')}.value`), PAST);
        assert.equal(await evaluate(`${q('[data-testid="wg-turn-missed"] time')}.getAttribute('datetime')`), PAST);
        assert.equal(await evaluate(`!!${q(turnSession + ' [data-testid="wg-turn-keep"]')}`), true);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-turn-now"]')), { violations: [], undecided: [] });

        // The Timeline lists it under Not scheduled with the same mark: since F-170-T21 that list is a table, and the
        // step's row says Missed, with the icon, in its Proposed cell.
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        const missedRow = `[...document.querySelectorAll('[data-testid="tl-unscheduled"] tbody tr')].find((r) => r.textContent.includes('F-001-T01'))`;
        await until(`!!${missedRow}`, 10000);
        assert.match(
          await evaluate(`${missedRow}.textContent.replace(/\\s+/g, ' ')`),
          new RegExp(`F-001-T01.*⚠ ${w.missed} `),
        );
        assert.deepEqual(await evaluate(axeRun('[data-testid="tl-sec-unscheduled"]')), {
          violations: [],
          undecided: [],
        });

        // Kept again: no longer missed.
        await evaluate(`${q('[data-testid="li-tab-todo"]')}.click()`);
        await until(`!!${q(turnSession + ' [data-testid="wg-turn-keep"]')}`, 10000);
        await evaluate(`${q(turnSession + ' [data-testid="wg-turn-keep"]')}.click()`);
        await until(`(${text(turnSession)}).startsWith(${JSON.stringify(w.session)})`, 5000);
        assert.equal(await evaluate(`!!${q('[data-testid="wg-turn-missed"]')}`), false);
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
