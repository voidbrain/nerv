// @ts-check
// F-221-T04: the queues' Pause, Stop and Resume where the owner looks at the work: on a queue's head in the batch River
// (each running queue can be stopped, not the last one only) and on the card and the panel of a step an agent is on in
// the Workshop graph. The same stored control and the same question before a Stop as on the Timeline (F-221-T03). In
// Chrome (run `npm run build` first): English and Italian, keyboard, 1440 and 390 px, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { queueButtons, shot } from './fixtures/queue-buttons.mjs';

const WORDS = {
  en: {
    pause: 'Pause Q-01',
    stop: 'Stop Q-01',
    resume: 'Resume Q-01',
    menu: ['Pause', 'Stop', 'Resume'],
    working: 'working',
    paused: 'paused',
    ends: 'finishes the step it is on',
    ask: 'Stop Q-01?',
    refused: 'Q-01 did not resume',
  },
  it: {
    pause: 'Metti in pausa Q-01',
    stop: 'Ferma Q-01',
    resume: 'Riprendi Q-01',
    menu: ['Metti in pausa', 'Ferma', 'Riprendi'],
    working: 'al lavoro',
    paused: 'in pausa',
    ends: 'finisce il passo che sta facendo',
    ask: 'Fermare Q-01?',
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
    `a queue is paused, stopped and resumed from its step and its River head (${language})`,
    {
      timeout: 150000,
    },
    async () => {
      const w = WORDS[language];
      const base = { batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null };
      const step = 'alpha:F-001-T01';
      const started = new Date(Date.now() - 20 * 60_000).toISOString();
      const job = { jobId: 'job-1', worktreeJob: 'job-1', repoId: 'alpha', agent: 'claude', model: null, started };
      const server = await queueButtons({
        language,
        health: [
          { ...base, queue: 1, state: 'working', job: { step, jobId: 'job-1', runner: 'claude' } },
          { ...base, queue: 2, state: 'waiting' },
        ],
        more: {
          codingJobList: async () => [
            { ...job, stepId: 'F-001-T01', state: 'running' },
            // An agent of no queue: NERV has no control for it, so its step offers none.
            { ...job, jobId: 'job-2', worktreeJob: 'job-2', stepId: 'F-001-T02', state: 'running' },
          ],
        },
      });
      const { calls, state } = server;
      const text = (e) => `(${e}?.textContent ?? '').replace(/\\s+/g, ' ')`;
      const name = (button) => `${button}?.getAttribute('aria-label')`;
      const card = (n) => `document.querySelector('.wg-node[data-node-id="alpha:F-001-T0${n}"]')`;
      const items = `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
      const choose = (word) =>
        `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(word)}).click()`;
      const row = `document.querySelector('.wg-panel [data-queue-row="1"]')`;
      const button = (what) => `${row}?.querySelector('[data-queue-button="${what}"] button')`;
      const dialog = `[...document.querySelectorAll('[data-testid="queue-stop"] dialog')].find((d) => d.open)`;
      const answer = (what) => `${dialog}.querySelector('[data-testid="queue-stop-${what}"] button').click()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const open = async (view) => {
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: await server.address('/workshop') });
            const pick = `document.querySelector('[data-testid="wg-view-${view}"] button')`;
            await until(`!!${pick}`, 30000);
            await evaluate(`${pick}.click()`);
          };
          const called = async (n) => {
            for (const end = Date.now() + 5000; calls.length < n && Date.now() < end;)
              await new Promise((done) => setTimeout(done, 50));
          };
          const menu = async (n) => {
            await evaluate(
              `${card(n)}.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))`,
            );
            await until(`${items}.length > 0`, 5000);
            return evaluate(items);
          };
          const shut = async () => {
            await evaluate(
              `document.querySelector('[role="menu"] [role="menuitem"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
            );
            await until(`${items}.length === 0`, 5000);
          };

          // The card's menu, from the keyboard: Pause and Stop name the queue; Pause acts at once.
          await open('graph');
          await until(`!!${card(1)}?.querySelector('[data-testid="wg-working"]')`, 15000);
          await until(`!!document.querySelector('.dash-head [data-testid="pause-all"]')`, 15000);
          assert.deepEqual((await menu(1)).slice(0, 2), [w.pause, w.stop]);
          await evaluate(choose(w.pause));
          for (const end = Date.now() + 5000; !calls.length && Date.now() < end;)
            await new Promise((done) => setTimeout(done, 50));
          assert.deepEqual(calls, [[1, 'pause']]);
          await until(`${items}.length === 0`, 5000);
          assert.deepEqual(
            (await menu(1)).slice(0, 2),
            [w.resume, w.stop],
            'its job still runs, so its card has Resume',
          );
          await shut();
          for (const n of [2, 3])
            (assert.ok(
              !(await menu(n)).some((i) => /Q-0\d$/.test(i) && [w.pause, w.stop, w.resume].includes(i)),
              `T0${n}`,
            ),
              await shut());

          // The card's panel says how the queue does and has the same buttons.
          await evaluate(`${card(1)}.click()`);
          await until(`${name(button('hold'))} === ${JSON.stringify(w.resume)}`);
          assert.ok((await evaluate(text(row))).includes(w.paused));
          assert.ok((await evaluate(text(row))).includes(w.ends));
          assert.equal(
            await evaluate(`document.querySelectorAll('.wg-panel [data-queue-row]').length`),
            1,
            'its queue only',
          );
          await evaluate(`${button('hold')}.click()`);
          await until(
            `${name(button('hold'))} === ${JSON.stringify(w.pause)} && ${text(row)}.includes(${JSON.stringify(w.working)})`,
          );
          assert.deepEqual(calls.at(-1), [1, 'resume']);

          // Stop asks once, from the panel and from the card's menu.
          await evaluate(`${button('stop')}.click()`);
          await until(`!!${dialog}`);
          assert.ok((await evaluate(text(dialog))).includes(w.ask));
          // Escape answers no, and the panel stays.
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await until(`!${dialog}`);
          assert.equal(calls.length, 2, 'no is no');
          assert.equal(await evaluate(`!!${row}`), true, 'the panel stays');
          await menu(1);
          await evaluate(choose(w.stop));
          await until(`!!${dialog}`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-work-graph [data-testid="queue-stop"] dialog[open]', {
                '.bx-dialog-body': 'measured by textContrast below',
              }),
            ),
            CLEAN,
          );
          assert.deepEqual(
            await evaluate(textContrast('nerv-work-graph [data-testid="queue-stop"] dialog[open] .bx-dialog-body')),
            [],
          );
          await shot(page, `t04-card-stop-${language}`);
          await evaluate(answer('yes'));
          await until(`!${dialog}`);
          await called(3);
          assert.deepEqual(calls.at(-1), [1, 'stop']);

          // A change NERV does not take, asked for from the menu with the panel closed: the panel opens and says so.
          assert.equal(await evaluate(`!!${row}`), false);
          state.refuse = true;
          assert.deepEqual(
            (await menu(1)).filter((i) => [w.pause, w.stop, w.resume].includes(i)),
            [w.resume],
          );
          await evaluate(choose(w.resume));
          await until(
            `${text(`document.querySelector('.wg-panel [data-testid="queue-failed"]')`)}.includes(${JSON.stringify(w.refused)})`,
          );
          state.refuse = false;
          server.store.queues().resumeAll();
          calls.length = 0;

          // The River: Q-01's head, not the last running queue, offers Stop too, with the same question.
          await open('river');
          const more = `document.querySelectorAll('[data-testid="wg-river"] .bx-rv-head .bx-rv-more')[0]`;
          await until(`!!${more}`, 15000);
          const headMenu = async () => {
            await evaluate(`${more}.focus(); ${more}.click()`);
            await until(`${items}.length > 0`, 5000);
            return (await evaluate(items)).filter((i) => w.menu.includes(i));
          };
          assert.deepEqual(await headMenu(), w.menu.slice(0, 2));
          await evaluate(choose(w.menu[1]));
          await until(`!!${dialog}`);
          assert.ok((await evaluate(text(dialog))).includes(w.ask));
          await shot(page, `t04-river-stop-${language}`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('[data-testid="wg-river"] [data-testid="queue-stop"] dialog[open]', {
                '.bx-dialog-heading': 'measured by textContrast below',
                '.bx-dialog-body': 'measured by textContrast below',
              }),
            ),
            CLEAN,
          );
          assert.deepEqual(
            await evaluate(textContrast('[data-testid="wg-river"] [data-testid="queue-stop"] dialog[open]')),
            [],
          );
          // The dialog tells of its close a moment after it is gone: a press in between would be undone by it.
          await evaluate(`${dialog}.addEventListener('close', () => (window.answeredNo = true), { once: true })`);
          await evaluate(answer('no'));
          await until(`!${dialog} && window.answeredNo`);
          assert.deepEqual(calls, []);
          assert.equal(await evaluate(`document.activeElement === ${more}`), true, 'the focus is back on the ⋯');
          await headMenu();
          await evaluate(choose(w.menu[1]));
          await until(`!!${dialog}`);
          await evaluate(answer('yes'));
          await until(`!${dialog}`);
          for (const end = Date.now() + 5000; !calls.length && Date.now() < end;)
            await new Promise((done) => setTimeout(done, 50));
          assert.deepEqual(calls, [[1, 'stop']]);
          await until(`!${dialog}`);
          assert.deepEqual(await headMenu(), [w.menu[2]]);
          server.store.queues().resumeAll();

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
              await open('graph');
              await until(`!!${card(1)}?.querySelector('[data-testid="wg-working"]')`, 15000);
              await evaluate(`${card(1)}.click()`);
              await until(`!!${button('hold')} && !!${button('stop')}`);
              await evaluate(AXE_SOURCE);
              const at = `${look.theme} ${look.mode} ${width}`;
              assert.deepEqual(await evaluate(axeRun('.wg-panel nerv-queue-rows')), CLEAN, `axe in the panel, ${at}`);
              assert.deepEqual(await evaluate(textContrast('.wg-panel nerv-queue-rows')), [], at);
              assert.equal(
                await evaluate(
                  `(() => { const r = ${row}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`,
                ),
                true,
                `inside the page, ${at}`,
              );
              await shot(page, `t04-panel-${language}-${look.theme}-${look.mode}-${width}`);
            }
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await server.close();
      }
    },
  );
