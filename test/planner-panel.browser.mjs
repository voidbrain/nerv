// @ts-check
// F-256-T17: the planner's proposals above the Order tab's list, in Chrome (run `npm run build` first): what comes next
// and what needs a look, each with its reason in one line, when they were made and the room on the subscriptions; an old
// plan says so, and so does one that cannot be read. English and Italian, axe clean, phone width. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const line = { step: null, project: 'alpha', hours: null };
const PLAN = {
  at: new Date().toISOString(),
  room: [
    { provider: 'claude', left: 60, full: false, until: null },
    { provider: 'codex', left: null, full: false, until: null },
  ],
  next: [
    { ...line, title: 'CI on main is red.', why: 'repair', since: '2030-03-01T10:00:00Z' },
    { ...line, step: 'alpha:B-001-T01', title: 'The lamp stays dark', hours: 1, why: 'bug' },
    { ...line, step: 'alpha:F-002-T02', title: 'Hang the second lamp', hours: 2, why: 'record', n: 1, of: 3 },
  ],
  look: [
    { ...line, step: 'alpha:F-001-T01', title: 'Buy the cable', hours: 1, why: 'waits-for-owner', n: 5 },
    { ...line, step: 'alpha:F-077-T01', title: '', why: 'wait-over' },
  ],
  unread: ['beta', 'usage'],
  more: { record: 7 },
};
const WORDS = /** @type {const} */ ({
  en: [
    'Half done: 1 of 3 steps are finished (7 more like this)',
    '5 waiting for it, and it is yours to do',
    'claude 60% left · codex not measured',
    'These proposals are old',
    'Made without what could not be read: beta, the use of the subscriptions.',
    'A step without a title in the live index',
  ],
  it: [
    'A metà: 1 passi su 3 sono finiti (altri 7 come questo)',
    '5 in attesa di questo, e tocca a te',
    'claude 60% rimasto · codex non misurato',
    'Queste proposte sono vecchie',
    'Fatte senza quello che non si è potuto leggere: beta, l’uso degli abbonamenti.',
    'Un passo senza titolo nel live index',
  ],
});

for (const language of /** @type {const} */ (['en', 'it']))
  test(`F-256-T17: the Order tab says what comes next and why (${language})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-planner-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    /** @type {any} */
    let plan = PLAN;
    Object.assign(store, {
      setLanguage: async (/** @type {string} */ l) => ({ language: l }),
      liveIndexGraph: () => ({ state: 'failed', reason: 'not in this test' }),
      liveIndexOrder: () => ({ state: 'failed', reason: 'not in this test' }),
      plan: () => {
        if (plan === 'broken') throw new Error('No plan today.');
        return plan;
      },
    });
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until }) => {
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-order"]')`, 30000);
          await evaluate(`document.querySelector('[data-testid="li-tab-order"]').click()`);
        };
        const text = () => evaluate(`document.querySelector('[data-testid="li-planner"]').innerText`);
        const red = language === 'it' ? 'La CI su main è rossa.' : 'CI on main is red.';
        const [record, owner, room, old, unread, unlisted] = WORDS[language];
        await open();
        await until(`!!document.querySelector('[data-testid="pl-look"]')`, 30000);
        const shown = await text();
        for (const w of [record, owner, room, unread, unlisted, red, 'The lamp stays dark', 'F-002-T02', 'F-077-T01'])
          assert.ok(shown.includes(w), `${w} in ${shown}`);
        assert.ok(!shown.includes(old));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="li-planner"]', {})), { violations: [], undecided: [] });
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= 390`));
        plan = { ...PLAN, at: new Date(Date.now() - 5 * 3_600_000).toISOString() };
        await open();
        await until(`!!document.querySelector('[data-testid="pl-late"]')`, 30000);
        plan = null;
        await open();
        await until(`!!document.querySelector('[data-testid="pl-none"]')`, 30000);
        plan = 'broken';
        await open();
        await until(`!!document.querySelector('[data-testid="pl-failed"]')`, 30000);
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
