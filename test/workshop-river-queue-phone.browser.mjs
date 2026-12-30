// @ts-check
// B-545: on a phone, where the River has no queue heads, one line says the state of the queues that hold no batch. The
// rest of the queue feedback is in test/workshop-river-queue-feedback.browser.mjs; the two run in different browser
// groups (B-369). On the mock suite's live-shaped fixture (test/fixtures/river-mock.mjs), Italian and English. In Chrome
// (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: { approval: /waits for your approval/, one: 'waits for your approval', many: 'wait for your approval' },
  it: {
    approval: /aspetta la tua approvazione/,
    one: 'aspetta la tua approvazione',
    many: 'aspettano la tua approvazione',
  },
};

const PHONE = { width: 390, height: 844, deviceScaleFactor: 1, mobile: true };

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
        await until(`!${river}.querySelector('.bx-rv-cols .bx-rv-head')`, 5000);
        // The queues whose tab opens on no batch.
        const empty = /** @type {string[]} */ ([]);
        const tabs = `[...${river}.querySelectorAll('.bx-rv-queue-tabs [role="tab"], bx-river [role="tab"]')].filter((e) => /^Q-/.test(e.textContent.trim()))`;
        // B-441-T06: a tab also carries its queue's health ("needs you") after the name.
        const tabName = `(e) => e.textContent.trim().match(/^Q-\\d+/)[0]`;
        const names = /** @type {string[]} */ (await evaluate(`[...new Set(${tabs}.map(${tabName}))]`));
        for (const name of names) {
          await evaluate(`${tabs}.find((e) => (${tabName})(e) === '${name}').click()`);
          await until(
            `${tabs}.find((e) => (${tabName})(e) === '${name}').getAttribute('aria-selected') === 'true'`,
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
        // Beside the widened dock the River is as narrow: "Landers not read" lies over no word of the line.
        landersFail = true;
        await page('Emulation.setDeviceMetricsOverride', { ...PHONE, width: 900, mobile: false });
        await fixture.open(b);
        // F-261-T01 (deliberate change): the column is widened by the dock's own handle, not by a button.
        await until(`!!document.querySelector('bx-dock .bx-dock-width')`, 5000);
        await evaluate(
          `document.querySelector('bx-dock .bx-dock-width').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))`,
        );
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
