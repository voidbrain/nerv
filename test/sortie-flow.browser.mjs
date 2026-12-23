// @ts-check
// F-130-T07: the Sephirot on /full joins the real service (makeServer over an in-memory store with real sorties) and
// the production build (run `npm run build` first): with no sortie every route is drawn; a picked one shows the stages
// it came to, its votes and times; one that ended at the apartment takes the decision route. Axe clean, 390 px.
// Neutral invented data. Set SHOTS to a folder to keep pictures of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test('F-130-T07 join: a picked sortie lights the way it took', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-flow-web-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:');
  const run = (/** @type {string} */ title) => {
    const id = store.ledger.openSortie('owner', title, 'trusted');
    store.runAction(id, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    return id;
  };
  const waiting = run('Neutral waiting sortie');
  const stopped = run('Neutral stopped sortie');
  store.ledger.close(stopped, 'failed');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const flow = `document.querySelector('nerv-sortie-flow')`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      const picture = async (/** @type {string} */ name) => {
        if (!process.env.SHOTS) return;
        const box = JSON.parse(
          await evaluate(
            `JSON.stringify((({ x, y, width, height }) => ({ x: x + scrollX, y: y + scrollY, width, height, scale: 1 }))(${flow}.getBoundingClientRect()))`,
          ),
        );
        const shot = await page('Page.captureScreenshot', { clip: box, captureBeyondViewport: true });
        writeFileSync(join(process.env.SHOTS, name), Buffer.from(shot.data ?? shot.result?.data, 'base64'));
      };
      await page('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`${flow}?.querySelectorAll('[data-stage]').length === 11`, 30000);
      const routes = () =>
        evaluate(
          `JSON.stringify([...${flow}.querySelectorAll('[aria-label^="Route from"]')].map((l) => l.getAttribute('aria-label')))`,
        ).then(JSON.parse);
      const all = await routes();
      assert.equal(all.length, 18, all.join('\n'));
      assert.equal(all.filter((/** @type {string} */ r) => r.endsWith('only for some sorties')).length, 3);
      await picture('flow-none.png');

      const pick = (/** @type {string} */ id) =>
        evaluate(`document.querySelector('nerv-sorties-panel [data-key="${id}"] button').click()`);
      const state = (/** @type {string} */ id) => `${flow}.querySelector('[data-stage="${id}"]').dataset.state`;
      await until(`!!document.querySelector('nerv-sorties-panel [data-key="${waiting}"] button')`, 10000);
      await pick(waiting);
      await until(`${state('apt')} === 'wait'`, 10000);
      assert.equal(await evaluate(state('plug')), '');
      assert.match(await evaluate(`${flow}.querySelector('[data-testid="fl-result"]').innerText`), /approval/i);
      assert.equal(await evaluate(`${flow}.querySelectorAll('[data-seat]').length >= 3`), true);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-sortie-flow')), { violations: [], undecided: [] }, 'axe');
      await picture('flow-waiting.png');

      await pick(stopped);
      await until(`${state('eva')} === 'skip'`, 10000);
      const taken = await routes();
      assert.ok(
        taken.some(
          (/** @type {string} */ r) =>
            /apt|approval/i.test(r) && /debrief|done/i.test(r) && r.includes('owner’s decision'),
        ),
        taken.join('\n'),
      );
      assert.deepEqual(
        JSON.parse(
          await evaluate(`JSON.stringify([...${flow}.querySelectorAll('[data-step]')].map((s) => s.dataset.step))`),
        ),
        ['detect', 'intake', 'route', 'plan', 'magi', 'sync', 'apt', 'debrief'],
      );
      await picture('flow-stopped.png');

      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= 390`), true, 'no sideways scroll at 390 px');
      await picture('flow-390.png');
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
