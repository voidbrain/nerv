// @ts-check
// B-650 (owner 2026-12-30, "pinned still shows id instead of proj, icon, area, etc"): the Workshop's side column names
// every step by its project's icon and name, its area's name in the area's colour and its title, with its hours, in
// Chrome against the real service and the production build (run `npm run build` first). No reference to a step and no
// repo:area is drawn or read aloud anywhere in the column: Pinned, Done, Queues, Arrange, Agent runway. A pointer lights
// the step's card, Enter opens it. NERV_PICTURES=<folder> keeps the pictures. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { hold, homeService } from './fixtures/home.mjs';

const CLEAN = { violations: [], undecided: [] };
const PICTURES = process.env.NERV_PICTURES;
/** @typedef {(method: string, params?: object) => Promise<any>} Page */
const picture = async (/** @type {Page} */ page, /** @type {string} */ name) => {
  if (!PICTURES) return;
  const { data } = await page('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(PICTURES, `${name}.png`), Buffer.from(data, 'base64'));
};
const TITLES = {
  'alpha:F-001-T01': 'Water the invented plants before the lamps go on',
  'alpha:F-001-T02':
    'A long invented title that says how the greenhouse opens its windows when the afternoon gets too warm',
  'beta:F-002-T01': 'Count the invented boats',
  'alpha:F-001-T03': 'Choose the colour of the invented door',
  'beta:F-002-T02': 'Paint the invented pier',
  'alpha:F-001-T04': 'Sweep the invented path',
};
/** @typedef {keyof typeof TITLES} Id */
let placement = 0;
const step = (/** @type {Id} */ id, /** @type {string} */ area, /** @type {object} */ extra = {}) => ({
  id,
  repo: id.split(':')[0],
  stepId: id.split(':')[1],
  parent: id.split(':')[1]?.slice(0, 5),
  kind: 'step',
  title: TITLES[id],
  status: 'planned',
  state: 'available',
  areas: [area],
  area,
  areaRank: area === 'core' ? 1 : 2,
  remainingHours: 1.5,
  dependsOn: [],
  placement: ++placement,
  ...extra,
});
const today = new Date().toLocaleDateString('sv');
const nodes = () => [
  step('alpha:F-001-T01', 'core', { pinned: true, prs: [{ number: 7, state: 'open', ci: null }] }),
  step('beta:F-002-T01', 'harbour', { pinned: true, remainingHours: null, agentHours: null }),
  step('alpha:F-001-T02', 'core', { pinned: true }),
  step('alpha:F-001-T03', 'core', { ownerKind: 'decision', lane: 'owner', ownerHours: 0.25 }),
  step('beta:F-002-T02', 'harbour'),
  step('alpha:F-001-T04', 'core', { state: 'done', status: 'closed', closedOn: today, actualHours: 0.75 }),
];
const workshop = (/** @type {any} */ store) => {
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: nodes(),
    edges: [],
    repos: [
      { id: 'alpha', emoji: '🚦', label: 'Greenhouse' },
      { id: 'beta', emoji: null, label: 'Harbour' },
    ],
  });
  const area = (/** @type {string} */ ref, /** @type {string} */ title, /** @type {number} */ rank) => {
    const [repo, id] = ref.split(':');
    return { rank, ref, repo, id, title, known: true, done: 1, implemented: 0, open: 2, hoursLeft: 3 };
  };
  store.forecastSettings().save({ queues: 1, hoursPerDay: 8 });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({
      state: 'ready',
      problems: [],
      areas: [area('alpha:core', 'Glass and light', 1), area('beta:harbour', 'Piers', 2)],
    }),
    liveIndexPositions: () => ({
      state: 'ready',
      positions: {
        now: ['alpha:F-001-T01', 'beta:F-002-T01', 'alpha:F-001-T02'],
        areas: {},
        queues: [['beta:F-002-T02']],
      },
      positionsBase: 'a'.repeat(64),
      areaOrder: ['alpha:core', 'beta:harbour'],
      areasBase: 'b'.repeat(64),
    }),
    liveIndexRunway: () => ({
      state: 'ready',
      runway: [
        {
          repo: 'alpha',
          agentHours: 3.5,
          atLeast: false,
          unestimated: [],
          blocks: [{ kind: 'owner', id: 'alpha:F-001-T03' }],
          unblockOwnerHours: 0.25,
        },
      ],
      nothingToDo: [],
      unknown: [],
    }),
  });
};
const line = (/** @type {string} */ selector) =>
  `[...document.querySelectorAll('${selector}')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`;
