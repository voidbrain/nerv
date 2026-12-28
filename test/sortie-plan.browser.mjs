// @ts-check
// F-130-T41: a sortie's plan on /full tells the whole story, across the real service (makeServer over an in-memory
// store) and the production build (run `npm run build` first): who asked and how it stands, who advised, the planning
// rounds among the actions, how long each took, Misato's reply, and why there are no actions. A sortie another base
// answered is read there on a press, and a base that does not answer is said; the plan of an ended sortie offers to
// cancel its request that still has no answer. English and Italian, axe clean in every look, 390 px. Neutral data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    who: 'Started by Misato, from a chat · done',
    direct: 'Started by you, as a direct action · done',
    advice: 'Advised by Neutral pilot · advice-model before Misato planned (advice only, no vote)',
    timings: /^Timings: Neutral pilot 2 s · Misato 7 s · EVA-02 \d+ ms$/,
    rounds: ['Consultant thinking · advice-model · 2 s', 'Misato thinking · plan-model · 4 s', 'Misato thinking · 3 s'],
    reply: 'Reply: First line\nThe reminder is set.',
    planning: 'Misato is planning. No actions yet.',
    answered: 'Answered on Neutral base. No actions ran on this base.',
    inspect: 'Inspect on Neutral base',
    again: 'Read again from Neutral base',
    reading: 'Reading from Neutral base',
    there: /^Neutral base · done · Neutral why ?reminders\.list green · grant \(eva-02\) ?MELCHIOR: Neutral reason$/,
    failed: 'Could not inspect on Neutral base: The base did not answer.',
    unanswered: '1 request for another base has no answer yet.',
    cancel: 'Cancel that request',
    ask: 'Cancel the request for another base? It may still happen there.',
    cancelling: '1 request for another base is being cancelled; it may still happen there.',
  },
  it: {
    who: 'Avviata da Misato, da una chat · fatta',
    direct: 'Avviata da te, come azione diretta · fatta',
    advice: 'Consigliata da Neutral pilot · advice-model prima del piano di Misato (solo un consiglio, nessun voto)',
    timings: /^Tempi: Neutral pilot 2 s · Misato 7 s · EVA-02 \d+ ms$/,
    rounds: ['Il consulente pensa · advice-model · 2 s', 'Misato pensa · plan-model · 4 s', 'Misato pensa · 3 s'],
    reply: 'Risposta: First line\nThe reminder is set.',
    planning: 'Misato fa il piano. Ancora nessuna azione.',
    answered: 'Ha risposto Neutral base. Nessuna azione su questa base.',
    inspect: 'Guarda su Neutral base',
    again: 'Rileggi da Neutral base',
    reading: 'Leggo da Neutral base',
    there: /^Neutral base · fatta · Neutral why ?reminders\.list green · grant \(eva-02\) ?MELCHIOR: Neutral reason$/,
    failed: 'Non letta su Neutral base: The base did not answer.',
    unanswered: '1 richiesta per un’altra base non ha ancora risposta.',
    cancel: 'Annulla quella richiesta',
    ask: 'Annullare la richiesta per un’altra base? Può ancora avvenire lì.',
    cancelling: '1 richiesta per un’altra base è in annullamento; può ancora avvenire lì.',
  },
};
const REMOTE = '22222222-2222-4222-8222-222222222222';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-130-T41 join: a sortie's plan tells the whole story (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-plan-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    const base = { id: 'NERV-02', name: 'Neutral base' };
    let answers = true;
    /** The other base's answer waits for this. */
    let held = Promise.resolve();
    Object.assign(store, {
      setLanguage: async (/** @type {string} */ l) => ({ language: l }),
      remoteSortie: async (/** @type {string} */ at, /** @type {string} */ id) => {
        assert.deepEqual([at, id], [base.id, REMOTE]);
        await held;
        if (!answers) throw new Error('The base did not answer.');
        const ballot = { pattern: 'green', outcome: 'grant', executor: 'eva-02', reason: 'Neutral' };
        const verdicts = [{ seat: 'melchior', vote: 'approve', reason: 'Neutral reason' }];
        const detail = [{ id: 'a', tool: 'reminders.list', status: 'done', ballot: { ...ballot, verdicts } }];
        return { base, sortie: { id, status: 'done', waiting: 0, why: 'Neutral why', detail }, events: [] };
      },
    });
    const { ledger } = store;
    /** @type {(id: string, kind: any, payload: any) => void} */
    const note = (id, kind, payload) => ledger.note(id, kind, payload);
    const open = (/** @type {string} */ source, /** @type {string} */ title) =>
      ledger.openSortie(source, title, 'trusted');

    const told = open('misato', 'Neutral told');
    const advised = { advice: 'Neutral advice', model: 'advice-model', pilot: { id: 'p', name: 'Neutral pilot' } };
    note(told, 'misato.consult', { ...advised, durationMs: 2000 });
    const ran = store.runAction(told, { tool: 'reminders.list', args: {}, stage: 'production' });
    note(told, 'misato.step', { step: {}, actionId: ran.actionId, model: 'plan-model', durationMs: 4000 });
    note(told, 'misato.reply', { text: 'First line\nThe reminder is set.', durationMs: 3000 });
    ledger.close(told, 'done');
    const direct = open('owner', 'Neutral direct');
    store.runAction(direct, { tool: 'reminders.list', args: {}, stage: 'production' });
    ledger.close(direct, 'done');
    const planning = open('misato', 'Neutral planning');
    const away = open('misato', 'Neutral away');
    note(away, 'kaji.forwarded', { base });
    note(away, 'kaji.answered', { base, sortieId: REMOTE });
    note(away, 'misato.reply', { text: 'Done there.' });
    ledger.close(away, 'done');
    const ended = open('misato', 'Neutral ended');
    store.queueRemote(ended, base.id, 'reminders.list', {});
    ledger.close(ended, 'done');

    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const w = WORDS[language];
    const plan = `document.querySelector('nerv-sortie-detail')`;
    const at = (/** @type {string} */ name) =>
      `${plan}.querySelector('[data-testid=${name}] > button, [data-testid=${name}]:not(bx-button)')`;
    const said = (/** @type {string} */ name) => `${at(name)}?.innerText.trim()`;
    const flat = (/** @type {string} */ name) => `${at(name)}?.textContent.replace(/\\s+/g, ' ').trim()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const { code } = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        const pick = (/** @type {string} */ id) =>
          evaluate(`document.querySelector('nerv-sorties-panel [data-key="${id}"] button').click()`);
        const press = (/** @type {string} */ name) => evaluate(`${at(name)}.click()`);
        const is = (/** @type {string} */ expression, /** @type {string} */ value) =>
          until(`${expression} === ${JSON.stringify(value)}`, 10000);
        const axe = async (/** @type {string} */ when) => {
          for (const theme of ['simple', 'eva'])
            for (const mode of ['dark', 'light']) {
              await evaluate(
                `(() => { const s = document.querySelectorAll('nerv-dashboard select'); for (const [i, v] of [[1, '${theme}'], [2, '${mode}']]) { s[i].value = v; s[i].dispatchEvent(new Event('change')); } })()`,
              );
              await new Promise((done) => setTimeout(done, 200));
              const found = await evaluate(axeRun('nerv-sortie-detail'));
              assert.deepEqual(found, { violations: [], undecided: [] }, `axe, ${when}, ${theme} · ${mode}`);
            }
        };
        await page('Page.navigate', { url: origin + '/full#code=' + code });
        await until(`document.querySelectorAll('nerv-sorties-panel [data-key]').length === 5`, 30000);
        if (language === 'it')
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[0]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
          );
        await evaluate(AXE_SOURCE);

        // Who asked, who advised, how long each part took, the rounds among the actions in order, and the reply.
        await pick(told);
        await is(flat('sd-who'), w.who);
        assert.equal(await evaluate(flat('sd-advice')), w.advice);
        assert.match(await evaluate(flat('sd-timings')), w.timings);
        const lines = await evaluate(
          `[...${plan}.querySelectorAll('.sd-actions > li')].map((l) => l.textContent.replace(/\\s+/g, ' ').trim())`,
        );
        assert.equal(lines.length, 4, 'three rounds and the action');
        assert.deepEqual([lines[0], lines[1], lines[3]], w.rounds);
        assert.match(lines[2], /^reminders\.list DONE · \d+ ms/);
        assert.equal(await evaluate(said('sd-reply')), w.reply);
        assert.equal(await evaluate(`!!${at('sd-far')} || !!${at('sd-empty')}`), false);
        await axe('the whole story');

        await pick(direct);
        await is(flat('sd-who'), w.direct);
        assert.equal(await evaluate(`!!${at('sd-advice')} || !!${at('sd-reply')}`), false);

        // No actions: the plan says why, and no empty list or ballot stands there.
        await pick(planning);
        await is(flat('sd-empty'), w.planning);
        assert.equal(await evaluate(`${plan}.querySelectorAll('.sd-actions').length`), 0);

        // Another base answered it: its sortie is read there on a press; a base that does not answer is said.
        await pick(away);
        await is(flat('sd-empty'), w.answered);
        await is(flat('sd-inspect'), w.inspect);
        // While the answer is held back, a screen reader hears what runs, in the page's language.
        let answer = () => {};
        held = new Promise((done) => (answer = () => done(undefined)));
        await press('sd-inspect');
        await is(`${plan}.querySelector('[data-testid=sd-inspect] .bx-button-said')?.textContent.trim()`, w.reading);
        answer();
        await is(flat('sd-inspect'), w.again);
        assert.match(await evaluate(flat('sd-there')), w.there);
        await axe('read on the other base');
        answers = false;
        await press('sd-inspect');
        await is(flat('sd-there-failed'), w.failed);
        assert.equal(await evaluate(`!!${at('sd-there')}`), false, 'nothing old stands there as if it were read now');

        // Ended while its request for another base has no answer: said, and that request can be cancelled.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await pick(ended);
        await is(flat('sd-far'), w.unanswered);
        await is(flat('sd-spear'), w.cancel);
        await press('sd-spear');
        await is(flat('sd-spear-ask'), w.ask);
        assert.equal(await evaluate(`document.activeElement === ${at('sd-spear-no')}`), true, 'focus on No');
        await axe('the question at 390 px');
        assert.ok(await evaluate('document.documentElement.scrollWidth <= 390'), 'no sideways scroll at 390 px');
        assert.equal(store.cancelledWorkerOutbox().length, 0, 'nothing is cancelled before the yes');
        await press('sd-spear-yes');
        await is(flat('sd-far'), w.cancelling);
        assert.equal(store.cancelledWorkerOutbox().length, 1);
        await until(`!${at('sd-spear')} && !${at('sd-spear-yes')}`, 5000);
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
}
