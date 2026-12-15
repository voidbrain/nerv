// @ts-check
// F-208-T01 (owner 2026-12-11): an owner step's details open with what the problem is and what to do or decide; Needs
// and Waits on it are gone (Depends on and Unlocks stay); Acceptance is folded, closed by default. In Chrome (run
// `npm run build` first); Italian and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { problem: 'Problem', decide: 'To decide', todo: 'To do', acceptance: 'Acceptance' }],
  ['it', { problem: 'Problema', decide: 'Da decidere', todo: 'Da fare', acceptance: 'Criteri di accettazione' }],
])) {
  test(`an owner step opens with the problem and what to do or decide (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-details-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-details-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02', {
          state: 'locked',
          lane: 'owner',
          ownerKind: 'decision',
          dependsOn: ['alpha:F-001-T01'],
          unlocks: ['beta:F-010-T01'],
        }),
        step('alpha:F-001-T03', { lane: 'owner', ownerKind: 'procedure' }),
        step('beta:F-010-T01', { state: 'locked', dependsOn: ['alpha:F-001-T02'] }),
      ],
      edges: [
        { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
        { from: 'alpha:F-001-T02', to: 'beta:F-010-T01', crossRepo: true },
      ],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const STEPS = {
      'alpha:F-001-T02': {
        acceptance: ['Choose the door: (A) a blue door; (B) a red door.', 'Invented acceptance line'],
        options: ['A: a blue door', 'B: a red door.'],
        paste: [],
      },
      'alpha:F-001-T03': {
        acceptance: ['Run `door paint --blue` on the Mac'],
        options: [],
        paste: ['door paint --blue'],
      },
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
        problem: ref === 'alpha:F-001' ? 'The front door squeaks.' : null,
        ...(STEPS[ref] ?? { acceptance: [], options: [], paste: [] }),
      }),
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]')`, 30000);
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').click()`);
        const brief = `document.querySelector('[data-testid="wg-owner-brief"]')`;
        await until(
          `!!${brief} && ${brief}.textContent.includes('squeaks') && ${brief}.textContent.includes('red door')`,
          10000,
        );
        const text = await evaluate(`${brief}.textContent.replace(/\\s+/g, ' ').trim()`);
        assert.ok(text.indexOf(words.problem) < text.indexOf('The front door squeaks.'), text);
        assert.ok(text.indexOf(words.decide) < text.indexOf('A: a blue door'), text);
        assert.ok(text.indexOf('A: a blue door') < text.indexOf('B: a red door.'), text);
        // the brief is the first thing under the title
        assert.equal(await evaluate(`document.querySelector('#wg-panel-title').nextElementSibling === ${brief}`), true);
        // Needs and Waits on it are gone; Depends on and Unlocks stay
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-branches"]')`), null);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-dep"]').length`), 1);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-unlock"]').length`), 1);
        // Acceptance folds, closed by default; open, it lists the lines
        const acc = `document.querySelector('[data-testid="wg-acceptance"]')`;
        await until(`!!${acc}`, 10000);
        assert.ok((await evaluate(`${acc}.textContent`)).includes(words.acceptance));
        assert.equal(await evaluate(`${acc}.querySelector('details').open`), false);
        assert.equal(await evaluate(`${acc}.querySelector('li')?.checkVisibility() ?? false`), false);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the details open');
        await evaluate(`${acc}.querySelector('summary').click()`);
        await until(`${acc}.querySelector('li')?.checkVisibility() === true`, 10000);
        assert.ok((await evaluate(`${acc}.textContent`)).includes('Invented acceptance line'));

        // a to-do step: what to do is the text to paste
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T03"]').click()`);
        await until(`!!${brief} && ${brief}.textContent.includes('door paint --blue')`, 10000);
        const todo = await evaluate(`${brief}.textContent.replace(/\\s+/g, ' ').trim()`);
        assert.ok(todo.indexOf(words.todo) < todo.indexOf('door paint --blue'), todo);
        assert.equal(await evaluate(`${brief}.querySelector('code')?.textContent`), 'door paint --blue');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on a to-do step');

        // an agent step has no brief
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
        await until(
          `document.querySelector('#wg-panel-title')?.textContent === 'Invented step alpha:F-001-T01'`,
          10000,
        );
        assert.equal(await evaluate(brief), null);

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
  });
}
