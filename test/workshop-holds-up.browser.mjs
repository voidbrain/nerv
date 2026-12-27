// @ts-check
// F-275-T01: a picked step's panel says how many open steps wait for it and which areas' closings it holds up, with the
// Summary's own dates and how late it can be before each moves; a second click, Escape or the X ends the pick; Only its
// chain draws its chain alone, 50 at a time. In Chrome (run `npm run build` first), Italian and English, 1440 and 390 px,
// by keyboard, axe clean. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const FAN = 70;
const WORDS = {
  en: {
    says: 'This step holds up 3 open steps and the closing of Core, Reports, and Site.',
    fan: `This step holds up ${FAN} open steps and the closing of Imports.`,
    last: 'No open step waits for this one. It is the last open step of Help.',
    late: /(?:can be (?:at least )?\d+ h late before this date moves|one hour late already moves this date)/,
    rest: '1 other open step there does not wait for it',
    chip: 'Show every step again',
  },
  it: {
    says: 'Questo passo tiene fermi 3 passi aperti e la chiusura di Core, Reports e Site.',
    fan: `Questo passo tiene fermi ${FAN} passi aperti e la chiusura di Imports.`,
    last: 'Nessun passo aperto aspetta questo. È l’ultimo passo aperto di Help.',
    late: /(?:può tardare di (?:almeno )?\d+ h prima che questa data si sposti|basta un’ora di ritardo e questa data si sposta)/,
    rest: 'Lì un altro passo aperto non lo aspetta',
    chip: 'Mostra di nuovo tutti i passi',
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
const CHAIN = [PICK, NEXT, 'alpha:F-002-T01', 'beta:F-001-T01'];
const nodes = [
  step(PICK, 'core'),
  step(NEXT, 'core', [PICK]),
  step('alpha:F-002-T01', 'reports', [NEXT]),
  step('alpha:F-002-T02', 'reports', [], 9),
  step('beta:F-001-T01', 'site', [NEXT]),
  step('alpha:F-003-T01', 'help'),
  step('alpha:F-004-T01', 'imports'),
  ...Array.from({ length: FAN }, (_, i) =>
    step(`alpha:F-005-T${String(i + 1).padStart(2, '0')}`, 'imports', ['alpha:F-004-T01'], 1),
  ),
];
const areas = [
  ['alpha', 'core', 'Core'],
  ['alpha', 'reports', 'Reports'],
  ['beta', 'site', 'Site'],
  ['alpha', 'help', 'Help'],
  ['alpha', 'imports', 'Imports'],
].map(([repo, id, title], i) => {
  const own = nodes.filter((n) => n.repo === repo && n.area === id);
  const hoursLeft = own.reduce((sum, n) => sum + n.remainingHours, 0);
  return {
    ...{ rank: i + 1, ref: `${repo}:${id}`, repo, id, title, known: true },
    ...{ done: 0, implemented: 0, open: own.length, hoursLeft },
  };
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  const words = WORDS[language];
  test(`a picked step says what it holds up, until cleared (${language})`, { timeout: 240000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-holds-home-'));
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes,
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
    const token = 'h'.repeat(32);
    const webRoot = resolve('dist/web/browser');
    const server = makeServer(store, token, { webRoot, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ x) => `document.querySelector('[data-testid="${x}"]')`;
    const text = (/** @type {string} */ x) => `(${q(x)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
    const card = (/** @type {string} */ id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
    const drawn = `[...document.querySelectorAll('.wg-node[data-node-id]')].map((e) => e.dataset.nodeId).sort()`;
    const says = (/** @type {string} */ words) => `${text('hu-says')} === ${JSON.stringify(words)}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const key = async (
          /** @type {string} */ name,
          /** @type {number} */ code,
          /** @type {string} */ typed = '',
        ) => {
          const k = { key: name, code: name === ' ' ? 'Space' : name, windowsVirtualKeyCode: code };
          await page('Input.dispatchKeyEvent', { type: 'keyDown', ...k, ...(typed ? { text: typed } : {}) });
          await page('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
        };
        const enter = () => key('Enter', 13, '\r');
        const escape = () => key('Escape', 27);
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
          // Every sentence the panel's live region is given, from its first.
          await evaluate(`(() => {
            window.spoken = [];
            let last = '';
            new MutationObserver(() => {
              const now = ${text('hu-spoken')};
              if (now && now !== last) window.spoken.push(now);
              last = now;
            }).observe(document.body, { subtree: true, childList: true, characterData: true });
          })()`);
        };
        await page('Emulation.setEmulatedMedia', {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
          ],
        });
        await open();

        // By keyboard: Enter picks the step; its panel says what it holds up, once in the live region.
        await evaluate(`${card(PICK)}.focus()`);
        await enter();
        await until(says(words.says), 10000);
        await until(`window.spoken.length === 1`, 5000);
        await until(`[...document.querySelectorAll('[data-testid="hu-room"]')].length === 3`, 20000);
        assert.deepEqual(await evaluate(`window.spoken`), [words.says]);
        const lines = await evaluate(
          `[...document.querySelectorAll('[data-testid="hu-area"]')].map((e) => ({ ref: e.dataset.area, date: e.querySelector('[data-testid="hu-date"]').textContent.replace(/\\s+/g, ' ').trim(), text: e.textContent.replace(/\\s+/g, ' ').trim() }))`,
        );
        assert.deepEqual(lines.map((/** @type {{ref: string}} */ l) => l.ref).sort(), [
          'alpha:core',
          'alpha:reports',
          'beta:site',
        ]);
        for (const l of lines) {
          assert.match(l.text, words.late, l.ref);
          assert.equal(l.text.includes(words.rest), l.ref === 'alpha:reports', l.text);
        }
        assert.ok(
          await evaluate(
            `${card(NEXT)}.classList.contains('waits') && ${card('alpha:F-003-T01')}.classList.contains('dim')`,
          ),
        );
        await axe('with the panel');

        // Only its chain, by keyboard: nothing else is drawn, nothing moves; it stays when the panel closes.
        await evaluate(`${q('hu-only')}.querySelector('input, button, [role="switch"]').focus()`);
        await key(' ', 32, ' ');
        await until(`JSON.stringify(${drawn}) === ${JSON.stringify(JSON.stringify([...CHAIN].sort()))}`, 5000);
        assert.equal(
          await evaluate(`document.getAnimations().filter((a) => a.effect?.target?.closest?.('nerv-holds-up')).length`),
          0,
          'no motion',
        );
        await escape();
        await until(`!${q('wg-detail')}`, 5000);
        assert.equal((await evaluate(drawn)).length, CHAIN.length);
        await until(
          `${q('wg-chain-chip')}?.getAttribute('aria-label')?.startsWith(${JSON.stringify(words.chip)})`,
          5000,
        );
        await axe('with the chain alone');
        await evaluate(`${q('wg-chain-chip')}.focus()`);
        await enter();
        await until(`!${q('wg-chain-chip')} && ${drawn}.length === 50`, 5000);

        // A chain of 71 comes 50 at a time.
        await evaluate(`${card('alpha:F-004-T01')}.click()`);
        await until(says(words.fan), 10000);
        await until(`window.spoken.length === 2`, 5000);
        await evaluate(`${q('hu-only')}.querySelector('input, button, [role="switch"]').click()`);
        await until(`${text('wg-window-pos')}.includes('${FAN + 1}')`, 5000);
        assert.ok((await evaluate(drawn)).length <= 50);
        assert.ok((await evaluate(drawn)).every((/** @type {string} */ id) => /F-00[45]/.test(id)));
        await evaluate(`${q('hu-only')}.querySelector('input, button, [role="switch"]').click()`);
        await until(`!!${card(PICK)}`, 5000);

        // Another pick is said once too; a second click on the card ends it, and so does the X.
        await evaluate(`${card('alpha:F-003-T01')}.click()`);
        await until(says(words.last), 10000);
        await until(`window.spoken.length === 3`, 5000);
        assert.deepEqual(await evaluate(`window.spoken`), [words.says, words.fan, words.last]);
        await evaluate(`${card('alpha:F-003-T01')}.click()`);
        await until(`!${q('wg-detail')}`, 5000);
        await evaluate(`${card(PICK)}.click()`);
        await until(says(words.says), 10000);
        await evaluate(`${q('wg-panel-close')}.click()`);
        await until(`!${q('wg-detail')}`, 5000);

        // The Summary shows the same dates.
        await evaluate(`${q('li-tab-summary')}.click()`);
        await until(`!!${q('li-summary-areas')}?.querySelector('tbody tr')`, 15000);
        const table = await evaluate(
          `[...${q('li-summary-areas')}.querySelectorAll('tr')].map((r) => r.textContent.replace(/\\s+/g, ' '))`,
        );
        for (const l of lines) {
          const title = areas.find((a) => a.ref === l.ref)?.title ?? '';
          const row = table.find((/** @type {string} */ r) => r.includes(title));
          assert.ok(row?.includes(l.date), `${title}: ${l.date} in ${row}`);
        }

        // On the phone the panel covers the graph: the chain is there once it closes.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await open();
        await evaluate(`${card(PICK)}.click()`);
        await until(says(words.says), 10000);
        await until(`[...document.querySelectorAll('[data-testid="hu-room"]')].length === 3`, 20000);
        assert.ok(await evaluate(`${q('hu-says')}.closest('nerv-holds-up').scrollWidth <= innerWidth`));
        await axe('on the phone');
        await evaluate(`${q('hu-only')}.querySelector('input, button, [role="switch"]').click()`);
        await escape();
        await until(`!${q('wg-detail')} && ${drawn}.length === ${CHAIN.length}`, 5000);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`));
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
  });
}
