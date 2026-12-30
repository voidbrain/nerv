// @ts-check
// F-275-T02: a picked step's panel has "If it takes longer", a slider from on time to a bound that suits the step's hours:
// the areas whose day moves and the cards of its chain say the new date and by how much, in words; clearing brings every
// date back; nothing is saved. In Chrome (run `npm run build` first), Italian and English, by keyboard, axe clean, 390 px.
// Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    label: 'If it takes longer',
    later: /\b\d+ days? later\b/,
    apart: 'Waits for its turn, not for this step',
    clear: 'On time',
  },
  it: {
    label: 'Se ci mette di più',
    later: /\b\d+ giorn[io] dopo\b/,
    apart: 'Aspetta il suo turno, non questo passo',
    clear: 'In orario',
  },
};

/** @param {string} id @param {string} area @param {string[]} [dependsOn] @param {number} [hours] */
const step = (id, area, dependsOn = [], hours = 2) => ({
  id,
  repo: id.split(':')[0],
  stepId: id.split(':')[1],
  parent: id.split(':')[1]?.slice(0, 5),
  kind: 'step',
  title: `Invented step ${id.split(':')[1]}`,
  status: 'planned',
  state: dependsOn.length ? 'locked' : 'available',
  areas: [area],
  area,
  remainingHours: hours,
  dependsOn,
});
const [PICK, NEXT] = ['alpha:F-001-T01', 'alpha:F-001-T02'];
const nodes = [
  step(PICK, 'core', [], 4),
  step(NEXT, 'core', [PICK], 4),
  step('alpha:F-002-T01', 'reports', [NEXT], 4),
  step('beta:F-001-T01', 'site', [NEXT], 4),
  step('alpha:F-003-T01', 'help', [], 4),
];
const areas = [
  ['alpha', 'core', 'Core'],
  ['alpha', 'reports', 'Reports'],
  ['beta', 'site', 'Site'],
  ['alpha', 'help', 'Help'],
].map(([repo, id, title], i) => {
  const own = nodes.filter((n) => n.repo === repo && n.area === id);
  const hoursLeft = own.reduce((sum, n) => sum + (n.remainingHours ?? 0), 0);
  return {
    ...{ rank: i + 1, ref: `${repo}:${id}`, repo, id, title, known: true },
    ...{ done: 0, implemented: 0, open: own.length, hoursLeft },
  };
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  const words = WORDS[language];
  test(
    `the slider shows which dates a late step moves, and clearing brings them back (${language})`,
    { timeout: 240000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-late-home-'));
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [...measuredSteps(), ...nodes],
        edges: nodes.flatMap((n) =>
          n.dependsOn.map((from) => ({ from, to: n.id, crossRepo: from.split(':')[0] !== n.repo })),
        ),
        repos: ['alpha', 'beta'].map((id) => ({ id, emoji: null, label: id })),
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas }),
        liveIndexOrder: () => ({ state: 'ready', order: nodes.map((n) => n.id) }),
      });
      const token = 'l'.repeat(32);
      const server = makeServer(store, token, {
        webRoot: resolve('dist/web/browser'),
        language,
        timeZone: 'Europe/Rome',
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (/** @type {string} */ x) => `document.querySelector('[data-testid="${x}"]')`;
      const all = (/** @type {string} */ x) => `[...document.querySelectorAll('[data-testid="${x}"]')]`;
      const card = (/** @type {string} */ id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
      const range = `${q('hu-late')}.querySelector('input[type="range"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const key = async (/** @type {string} */ name, /** @type {number} */ code) => {
            const k = { key: name, code: name, windowsVirtualKeyCode: code };
            await page('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
            await page('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
          };
          const axe = async (/** @type {string} */ at) => {
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-live-index-card')),
              { violations: [], undecided: [] },
              `axe ${at}`,
            );
          };
          const open = async () => {
            const headers = { authorization: 'Bearer ' + token };
            const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}/workshop#code=${login.code}` });
            await until(`!!${q('wg-view-graph')}?.querySelector('button')`, 30000);
            await evaluate(`${q('wg-view-graph')}.querySelector('button').click()`);
            await until(`!!${card(PICK)}`, 10000);
            await evaluate(`${card(PICK)}.click()`);
            await until(`!!${range}`, 10000);
          };
          await page('Emulation.setEmulatedMedia', {
            features: [
              { name: 'prefers-color-scheme', value: 'dark' },
              { name: 'prefers-reduced-motion', value: 'reduce' },
            ],
          });
          await open();

          // On time: the slider is at its start, labelled, and no date moves.
          assert.ok((await evaluate(`${q('hu-late')}.textContent`)).includes(words.label));
          assert.equal(await evaluate(`${range}.value`), '0');
          assert.equal(await evaluate(`${all('hu-late-area')}.length + ${all('wg-late')}.length`), 0);

          // By keyboard to the bound (End): the areas and the cards of the chain say the new date and how many days later.
          await evaluate(`${range}.focus()`);
          await key('End', 35);
          await until(`${all('hu-late-area')}.length > 0`, 20000);
          const lines = await evaluate(`${all('hu-late-area')}.map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`);
          for (const l of lines) assert.match(l, words.later, l);
          await until(`${all('wg-late')}.length > 0`, 5000);
          for (const t of await evaluate(`${all('wg-late')}.map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`))
            assert.match(t, words.later, t);
          // The card of what is not in the chain says nothing.
          assert.equal(await evaluate(`!!${card('alpha:F-003-T01')}?.querySelector('[data-testid="wg-late"]')`), false);
          await axe('with a longer step');

          // Back on time: every date is back, and the step is as it was.
          await key('Home', 36);
          await until(`${all('hu-late-area')}.length + ${all('wg-late')}.length === 0`, 20000);
          assert.equal(await evaluate(`${range}.value`), '0');

          // Longer again, then another pick: the slider starts on time for the new step.
          await key('End', 35);
          await until(`${all('hu-late-area')}.length > 0`, 20000);
          await evaluate(`${card('alpha:F-003-T01')}.click()`);
          await until(`${range}?.value === '0' && ${all('wg-late')}.length === 0`, 10000);

          // The phone: the slider fits the width.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await open();
          await evaluate(`${range}.focus()`);
          await key('End', 35);
          await until(`${all('hu-late-area')}.length > 0`, 20000);
          assert.ok(await evaluate(`${q('hu-late')}.closest('nerv-holds-up').scrollWidth <= innerWidth`));
          await axe('on the phone');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