/** Every text, name and tooltip of the side column that holds a reference to a step or a repo:area. */
const REFERENCES = `(() => {
  const bare = /\\b[BF]-?\\u2060?\\d{3}|\\b(alpha|beta)\\b/;
  const side = document.querySelector('.wg-side'), found = [];
  const texts = document.createTreeWalker(side, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) if (bare.test(texts.currentNode.data)) found.push(texts.currentNode.data.trim());
  for (const e of side.querySelectorAll('*'))
    for (const a of ['aria-label', 'title', 'alt', 'placeholder'])
      if (bare.test(e.getAttribute(a) ?? '')) found.push(a + ': ' + e.getAttribute(a));
  return found;
})()`;
const FOLDS = ['wg-sec-now', 'wg-done', 'wg-sec-queues', 'wg-arrange', 'wg-sec-runway'];

for (const [language, words] of /** @type {const} */ ([
  ['en', { running: 'Running: PR #7', owner: 'owner step', skipped: 'skipped' }],
  ['it', { running: 'In corso: PR #7', owner: 'passo del proprietario', skipped: 'saltato' }],
])) {
  test(
    `B-650: the side column names each step by project, area and title, never by its ID (${language})`,
    { timeout: 240000 },
    () =>
      homeService(async ({ store, origin, code }) => {
        workshop(store);
        await browser(async ({ page, evaluate, until, errors }) => {
          const size = (/** @type {number} */ width) =>
            page('Emulation.setDeviceMetricsOverride', {
              width,
              height: width === 390 ? 844 : 1000,
              deviceScaleFactor: 1,
              mobile: width === 390,
            });
          await size(1440);
          await page('Page.navigate', { url: `${origin}/workshop#code=${await code()}` });
          const pins = '[data-testid="wg-now"] li';
          await until(`document.querySelectorAll('${pins}').length === 3`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await until(`${line(pins)}[0].includes('Glass and light')`, 10000);
          await until(`${line(pins)}[0].includes('PR #7')`, 10000);

          // Pinned, in the pins' order: the project (its icon where it has one), the area, the title, the hours it has.
          const seen = await evaluate(line(pins));
          for (const part of ['🚦', 'Greenhouse', 'Glass and light', TITLES['alpha:F-001-T01'], '1.5 h', words.running])
            assert.ok(seen[0].includes(part), `${part}: ${seen[0]}`);
          for (const part of ['Harbour', 'Piers', TITLES['beta:F-002-T01']])
            assert.ok(seen[1].includes(part), `${part}: ${seen[1]}`);
          assert.doesNotMatch(seen[1], /\d h\b|null/, 'a step with no estimate says no hours');
          assert.ok(seen[2].includes(TITLES['alpha:F-001-T02']), seen[2]);

          // The area's colour is the one its line in Areas has.
          const colours = await evaluate(`(() => {
            const of = (e) => getComputedStyle(e).backgroundColor;
            return {
              pins: [...document.querySelectorAll('${pins} .bx-sc-zone')].map(of),
              areas: [...document.querySelectorAll('[data-testid="wg-area-swatch"]')].map(of),
            };
          })()`);
          assert.deepEqual(colours.pins, [colours.areas[0], colours.areas[1], colours.areas[0]]);
          assert.notEqual(colours.areas[0], colours.areas[1]);

          // A pointer on a pin lights its card; away from it, not.
          const lit = `!!document.querySelector('.wg-node.lineage[data-node-id="beta:F-002-T01"]')`;
          const at = await evaluate(
            `(() => { const r = document.querySelectorAll('${pins}')[1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
          );
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
          await until(lit, 5000);
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
          await until(`!${lit}`, 5000);
          // The keyboard: focus lights it, Enter opens the step.
          await evaluate(`document.querySelectorAll('[data-testid="wg-now-item"]')[1].focus()`);
          await until(lit, 5000);
          await hold(page, 'Enter', 30);
          await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
          await until(`!document.querySelector('[data-testid="wg-detail"]')`, 5000);

          // Every fold of the column open, an area picked in Arrange, a queue generated: no reference anywhere.
          for (const fold of FOLDS)
            await evaluate(
              `document.querySelector('[data-testid="${fold}"]')?.querySelector('details:not([open]) > summary')?.click()`,
            );
          await until(`document.querySelector('[data-testid="wg-arrange-area"] select')?.options.length === 3`, 15000);
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="wg-arrange-area"] select'); s.value = 'alpha:core'; s.dispatchEvent(new Event('change')); })()`,
          );
          const lane = '[data-testid="wg-arrange-lane"] li[data-item-id*=":F-"]';
          await until(`document.querySelectorAll('${lane}').length === 4`, 15000);
          const arranged = await evaluate(line(lane));
          for (const part of [TITLES['beta:F-002-T01'], 'Harbour', 'Piers'])
            assert.ok(arranged[1].includes(part), `${part}: ${arranged[1]}`);
          await until(`document.querySelectorAll('[data-testid="wg-runway-block"]').length === 1`, 10000);
          const block = (await evaluate(line('[data-testid="wg-runway-block"]')))[0];
          assert.ok(block.includes(words.owner) && block.includes(TITLES['alpha:F-001-T03']), block);
          const done = '[data-testid="wg-done-item"]';
          await until(`document.querySelectorAll('${done}').length === 1`, 10000);
          const finished = (await evaluate(line(done)))[0];
          for (const part of ['🚦', 'Greenhouse', 'Glass and light', TITLES['alpha:F-001-T04'], '0.75 h'])
            assert.ok(finished.includes(part), `${part}: ${finished}`);
          await evaluate(`document.querySelector('[data-testid="wg-queue-generate"] button').click()`);
          await until(`!!document.querySelector('[data-testid="wg-queue-notes"]')`, 10000);
          const notes = (await evaluate(line('[data-testid="wg-queue-notes"]')))[0];
          assert.ok(
            Object.values(TITLES).some((title) => notes.includes(`🚦 Greenhouse · ${title}`)),
            notes,
          );
          assert.deepEqual(await evaluate(REFERENCES), []);

          await evaluate(AXE_SOURCE);
          for (const theme of ['simple', 'eva'])
            for (const mode of ['dark', 'light'])
              for (const width of [1440, 390]) {
                const choice = JSON.stringify(JSON.stringify({ theme, mode, accent: 'orange' }));
                const at = `${theme}-${mode}-${width}-${language}`;
                await size(width);
                await evaluate(`localStorage.setItem('nerv.workspace.theme', ${choice})`);
                await page('Page.navigate', { url: `${origin}/mark.svg` });
                await until(`location.pathname === '/mark.svg'`);
                await page('Page.navigate', { url: `${origin}/workshop#code=${await code()}` });
                await until(`document.querySelectorAll('${pins}').length === 3`, 30000);
                await until(`${line(pins)}[0].includes('PR #7')`, 10000);
                await until(`document.querySelectorAll('${done}').length === 1`, 10000);
                await until(`document.documentElement.scrollWidth <= innerWidth`, 5000);
                await evaluate(`document.querySelector('[data-testid="wg-sec-now"]').scrollIntoView()`);
                await picture(page, `side-${at}`);
                await evaluate(AXE_SOURCE);
                // The phone's strip clips the cards beside the first, where axe cannot place the text.
                assert.deepEqual(
                  await evaluate(axeRun('nerv-areas-panel', { '.now': 'measured by textContrast in the same step' })),
                  CLEAN,
                  at,
                );
                assert.deepEqual(await evaluate(textContrast('.now button span')), [], `contrast, ${at}`);
              }
          assert.deepEqual(errors, [], 'no page errors');
        });
      }, language),
  );
}
