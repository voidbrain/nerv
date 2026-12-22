// @ts-check
// B-545 (owner 2026-12-22 15:48 on the live River: "resume but did not work. or did not feedback. resume still visible
// after first click"; 15:52, a queue stopped while the page showed it running: "i see pause and stop. no resume or run"):
// after Pause or Resume the queue's ⋯ menu changes at once and its head says NERV works on it; a
// failure is said and the menu goes back; a control changed elsewhere is read again; and a queue that needs a card says
// it waits for the owner's approval, its menu opening the card. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs), Italian and English. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: {
    pause: 'Pause',
    resume: 'Resume',
    resuming: /resuming/,
    approval: /waits for your approval/,
    card: 'Open the card',
    failed: /Q-01.*(could not|not paused)/,
    again: 'Try again',
    silent: /Q-01.*did not answer/,
    unread: /(could not|cannot).*(queue|paused|stopped)/i,
  },
  it: {
    pause: 'Metti in pausa',
    resume: 'Riprendi',
    resuming: /riprende/,
    approval: /aspetta la tua approvazione/,
    card: 'Apri la carta',
    failed: /Q-01.*non/,
    again: 'Riprova',
    silent: /Q-01.*non ha risposto/,
    unread: /non.*(cod[ae]|in pausa|ferm)/i,
  },
};

