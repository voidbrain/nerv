// @ts-check
// F-130-T31: the EVA cages and a pilot's names on /full join the real service (makeServer over an in-memory store that
// answers GET /api/eva/instances and PATCH /api/pilots/<id>) and the production build (run `npm run build` first): a
// poll with the same answer leaves every cage, picture and heartbeat in place (B-144), a changed one shows; the names
// reach the service, a refused one says why. Axe clean, 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { updatePilot } from '../src/pilots.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CLEAN = { violations: [], undecided: [] };

test('F-130-T31 join: the EVA cages beat on, and a pilot is renamed on its card', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-cages-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-cages-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  let reads = 0;
  /** @type {object[]} */
  let instances = [{ jobId: 'job-1', evaClass: 'eva-01', pilot: 'ada', state: 'running', sortieId: 'S-1' }];
  store.evaInstances = async () => {
    reads += 1;
    const limits = { instances: 4, memoryMb: 1024, modelSlots: 1 };
    return {
      machines: [
        { machineId: 'm1', machineName: 'NERV-01', self: true, online: true, reported: true, limits, instances },
      ],
    };
  };
  /** @type {any[]} */
  let roster = [
    {
      id: 'ada',
      name: 'Ada',
      role: 'specialist',
      domain: 'notes',
      keywords: ['notes'],
      skills: [],
      tools: [],
      model: 'small:1b',
      route: 'local',
      memoryScope: 'notes',
      evaClass: 'eva-01',
      stage: 'prototype',
      version: 1,
    },
  ];
  store.pilotRoster = () => roster;
  store.genericPilot = () => ({ id: 'generic', name: 'Generic pilot', keywords: [], model: 'mid:7b' });
  /** @type {object[]} */
  const patches = [];
  store.updatePilot = async (/** @type {string} */ id, /** @type {any} */ patch) => {
    patches.push(patch);
    return (roster = updatePilot(roster, id, patch));
  };
  const token = 'g'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const cage = (/** @type {string} */ id) => `document.querySelector('nerv-eva-cages-panel [data-eva="${id}"]')`;
  const ada = `document.querySelector('nerv-pilots-panel [data-pilot="ada"]')`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      // The ten-second polls run every 300 ms here. The pictures the owner may add are not in the build: no 404 counts.
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const set = window.setInterval; window.setInterval = (f, ms, ...a) => set(f, ms === 10000 ? 300 : ms, ...a); }
          localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: 'eva', mode: 'dark', accent: 'orange' }));`,
      });
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`!!${cage('eva-01')}`, 30000);
      const text = (/** @type {string} */ id) => evaluate(`${cage(id)}.innerText.replace(/\\s+/g, ' ')`);
      assert.match(await text('eva-01'), /EVA-01 Bounded.*1 active.*ada job-1 · S-1 RUNNING/i);
      assert.match(await text('eva-00'), /EVA-00 Shadow.*idle.*Empty · no active instances/i);

      // The build has no pictures of the units: each cage shows its drawn mark, never an empty frame.
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('nerv-eva-cages-panel .unit')].filter((u) => u.querySelector('svg').getBoundingClientRect().width > 30 && u.querySelector('path:last-child').getBBox().width > 0 && getComputedStyle(u.querySelector('img')).visibility === 'hidden').length`,
        ),
        4,
        'four marks',
      );

      if (process.env.SHOTS) {
        const clip = JSON.parse(
          await evaluate(
            `JSON.stringify((({ x, y, width, height }) => ({ x: x + scrollX, y: y + scrollY, width, height, scale: 1 }))(document.querySelector('nerv-eva-cages-panel').getBoundingClientRect()))`,
          ),
        );
        const { data } = await page('Page.captureScreenshot', { clip, captureBeyondViewport: true });
        writeFileSync(join(process.env.SHOTS, 'cages.png'), Buffer.from(data, 'base64'));
      }

      // B-144: polls with the same answer touch nothing in the cages.
      await until(`!!${cage('eva-01')}.querySelector('bx-heartbeat-trace svg')`);
      await evaluate(`{
        window.touched = 0;
        new MutationObserver((m) => (window.touched += m.length)).observe(document.querySelector('nerv-eva-cages-panel'), { childList: true, subtree: true, attributes: true, characterData: true });
      }`);
      const from = reads;
      for (let n = 0; n < 200 && reads < from + 3; n++) await new Promise((done) => setTimeout(done, 50));
      assert.ok(reads >= from + 3, 'the panel polled');
      assert.equal(await evaluate(`window.touched`), 0, 'an unchanged poll leaves the cages in place');
      instances = [];
      await until(`${cage('eva-01')}.innerText.includes('Empty')`, 5000);

      // The names: only what changed goes out, what is typed stays across polls, and a refusal is said.
      await evaluate(`${ada}.querySelector('nerv-pilot-names .edit button').click()`);
      await until(`!!${ada}.querySelector('input')`);
      const type = (/** @type {number} */ n, /** @type {string} */ value) =>
        evaluate(
          `(() => { const i = ${ada}.querySelectorAll('input')[${n}]; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
      const apply = `${ada}.querySelector('nerv-pilot-names button[type=submit]')`;
      assert.equal(await evaluate(`${apply}.disabled`), true, 'nothing changed yet');
      await type(1, 'The Second');
      await until(`!${apply}.disabled`);
      await new Promise((done) => setTimeout(done, 700));
      assert.equal(await evaluate(`${ada}.querySelectorAll('input')[1].value`), 'The Second');
      await evaluate(AXE_SOURCE);
      for (const sel of ['nerv-eva-cages-panel', 'nerv-pilots-panel'])
        assert.deepEqual(await evaluate(axeRun(sel)), CLEAN, `axe ${sel}`);
      await evaluate(`${apply}.click()`);
      await until(`!${ada}.querySelector('input') && ${ada}.innerText.includes('The Second')`);
      assert.deepEqual(patches, [{ secondName: 'The Second' }]);

      store.updatePilot = async () => {
        throw new Error('Neutral refusal.');
      };
      await evaluate(`${ada}.querySelector('nerv-pilot-names .edit button').click()`);
      await until(`!!${ada}.querySelector('input')`);
      await type(0, 'Adele');
      await until(`!${apply}.disabled`);
      await evaluate(`${apply}.click()`);
      await until(`${ada}.querySelector('.bad').textContent.includes('Neutral refusal.')`);
      assert.equal(await evaluate(`${ada}.querySelector('input').value`), 'Adele', 'what was typed stays');

      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= 390`), true, 'no sideways scroll at 390 px');
      const fits = `(() => { const p = document.querySelector('nerv-eva-cages-panel'); p.style.width = '300px'; return p.scrollWidth <= 300 && [...p.querySelectorAll('.cage')].every((c) => c.scrollWidth <= c.clientWidth); })()`;
      assert.equal(await evaluate(fits), true, 'the cages fit a 300 px column');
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
