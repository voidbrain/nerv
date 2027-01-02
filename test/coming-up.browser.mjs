// @ts-check
// F-130-T09: Coming up and Model usage on /full, end to end in Chrome against the real service (makeServer over an
// in-memory store) and the production build (run `npm run build` first): the request queue with Cancel, a delivered
// reminder with Done, the next reminder, the model usage page with Older and Newer, and the strip's Model usage tile;
// Italian and English; axe clean in every theme and mode; no sideways scroll at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, SEPHIROT_TEXT } from './fixtures/axe.mjs';

const WORDS = {
  en: { cancel: 'Cancel', done: 'Done', older: 'Older calls', newer: 'Newer calls', calls: '5 calls' },
  it: {
    cancel: 'Annulla',
    done: 'Fatto',
    older: 'Chiamate più vecchie',
    newer: 'Chiamate più recenti',
    calls: '5 chiamate',
  },
};

/** The header selects, in order: language, theme, mode, colour. */
async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

test('F-130-T09: the old Coming up and models panels link to the new ones', () => {
  const html = readFileSync('web/public/dashboard/index.html', 'utf8');
  assert.match(html, /<a class="small" href="\/full#next" id="next-moved"[^>]*>Now in the new dashboard<\/a>/);
  assert.match(html, /<a class="small" href="\/full#usage" id="usage-moved"[^>]*>Now in the new dashboard<\/a>/);
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-130-T09 join: Coming up and Model usage read the service (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-next-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    const queued = [{ id: 'req-1', title: 'Neutral request', ahead: 0, enqueuedAt: new Date().toISOString() }];
    // The runtime answers these through its own processes; the in-memory store gets the same calls.
    Object.assign(store, {
      setLanguage: async (/** @type {string} */ l) => ({ language: l }),
      modelUsage: (/** @type {number|undefined} */ before, /** @type {number|undefined} */ limit) =>
        store.usage.page(before, limit),
      queueStatus: () => ({ maxConcurrent: 1, maxQueued: 16, running: [], queued }),
      cancelQueued: (/** @type {string} */ id) => {
        const at = queued.findIndex((q) => q.id === id);
        if (at >= 0) queued.splice(at, 1);
        return at >= 0;
      },
    });
    for (let i = 0; i < 7; i++) store.usage.begin('misato.step');
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const auth = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const add = async (title, due) =>
      assert.equal(
        (
          await fetch(origin + '/api/reminders', {
            method: 'POST',
            headers: auth,
            body: JSON.stringify({ title, due }),
          })
        ).status,
        201,
      );
    await add('Neutral delivered', new Date(Date.now() + 60_000).toISOString());
    store.tick(new Date(Date.now() + 120_000));
    await add('Neutral reminder', '2099-01-01T08:00:00.000Z');
    const next = `document.querySelector('nerv-coming-up')`;
    const usage = `document.querySelector('nerv-usage-panel')`;
    const button = (box, text) =>
      `[...${box}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
    const w = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers: auth })).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`!!${next}?.querySelector('[data-queued="req-1"]')`, 30000);
        if (language === 'it') await choose(evaluate, 0, 'it');
        await until(`!!${button(next, w.cancel)}`, 10000);
        // F-130-T39: the reminder row is Home's, with Edit and Cancel and how far away it is.
        const row = `${next}.querySelector('[data-reminder-id]')`;
        await until(
          `!!${row}?.querySelector('.edit-btn button') && !!${row}?.querySelector('.cancel-btn button')`,
          10000,
        );
        assert.match(await evaluate(`${row}.textContent`), /Neutral reminder/);
        assert.match(await evaluate(`${row}.textContent`), language === 'it' ? /tra \d+ g/ : /in \d+ d/);
        await evaluate(`${row}.querySelector('.edit-btn button').click()`);
        await until(`!!${row}?.querySelector('.rem-edit input')`, 10000);
        await evaluate(
          `(() => { const i = ${row}.querySelector('.rem-edit input'); i.value = 'Neutral renamed'; i.dispatchEvent(new Event('input')); ${row}.querySelector('.rem-edit').dispatchEvent(new Event('submit')); })()`,
        );
        await until(`${row}?.textContent.includes('Neutral renamed')`, 10000);
        assert.match(await evaluate(`${next}.querySelector('[data-recent]').textContent`), /Neutral delivered/);
        await until(`${usage}.querySelectorAll('[data-usage]').length === 5`, 10000);
        await until(
          `document.querySelector('nerv-dashboard [data-tile="budget"] bx-stat')?.textContent.includes(${JSON.stringify(w.calls)})`,
          10000,
        );

        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, 1, theme);
            await choose(evaluate, 2, mode);
            assert.deepEqual(
              await evaluate(axeRun('nerv-dashboard', SEPHIROT_TEXT)),
              { violations: [], undecided: [] },
              `axe ${theme} · ${mode}`,
            );
          }

        // The pager is a navigation landmark, and its name is said once.
        assert.deepEqual(await evaluate(`[...${usage}.querySelectorAll('[aria-label]')].map((e) => e.localName)`), [
          'nav',
        ]);

        await evaluate(`${button(usage, w.older)}.click()`);
        await until(`${usage}.querySelectorAll('[data-usage]').length === 2`, 10000);
        await evaluate(`${button(usage, w.newer)}.click()`);
        await until(`${usage}.querySelectorAll('[data-usage]').length === 5`, 10000);

        await evaluate(`${button(next, w.cancel)}.click()`);
        await until(`!${next}.querySelector('[data-queued]')`, 10000);
        assert.deepEqual(queued, [], 'the service cancelled the request');
        await evaluate(`${button(next, w.done)}.click()`);
        await until(`!${next}.querySelector('[data-recent]')`, 10000);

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
      rmSync(root, { recursive: true, force: true });
    }
  });
}
