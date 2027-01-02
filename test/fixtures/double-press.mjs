// @ts-check
// B-599: a decision takes one card. After the first press the next card moves into the place of the one that is gone, so
// a second press meant for the first must not decide it. In Chrome against the real service (run `npm run build`
// first): mouse, touch, the keys a and r, a slow refresh and a failed one. Each page has a test file of its own
// (test/double-press-*.browser.mjs), so that each runs in another browser group. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/store.ts';
import { makeServer } from '../../src/server.ts';
import { browser } from './browser.mjs';

const GAPS = [162, 200, 301, 451];
const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/**
 * The test on one page: where its cards are, and the buttons on each.
 * @param {{ name: string, path: string, cards: string, approve: string, reject: string }} page
 */
export const doublePress = ({ name, path, cards, approve, reject }) =>
  test(`B-599: a double press decides one card on ${name}`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-double-press-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    // The old page reads the memory too.
    Object.assign(store, {
      lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const waiting = async () => (await store.approvals(20)).length;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        // A refresh can be held back or fail: `late` milliseconds, `broken`.
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `{ const send = window.fetch; window.late = 0; window.broken = false;
            window.fetch = async (...a) => { const r = await send(...a);
              if (String(a[0]?.url ?? a[0]).includes('approvals/')) { if (window.slowAnswer) await new Promise((d) => setTimeout(d, window.slowAnswer)); window.answered = true; }
              if (String(a[0]?.url ?? a[0]).includes('approvals?')) { if (window.late) await new Promise((d) => setTimeout(d, window.late)); if (window.broken) throw new TypeError('invented'); }
              return r; }; }`,
        });
        await page('Page.navigate', { url: origin + path + '#code=' + login.code });
        await until(`!!document.querySelector('nerv-needs-panel, nerv-home-needs, #needs-list')`, 30000);

        /** The cards say the same in the same place for a second: a title can come after its card, and starts the wait again. */
        const still = async () => {
          let last = '';
          let before = '';
          let since = performance.now();
          for (const end = since + 20000; performance.now() - since < 1000; await pause(50)) {
            assert.ok(performance.now() < end, `the cards never stand still: ${before} then ${last}`);
            const now = await evaluate(
              `JSON.stringify([...document.querySelectorAll('${cards}')].map((c) => [c.textContent, Math.round(c.getBoundingClientRect().top + scrollY)]))`,
            );
            if (now !== last) {
              since = performance.now();
              before = last;
            }
            last = now;
          }
        };
        /** So many cards come to be left, and no press takes one more in the next 1.5 seconds. */
        const stays = async (/** @type {number} */ left, /** @type {string} */ what) => {
          const end = performance.now() + 5000;
          for (let since = 0; !since || performance.now() - since < 1500; await pause(50)) {
            const now = await waiting();
            if (now === left) since ||= performance.now();
            else assert.ok(!since && performance.now() < end, `${what}: ${now} cards are left, not ${left}`);
          }
        };
        /** Three cards on the page, whatever is left of the ones before. */
        const three = async () => {
          for (const a of await store.approvals(20))
            store.decide(/** @type {{ id: string }} */ (a).id, 'reject', 'owner');
          for (const title of ['one', 'two', 'three'])
            store.runAction(store.ledger.openSortie('owner', 'Neutral errand ' + title, 'trusted'), {
              tool: 'reminders.add',
              args: { title: 'Neutral ' + title, due: '2099-01-01T08:00:00Z' },
              stage: 'prototype',
            });
          // By id: the cards of the case before can look the same and still be on the page.
          const ids = (await store.approvals(20)).map((a) => /** @type {{ id: string }} */ (a).id);
          assert.equal(ids.length, 3);
          await until(
            `(() => { const c = [...document.querySelectorAll('${cards}')]; return c.length === 3 && c.every((e) => ${JSON.stringify(ids)}.includes(e.dataset.card)) && c[0].textContent.includes('Neutral one'); })()`,
            20000,
          );
          await evaluate(`document.querySelector('${cards}').scrollIntoView({ block: 'center' })`);
          await still();
        };
        /** A new card, by id. */
        const card = async (/** @type {string} */ title) => {
          const ids = async () => (await store.approvals(20)).map((a) => /** @type {{ id: string }} */ (a).id);
          const before = new Set(await ids());
          store.runAction(store.ledger.openSortie('owner', 'Neutral errand ' + title, 'trusted'), {
            tool: 'reminders.add',
            args: { title: 'Neutral ' + title, due: '2099-01-01T08:00:00Z' },
            stage: 'prototype',
          });
          return /** @type {string} */ ((await ids()).find((id) => !before.has(id)));
        };
        /** One card on the page, and no other. */
        const one = async () => {
          for (const a of await store.approvals(20))
            store.decide(/** @type {{ id: string }} */ (a).id, 'reject', 'owner');
          const id = await card('only');
          await until(
            `(() => { const c = document.querySelectorAll('${cards}'); return c.length === 1 && c[0].dataset.card === '${id}'; })()`,
            20000,
          );
          await evaluate(`document.querySelector('${cards}').scrollIntoView({ block: 'center' })`);
          await still();
        };
        const spot = (/** @type {string} */ button) =>
          evaluate(
            `(() => { const r = document.querySelector('${cards} ${button}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
          );
        const click = async (/** @type {{ x: number, y: number }} */ at) => {
          for (const type of ['mousePressed', 'mouseReleased'])
            await page('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
        };
        const tap = async (/** @type {{ x: number, y: number }} */ at) => {
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const key = async (/** @type {string} */ k, autoRepeat = false) => {
          const code = 'Key' + k.toUpperCase();
          const windowsVirtualKeyCode = k.toUpperCase().charCodeAt(0);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: k,
            code,
            text: k,
            windowsVirtualKeyCode,
            autoRepeat,
          });
          if (!autoRepeat) await page('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode });
        };
        /**
         * At each of these moments presses the button that is first on the page then; says how many cards are left.
         * On a busy machine a press can come late, and one 700 ms after the card before it is a press on purpose: when
         * two presses may have been that far apart, the trial starts again.
         */
        const presses = async (/** @type {number[]} */ moments, press = click, button = approve) => {
          for (let tries = 0; tries < 5; tries++) {
            await three();
            const start = performance.now();
            let before = start;
            let late = false;
            for (const [i, moment] of moments.entries()) {
              await pause(Math.max(0, start + moment - performance.now()));
              const now = performance.now();
              await press(await spot(button));
              late ||= i > 0 && moment - moments[i - 1] < 700 && performance.now() - before >= 700;
              before = now;
            }
            await pause(1500);
            if (!late) return waiting();
          }
          return assert.fail('this machine is too slow to press twice within 700 ms');
        };

        for (const gap of GAPS) assert.equal(await presses([0, gap]), 2, `two presses ${gap} ms apart`);
        assert.equal(await presses([0, 150, 300, 450, 600]), 2, 'five quick presses');
        assert.equal(await presses([0, 301], click, reject), 2, 'Reject, then a second press');
        await page('Emulation.setTouchEmulationEnabled', { enabled: true });
        assert.equal(await presses([0, 301], tap), 2, 'two taps');
        await page('Emulation.setTouchEmulationEnabled', { enabled: false });

        // A press after the pause decides the next card: the guard ends.
        assert.equal(await presses([0, 2500]), 1, 'two presses with a pause');

        // Slow: the list is drawn 1.2 s after the decision, and the presses go on until just after it.
        await three();
        await evaluate(`window.late = 1200`);
        await click(await spot(approve));
        await pause(700);
        await click(await spot(approve));
        await until(`document.querySelectorAll('${cards}').length === 2`, 15000);
        await click(await spot(approve));
        await pause(300);
        await click(await spot(approve));
        await stays(2, 'a slow refresh');
        await evaluate(`window.late = 0`);

        // The keys: a card takes two presses; quick ones, or a held key, never reach the next card.
        // Home has no keys: none decides there.
        const keys = path !== '/';
        for (const k of ['a', 'r']) {
          await three();
          await evaluate(`document.activeElement?.blur()`);
          for (let n = 0; n < 4; n++) {
            await key(k);
            await pause(200);
          }
          await stays(keys ? 2 : 3, `${k} four times`);
        }
        await three();
        await key('a');
        for (let n = 0; n < 20; n++) {
          await key('a', true);
          await pause(40);
        }
        assert.equal(await waiting(), 3, 'a held key only arms the card');

        // Failed: the list stays as it was, and its buttons come back.
        await three();
        await evaluate(`window.broken = true`);
        await click(await spot(reject));
        await pause(300);
        assert.equal(await waiting(), 2);
        await evaluate(`window.broken = false`);
        await until(`!document.querySelector('${cards} ${approve}').disabled`, 10000);
        await pause(6000);
        const left = await waiting();
        await until(`document.querySelectorAll('${cards}').length === ${left}`, 60000);
        await pause(1000);
        await click(await spot(reject));
        for (let n = 0; n < 40 && (await waiting()) === left; n++) await pause(50);
        assert.equal(await waiting(), left - 1, 'a card can be decided after a failed refresh');
        // B-599: a card that has just come, where no card stood, takes no press: a finger still there was meant for
        // the one that is gone. The same press a moment later does decide it.
        await one();
        await click(await spot(approve));
        await until(`!document.querySelector('${cards}') && !window.deciding`, 15000);
        await pause(1000);
        const later = await card('later');
        await until(`!!document.querySelector('${cards}[data-card="${later}"]')`, 20000);
        await click(await spot(approve));
        await stays(1, 'a card that has just come');
        await click(await spot(approve));
        for (let n = 0; n < 100 && (await waiting()); n++) await pause(50);
        assert.equal(await waiting(), 0, 'the same card, a moment later');

        // The answer is slow: the next card is drawn before it, with its buttons resting. A press as they come back was
        // not meant for it either.
        await three();
        await evaluate(`window.answered = false; window.slowAnswer = 2000`);
        await click(await spot(approve));
        await until(
          `window.answered && !window.deciding && !document.querySelector('${cards} ${approve}').disabled`,
          20000,
        );
        await click(await spot(approve));
        await stays(2, 'a press as the buttons come back after a slow answer');
        await evaluate(`window.slowAnswer = 0`);

        // Something above the cards goes, and they all move up. The page may scroll itself back at once, so the press goes
        // where the first card's button stands then, and the case says first that it does.
        await three();
        await evaluate(`{ const a = document.querySelector('${cards}');
          a.parentElement.style.paddingTop = '300px'; a.scrollIntoView({ block: 'center' }); }`);
        await pause(1500);
        const moved = await evaluate(`(() => { const a = document.querySelector('${cards}'), b = a.querySelector('${approve}');
          const before = a.offsetTop; a.parentElement.style.paddingTop = '';
          b.scrollIntoView({ block: 'center' });
          const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
          return { x, y, up: before - a.offsetTop, under: b.contains(document.elementFromPoint(x, y)) }; })()`);
        assert.ok(moved.up >= 200 && moved.under, `the card moved and its button is under the pointer: ${JSON.stringify(moved)}`);
        await click({ x: moved.x, y: moved.y });
        await stays(3, 'a card that has just moved up under the pointer');
        assert.deepEqual(errors, [], 'no page errors');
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
