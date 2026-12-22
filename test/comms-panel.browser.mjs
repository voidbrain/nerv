// @ts-check
// F-130-T08: the Comms chat on /full joins the real service (makeServer over an in-memory store, its chat handler
// answering from a stub agent loop) and the production build (run `npm run build` first): the slash-command menu from
// GET /api/commands, a command answered by Maya, a request answered by Misato with the cards that wait, the tab's
// conversation and New conversation, Italian and English, axe clean, no sideways scroll at 390 px. Neutral invented data.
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
    help: 'List available commands',
    planning: 'Misato is planning',
    waiting: "1 card(s) wait for you in Misato's apartment.",
    fresh: 'New conversation: Misato no longer sees the earlier messages.',
    you: 'You',
  },
  it: {
    help: 'Elenca i comandi disponibili',
    planning: 'Misato sta pianificando',
    waiting: "1 scheda/e ti aspettano nell'appartamento di Misato.",
    fresh: 'Nuova conversazione: Misato non vede più i messaggi precedenti.',
    you: 'Tu',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T08 join: the Comms chat sends to the service's chat handler and shows its answers (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-comms-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-comms-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:', undefined, { home });
      /** @type {{ message: string, conversation?: string }[]} */
      const asked = [];
      /** @type {any} */ (store).chat = async (
        /** @type {string} */ message,
        /** @type {string | undefined} */ conversation,
      ) => {
        asked.push({ message, conversation });
        if (message.startsWith('/'))
          return { command: true, sortieId: '', reply: 'Available commands: /help', steps: [], waiting: [] };
        return {
          sortieId: 'S-0001',
          reply: 'Summary ready.',
          steps: [],
          waiting: [{ approvalId: 'AP-1', tool: 'mail.send', reason: 'sends mail' }],
        };
      };
      const token = 'c'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-comms-panel')`;
      const w = WORDS[language];
      const send = (text) => `(() => {
      const input = ${panel}.querySelector('bx-composer input');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ${panel}.querySelector('bx-composer form').requestSubmit();
    })()`;
      const said = `[...${panel}.querySelectorAll('bx-message')].map((m) => m.dataset.who + ': ' + m.textContent.replace(/\\s+/g, ' ').trim())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`!!${panel}?.querySelector('bx-composer input[role="combobox"]')`, 30000);

          // Typing / opens the menu of the service's commands, in the page's language.
          await evaluate(`(() => {
          const input = ${panel}.querySelector('bx-composer input');
          input.focus();
          input.value = '/';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
          await until(`${panel}.querySelector('bx-composer').textContent.includes(${JSON.stringify(w.help)})`, 10000);

          await evaluate(send('/help'));
          await until(`${said}.some((l) => l.startsWith('maya:') && l.includes('Available commands: /help'))`, 10000);
          // Axe while the log still fits (a line scrolled out of the log cannot have its contrast measured).
          await evaluate(`${panel}.scrollIntoView({ block: 'start' })`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-comms-panel')), { violations: [], undecided: [] }, 'axe');
          await evaluate(send('summarise my mail'));
          await until(`${said}.some((l) => l.includes(${JSON.stringify(w.waiting)}))`, 10000);
          const lines = await evaluate(said);
          assert.ok(
            lines.some((l) => l.startsWith('you:') && l.includes(w.you) && l.includes('summarise my mail')),
            lines.join('\n'),
          );
          assert.ok(
            lines.some((l) => l.startsWith('misato:') && l.includes(w.planning)),
            lines.join('\n'),
          );
          assert.ok(
            lines.some((l) => l.startsWith('misato:') && l.includes('Summary ready.')),
            lines.join('\n'),
          );
          // F-250-T01: a tab starts a conversation of its own, never one it shares with another device.
          const own = String(asked[0]?.conversation);
          assert.match(own, /^dashboard:[a-z0-9]{1,30}$/);
          assert.equal(asked[1]?.conversation, own, 'and stays in it');

          // New conversation: Maya says so, and the next request goes to a fresh dashboard:<id> conversation.
          await evaluate(`${panel}.querySelector('[data-testid="cm-new"]').click()`);
          await until(`${said}.some((l) => l.startsWith('maya:') && l.includes(${JSON.stringify(w.fresh)}))`, 10000);
          await evaluate(send('and the calendar'));
          await until(`${said}.filter((l) => l.includes('Summary ready.')).length === 2`, 10000);
          assert.match(String(asked.at(-1)?.conversation), /^dashboard:[a-z0-9]{1,30}$/);
          assert.notEqual(asked.at(-1)?.conversation, own);
          assert.equal(
            await evaluate(`sessionStorage.getItem('nerv.dashboard.conversation')`),
            asked.at(-1)?.conversation,
            'kept for this tab',
          );

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
}
