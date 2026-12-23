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
    one: 'waits for your approval',
    many: 'wait for your approval',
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
    one: 'aspetta la tua approvazione',
    many: 'aspettano la tua approvazione',
    card: 'Apri la carta',
    failed: /Q-01.*non/,
    again: 'Riprova',
    silent: /Q-01.*non ha risposto/,
    unread: /non.*(cod[ae]|in pausa|ferm)/i,
  },
};

const PHONE = { width: 390, height: 844, deviceScaleFactor: 1, mobile: true };

// The page's POSTs to the queue controls: held until released, or answered with an error.
const HOLD = `(() => {
  const real = window.fetch.bind(window);
  // The time limit runs short while the service is to stay silent; what the page asked for is kept.
  const limit = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => { window.__controls.limit = ms; return limit(window.__controls.mode.startsWith('silent') ? 300 : ms); };
  window.__controls = { mode: 'pass', held: [] };
  window.fetch = (url, init) => {
    const c = window.__controls;
    // The first reads of the controls fail when the test asks for it.
    if (String(url).includes('queues/controls') && init?.method !== 'POST' && sessionStorage.getItem('b545-unread'))
      return Promise.resolve(new Response('{"error":"invented"}', { status: 500, headers: { 'content-type': 'application/json' } }));
    // B-570: a read that takes its time on a busy machine.
    if (String(url).includes('queues/controls') && init?.method !== 'POST' && c.slow)
      return new Promise((done) => setTimeout(done, c.slow)).then(() => real(url, init));
    // The reads of the controls never end, whether the change itself is answered or not.
    if (String(url).includes('queues/controls') && init?.method !== 'POST' && c.mode.endsWith('unread'))
      return new Promise(() => {});
    if (!String(url).includes('queues/controls') || init?.method !== 'POST' || c.mode.startsWith('pass')) return real(url, init);
    if (c.mode === 'fail')
      return Promise.resolve(new Response('{"error":"invented"}', { status: 500, headers: { 'content-type': 'application/json' } }));
    if (c.mode.startsWith('silent'))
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
        // A third queue that runs now and holds no batch yet: the River draws its planned ones.
        s.forecastSettings().save({
          queues: 3,
          hoursPerDay: 4,
          runs: ['claude', 'antigravity', 'claude'].map((runner) => ({ runner, model: 'default', start: 'now' })),
        });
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
            {
              queue: 3,
              state: 'waiting',
              batch: null,
              wait: 'waits for your queue card',
              causes: ['card'],
              since: null,
              action: null,
              approval: 'invented-card-3',
            },
          ],
        });
      },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const items = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')]`;
    const head = `(${river}.querySelector('.bx-rv-head')?.textContent ?? '').replace(/\\s+/g, ' ')`;
    const notes = `[...${river}.querySelectorAll('.bx-bb-note')].map((e) => e.textContent).join(' ')`;
    // Whether a card's line shows these words whole: the line may be cut only after them.
    // The words stand in the line's button since 🧱 Bricks F-033-T44 (a press opens the note in full).
    const shown = `(words) => [...${river}.querySelectorAll('.bx-bb-note-text')].some((e) => {
      const text = [...e.childNodes].find((n) => n.nodeType === 3 && words.test(n.data));
      if (!text || !e.checkVisibility()) return false;
      const m = words.exec(text.data);
      const range = document.createRange();
      range.setStart(text, m.index);
      range.setEnd(text, m.index + m[0].length);
      const said = range.getBoundingClientRect();
      const line = e.getBoundingClientRect();
      return said.width > 0 && said.left >= line.left - 1 && said.right <= line.right + 1 && line.right <= innerWidth;
    })`;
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

        await t.test('with the read silent too, the message and the next press do not wait for it', async () => {
          store?.queues().setControl(1, null);
          await fixture.open(b);
          await mode('silent-unread');
          await choose(w.pause);
          await until(
            `[...document.querySelectorAll('[role="alert"]')].some((e) => ${w.silent}.test(e.textContent))`,
            5000,
          );
          await mode('pass-unread');
          await choose(w.pause);
          await until(`!document.querySelector('[data-testid="rv-control-failed"]')`, 5000);
          assert.ok((await menu()).includes(w.resume), 'the answered change shows at once');
          assert.equal(store?.queues().control(1), 'paused');
          // Answered, the change is no longer on its way: a third press goes out too.
          await choose(w.resume);
          for (let i = 0; i < 50 && store?.queues().control(1); i++) await new Promise((r) => setTimeout(r, 100));
          assert.equal(store?.queues().control(1), null);
        });

        await t.test('a control changed elsewhere is read again', async () => {
          store?.queues().setControl(1, null);
          await fixture.open(b);
          assert.ok((await menu()).includes(w.pause));
          store?.queues().setControl(1, 'stopped');
          await evaluate('void (window.__controls.slow = 400)');
          // The River reads its live state every 30 s.
          await new Promise((done) => setTimeout(done, 32000));
          const now = await menu();
          assert.ok(now.includes(w.resume), JSON.stringify(now));
        });

        await t.test('on a phone, with no queue head, the first card of a queue says what it waits for', async () => {
          store?.queues().setControl(1, null);
          await fixture.open(b);
          // The wide window says it in the heads only, as approved.
          await until(`${w.approval}.test(${head})`, 5000);
          assert.equal(await evaluate(`${w.approval}.test(${notes})`), false, 'no card repeats the head');
          await page('Emulation.setDeviceMetricsOverride', PHONE);
          try {
            await until(`!${river}.querySelector('.bx-rv-head')`, 5000);
            const seen = (/** @type {RegExp} */ words) => until(`(${shown})(${words})`, 5000);
            await seen(w.approval);
            // Q-03 has no running batch: its first waiting one says it, and only that one.
            await evaluate(
              `[...${river}.querySelectorAll('[role="tab"]')].find((e) => /Q-03/.test(e.textContent)).click()`,
            );
            await until(`/Q-03·/.test(${river}.querySelector('bx-batch-band')?.textContent ?? '')`, 5000);
            await seen(w.approval);
            const cards = `[...${river}.querySelectorAll('bx-batch-band')].filter((e) => ${w.approval}.test(e.textContent)).length`;
            assert.equal(await evaluate(cards), 1);
            // Resume pressed, the answer still on its way.
            await page('Emulation.clearDeviceMetricsOverride');
            store?.queues().setControl(1, 'paused');
            await fixture.open(b);
            await mode('hold');
            await choose(w.resume);
            await page('Emulation.setDeviceMetricsOverride', PHONE);
            await until(`!${river}.querySelector('.bx-rv-head')`, 5000);
            await seen(w.resuming);
          } finally {
            await page('Emulation.clearDeviceMetricsOverride');
          }
        });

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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`on a phone the River says the state of a queue with no batch (${language})`, { timeout: 120000 }, async () => {
    const w = WORDS[language];
    const queues = [1, 2, 3, 4, 5, 6, 7];
    // An eighth queue's old state is still kept: nothing says it, the queue is not saved.
    let waiting = [...queues, 8];
    let landersFail = false;
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      later: false,
      implemented: Array.from({ length: 70 }, (_, i) => i + 31),
      landingRead: () => {
        if (landersFail) throw new Error('invented');
        return null;
      },
      setup: (s) => {
        // More queues than the few open steps can fill: the last ones have no batch, and every one waits for a card.
        s.forecastSettings().save({
          queues: queues.length,
          hoursPerDay: 4,
          runs: queues.map(() => ({ runner: 'claude', model: 'default', start: 'now' })),
        });
        Object.assign(s, {
          queueHealth: () =>
            waiting.map((queue) => ({
              queue,
              state: 'waiting',
              batch: null,
              wait: 'waits for your queue card',
              causes: ['card'],
              since: null,
              action: null,
              approval: `invented-card-${queue}`,
            })),
        });
      },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const line = `${river}.querySelector('[data-testid="rv-phone-states"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await fixture.open(b);
        await until(`${w.approval}.test(${river}.querySelector('.bx-rv-cols')?.textContent ?? '')`, 5000);
        assert.equal(await evaluate(`!!${line}`), false, 'the wide window has its queue heads');
        await page('Emulation.setDeviceMetricsOverride', PHONE);
        await until(`!${river}.querySelector('.bx-rv-head')`, 5000);
        // The queues whose tab opens on no batch.
        const empty = /** @type {string[]} */ ([]);
        const tabs = `[...${river}.querySelectorAll('.bx-rv-queue-tabs [role="tab"], bx-river [role="tab"]')].filter((e) => /^Q-/.test(e.textContent.trim()))`;
        const names = /** @type {string[]} */ (
          await evaluate(`[...new Set(${tabs}.map((e) => e.textContent.trim()))]`)
        );
        for (const name of names) {
          await evaluate(`${tabs}.find((e) => e.textContent.trim() === '${name}').click()`);
          await until(
            `${tabs}.find((e) => e.textContent.trim() === '${name}').getAttribute('aria-selected') === 'true'`,
            5000,
          );
          await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
          if (!(await evaluate(`${river}.querySelectorAll('bx-batch-band').length`))) empty.push(name);
        }
        assert.ok(empty.length > 0 && empty.length < names.length, `some queues hold no batch: ${empty} of ${names}`);
        await until(`!!${line} && ${line}.checkVisibility()`, 5000);
        const said = () => evaluate(`${line}.textContent.replace(/\\s+/g, ' ').trim()`);
        // Only the queues without a card to say it, those with the same state named once together.
        assert.ok(empty.length > 1, 'several queues hold no batch');
        assert.equal(await said(), `${empty.join(', ')}: ${w.many}`);
        assert.ok(await evaluate(`${line}.scrollWidth <= ${line}.clientWidth + 1`), 'the line reads whole');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
        // A queue a what-if adds is new: it waits for nothing yet.
        await page('Emulation.setDeviceMetricsOverride', { ...PHONE, width: 1440, mobile: false });
        await until(`!${line} && !!document.querySelector('[data-testid="rv-run"] [data-testid="rv-what-if"]')`, 5000);
        await evaluate(`document.querySelector('[data-testid="rv-run"] [data-testid="rv-what-if"]').click()`);
        await until(`!!${river}.querySelector('.bx-rv-whatif')`, 5000);
        await page('Emulation.setDeviceMetricsOverride', PHONE);
        await until(`!!${line}`, 5000);
        assert.equal(await said(), `${empty.join(', ')}: ${w.many}`, 'the added queue is not said to wait');
        // Beside the plan column the River is as narrow: "Landers not read" lies over no word of the line.
        landersFail = true;
        await page('Emulation.setDeviceMetricsOverride', { ...PHONE, width: 900, mobile: false });
        await fixture.open(b);
        const unread = `${river}.querySelector('[data-testid="rv-unread"]')`;
        await until(`!!${line} && ${unread}.textContent.trim() !== ''`, 10000);
        assert.ok(
          await evaluate(`${unread}.getBoundingClientRect().bottom <= ${line}.getBoundingClientRect().top + 1`),
          'the line starts under the landers’ words',
        );
        landersFail = false;
        await page('Emulation.setDeviceMetricsOverride', PHONE);
        // One queue alone keeps the singular.
        waiting = [Number(empty.at(-1)?.slice(2))];
        await fixture.open(b);
        await until(`!!${line}`, 5000);
        assert.equal(await said(), `${empty.at(-1)}: ${w.one}`);
      });
    } finally {
      fixture.close();
    }
  });
}
