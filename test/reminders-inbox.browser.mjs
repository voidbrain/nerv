// @ts-check
// F-130-T17: reminders and inbox are their own workspace components (nerv-reminders, nerv-inbox) on the simple page,
// end to end in Chrome against the real service (makeServer) and the production build (run `npm run build` first):
// an unchanged refresh keeps their rows' DOM nodes, and the component adds, edits and cancels a reminder through
// the API, with focus back on the row's Edit button and axe passing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-nodo');
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'F-130-T17: reminders and inbox components keep unchanged rows and add, edit and cancel through the API',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-f130-t17-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = /** @type {any} */ (new Store(':memory:'));
    store.db
      .prepare(
        "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
      )
      .run('inbox-one', 'Neutral inbox message', new Date().toISOString());
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const api = async (path, init = {}) =>
      (
        await fetch(origin + '/api/' + path, {
          ...init,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        })
      ).json();
    const tomorrow = (h) => new Date(Date.now() + 86400000 + h * 3600000).toISOString();
    await api('reminders', {
      method: 'POST',
      body: JSON.stringify({ title: 'Neutral reminder one', due: tomorrow(1) }),
    });
    await api('reminders', {
      method: 'POST',
      body: JSON.stringify({ title: 'Neutral reminder two', due: tomorrow(2) }),
    });
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await api('session/codes', { method: 'POST' });
        await page('Page.navigate', { url: origin + '/#code=' + login.code });
        await until(`document.querySelectorAll('nerv-nodo nerv-reminders [data-reminder-id]').length === 2`, 30000);
        await until(`document.querySelectorAll('nerv-nodo nerv-inbox [data-inbox-id]').length === 1`);

        // An unchanged refresh leaves every row's node in place (B-144's rule for lists).
        await evaluate(
          `document.querySelectorAll('[data-reminder-id], [data-inbox-id]').forEach((e) => { e.dataset.kept = '1'; })`,
        );
        await evaluate(`document.querySelector('nerv-nodo .refresh-btn').click()`);
        await new Promise((done) => setTimeout(done, 800));
        assert.equal(
          await evaluate(
            `document.querySelectorAll('[data-reminder-id][data-kept], [data-inbox-id][data-kept]').length`,
          ),
          3,
          'rows kept their DOM nodes across an unchanged refresh',
        );

        // Add: the form posts the reminder; the list shows it.
        await evaluate(`(() => {
          const form = document.querySelector('nerv-reminders .panel');
          const [what, when] = form.querySelectorAll('input');
          const d = new Date(Date.now() + 3 * 86400000), pad = (n) => String(n).padStart(2, '0');
          what.value = 'Neutral reminder three';
          when.value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T09:30';
          form.querySelector('button').click();
        })()`);
        await until(`document.querySelectorAll('nerv-reminders [data-reminder-id]').length === 3`);
        const added = (await api('reminders/page')).items.find((r) => r.title === 'Neutral reminder three');
        assert.ok(added, 'the API holds the added reminder');

        // Edit: the row's form saves the new title and focus returns to its Edit button.
        await evaluate(`document.querySelector('[data-reminder-id="${added.id}"] .edit-btn').click()`);
        await until(`!!document.querySelector('nerv-reminders .rem-edit input[type=text]')`);
        await evaluate(`(() => {
          const input = document.querySelector('nerv-reminders .rem-edit input[type=text]');
          input.value = 'Neutral reminder renamed';
          input.dispatchEvent(new Event('input'));
          document.querySelector('nerv-reminders .rem-edit .save-btn').click();
        })()`);
        await until(
          `document.querySelector('[data-reminder-id="${added.id}"] strong')?.textContent === 'Neutral reminder renamed'`,
        );
        await until(`document.activeElement?.matches('[data-reminder-id="${added.id}"] .edit-btn')`);
        const renamed = (await api('reminders/page')).items.find((r) => r.id === added.id);
        assert.equal(renamed.title, 'Neutral reminder renamed');

        // Cancel: the row's × cancels it through the API.
        await evaluate(`document.querySelector('[data-reminder-id="${added.id}"] .cancel-btn').click()`);
        await until(`!document.querySelector('[data-reminder-id="${added.id}"] .cancel-btn')`);
        const cancelled = (await api('reminders/page')).items.find((r) => r.id === added.id);
        assert.ok(cancelled.cancelled, 'the API holds the cancellation');

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the simple page');
        assert.deepEqual(errors, []);
      });
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
