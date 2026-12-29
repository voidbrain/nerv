// @ts-check
// F-221-T03: Pause, Stop and Resume on the Timeline's queue rows and its calendar's night lane, and Pause all in the
// header, through the queues' one stored control. A press acts, Stop asks once first, and a change NERV did not take
// is said. In Chrome (run `npm run build` first): English and Italian, keyboard, 1440 and 390 px, axe clean in dark,
// light and Eva. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { queueButtons, shot } from './fixtures/queue-buttons.mjs';

const WORDS = {
  en: {
    pause: 'Pause Q-01',
    resume: 'Resume Q-01',
    all: 'Pause all agents',
    resumeAll: 'Resume all agents',
    working: 'working',
    paused: 'paused',
    stopped: 'stopped',
    ends: 'finishes the step it is on',
    ask: 'Stop Q-02?',
    refused: 'Q-01 did not resume',
  },
  it: {
    pause: 'Metti in pausa Q-01',
    resume: 'Riprendi Q-01',
    all: 'Metti in pausa tutti gli agenti',
    resumeAll: 'Riprendi tutti gli agenti',
    working: 'al lavoro',
    paused: 'in pausa',
    stopped: 'fermata',
    ends: 'finisce il passo che sta facendo',
    ask: 'Fermare Q-02?',
    refused: 'Q-01 non è ripartita',
  },
};
const CLEAN = { violations: [], undecided: [] };
const LOOKS = [
  { theme: 'simple', mode: 'dark', accent: 'orange' },
  { theme: 'simple', mode: 'light', accent: 'orange' },
  { theme: 'eva', mode: 'dark', accent: 'orange' },
];

