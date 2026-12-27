// @ts-check
// F-191-T20: the Timeline's Gantt draws each merge train and single landing PR up to its merge time, named with its PRs
// and their checks in words, and the train panel names the batches the train carried, as the River's does. In English
// and Italian; axe clean (run `npm run build` first). Neutral invented data; no agent runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: {
    group: 'Landings (3)',
    running: ['Train #78', 'Alpha#73 checks passed', 'Alpha#76 checks running', 'merge expected'],
    failed: ['Train #80', 'browser (it)', 'Alpha#79 check failed'],
    landed: ['Train #71', 'landed', 'Alpha#66 checks passed', 'Alpha#68 checks passed'],
  },
  it: {
    group: 'Atterraggi (3)',
    running: ['Treno #78', 'Alpha#73 controlli superati', 'Alpha#76 controlli in corso', 'merge previsto'],
    failed: ['Treno #80', 'browser (it)', 'Alpha#79 controllo fallito'],
    landed: ['Treno #71', 'atterrato', 'Alpha#66 controlli superati', 'Alpha#68 controlli superati'],
  },
};
const pr = (/** @type {number} */ number, /** @type {string} */ checks, merged = false) => ({
  number,
  title: `Invented change ${number}`,
  checks,
  merged,
});
const train = (/** @type {object} */ over) => ({
  repo: 'alpha',
  checks: 'running',
  failed: [],
  landed: false,
  mergedAt: null,
  ...over,
});

for (const language of /** @type {const} */ (['en', 'it']))
  test(`F-191-T20: trains on the Timeline's Gantt and the batches they carried (${language})`, async () => {
    const w = WORDS[language];
    const f = await riverMock({
      language,
      clock: CLOCK,
      night: false,
      later: false,
      // The measured landing time is half an hour.
      trains: (at) => [
        train({
          number: 71,
          members: [66, 68],
          checks: 'passed',
          landed: true,
          startedAt: at(100),
          mergedAt: at(70),
          prs: [pr(66, 'passed', true), pr(68, 'passed', true)],
        }),
        train({
          number: 78,
          members: [73, 76],
          startedAt: at(20),
          prs: [pr(73, 'passed'), pr(76, 'running')],
        }),
        train({
          number: 80,
          members: [79],
          checks: 'failed',
          failed: [{ name: 'browser (it)', url: 'https://github.com/voidbrain/alpha/actions/runs/7' }],
          startedAt: at(15),
          prs: [pr(79, 'failed')],
        }),
      ],
      past: (now) => {
        const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
        const batch = (/** @type {number} */ queue, /** @type {number} */ number, /** @type {number} */ of) => ({
          queue,
          batch: number,
          frozen: at(300),
          ended: at(120),
          steps: [{ step: `alpha:F-001-T9${queue}`, state: 'done', pr: of, note: null, updated: at(120) }],
        });
        // The third batch's PR is in no train.
        return [batch(1, 12, 66), batch(2, 6, 68), batch(2, 5, 50)];
      },
    });
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        const key = (/** @type {string} */ name) =>
          page('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: 27 });
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await f.open(b);
        const carried = (/** @type {string} */ panel) =>
          evaluate(
            `[...document.querySelectorAll('${panel} .bx-tp-batch')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`,
          );
        const click = (/** @type {string} */ at) => evaluate(`document.querySelector('${at}').click()`);
        const row = '[data-testid="wg-river"] [data-train-id="alpha#71"] .bx-rv-past-row';
        await until(`!!document.querySelector('${row}')`, 10000);
        await click(row);
        await until(`!!document.querySelector('[data-testid="rv-train-panel"] .bx-tp-batch')`, 5000);
        const onRiver = await carried('[data-testid="rv-train-panel"]');
        assert.equal(onRiver.length, 2, 'the River names the two batches');

        await click('[data-testid="wg-view-timeline"] button');
        const landing = 'nerv-timeline [data-cal-landing="alpha#71"]';
        await until(`!!document.querySelector('${landing}')`, 15000);
        await click(landing);
        await until(`!!document.querySelector('[data-testid="tl-landing"]')`, 5000);
        assert.deepEqual(await carried('[data-testid="tl-landing"]'), onRiver, "the calendar's panel names them too");
        await key('Escape');
        await until(`!document.querySelector('[data-testid="tl-landing"]')`, 5000);

        // The Gantt: folded as the areas are, its arrow opens a bar for each.
        const group = 'nerv-timeline bx-gantt [data-gantt-group="landings"]';
        assert.ok(
          await evaluate(
            `document.querySelector('${group}').textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(w.group)})`,
          ),
        );
        assert.equal(await evaluate(`document.querySelector('${group}').getAttribute('aria-expanded')`), 'false');
        await click('nerv-timeline bx-gantt [data-gantt-zoom="day"]');
        await click(group);
        const bar = (/** @type {number} */ n) =>
          `nerv-timeline [data-gantt-row="alpha#${n}"] [data-testid="bx-gantt-bar"]`;
        await until(`!!document.querySelector('${bar(80)}')`, 5000);
        for (const [n, words] of /** @type {[number, string[]][]} */ ([
          [71, w.landed],
          [78, w.running],
          [80, w.failed],
        ])) {
          await evaluate(`document.querySelector('${bar(n)}').focus()`);
          const details = 'nerv-timeline [data-testid="bx-gantt-popover"] .bx-gantt-popover-text';
          await until(`!!document.querySelector('${details}')`, 5000);
          const said = await evaluate(`document.querySelector('${details}').textContent`);
          for (const part of words) assert.ok(said.includes(part), `#${n} says ${part}: ${said}`);
        }
        // In the Day view a bar ends at the merge: half an hour after its start, and the landed one at its merge time.
        const ends = (/** @type {number} */ n) =>
          evaluate(`(() => { const s = document.querySelector('${bar(n)}').closest('.bx-gantt-bar-host').style;
            return (parseFloat(s.left) + parseFloat(s.width)) * 14.4; })()`);
        const minute = (/** @type {number} */ ago) => {
          const d = new Date(Date.now() - ago * 60_000);
          return d.getHours() * 60 + d.getMinutes();
        };
        assert.ok(Math.abs((await ends(78)) - minute(-10)) < 3, 'the running train at its expected merge');
        assert.ok(Math.abs((await ends(71)) - minute(70)) < 3, 'the landed train at its merge');

        await evaluate(AXE_SOURCE);
        const MEASURED = 'textContrast(nerv-timeline)';
        assert.deepEqual(await evaluate(textContrast('nerv-timeline bx-gantt')), [], 'text contrast');
        assert.deepEqual(
          (
            await evaluate(
              axeRun('nerv-timeline bx-gantt', { '.bx-gantt-tick': MEASURED, 'button[data-gantt-group]': MEASURED }),
            )
          ).violations,
          [],
        );

        // A press opens the train's panel under the Gantt with the focus on its heading; Escape gives it back.
        await evaluate(`document.querySelector('${bar(71)}').focus()`);
        await click(bar(71));
        const panel = '[data-testid="tl-sec-forecast"] [data-testid="tl-landing"]';
        await until(`document.activeElement?.closest('${panel}')`, 5000);
        assert.deepEqual(await carried(panel), onRiver);
        await key('Escape');
        await until(`!document.querySelector('${panel}')`, 5000);
        assert.equal(
          await evaluate(`document.activeElement === document.querySelector('${bar(71)}')`),
          true,
          'the focus is back on the bar',
        );
        assert.deepEqual(errors, []);
      });
    } finally {
      f.close();
    }
  });
