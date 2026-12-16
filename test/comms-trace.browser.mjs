// @ts-check
// F-130-T26: the Comms trace and the away debrief on /full join the real service (makeServer over an in-memory store,
// sortie events written by its ledger) and the production build (run `npm run build` first): the trace's lines with
// their sortie, the All, This sortie and Chat only filter, a queued request's position and Cancel (DELETE /api/queue),
// the debrief's counts, Misato's last reply, open and Mark as read; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { toChecklistSurface } from '../src/lists.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test('F-130-T26 join: the Comms trace and the away debrief show the service events', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-trace-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-trace-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  const walk = store.ledger.openSortie('owner', 'Plan a neutral walk', 'trusted');
  // Review of #1773: the checklist a granted step produced, as the list tools make it, shows under the reply.
  const now = new Date().toISOString();
  const surface = toChecklistSurface({
    list: { id: 'list-1', name: 'Neutral walk kit', created: now, updated: now },
    items: [
      { id: 'item-1', listId: 'list-1', text: 'Water bottle', done: false, position: 0, created: now, updated: now },
    ],
  });
  store.ledger.note(walk, 'misato.step', /** @type {any} */ ({ step: { outcome: 'grant', result: { surface } } }));
  store.ledger.reply(walk, 'Walk planned for nine');
  store.ledger.remoteResult(walk, {
    base: 'base-two',
    tool: 'reminders.add',
    text: 'Base Two added the reminder',
    outcome: 'grant',
  });
  store.ledger.close(walk, 'done');
  /** @type {{ id: string, done: (v: unknown) => void } | null} */
  let waiting = null;
  /** @type {string[]} */
  const cancelled = [];
  const s = /** @type {any} */ (store);
  s.chat = async (/** @type {string} */ message, /** @type {unknown} */ _c, /** @type {any} */ options) =>
    new Promise((done) => {
      waiting = { id: options.requestId, done };
    });
  s.queueStatus = () => ({
    maxConcurrent: 1,
    maxQueued: 16,
    running: [],
    queued: waiting ? [{ id: waiting.id, title: 'neutral', enqueuedAt: new Date().toISOString(), ahead: 2 }] : [],
  });
  s.cancelQueued = (/** @type {string} */ id) => {
    cancelled.push(id);
    waiting?.done({ sortieId: '', reply: '', steps: [], waiting: [] });
    waiting = null;
    return true;
  };
  const token = 'd'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const comms = `document.querySelector('nerv-comms-panel')`;
  const away = `document.querySelector('nerv-away-panel')`;
  const said = `[...${comms}.querySelectorAll('bx-message')].map((m) => m.dataset.who + ': ' + m.textContent.replace(/\\s+/g, ' ').trim())`;
  const filter = (/** @type {string} */ f) => `${comms}.querySelector('[data-filter="${f}"]').click()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      // The first read loads the newest sorties' traces: Misato's reply and the Kaji line, each with its sortie.
      await until(`${said}.some((l) => l.startsWith('misato:') && l.includes('Walk planned for nine'))`, 30000);
      const lines = await evaluate(said);
      await until(`${comms}.querySelector('bx-surface')?.textContent.includes('Water bottle')`, 10000);
      assert.ok(
        !(await evaluate(`${comms}.querySelector('bx-surface').textContent.includes('REJECTED')`)),
        'bx-surface accepts the checklist',
      );
      assert.ok(
        lines.some((l) => l.startsWith('maya:') && l.includes('Kaji line · Base Two added the reminder')),
        lines.join('\n'),
      );
      assert.ok(
        await evaluate(
          `[...${comms}.querySelectorAll('bx-message')].every((m) => m.dataset.sortie === 'S-${walk.slice(0, 4).toUpperCase()}')`,
        ),
        'each line names its sortie',
      );

      // Chat only keeps the conversation; This sortie with nothing picked too; All brings the Kaji line back.
      await evaluate(filter('chat'));
      await until(`!${said}.some((l) => l.includes('Kaji line'))`, 5000);
      assert.ok((await evaluate(said)).some((l) => l.includes('Walk planned for nine')));
      await evaluate(filter('sortie'));
      await until(`!${said}.some((l) => l.includes('Kaji line'))`, 5000);

      // The debrief counts the ended sortie with Misato's reply; open picks it, and This sortie shows its whole trace.
      await until(`${away}.textContent.includes('1 done, 0 failed, 0 stopped')`, 10000);
      assert.ok(await evaluate(`${away}.textContent.includes('Walk planned for nine')`), 'the last reply');
      await evaluate(`${away}.querySelector('[data-away="${walk}"] button').click()`);
      await until(`${said}.some((l) => l.includes('Kaji line'))`, 5000);
      await evaluate(filter('all'));

      await evaluate(`${away}.scrollIntoView({ block: 'start' })`);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-away-panel')), { violations: [], undecided: [] }, 'axe debrief');
      await evaluate(`${comms}.scrollIntoView({ block: 'start' })`);
      assert.deepEqual(await evaluate(axeRun('nerv-comms-panel')), { violations: [], undecided: [] }, 'axe comms');

      // Mark as read: the visit moves to now and nothing has ended since.
      await evaluate(`${away}.querySelector('[data-testid="aw-seen"] button').click()`);
      await until(`${away}.textContent.includes('0 done, 0 failed, 0 stopped')`, 10000);
      assert.ok(Number(await evaluate(`localStorage.getItem('nerv.dashboard.lastVisit')`)) > Date.now() - 60000);

      // A request behind others says how many wait ahead, and Cancel takes it out of the queue.
      await evaluate(`(() => {
        const input = ${comms}.querySelector('bx-composer input');
        input.value = 'wait in line';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        ${comms}.querySelector('bx-composer form').requestSubmit();
      })()`);
      await until(`${said}.some((l) => l.includes('Queued, 2 ahead.'))`, 10000);
      await evaluate(`${comms}.querySelector('[data-testid="cm-cancel"]').click()`);
      await until(`${said}.some((l) => l.includes('Queued request cancelled.'))`, 10000);
      assert.equal(cancelled.length, 1);
      assert.equal(
        await evaluate(`${comms}.querySelectorAll('[data-testid="cm-cancel"]').length`),
        0,
        'Cancel is used',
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
});
