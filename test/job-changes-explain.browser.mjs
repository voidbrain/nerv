// @ts-check
// F-216-T13: Explain in the job panel's Changes tab, in Chrome (run `npm run build` first), in English and Italian: the
// local model is asked on a press only; waiting, stopping, no answer and the answer, for a file and for all changes;
// 1440 and 390 px, axe clean. The model is faked. With JOB_CHANGES_SHOTS=<folder> it keeps a picture of each, to lay
// beside docs/design/F-216/job-panel-v4-changes-1440.png and -v3-changes-390.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, onJobChanges } from './fixtures/job-changes.mjs';

// What the pictures show; a tag in an answer stays text (the answer for all changes).
const SAID =
  'The list now shows the reminder that is due soonest at the top. Before, reminders stood in the order they were added.\n\nWhy: the step asks for the soonest first, so nothing due today is missed.';
const TAG = ' <b>Not bold</b>';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the job panel explains what a job changed (${language})`, { timeout: 240000 }, () =>
    onJobChanges(
      language,
      async ({ W, li, tab, file, text, texts, code, press, shot, fits, evaluate, until, calls, kept, gate }) => {
        await press(`${tab}:nth-child(2)`);
        await until(`${texts(`${li} .file`)}.length === 7`, 15000);
        const sort = at('src/reminders/sort.ts');
        await press(`${file(sort)} .file`);
        await until(`${code(sort)}.includes('byDueDay')`, 30000);

        // F-216-T13: Explain, on a press only: the file's answer above its code, all changes' above the list.
        assert.equal(calls.length, 0, 'no model before a press');
        // Each width asks anew.
        kept.answers.clear();
        kept.runs.clear();
        // A file's answer stands in its view, all changes' right in the tab.
        const box = (sel) => `:is(${sel}, ${sel} > nerv-file-view) > [data-testid="jc-explained"]`;
        const told = (sel) => text(box(sel));
        const one = `${file(sort)} .bar bx-button button`;
        assert.equal(await evaluate(text(one)), W.explain[1]);
        // F-216-T18: with today's settings (code denied), no cloud button is offered and no cloud call is made.
        assert.equal(await evaluate(`document.querySelector('[data-testid="jc-explain-cloud"]')`), null);
        assert.equal(await evaluate(`document.querySelector('[data-testid="jc-explain-all-cloud"]')`), null);
        await press(one);
        const works = (sel, words = W.writing, note = '') =>
          `new RegExp(${JSON.stringify(`^${words} \\d+ s ${note}${W.stop}$`)}).test(${told(sel)})`;
        await until(works(file(sort)), 10000);
        assert.equal(await evaluate(`document.querySelector(${JSON.stringify(one)}).disabled`), true);
        // It waits for its turn, then the seconds go on; the page can be used, and the panel closed and opened again.
        await until(works(file(sort), W.turn), 10000);
        // The page says that it waits before the service has asked.
        while (!calls.length) await new Promise((done) => setTimeout(done, 50));
        calls[0].began();
        await until(`${works(file(sort))} && / ([2-9]|\\d\\d) s /.test(${told(file(sort))})`, 15000);
        await fits('the model at work');
        await shot('explain-wait');
        await press(`${li} bx-button.toggle button`);
        await until(`!document.querySelector('${li} nerv-job-changes')`, 10000);
        await press(`${li} bx-button.toggle button`);
        await until(`!!document.querySelector(${JSON.stringify(`${tab}:nth-child(2)`)})`, 10000);
        await press(`${tab}:nth-child(2)`);
        await until(`!!document.querySelector(${JSON.stringify(`${file(sort)} button`)})`, 10000);
        await press(`${file(sort)} button`);
        await until(works(file(sort)), 10000);
        assert.equal(calls.length, 1, 'the same question');
        // A Stop that did not work says so, and the model is still at work; so does a service that is gone.
        gate.explain = 'stop';
        await press(`${box(file(sort))} button`);
        await until(works(file(sort), W.writing, W.unstopped + ' '), 10000);
        gate.explain = 'watch';
        await until(`${told(file(sort))} === ${JSON.stringify(`${W.lost} ${W.again}`)}`, 10000);
        gate.explain = undefined;
        await press(`${box(file(sort))} button`);
        await until(works(file(sort)), 10000);
        assert.equal(calls.length, 1, 'still the same question');
        // Stop: the model stops, and the button that said so asks again.
        await press(`${box(file(sort))} button`);
        await until(`${told(file(sort))} === ${JSON.stringify(`${W.stopped} ${W.again}`)}`, 10000);
        assert.equal(calls[0].signal.aborted, true);
        await press(`${box(file(sort))} button`);
        await until(works(file(sort)), 10000);
        while (calls.length < 2) await new Promise((done) => setTimeout(done, 50));
        assert.ok(calls[1].prompt.includes('sort.ts') && !calls[1].prompt.includes('old-order.ts'));
        calls[1].fail();
        await until(`${told(file(sort))} === ${JSON.stringify(`${W.silent} ${W.again}`)}`, 10000);
        await press(`${box(file(sort))} button`);
        while (calls.length < 3) await new Promise((done) => setTimeout(done, 50));
        calls[2].answer({ text: SAID, model: 'invented-7b' });
        const said = SAID.replace(/\s+/g, ' ');
        await until(`${told(file(sort))} === ${JSON.stringify(`${said} ${W.by}`)}`, 10000);
        await until(`${code(sort)}.includes('byDueDay')`, 10000);
        assert.ok(
          await evaluate(
            `getComputedStyle(document.querySelector(${JSON.stringify(`${box(file(sort))} .text`)})).color === getComputedStyle(document.querySelector('${li} .title')).color`,
          ),
          'the answer is as bright as the text of the page',
        );
        await fits('a file explained');
        await shot('changes');
        const all = `${li} [data-testid="jc-explain-all"] button`;
        assert.equal(await evaluate(text(all)), W.explain[0]);
        await press(all);
        await until(works(`${li} nerv-job-changes`), 10000);
        while (calls.length < 4) await new Promise((done) => setTimeout(done, 50));
        assert.ok(calls[3].prompt.includes('sort.ts') && calls[3].prompt.includes('old-order.ts'));
        calls[3].answer({ text: SAID + TAG, model: 'invented-7b' });
        await until(
          `${told(`${li} nerv-job-changes`)} === ${JSON.stringify(`${said}${TAG} ${W.left} ${W.by}`)}`,
          10000,
        );
        await fits('all explained');
        assert.equal(calls.filter((c) => c.route === 'cloud').length, 0, 'today settings send nothing to cloud');
        calls.length = 0;
      },
    ),
  );

  // F-216-T18: cloud explain when the owner allows code: explicit press, kept answer, monthly limit, local fallback;
  // Italian and English, axe clean, 1440 and 390 px.
  test(`the job panel explains with a cloud model when code is allowed (${language})`, { timeout: 240000 }, () =>
    onJobChanges(
      language,
      async ({ W, li, tab, file, text, texts, code, press, fits, evaluate, until, calls, kept }) => {
        await press(`${tab}:nth-child(2)`);
        await until(`${texts(`${li} .file`)}.length === 7`, 15000);
        const sort = at('src/reminders/sort.ts');
        await press(`${file(sort)} .file`);
        await until(`${code(sort)}.includes('byDueDay')`, 30000);
        kept.answers.clear();
        kept.runs.clear();
        calls.length = 0;

        const box = (sel) => `:is(${sel}, ${sel} > nerv-file-view) > [data-testid="jc-explained"]`;
        const told = (sel) => text(box(sel));
        const oneCloud = `${file(sort)} [data-testid="jc-explain-cloud"] button`;
        const allCloud = `${li} [data-testid="jc-explain-all-cloud"] button`;
        await until(`!!document.querySelector(${JSON.stringify(oneCloud)})`, 10000);
        assert.equal(await evaluate(text(oneCloud)), W.explainCloud[1]);
        assert.equal(await evaluate(text(allCloud)), W.explainCloud[0]);

        // Explicit cloud press: names the cloud model, says it is cloud, shows counted cost.
        await press(oneCloud);
        while (!calls.length) await new Promise((done) => setTimeout(done, 50));
        assert.equal(calls[0].route, 'cloud');
        assert.equal(calls[0].category, 'code');
        calls[0].began();
        await until(`new RegExp(${JSON.stringify(`^${W.writingCloud} \\d+ s`)}).test(${told(file(sort))})`, 10000);
        calls[0].answer({
          text: SAID,
          model: 'claude-sonnet-5-5',
          cloud: true,
          cost: { amount: 0.0123, currency: 'EUR' },
        });
        const said = SAID.replace(/\s+/g, ' ');
        await until(`${told(file(sort))} === ${JSON.stringify(`${said} ${W.byCloud}`)}`, 10000);
        await fits('cloud explained');

        // Re-asking after a kept cloud answer sends no new request and says it cost nothing.
        await press(oneCloud);
        await until(`${told(file(sort))} === ${JSON.stringify(`${said} ${W.byCloudKept}`)}`, 10000);
        assert.equal(calls.length, 1, 'kept cloud answer sends no second request');

        // Monthly limit refusal shows clear bilingual message.
        await press(allCloud);
        while (calls.length < 2) await new Promise((done) => setTimeout(done, 50));
        assert.equal(calls[1].route, 'cloud');
        calls[1].fail(new Error('Cloud route refused: reached the monthly limit of €5.'));
        await until(`${told(`${li} nerv-job-changes`)} === ${JSON.stringify(`${W.limitCloud} ${W.again}`)}`, 10000);
        await fits('cloud limit');

        // Local first: on another file, pressing local Explain asks local first; when local fails, cloud answers.
        const readme = at('docs/reminders.md');
        await press(`${file(readme)} .file`);
        await until(`${code(readme)}.includes('soonest first')`, 30000);
        await press(`${file(readme)} .bar bx-button button`);
        while (calls.length < 3) await new Promise((done) => setTimeout(done, 50));
        assert.equal(calls[2].route, 'local');
        calls[2].fail();
        while (calls.length < 4) await new Promise((done) => setTimeout(done, 50));
        assert.equal(calls[3].route, 'cloud');
        calls[3].answer({
          text: SAID,
          model: 'claude-sonnet-5-5',
          cloud: true,
          cost: { amount: 0.0123, currency: 'EUR' },
        });
        await until(`${told(file(readme))} === ${JSON.stringify(`${said} ${W.byCloud}`)}`, 10000);
        await fits('cloud fallback');
        calls.length = 0;
      },
      { cloudAllowed: true },
    ),
  );
}