for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `queues are paused, stopped and resumed from the Timeline and the header (${language})`,
    { timeout: 150000 },
    async () => {
      const w = WORDS[language];
      const base = { batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null };
      const server = await queueButtons({
        language,
        health: [
          { ...base, queue: 1, state: 'working' },
          { ...base, queue: 2, state: 'waiting', wait: 'waits for alpha:F-001-T09', causes: ['prerequisite'] },
        ],
      });
      const { calls, state } = server;
      const row = (q) => `document.querySelector('nerv-timeline [data-queue-row="${q}"]')`;
      const text = (e) => `(${e}?.textContent ?? '').replace(/\\s+/g, ' ')`;
      const press = (q, what) => `${row(q)}.querySelector('[data-queue-button="${what}"] button')`;
      const name = (button) => `${button}?.getAttribute('aria-label')`;
      const all = `document.querySelector('nerv-page-header [data-testid="pause-all"] button')`;
      const night = `document.querySelector('nerv-timeline [data-cal-night-action="hold"] button')`;
      const dialog = `document.querySelector('nerv-timeline [data-testid="queue-stop"] dialog')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const enter = async () => {
            for (const type of ['keyDown', 'keyUp'])
              await page('Input.dispatchKeyEvent', {
                type,
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
                ...(type === 'keyDown' ? { text: '\r' } : {}),
              });
          };
          await page('Page.navigate', { url: await server.address('/workshop') });
          const timeline = `document.querySelector('[data-testid="wg-view-timeline"] button')`;
          await until(`!!${timeline}`, 30000);
          await evaluate(`${timeline}.click()`);
          await until(`!!${press(1, 'hold')} && !!${row(2)} && !!${row(8)}`, 15000);
          await until(`${text(row(1))}.includes(${JSON.stringify(w.working)})`);
          assert.ok((await evaluate(text(row(2)))).includes('waits for alpha:F-001-T09'), 'why it waits');
          assert.deepEqual(calls, [], 'nothing is changed by opening the page');

          // Pause from the keyboard: the row says so, the same button becomes Resume and keeps the focus.
          assert.equal(await evaluate(name(press(1, 'hold'))), w.pause);
          await evaluate(`${press(1, 'hold')}.focus()`);
          await enter();
          await until(`${name(press(1, 'hold'))} === ${JSON.stringify(w.resume)}`);
          assert.ok((await evaluate(text(row(1)))).includes(w.paused));
          assert.ok((await evaluate(text(row(1)))).includes(w.ends), 'its job still runs');
          assert.equal(await evaluate(`document.activeElement === ${press(1, 'hold')}`), true, 'the focus stays');
          assert.deepEqual(calls, [[1, 'pause']]);

          // Stop asks once: Cancel keeps the queue as it is, the yes stops it, and only Resume is left.
          await evaluate(`${press(2, 'stop')}.focus()`);
          await enter();
          await until(`!!${dialog}?.open`);
          assert.ok((await evaluate(text(dialog))).includes(w.ask));
          await shot(page, `t03-stop-${language}`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-timeline [data-testid="queue-stop"]', {
                '.bx-dialog-body': 'measured by textContrast below',
              }),
            ),
            CLEAN,
            'axe on the question',
          );
          assert.deepEqual(
            await evaluate(textContrast('nerv-timeline [data-testid="queue-stop"] .bx-dialog-body')),
            [],
          );
          // The dialog tells of its close a moment after it is gone: a press in between would be undone by it.
          await evaluate(`${dialog}.addEventListener('close', () => (window.answeredNo = true), { once: true })`);
          await evaluate(`${dialog}.querySelector('[data-testid="queue-stop-no"] button').click()`);
          await until(`!${dialog}?.open && window.answeredNo`);
          assert.equal(await evaluate(`document.activeElement === ${press(2, 'stop')}`), true, 'back on Stop');
          assert.equal(calls.length, 1, 'no is no');
          await evaluate(`${press(2, 'stop')}.click()`);
          await until(`!!${dialog}?.open`);
          await evaluate(`${dialog}.querySelector('[data-testid="queue-stop-yes"] button').click()`);
          await until(`${text(row(2))}.includes(${JSON.stringify(w.stopped)}) && !${press(2, 'stop')}`);
          assert.deepEqual(calls.at(-1), [2, 'stop']);
          await until(`document.activeElement === ${press(2, 'hold')}`);

          // The night lane: the buttons stand on the queue's next night only, and the slot says it is paused.
          assert.equal(
            await evaluate(`document.querySelectorAll('nerv-timeline [data-cal-night-action="hold"]').length`),
            1,
          );
          await evaluate(`${night}.click()`);
          await until(`${name(press(8, 'hold'))} === ${JSON.stringify(w.resume.replace('Q-01', 'Q-08'))}`);
          assert.ok((await evaluate(text(row(8)))).includes(w.paused));
          assert.deepEqual(calls.at(-1), [8, 'pause']);
          await until(
            `${text(`document.querySelector('nerv-timeline [data-cal-night]')`)}.includes(${JSON.stringify(w.paused)})`,
          );

          // Every queue is held now, so the header offers Resume all; then Pause all.
          await until(`${name(all)} === ${JSON.stringify(w.resumeAll)}`);
          await evaluate(`${all}.focus()`);
          await enter();
          await until(`${name(all)} === ${JSON.stringify(w.all)}`);
          assert.deepEqual(calls.at(-1), ['all', 'resume']);
          await until(`${name(press(2, 'hold'))}.endsWith('Q-02') && !!${press(2, 'stop')}`);
          assert.equal(await evaluate(`document.activeElement === ${all}`), true);
          await enter();
          await until(`${name(press(1, 'hold'))} === ${JSON.stringify(w.resume)}`);
          assert.deepEqual(calls.at(-1), ['all', 'pause']);

          // F-185-T43: Q-02 and the night queue removed: no row here or in the agents panel, and nothing to resume.
          const kept = server.store.queues();
          kept.resumeAll();
          for (const q of [2, 8]) kept.remove(q);
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: await server.address('/workshop') });
          await until(`!!${timeline}`, 30000);
          await evaluate(`${timeline}.click()`);
          await until(`${name(press(1, 'hold'))} === ${JSON.stringify(w.pause)} && !${row(2)} && !${row(8)}`, 15000);
          assert.equal(await evaluate(name(all)), w.all);
          assert.equal(await evaluate(`!!document.querySelector('[data-testid="resume-all"]')`), false);
          await until(
            `${text(`document.querySelector('nerv-timeline [data-cal-night]')`)}.includes(${JSON.stringify(w.stopped)})`,
          );
          assert.equal(await evaluate(`!!${night}`), false, "no buttons on the removed queue's night");
          const inPanel = (q) => `document.querySelector('[data-testid="agents-panel"] [data-queue-row="${q}"]')`;
          await evaluate(`document.querySelector('nerv-page-header [data-testid="running-agents"] button').click()`);
          await until(`!!${inPanel(1)}`);
          assert.equal(await evaluate(`!!${inPanel(2)} || !!${inPanel(8)}`), false);
          await evaluate(`document.querySelector('[data-testid="agents-panel"] .head button').click()`);
          // The River's Run block brings each one back, and its row returns.
          await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
          for (const [q, left] of [
            [2, 1],
            [8, 0],
          ]) {
            await until(`document.querySelectorAll('[data-testid="rv-removed"] button').length === ${left + 1}`, 15000);
            await evaluate(`document.querySelector('[data-testid="rv-removed"] button').click()`);
            await until(`document.querySelectorAll('[data-testid="rv-removed"] button').length === ${left}`);
            assert.deepEqual(calls.at(-1), [q, 'resume']);
          }
          await evaluate(`${timeline}.click()`);
          await until(`!!${row(2)} && !!${row(8)} && ${name(all)} === ${JSON.stringify(w.all)}`, 15000);
          await evaluate(`${all}.click()`);
          await until(`${name(press(1, 'hold'))} === ${JSON.stringify(w.resume)}`);

          // A change NERV does not take is said, and the row keeps what is true.
          state.refuse = true;
          await evaluate(`${press(1, 'hold')}.click()`);
          await until(
            `${text(`document.querySelector('nerv-timeline [data-testid="queue-failed"]')`)}.includes(${JSON.stringify(w.refused)})`,
          );
          assert.deepEqual(
            await evaluate(textContrast('nerv-timeline [data-testid="queue-failed"]')),
            [],
            'the failure reads',
          );
          assert.ok((await evaluate(text(row(1)))).includes(w.paused));
          state.refuse = false;

          for (const [width, height] of [
            [1440, 1000],
            [390, 844],
          ])
            for (const look of LOOKS) {
              await page('Emulation.setDeviceMetricsOverride', {
                width,
                height,
                deviceScaleFactor: 1,
                mobile: width < 500,
              });
              await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(look))})`);
              await page('Page.navigate', { url: 'about:blank' });
              await page('Page.navigate', { url: await server.address('/workshop') });
              await until(`!!${timeline}`, 30000);
              await evaluate(`${timeline}.click()`);
              await until(`!!${press(1, 'hold')} && !!${all} && !!${night}`, 15000);
              await evaluate(AXE_SOURCE);
              const at = `${look.theme} ${look.mode} ${width}`;
              assert.deepEqual(
                await evaluate(axeRun('nerv-timeline nerv-queue-rows')),
                CLEAN,
                `axe on the rows, ${at}`,
              );
              assert.deepEqual(await evaluate(axeRun('nerv-pause-all')), CLEAN, `axe in the header, ${at}`);
              assert.deepEqual(
                await evaluate(axeRun('nerv-timeline .bx-cal-actions')),
                CLEAN,
                `axe on the night, ${at}`,
              );
              assert.ok(
                await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
                `no sideways scroll, ${at}`,
              );
              await evaluate(`${row(1)}.scrollIntoView({ block: 'center' })`);
              await shot(page, `t03-${language}-${look.theme}-${look.mode}-${width}`);
              await evaluate(`${night}.scrollIntoView({ block: 'center' })`);
              await shot(page, `t03-night-${language}-${look.theme}-${look.mode}-${width}`);
            }
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await server.close();
      }
    },
  );
