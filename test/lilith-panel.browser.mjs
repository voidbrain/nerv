// @ts-check
// F-130-T11: Lilith on /full joins the real service (makeServer over an in-memory store whose lilith answers the
// /api/memory routes from the store's memory) and the production build (run `npm run build` first): the facts with who
// wrote them, add, edit in place, the Shareable switch, the history, forget asked twice, the summaries, axe clean, no
// sideways scroll at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-664: the dates below are of 2026, and a day of another year is shown with its year.
const CLOCK = pinClock(Date.parse('2026-12-14T10:00:00Z'));

test(
  'F-130-T11 join: Lilith reads and changes the owner facts through the memory routes',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-lilith-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-lilith-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const memory = /** @type {any} */ (store).memory;
    /** @type {any} */ (store).lilith = {
      list: async () => memory.list(),
      episodes: async () => [
        {
          id: 'e1',
          since: '2026-12-01T08:00:00Z',
          until: '2026-12-02T10:05:00Z',
          summary: 'Planned the week',
          exchanges: 4,
          proposed: 1,
          created: '2026-12-02T10:05:00Z',
        },
      ],
      add: async (text) => memory.add(text, 'owner'),
      edit: async (id, text) => memory.edit(id, text, 'owner') ?? null,
      forget: async (id) => memory.forget(id, 'owner'),
      share: async (id, shareable) => memory.share(id, shareable, 'owner') ?? null,
      history: async (id) => memory.historyOf(id),
    };
    memory.add('Prefers tea in the morning', 'owner');
    const token = 'l'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const panel = `document.querySelector('nerv-lilith-panel')`;
    const facts = `[...${panel}.querySelectorAll('[data-fact] > p.row')].map((p) => p.innerText.replace(/\\s+/g, ' ').trim())`;
    const typeInto = (selector, text) => `(() => {
    const input = ${panel}.querySelector('${selector}');
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`;
    const click = (selector) => `${panel}.querySelector('${selector}').click()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`${panel}?.querySelectorAll('[data-fact]').length === 1`, 30000);
        assert.deepEqual(await evaluate(facts), ['Prefers tea in the morning owner']);
        assert.equal(await evaluate(`${panel}.querySelector('h2').textContent.trim()`), 'Memory');
        assert.match(await evaluate(`${panel}.innerText`), /2 Dec · Planned the week/);

        // Add a fact.
        await evaluate(typeInto('#li-new', 'Walks the dog at noon'));
        await evaluate(click('[data-testid="li-remember"] button'));
        await until(`${panel}.querySelectorAll('[data-fact]').length === 2`, 5000);
        assert.equal(memory.list().length, 2, 'the service stored it');

        // Edit the first fact in place.
        const tea = memory.list().find((f) => f.text.startsWith('Prefers tea')).id;
        const row = `[data-fact="${tea}"]`;
        await evaluate(click(`${row} [data-testid="li-edit"] button`));
        await until(`!!${panel}.querySelector('#li-edit-${tea}')`, 5000);
        await evaluate(typeInto(`#li-edit-${tea}`, 'Prefers green tea in the morning'));
        await evaluate(click(`${row} [data-testid="li-save"] button`));
        await until(`${panel}.querySelector('${row}').innerText.includes('Prefers green tea')`, 5000);

        // The Shareable switch, then the history names each change.
        assert.equal(
          await evaluate(`${panel}.querySelector('${row} [role="switch"]').getAttribute('aria-checked')`),
          'false',
        );
        await evaluate(click(`${row} [role="switch"]`));
        await until(`${panel}.querySelector('${row} [role="switch"]').getAttribute('aria-checked') === 'true'`, 5000);
        for (let i = 0; i < 50 && !memory.list().find((f) => f.id === tea).shareable; i++)
          await new Promise((done) => setTimeout(done, 100));
        assert.equal(memory.list().find((f) => f.id === tea).shareable, true, 'the service stored the switch');
        await evaluate(
          `${panel}.querySelector('${row} [data-testid="li-history"] button, ${row} [data-testid="li-history"] summary').click()`,
        );
        await until(`${panel}.querySelectorAll('${row} [data-testid="li-history-list"] li').length === 3`, 5000);
        const history = await evaluate(
          `[...${panel}.querySelectorAll('${row} [data-testid="li-history-list"] li')].map((l) => l.textContent.trim())`,
        );
        assert.match(history[0], / · created · owner · Prefers tea in the morning$/);
        assert.match(history[1], / · edited · owner · Prefers green tea in the morning$/);
        assert.match(history[2], / · shareable · owner · /);

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-lilith-panel')), { violations: [], undecided: [] }, 'axe');

        // Forget is asked twice; the history stays in the service.
        await evaluate(click(`${row} [data-testid="li-forget"] button`));
        assert.equal(memory.list().length, 2, 'one press forgets nothing');
        await evaluate(click(`${row} [data-testid="li-forget-sure"] button`));
        await until(`${panel}.querySelectorAll('[data-fact]').length === 1`, 5000);
        assert.equal(memory.historyOf(tea).at(-1).kind, 'forgotten');

        // Eva: the Terminal Dogma title.
        await evaluate(`(() => {
        const select = [...document.querySelectorAll('nerv-page-header label')].find((l) => l.textContent.includes('Theme')).querySelector('select');
        select.value = 'eva';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
        await until(`${panel}.querySelector('h2').textContent.includes('Lilith')`, 5000);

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
