// @ts-check
// F-163-T03: "Update this base" in the Health section of /full, end to end in Chrome against the real service (run
// `npm run build` first). Two invented bases, this one with an update available: the tap only asks, Cancel hands over
// nothing, the confirmation hands the revision once to the updater, a stub here; the other base has no update button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const APPLY = `document.querySelector('nerv-health-panel [data-testid="hl-apply"] button')`;
const DIALOG = `document.querySelector('nerv-health-panel dialog[open]')`;
const inDialog = (id) => `${DIALOG}.querySelector('[data-testid="${id}"] button')`;

test('F-163-T03: the serving base is updated only after the confirmation', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-base-update-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-base-update-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  store.bases = async () => [
    { baseId: 'NERV-01', name: 'Alpha', status: 'enrolled', self: true, online: true },
    { baseId: 'NERV-02', name: 'Beta', status: 'enrolled', self: false, online: true, dashboard: 'http://127.0.0.1:9' },
  ];
  const token = 'u'.repeat(32);
  /** @type {unknown[]} */
  const handed = [];
  const server = makeServer(store, token, {
    webRoot: root,
    language: 'en',
    timeZone: 'Europe/Rome',
    updaterHome: home,
    updateCheck: async () => ({
      version: 1,
      channel: 'main',
      installedRevision: A,
      runningRevision: A,
      availableRevision: B,
      status: 'update-available',
      updateAvailable: true,
      restartRequired: false,
      checkedAt: new Date().toISOString(),
    }),
    startUpdater: async (input) => {
      handed.push(input);
    },
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`!!${APPLY}`, 30000);
      assert.equal(await evaluate(`${APPLY}.textContent.trim()`), 'Update this base');
      await until(`!!document.querySelector('[data-testid="base-switcher"] button')`, 15000);

      await evaluate(`${APPLY}.focus(), ${APPLY}.click()`);
      await until(`!!${DIALOG}`, 10000);
      const text = await evaluate(`${DIALOG}.textContent`);
      assert.match(text, /Update NERV-01\?/);
      assert.match(text, /bbbbbbb/);
      await evaluate(AXE_SOURCE);
      // axe cannot decide the question's text over the page under the dialog, so its contrast is measured here.
      const measured = { '.bx-dialog-body > p': 'measured with textContrast below' };
      assert.deepEqual(await evaluate(axeRun('nerv-health-panel', measured)), { violations: [], undecided: [] }, 'axe');
      assert.deepEqual(await evaluate(textContrast('nerv-health-panel .bx-dialog-body > p')), [], 'its text');
      await evaluate(`${inDialog('hl-update-cancel')}.click()`);
      await until(`!${DIALOG}`, 10000);
      assert.deepEqual(handed, [], 'neither the tap nor Cancel starts the update');

      await evaluate(`document.querySelector('[data-testid="base-switcher"] button').click()`);
      await until(`document.querySelectorAll('nerv-base-switcher [role="menuitem"]').length === 2`, 10000);
      assert.doesNotMatch(await evaluate(`document.querySelector('nerv-base-switcher').textContent`), /update/i);
      assert.equal(await evaluate(`document.querySelectorAll('[data-testid="hl-apply"]').length`), 1);

      await evaluate(`${APPLY}.click()`);
      await until(`!!${DIALOG}`, 10000);
      await evaluate(`${inDialog('hl-update-yes')}.click()`);
      await until(`${APPLY}?.disabled === true`, 15000);
      // The button is off as soon as it is pressed; the request reaches the updater a moment later.
      for (let i = 0; i < 100 && !handed.length; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(handed, [{ channel: 'main', revision: B }]);
      assert.equal(await evaluate(`!!${DIALOG}`), false);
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
