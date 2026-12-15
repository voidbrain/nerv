// @ts-check
// F-130-T26: the Misato and Maya trace and the away debrief on /full join the real service (makeServer over an
// in-memory store: its sorties, their events, the queue and the inbox) and the production build (run `npm run build`
// first): the trace reads the sorties' events, the All, This sortie and Chat filter, the queue line with Cancel,
// the debrief's counts, Open and Mark as read, Italian and English, axe clean, no sideways scroll at 390 px.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    chat: 'Chat',
    sortie: 'This sortie',
    all: 'All',
    queued: 'Queued, 2 ahead.',
    cancelled: 'Queued request cancelled.',
    away: 'Since your last visit: 1 done, 1 failed, 0 stopped',
    none: 'Since your last visit: 0 done, 0 failed, 0 stopped',
    debrief: 'Debrief: done',
  },
  it: {
    chat: 'Chat',
    sortie: 'Questa sortita',
    all: 'Tutto',
    queued: 'In coda, 2 prima.',
    cancelled: 'Richiesta in coda annullata.',
    away: 'Dalla tua ultima visita: 1 fatte, 1 fallite, 0 fermate',
    none: 'Dalla tua ultima visita: 0 fatte, 0 fallite, 0 fermate',
    debrief: 'Resoconto: done',
  },
};

test('F-130-T26: the old Debrief panel links to its section on /full', () => {
  const html = readFileSync('web/public/dashboard/index.html', 'utf8');
  assert.match(html, /<a class="small" href="\/full#away" id="away-moved"[^>]*>Now in the new dashboard<\/a>/);
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T26 join: the Comms trace reads the sorties' events and the debrief what ended (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-trace-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-trace-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:', undefined, { home });
      const done = store.ledger.openSortie('owner', 'Neutral kite errand', 'trusted');
      store.ledger.reply(done, 'Neutral kite answer');
      store.ledger.close(done, 'done');
      const failed = store.ledger.openSortie('owner', 'Neutral paper errand', 'trusted');
      store.ledger.remoteResult(failed, {
        base: 'Base One',
        tool: 'notes.read',
        text: 'Neutral remote note',
        outcome: 'grant',
      });
      store.ledger.close(failed, 'failed');
      // The queue: a request this tab sent waits behind two others until Cancel takes it out.
      /** @type {string[]} */
      const queued = [];
      /** @type {string[]} */
      const cancelled = [];
      /** @type {any} */ (store).queueStatus = () => ({
        maxConcurrent: 1,
        maxQueued: 16,
        running: [],
        queued: queued.filter((id) => !cancelled.includes(id)).map((id) => ({ id, ahead: 2 })),
      });
      /** @type {any} */ (store).cancelQueued = (/** @type {string} */ id) => cancelled.push(id) > 0;
      /** @type {any} */ (store).chat = async (
        /** @type {string} */ _message,
        /** @type {string | undefined} */ _conversation,
        /** @type {{ requestId?: string }} */ options,
      ) => {
        if (options.requestId) queued.push(options.requestId);
        await new Promise((r) => setTimeout(r, 1500));
        return { sortieId: '', reply: 'Neutral later answer', steps: [], waiting: [] };
      };
      const token = 't'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-comms-panel')`;
      const away = `document.querySelector('nerv-away-panel')`;
      const said = `[...${panel}.querySelectorAll('bx-message')].map((m) => m.dataset.who + ': ' + m.textContent.replace(/\\s+/g, ' ').trim())`;
      const tab = (/** @type {string} */ label) =>
        `[...${panel}.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          // The trace reads both sorties' events: Misato's reply, the remote result on the Kaji line, the debriefs.
          await until(`${said}.some((l) => l.startsWith('misato:') && l.includes('Neutral kite answer'))`, 30000);
          await until(`${said}.some((l) => l.startsWith('maya:') && l.includes('Neutral remote note'))`, 10000);
          assert.ok((await evaluate(said)).some((l) => l.includes(w.debrief)));

          // Chat: only the owner's and Misato's words; the Kaji line and the debriefs hide.
          await evaluate(tab(w.chat));
          await until(`!${said}.some((l) => l.includes('Neutral remote note'))`, 5000);
          assert.ok((await evaluate(said)).some((l) => l.includes('Neutral kite answer')));
          // This sortie: the picked sortie's lines and the chat, not the other sortie's.
          await evaluate(tab(w.sortie));
          await evaluate(`document.querySelector('nerv-sorties-panel [data-key="${failed}"] button').click()`);
          await until(`${said}.some((l) => l.includes('Neutral remote note'))`, 5000);
          assert.ok(!(await evaluate(said)).some((l) => l.includes(w.debrief)), "the other sortie's debrief hides");
          await evaluate(tab(w.all));

          // A request that waits says its place in the queue; Cancel takes it out at the service.
          await evaluate(`(() => {
            const input = ${panel}.querySelector('bx-composer input');
            input.value = 'neutral later request';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            ${panel}.querySelector('bx-composer form').requestSubmit();
          })()`);
          await until(`!!${panel}.querySelector('[data-testid="cm-cancel-queue"]')`, 5000);
          assert.ok((await evaluate(said)).some((l) => l.includes(w.queued)));
          await evaluate(`${panel}.querySelector('[data-testid="cm-cancel-queue"] button').click()`);
          await until(`${said}.some((l) => l.includes(${JSON.stringify(w.cancelled)}))`, 5000);
          assert.equal(cancelled.length, 1);
          assert.equal(cancelled[0], queued[0]);
          await until(`${said}.some((l) => l.includes('Neutral later answer'))`, 5000);

          // The debrief: what ended since the last visit, Open picks the sortie, Mark as read starts again from now.
          await until(
            `${away}.querySelector('[data-testid="aw-summary"]').textContent.includes(${JSON.stringify(w.away)})`,
            10000,
          );
          assert.equal(await evaluate(`${away}.querySelectorAll('[data-sortie]').length`), 2);
          await evaluate(`${away}.querySelector('[data-sortie="${done}"] bx-button button').click()`);
          await until(
            `document.querySelector('nerv-sorties-panel [data-key="${done}"] button').getAttribute('aria-pressed') === 'true'`,
            5000,
          );
          await evaluate(`${away}.scrollIntoView({ block: 'start' })`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-away-panel')), { violations: [], undecided: [] }, 'axe debrief');
          await evaluate(`${panel}.scrollIntoView({ block: 'start' })`);
          assert.deepEqual(await evaluate(axeRun('nerv-comms-panel')), { violations: [], undecided: [] }, 'axe comms');
          await evaluate(`${away}.querySelector('[data-testid="aw-seen"] button').click()`);
          await until(
            `${away}.querySelector('[data-testid="aw-summary"]').textContent.includes(${JSON.stringify(w.none)})`,
            10000,
          );
          assert.ok(Number(await evaluate(`localStorage.getItem('nerv.dashboard.lastVisit')`)) > 0);

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((ok) => setTimeout(ok, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((ok) => {
          server.close(() => ok(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
