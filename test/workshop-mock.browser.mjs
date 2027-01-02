// @ts-check
// F-181-T34 (owner 2026-12-13, "ok mock rule", with 🦺 Harness:F-145): the task panel of a step whose feature names an
// approved mock shows the mock beside the latest side-by-side screenshot of the build, each dated, and says in words
// when they do not match yet. In Chrome (run `npm run build` first). Italian and English; axe clean; phone width.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-664: the dates below are of 2026, and a day of another year is shown with its year.
const CLOCK = pinClock(Date.parse('2026-12-14T10:00:00Z'));

const AXE = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card (its open PR), measured in workshop-verify.browser.mjs',
});
const NO_FINDINGS = { violations: [], undecided: [] };
// a 1×1 PNG
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      heading: 'Approved mock',
      off: 'Does not match the mock yet. Waiting for the owner to compare the build with the mock.',
      none: 'Does not match the mock yet. No side-by-side screenshot yet.',
      on: 'Matches the approved mock: the owner accepted it in F-002-T03.',
      caption: '^mock-1440\\.png · Approved .*11 Dec by owner$',
      built: '^Built, side by side · F-001-T02 · .*12 Dec$',
    },
  ],
  [
    'it',
    {
      heading: 'Mock approvato',
      off: 'Non corrisponde ancora al mock. Si attende il confronto del proprietario tra la build e il mock.',
      none: 'Non corrisponde ancora al mock. Ancora nessuno screenshot affiancato.',
      on: 'Corrisponde al mock approvato: il proprietario l’ha accettato in F-002-T03.',
      caption: '^mock-1440\\.png · Approvato .*11 dic da owner$',
      built: '^Costruito, affiancato · F-001-T02 · .*12 dic$',
    },
  ],
])) {
  test(
    `the task panel shows the feature's approved mock beside the latest build (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-mock-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-mock-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn: [],
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step('alpha:F-001-T01'), step('alpha:F-002-T01'), step('alpha:F-003-T01'), step('alpha:F-004-T01')],
        edges: [],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      });
      const mock = {
        state: 'ready',
        approved: '2026-12-11',
        by: 'owner',
        source: 'docs/design/river/mock.html',
        pictures: [
          { path: 'docs/design/river/mock-1440.png', src: PNG },
          { path: 'docs/design/river/mock-390.png', src: PNG },
        ],
        shot: { path: 'docs/design/river/side-by-side.png', src: PNG, step: 'F-001-T02', day: '2026-12-12' },
        accepted: null,
        matches: false,
      };
      const mocks = {
        'F-001': mock,
        'F-002': { ...mock, accepted: { step: 'F-002-T03' }, matches: true },
        'F-003': { ...mock, shot: null },
        'F-004': { state: 'none' },
      };
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({
          state: 'ready',
          html: `<p>Record ${ref}</p>`,
          truncated: false,
          ownerLink: null,
          nextAction: null,
          acceptance: [],
        }),
        featureMock: (repo, record) => {
          assert.equal(repo, 'alpha');
          return mocks[record];
        },
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const text = (sel) => `document.querySelector('${sel}')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`;
      const open = async (evaluate, until, id) => {
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:${id}"]').click()`);
        await until(`document.querySelector('#wg-panel-title')?.textContent.includes('${id}')`, 10000);
      };
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]')`, 30000);
          await open(evaluate, until, 'F-001-T01');
          await until(`!!document.querySelector('[data-testid="wg-mock"]')`, 10000);
          assert.equal(await evaluate(text('[data-testid="wg-mock"] h4')), words.heading);
          assert.equal(await evaluate(text('[data-testid="wg-mock-state"]')), words.off, 'no owner acceptance yet');
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-mock"] img')].map((i) => i.getAttribute('src') === ${JSON.stringify(PNG)} && !!i.getAttribute('alt'))`,
            ),
            [true, true, true],
            'both mock pictures and the screenshot, each with its alt text',
          );
          assert.match(await evaluate(text('[data-testid="wg-mock-caption"]')), new RegExp(words.caption));
          assert.match(await evaluate(text('[data-testid="wg-mock-built"]')), new RegExp(words.built));
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-mock"] time')].map((t) => t.getAttribute('datetime'))`,
            ),
            ['2026-12-11', '2026-12-11', '2026-12-12'],
            'each mock picture and the screenshot dated',
          );
          await evaluate(AXE_SOURCE);
          // Every date is short on screen, with the full date as its title and for a screen reader (the style guide).
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-mock"] time')].map((t) => { const full = t.querySelector('.bx-sr-only')?.textContent; return !!full && full === t.title && !!t.querySelector('[aria-hidden="true"]'); })`,
            ),
            [true, true, true],
            'the full date in the tooltip and for a screen reader',
          );
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the mock open');

          await open(evaluate, until, 'F-002-T01');
          await until(`${text('[data-testid="wg-mock-state"]')} === ${JSON.stringify(words.on)}`, 10000);
          await open(evaluate, until, 'F-003-T01');
          await until(`${text('[data-testid="wg-mock-state"]')} === ${JSON.stringify(words.none)}`, 10000);
          assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-mock"] img').length`), 2);
          await open(evaluate, until, 'F-004-T01');
          await until(`!document.querySelector('[data-testid="wg-mock"]')`, 10000);

          await open(evaluate, until, 'F-001-T01');
          await until(`!!document.querySelector('[data-testid="wg-mock"]')`, 10000);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
