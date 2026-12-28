// @ts-check
// F-181-T39: each River queue head has its ⋯ (the approved mock, docs/design/river-v2/mock2-1440.png), a 🧱 Bricks
// bx-menu at the button: a queue running now offers Stack or Unstack (what a band's Stack does) and Ask Misato (what
// the Run block's link does); a queue set for later offers Remove, which takes its run out of the saved runs, so its
// dashed head and its Run block row go. On the mock suite's live-shaped fixture (test/fixtures/river-mock.mjs).
// F-185-T24 (expectations changed on purpose, the menu grew): a queue + Queue added offers Change model… (a 🧱 Bricks
// bx-dialog with its runner's models), a queue running now Pause or Resume, the last queue still running Stop, and a
// queue set for later Change model… and Remove. Reworked onto F-164-T93 (expectation changed on purpose, owner
// 2026-12-16 "1800 lowers"): Pause, Resume and Stop set the queue's one stored control (/api/queues/controls); a stopped
// queue keeps its head, offering Resume, and the forecast counts one queue fewer.
// F-185-T44 (changed on purpose, the menu grew): Change length… beside Change model….
// F-185-T43 (changed on purpose, the menu grew): Remove takes a queue with nothing running off the River; the Run block
// names it with Bring back.
// F-221-T04 (changed on purpose): every running queue offers Stop, and Stop asks once first.
// Italian and English; axe clean with the menu open. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { limitNote } from '../src/queue-save-line.ts';
import { tierPicks } from '../src/step-tier.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    more: 'Actions for Q-01',
    running: ['Unstack', 'Change agent…', 'Change model…', 'Change length…', 'Pause', 'Stop', 'Remove', 'Ask Misato'],
    folded: ['Stack', 'Change agent…', 'Change model…', 'Change length…', 'Pause', 'Stop', 'Remove', 'Ask Misato'],
    last: ['Unstack', 'Change agent…', 'Change model…', 'Change length…', 'Pause', 'Stop', 'Remove', 'Ask Misato'],
    lastPaused: [
      'Unstack',
      'Change agent…',
      'Change model…',
      'Change length…',
      'Resume',
      'Stop',
      'Remove',
      'Ask Misato',
    ],
    stopped: ['Stack', 'Change agent…', 'Change model…', 'Change length…', 'Resume', 'Remove', 'Ask Misato'],
    later: ['Change agent…', 'Change model…', 'Change length…', 'Remove'],
    laterRow: /^Start 1 agent at /,
    back: 'Bring back Q-01',
    wrongLength: /The length is a number of steps from 1 to 1000/,
    model: 'Model',
    save: 'Save',
  },
  it: {
    more: 'Azioni per Q-01',
    running: [
      'Non impilare',
      'Cambia agente…',
      'Cambia modello…',
      'Cambia durata…',
      'Metti in pausa',
      'Ferma',
      'Rimuovi',
      'Chiedi a Misato',
    ],
    folded: [
      'Impila',
      'Cambia agente…',
      'Cambia modello…',
      'Cambia durata…',
      'Metti in pausa',
      'Ferma',
      'Rimuovi',
      'Chiedi a Misato',
    ],
    last: [
      'Non impilare',
      'Cambia agente…',
      'Cambia modello…',
      'Cambia durata…',
      'Metti in pausa',
      'Ferma',
      'Rimuovi',
      'Chiedi a Misato',
    ],
    lastPaused: [
      'Non impilare',
      'Cambia agente…',
      'Cambia modello…',
      'Cambia durata…',
      'Riprendi',
      'Ferma',
      'Rimuovi',
      'Chiedi a Misato',
    ],
    stopped: [
      'Impila',
      'Cambia agente…',
      'Cambia modello…',
      'Cambia durata…',
      'Riprendi',
      'Rimuovi',
      'Chiedi a Misato',
    ],
    later: ['Cambia agente…', 'Cambia modello…', 'Cambia durata…', 'Rimuovi'],
    laterRow: /^Avvia 1 agente alle /,
    back: 'Riporta Q-01',
    wrongLength: /La durata è/,
    model: 'Modello',
    save: 'Salva',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's queue heads open their ⋯ menu (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    // F-185-T33: Queue B's run has a length and named steps, so the agent change can show it keeps them.
    const B_RUN = {
      runner: 'antigravity',
      model: 'default',
      start: 'now',
      until: { steps: 6 },
      steps: ['alpha:F-001-T12'],
    };
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      setup: (store) => {
        const s = store.forecastSettings().get();
        store.forecastSettings().save({ ...s, runs: (s.runs ?? []).map((r, i) => (i === 1 ? B_RUN : r)) });
      },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const items = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
    const more = (/** @type {number} */ i) => `${river}.querySelectorAll('.bx-rv-head .bx-rv-more')[${i}]`;
    const choose = (/** @type {string} */ word) =>
      `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(word)}).click()`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await fixture.open(b);
        // Queue A, Queue B and the later Queue C: each head has its ⋯, named for its queue.
        assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-more').length`), 3);
        assert.equal(await evaluate(`${more(0)}.getAttribute('aria-label').replace(/\\u00a0/g, ' ')`), w.more);

        // F-185-T24: a right click anywhere on a head opens the same menu at the pointer; Shift+F10 on its ⋯, below it.
        const opened = `document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`;
        const shut = async () => {
          await evaluate(
            `document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!(${opened})`, 5000);
        };
        const at = await evaluate(
          `(() => { ${more(2)}.scrollIntoView({ block: 'center' }); const r = ${more(2)}.closest('.bx-rv-head').querySelector('.bx-rv-head-name').getBoundingClientRect(); return { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        for (const type of ['mousePressed', 'mouseReleased'])
          await b.page('Input.dispatchMouseEvent', { type, ...at, button: 'right', clickCount: 1 });
        await until(opened, 5000);
        assert.deepEqual(await evaluate(items), w.later);
        const menuAt = `(() => { const r = document.querySelector('[data-testid="rv-queue-menu"] [role="menu"]').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; })()`;
        const shown = await evaluate(menuAt);
        assert.ok(Math.abs(shown.x - at.x) <= 8 && Math.abs(shown.y - at.y) <= 8, JSON.stringify({ at, shown }));
        await shut();
        await evaluate(`${more(2)}.focus()`);
        for (const type of ['keyDown', 'keyUp'])
          await b.page('Input.dispatchKeyEvent', {
            type,
            key: 'F10',
            code: 'F10',
            windowsVirtualKeyCode: 121,
            modifiers: 8,
          });
        await until(opened, 5000);
        assert.deepEqual(await evaluate(items), w.later);
        await shut();

        // A queue running now, stacked as cards: Unstack folds every batch of it to its ticks.
        await stackAll({ evaluate, until });
        await evaluate(`${more(0)}.click()`);
        await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
        assert.deepEqual(await evaluate(items), w.running);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
        await evaluate(choose(w.running[0]));
        await until(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li').length === 10`, 5000);
        assert.equal(
          await evaluate(
            `${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack-toggle').getAttribute('aria-pressed')`,
          ),
          'false',
        );
        // Folded, the same menu offers Stack again.
        await evaluate(`${more(0)}.click()`);
        await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
        assert.deepEqual(await evaluate(items), w.folded);
        // Ask Misato opens the Workshop's chat, as the Run block's link does.
        await evaluate(choose(w.folded[7]));
        await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-panel')`, 5000);
        await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

        // F-185-T24: the last queue running now, Queue B (antigravity), pauses and resumes, and offers Stop.
        const menuOf = async (/** @type {number} */ i) => {
          await evaluate(`${more(i)}.click()`);
          await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
          return evaluate(items);
        };
        // Pause and Resume close the menu at once and save in the background: the menu offers the other only once
        // the saved controls are back, so it is opened again until then (5 s at most).
        const menuOnceSaved = async (/** @type {number} */ i, /** @type {readonly string[]} */ want) => {
          const end = Date.now() + 5000;
          for (;;) {
            const got = await menuOf(i);
            if (JSON.stringify(got) === JSON.stringify(want) || Date.now() > end) return got;
            await evaluate(
              `document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
            );
            await until(`!document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]')`, 5000);
            await new Promise((done) => setTimeout(done, 100));
          }
        };
        assert.deepEqual(await menuOf(1), w.last);
        await evaluate(choose(w.last[4]));
        await until(`!document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]')`, 5000);
        assert.deepEqual(await menuOnceSaved(1, w.lastPaused), w.lastPaused);
        assert.deepEqual(await fixture.controls(), [{ queue: 2, control: 'paused' }]);
        await evaluate(choose(w.lastPaused[4]));
        await until(`!document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]')`, 5000);
        assert.deepEqual(await menuOnceSaved(1, w.last), w.last);
        // Change model… opens a dialog with the runner's models; saved, the Run block names the new model.
        await evaluate(choose(w.last[2]));
        await until(`!!document.querySelector('[data-testid="rv-model-select"] select')`, 5000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelector('[data-testid="rv-model-select"] select').options].map((o) => o.value)`,
          ),
          ['default', 'gemini-4-hydrogen-medium', 'gemini-4-neon-medium', 'gemini-4-carbon-high'],
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-model-dialog"]')), { violations: [], undecided: [] });
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="rv-model-select"] select'); s.value = 'gemini-4-neon-medium'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await evaluate(`document.querySelector('[data-testid="rv-model-save"] button').click()`);
        await until(`!document.querySelector('[data-testid="rv-model-select"]')`, 5000);
        await until(
          `[...document.querySelectorAll('[data-testid="rv-run-agent"]')].some((r) => r.textContent.includes('gemini-4-neon-medium'))`,
          5000,
        );
        // The dialog closes before its save lands: wait for it, so its reply cannot overwrite the next change (B-453).
        for (
          const end = Date.now() + 5000;
          fixture.settings().runs?.[1]?.model !== 'gemini-4-neon-medium' && Date.now() < end;
        )
          await new Promise((r) => setTimeout(r, 50));

        // F-185-T33: Change agent… opens a dialog with the runner and its models; saved to Codex, the Run block names
        // the new runner and the queue keeps its place (the agent change joins the river menu and the saved settings).
        assert.deepEqual(await menuOf(1), w.last);
        await evaluate(choose(w.last[1]));
        await until(`!!document.querySelector('[data-testid="rv-agent-select"] select')`, 5000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelector('[data-testid="rv-agent-select"] select').options].map((o) => o.value)`,
          ),
          ['claude', 'claude-sdk', 'antigravity', 'codex', 'opencode-local'],
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-agent-dialog"]')), { violations: [], undecided: [] });
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="rv-agent-select"] select'); s.value = 'codex'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await until(
          `[...document.querySelector('[data-testid="rv-agent-model-select"] select').options].some((o) => o.value === 'gpt-6-luna')`,
          5000,
        );
        // F-185-T25: the default model's line says that a step's tier picks the model, up to which one.
        await until(
          `document.querySelector('[data-testid="rv-agent-tiers"]').textContent.includes(${JSON.stringify(tierPicks('gpt-6-luna', language).slice(1))})`,
          5000,
        );
        await evaluate(`document.querySelector('[data-testid="rv-agent-save"] button').click()`);
        await until(`!document.querySelector('[data-testid="rv-agent-select"]')`, 5000);
        await until(
          `[...document.querySelectorAll('[data-testid="rv-run-agent"]')].some((r) => r.textContent.includes('codex'))`,
          5000,
        );
        // The saved run changed its runner and model only: its start, length and named steps are kept, the others untouched.
        // The dialog closes before its save lands: wait for the saved settings, up to 5 s.
        for (const end = Date.now() + 5000; fixture.settings().runs?.[1]?.runner !== 'codex' && Date.now() < end;)
          await new Promise((r) => setTimeout(r, 50));
        const saved = fixture.settings().runs ?? [];
        assert.equal(saved.length, 3);
        // B-479 (changed on purpose): a run that starts now names its queue.
        assert.deepEqual(saved[0], { runner: 'claude', model: 'default', start: 'now', queue: 1 });
        assert.deepEqual(saved[1], { ...B_RUN, runner: 'codex', model: saved[1].model, queue: 2 });
        assert.equal(saved[1].model, 'default', 'the model is one of codex’s');

        // F-185-T44: Change length… opens on the queue's length now (6 steps); a time gone by is refused in the page's
        // language and the dialog stays; 30 steps are saved, the agent and the named steps kept.
        const field = (/** @type {string} */ id, /** @type {string} */ value) =>
          `(() => { const i = document.querySelector('[data-testid="${id}"] :is(input, select)'); i.value = '${value}'; for (const e of ['input', 'change']) i.dispatchEvent(new Event(e, { bubbles: true })); })()`;
        assert.deepEqual(await menuOf(1), w.last);
        await evaluate(choose(w.last[3]));
        await until(`document.querySelector('[data-testid="qf-steps"] input')?.value === '6'`, 5000);
        // F-185-T31: what the number means and what is left of it, beside the Save.
        assert.equal(
          (await evaluate(`document.querySelector('[data-testid="qf-limit-note"]').textContent`)).trim(),
          limitNote(6, 6, language),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-length-dialog"]')), { violations: [], undecided: [] });
        await evaluate(field('qf-length', 'until'));
        await until(`!!document.querySelector('[data-testid="qf-until-time"] input')`, 5000);
        await evaluate(field('qf-until-time', '00:00'));
        await evaluate(`document.querySelector('[data-testid="rv-length-save"] button').click()`);
        await until(`!!document.querySelector('[data-testid="rv-length-error"]')?.textContent.trim()`, 5000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="rv-length-error"]').textContent`),
          w.wrongLength,
        );
        await evaluate(field('qf-length', 'steps'));
        await until(`!!document.querySelector('[data-testid="qf-steps"] input')`, 5000);
        await evaluate(field('qf-steps', '30'));
        await evaluate(`document.querySelector('[data-testid="rv-length-save"] button').click()`);
        await until(`!document.querySelector('[data-testid="rv-length-dialog"]')`, 5000);
        for (
          const end = Date.now() + 5000;
          JSON.stringify(fixture.settings().runs?.[1]?.until) !== '{"steps":30}' && Date.now() < end;
        )
          await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(fixture.settings().runs?.[1], { ...saved[1], until: { steps: 30 } });

        // The queue set for later: Remove takes its run out; its dashed head and its Run block row go.
        assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head[data-later]').length`), 1);
        assert.deepEqual(await menuOf(2), w.later);
        await evaluate(choose(w.later[3]));
        await until(`${river}.querySelectorAll('.bx-rv-head[data-later]').length === 0`, 5000);
        const rows = await evaluate(
          `[...document.querySelectorAll('[data-testid="rv-run-row"] summary')].map((s) => s.textContent.trim())`,
        );
        assert.ok(!rows.some((/** @type {string} */ r) => w.laterRow.test(r)), JSON.stringify(rows));

        // The menu closes before its POST lands: wait for the stored controls, up to 5 s.
        const settled = async (/** @type {unknown} */ want) => {
          for (let i = 0; i < 50; i++) {
            const now = await fixture.controls();
            if (JSON.stringify(now) === JSON.stringify(want)) return now;
            await new Promise((r) => setTimeout(r, 100));
          }
          return fixture.controls();
        };
        // Stop on the last queue still running: its stored control is stopped, its head stays and offers Resume.
        assert.deepEqual(await fixture.controls(), []);
        await menuOf(1);
        await evaluate(choose(w.last[5]));
        const yes = `document.querySelector('[data-testid="wg-river"] [data-testid="queue-stop"] dialog[open] [data-testid="queue-stop-yes"] button')`;
        await until(`!!${yes}`, 5000);
        await evaluate(`${yes}.click()`);
        await until(`!document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]')`, 5000);
        assert.deepEqual(await settled([{ queue: 2, control: 'stopped' }]), [{ queue: 2, control: 'stopped' }]);
        assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-more').length`), 2);
        // Stopped, the queue has no batch left to be open: its menu offers Stack (F-238-T07, each card its own choice).
        // The stored control is read back, but the panel may not have it yet: open the menu again until it offers Resume.
        assert.deepEqual(await menuOnceSaved(1, w.stopped), w.stopped);
        await evaluate(choose(w.stopped[4]));
        await until(`!document.querySelector('[data-testid="rv-queue-menu"] [role="menuitem"]')`, 5000);
        assert.deepEqual(await settled([]), []);

        // F-185-T43: Remove takes Q-01's column off the River; the Run block brings it back.
        const heads = `[...${river}.querySelectorAll('.bx-rv-head')].map((h) => h.textContent.trim()).join('|')`;
        const offered = await menuOf(0);
        const remove = offered.find((/** @type {string} */ i) => i === w.later.at(-1));
        assert.ok(remove, JSON.stringify(offered));
        await evaluate(choose(remove));
        await until(
          `document.querySelector('[data-testid="rv-removed"] button')?.textContent.includes('${w.back}')`,
          5000,
        );
        assert.deepEqual(await settled([{ queue: 1, control: 'stopped', removed: true }]), [
          { queue: 1, control: 'stopped', removed: true },
        ]);
        await until(`!(${heads}).includes('Q-01') && (${heads}).includes('Q-02')`, 5000);
        // On a phone the Run block is in the plan sheet: the line fits it.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`!!document.querySelector('[data-testid="rv-plan-open"]')`, 5000);
        await evaluate(`document.querySelector('[data-testid="rv-plan-open"]').click()`);
        await until(`!!document.querySelector('[data-testid="rv-removed"] button')`, 5000);
        assert.ok(
          await evaluate(
            `(() => { const r = document.querySelector('[data-testid="rv-removed"] button').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`,
          ),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-removed"]')), { violations: [], undecided: [] });
        await evaluate(`document.querySelector('[data-testid="rv-removed"] button').click()`);
        await until(`!document.querySelector('[data-testid="rv-removed"]')`, 5000);
        await page('Emulation.clearDeviceMetricsOverride');
        await until(`(${heads}).includes('Q-01') && !document.querySelector('[data-testid="rv-removed"]')`, 5000);
        assert.deepEqual(await settled([]), []);
      });
    } finally {
      fixture.close();
    }
  });
}
