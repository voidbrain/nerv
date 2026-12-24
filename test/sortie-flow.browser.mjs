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
import { SEPHIROT_TEXT, AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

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
      // Simple opens on the map, with its list one press away; there is no separate timeline (owner, 2026-12-23).
      const pressed = (/** @type {string} */ view) =>
        `${flow}.querySelector('[data-testid="bx-wg-view-${view}"]').getAttribute('aria-pressed')`;
      assert.deepEqual([await evaluate(pressed('draw')), await evaluate(pressed('text'))], ['true', 'false']);
      assert.equal(await evaluate(`!!${flow}.querySelector('bx-timeline')`), false);
      // Bricks draws only the routes on screen.
      await evaluate(`${flow}.scrollIntoView()`);
      await until(`${flow}.querySelectorAll('[aria-label^="Route from"]').length === 18`, 10000);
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
      // The way plays stage by stage first, as on the old page.
      await until(`${state('magi')} === 'on'`, 10000);
      assert.equal(await evaluate(state('apt')), '', 'the replay has not come to the approval yet');
      await until(`${state('apt')} === 'wait'`, 10000);
      assert.equal(await evaluate(state('plug')), '');
      assert.match(await evaluate(`${flow}.querySelector('[data-testid="fl-result"]').innerText`), /approval/i);
      assert.equal(await evaluate(`${flow}.querySelectorAll('[data-seat]').length >= 3`), true);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-sortie-flow')), { violations: [], undecided: [] }, 'axe');
      await picture('flow-waiting.png');

      // Reduced motion: the finished way at once, no stage ever 'on'.
      await page('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      await evaluate(
        `window.__on = 0; new MutationObserver(() => { if (${flow}.querySelector('[data-state="on"]')) window.__on++ }).observe(${flow}, { subtree: true, childList: true, attributes: true })`,
      );
      await pick(stopped);
      await until(`${state('debrief')} === 'done'`, 10000);
      assert.equal(await evaluate('window.__on'), 0, 'no replay with reduced motion');
      assert.equal(await evaluate(state('eva')), 'skip');
      const taken = await routes();
      assert.ok(
        taken.some(
          (/** @type {string} */ r) =>
            /apt|approval/i.test(r) && /debrief|done/i.test(r) && r.includes('owner’s decision'),
        ),
        taken.join('\n'),
      );
      assert.match(await evaluate(`${flow}.querySelector('[data-testid="fl-sortie"]').innerText`), /^S-/);
      await picture('flow-stopped.png');

      const phone = (/** @type {boolean} */ on) =>
        page('Emulation.setDeviceMetricsOverride', {
          width: on ? 390 : 1440,
          height: on ? 844 : 1000,
          deviceScaleFactor: 1,
          mobile: on,
        });
      const settled = () => new Promise((done) => setTimeout(done, 400));
      const fits = () => evaluate(`document.documentElement.scrollWidth <= 390`);
      await phone(true);
      await settled();
      assert.equal(await fits(), true, 'no sideways scroll of the page at 390 px');
      await picture('flow-390.png');
      await phone(false);

      // Eva: the old page's tree. Every line starts and ends at the edge of its two boxes, none crosses a third.
      await evaluate(
        `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: 'eva' })); window.__old = 1`,
      );
      await page('Page.reload');
      await until(
        `!window.__old && !!document.querySelector('nerv-sorties-panel [data-key="${stopped}"] button')`,
        30000,
      );
      const lines = `${flow}.querySelectorAll('path.line')`;
      await until(`${lines}.length === 18`, 10000);
      await pick(stopped);
      await until(`${state('debrief')} === 'done'`, 10000);
      // The lines are drawn a frame after the boxes: look until they stand, for two seconds.
      const crossed = async () => {
        for (let n = 0; n < 20 && (await crossedNow()).length; n++) await new Promise((done) => setTimeout(done, 100));
        return crossedNow();
      };
      const crossedNow = () =>
        evaluate(`(() => {
          const host = ${flow}.querySelector('nerv-sephirot-tree').getBoundingClientRect();
          const boxes = [...${flow}.querySelectorAll('[data-stage]')].map((el) => ({ id: el.dataset.stage, b: el.getBoundingClientRect() }));
          const on = (b, p, m) => p.x > b.left - host.left + m && p.x < b.right - host.left - m && p.y > b.top - host.top + m && p.y < b.bottom - host.top - m;
          const bad = [];
          for (const line of ${lines}) {
            const ends = line.dataset.route.split('>');
            const length = line.getTotalLength();
            for (let at = 0; at <= length; at += 2)
              for (const { id, b } of boxes) if (on(b, line.getPointAtLength(at), 1)) bad.push(line.dataset.route + ' over ' + id);
            for (const [i, at] of [0, length].entries())
              if (!on(boxes.find((x) => x.id === ends[i]).b, line.getPointAtLength(at), -2)) bad.push(line.dataset.route + ' ends off ' + ends[i]);
          }
          return JSON.stringify([...new Set(bad)]);
        })()`).then(JSON.parse);
      assert.deepEqual(await crossed(), []);
      assert.equal(
        await evaluate(`${flow}.querySelector('[data-route="apt>debrief"]').dataset.tone`),
        'decision',
        'the way of a declined action (owner, 2026-12-10)',
      );
      assert.equal(await evaluate(`${flow}.querySelectorAll('.mseat svg').length`), 3);
      // The result's word stays whole in a narrow column; its reason wraps.
      for (const width of [1240, 1440, 1600]) {
        await page('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        await settled();
        assert.equal(
          await evaluate(`${flow}.querySelector('[data-testid="fl-result"] b').getClientRects().length`),
          1,
          `the result's word on one line at ${width} px`,
        );
      }
      await phone(false);
      await evaluate(AXE_SOURCE);
      // Text over a seat's polygon, or cut by the column it scrolls in, is measured apart: axe leaves it undecided.
      assert.deepEqual(
        await evaluate(axeRun('nerv-sortie-flow', SEPHIROT_TEXT)),
        { violations: [], undecided: [] },
        'axe, Eva',
      );
      assert.deepEqual(await evaluate(textContrast('nerv-sephirot-tree')), [], 'contrast, Eva');
      await picture('flow-eva.png');
      await phone(true);
      await settled();
      assert.equal(await fits(), true);
      assert.equal(
        await evaluate(
          `(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)(${flow}.querySelector('nerv-sephirot-tree'))`,
        ),
        true,
        'the whole tree fits the phone',
      );
      assert.deepEqual(await crossed(), [], 'the lines follow the boxes');
      assert.deepEqual(await evaluate(textContrast('nerv-sephirot-tree')), [], 'contrast, Eva on a phone');
      await picture('flow-eva-390.png');

      // In a column that scrolls by itself, the replay keeps its stage in sight.
      await phone(false);
      await page('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      await evaluate(`(() => {
        const column = document.createElement('div');
        column.id = 'column';
        column.style.cssText = 'height: 420px; overflow: auto';
        ${flow}.before(column);
        column.append(${flow});
      })()`);
      await pick(waiting);
      await until(`${state('sync')} === 'on'`, 10000);
      await until(`${state('apt')} === 'wait'`, 10000);
      await settled();
      assert.equal(
        await evaluate(`(() => {
          const c = document.getElementById('column').getBoundingClientRect(), s = ${flow}.querySelector('[data-stage="apt"]').getBoundingClientRect();
          return s.top >= c.top && s.bottom <= c.bottom;
        })()`),
        true,
        'the replay ends with its last stage in sight',
      );
      // Once the reader scrolls, the replay leaves the column where the reader put it.
      await pick(stopped);
      await until(`${state('route')} === 'on'`, 10000);
      await evaluate(
        `{ const c = document.getElementById('column'); c.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -900 })); c.scrollTo({ top: 0, behavior: 'instant' }); }`,
      );
      await until(`${state('debrief')} === 'done' && !${flow}.querySelector('[data-state="on"]')`, 20000);
      await settled();
      assert.equal(await evaluate(`document.getElementById('column').scrollTop`), 0, 'the reader is not pulled back');

      // The light mode's colours too.
      await evaluate(
        `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: 'eva', mode: 'light' })); window.__old = 1`,
      );
      await page('Page.reload');
      await until(
        `!window.__old && !!document.querySelector('nerv-sorties-panel [data-key="${stopped}"] button')`,
        30000,
      );
      await pick(stopped);
      await until(`${state('debrief')} === 'done' && !${flow}.querySelector('[data-state="on"]')`, 20000);
      assert.deepEqual(await evaluate(textContrast('nerv-sephirot-tree')), [], 'contrast, Eva light');
      await picture('flow-eva-light.png');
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