// The page's POSTs to the queue controls: held until released, or answered with an error.
const HOLD = `(() => {
  const real = window.fetch.bind(window);
  // A request's time limit runs short here; what the page asked for is kept.
  const limit = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => { window.__controls.limit = ms; return limit(ms > 1000 ? 300 : ms); };
  window.__controls = { mode: 'pass', held: [] };
  window.fetch = (url, init) => {
    const c = window.__controls;
    // The first reads of the controls fail when the test asks for it.
    if (String(url).includes('queues/controls') && init?.method !== 'POST' && sessionStorage.getItem('b545-unread'))
      return Promise.resolve(new Response('{"error":"invented"}', { status: 500, headers: { 'content-type': 'application/json' } }));
    if (!String(url).includes('queues/controls') || init?.method !== 'POST' || c.mode === 'pass') return real(url, init);
    if (c.mode === 'fail')
      return Promise.resolve(new Response('{"error":"invented"}', { status: 500, headers: { 'content-type': 'application/json' } }));
    if (c.mode === 'silent')
      return new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason)));
    return new Promise((done) => c.held.push(() => done(real(url, init))));
  };
})()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River answers Pause and Resume at once (${language})`, { timeout: 240000 }, async (t) => {
    const w = WORDS[language];
    /** @type {import('../src/store.ts').Store | undefined} */
    let store;
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      setup: (s) => {
        store = s;
        // The supervisor's health: paused while the control is stored, then a queue card waits for the owner.
        Object.assign(s, {
          queueHealth: () => [
            s.queues().control(1)
              ? { queue: 1, state: 'paused', batch: 1, wait: null, causes: [], since: null, action: null }
              : {
                  queue: 1,
                  state: 'waiting',
                  batch: 1,
                  wait: 'waits for your queue card',
                  causes: ['card'],
                  since: null,
                  action: null,
                  approval: 'invented-card',
                },
          ],
        });
      },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const items = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')]`;
    const head = `(${river}.querySelector('.bx-rv-head')?.textContent ?? '').replace(/\\s+/g, ' ')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await page('Page.enable');
        await page('Page.addScriptToEvaluateOnNewDocument', { source: HOLD });
        /** Opens Q-01's menu, reads its items and leaves it open. */
        const menu = async () => {
          await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await evaluate(`${river}.querySelector('.bx-rv-head .bx-rv-more').click()`);
          await until(`${items}.length > 0`, 5000);
          return /** @type {string[]} */ (await evaluate(`${items}.map((i) => i.textContent.trim())`));
        };
        const choose = async (/** @type {string} */ word) => {
          const now = await menu();
          assert.ok(now.includes(word), `${word} in ${JSON.stringify(now)}`);
          await evaluate(`${items}.find((i) => i.textContent.trim() === ${JSON.stringify(word)}).click()`);
          await until(`${items}.length === 0`, 5000);
        };
        const mode = (/** @type {string} */ m) => evaluate(`void (window.__controls.mode = '${m}')`);

        await t.test('Resume: the menu changes and the head says it resumes while NERV works', async () => {
          store?.queues().setControl(1, 'paused');
          await fixture.open(b);
          await mode('hold');
          await choose(w.resume);
          assert.equal(await evaluate('window.__controls.held.length'), 1, 'one request waits');
          const now = await menu();
          assert.ok(!now.includes(w.resume) && now.includes(w.pause), JSON.stringify(now));
          assert.match(await evaluate(head), w.resuming);
          // Pressed while Resume still waits, Pause goes after it: neither is lost.
          await evaluate(`${items}.find((i) => i.textContent.trim() === ${JSON.stringify(w.pause)}).click()`);
          assert.equal(await evaluate('window.__controls.held.length'), 1, 'Pause waits for Resume');
          await mode('pass');
          await evaluate('window.__controls.held.forEach((go) => go())');
          await until(`/paus/.test(${head}) && !/(pausing|va in pausa)/.test(${head})`, 5000);
          assert.equal(store?.queues().control(1), 'paused');
        });

        await t.test('a queue that needs a card says so, and its menu opens the card', async () => {
          store?.queues().setControl(1, 'paused');
          await fixture.open(b);
          await choose(w.resume);
          // Well before the River's next 30 s read.
          await until(`${w.approval}.test(${head})`, 5000);
          assert.ok((await menu()).includes(w.card));
          await evaluate(`${items}.find((i) => i.textContent.trim() === ${JSON.stringify(w.card)}).click()`);
          await until(`location.pathname === '/full' && location.hash === '#needs'`, 5000);
        });

        await t.test('a failure is said and the menu goes back', async () => {
          store?.queues().setControl(1, null);
          await fixture.open(b);
          await mode('fail');
          await choose(w.pause);
          await until(
            `[...document.querySelectorAll('[role="alert"], [role="status"]')].some((e) => ${w.failed}.test(e.textContent))`,
            5000,
          );
          assert.ok((await menu()).includes(w.pause));
          await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
          // Try again, once the service answers: the failure goes and the queue is paused.
          await mode('pass');
          await evaluate(
            `[...document.querySelectorAll('[data-testid="rv-control-failed"] button')].find((e) => e.textContent.trim() === ${JSON.stringify(w.again)}).click()`,
          );
          await until(`!document.querySelector('[data-testid="rv-control-failed"]')`, 5000);
          assert.equal(store?.queues().control(1), 'paused');
          assert.ok((await menu()).includes(w.resume));
        });

        await t.test(
          'a request without an answer ends by itself, says so and lets the next press through',
          async () => {
            store?.queues().setControl(1, null);
            await fixture.open(b);
            await mode('silent');
            await choose(w.pause);
            await until(
              `[...document.querySelectorAll('[role="alert"]')].some((e) => ${w.silent}.test(e.textContent))`,
              5000,
            );
            assert.ok((await evaluate('window.__controls.limit')) <= 10000, 'within 10 s');
            await mode('pass');
            await choose(w.pause);
            await until(`!document.querySelector('[data-testid="rv-control-failed"]')`, 5000);
            assert.equal(store?.queues().control(1), 'paused');
          },
        );

        await t.test('a control changed elsewhere is read again', async () => {
          store?.queues().setControl(1, null);
          await fixture.open(b);
          assert.ok((await menu()).includes(w.pause));
          store?.queues().setControl(1, 'stopped');
          // The River reads its live state every 30 s.
          await new Promise((done) => setTimeout(done, 32000));
          const now = await menu();
          assert.ok(now.includes(w.resume), JSON.stringify(now));
        });

        await t.test(
          "on a phone, with no queue head, the running batch's card says the queue waits for approval",
          async () => {
            store?.queues().setControl(1, null);
            await page('Emulation.setDeviceMetricsOverride', {
              width: 390,
              height: 844,
              deviceScaleFactor: 1,
              mobile: true,
            });
            await fixture.open(b);
            await until(`!${river}.querySelector('.bx-rv-head')`, 5000);
            await until(
              `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] *')].some((e) => !e.children.length && ${w.approval}.test(e.textContent) && e.checkVisibility() && e.scrollWidth <= e.clientWidth + 1)`,
              5000,
            );
            await page('Emulation.clearDeviceMetricsOverride');
          },
        );

        await t.test('controls that cannot be read are said, never drawn as running', async () => {
          store?.queues().setControl(1, 'stopped');
          await evaluate(`sessionStorage.setItem('b545-unread', '1')`);
          await fixture.open(b);
          await until(
            `[...document.querySelectorAll('[role="alert"], [role="status"]')].some((e) => ${w.unread}.test(e.textContent))`,
            5000,
          );
          assert.ok(!(await menu()).includes(w.pause));
        });
      });
    } finally {
      fixture.close();
    }
  });
}
