// @ts-check
// F-169-T13 (owner 2026-12-06, "a status recap for all"): every step's task panel opens with a status recap, in Chrome
// (run `npm run build` first): the state in words, each prerequisite it still waits on with where it stands (a click
// opens it), and the record's latest next action with its day; the same one line is the card's hover title and follows
// the title of a List row where it fits. Italian and English; axe clean; phone width. Neutral invented data.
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
import { measuredSteps } from './fixtures/measured-steps.mjs';

// B-664: the dates below are of 2026, and a day of another year is shown with its year.
const CLOCK = pinClock(Date.parse('2026-12-14T10:00:00Z'));

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      waiting: 'Waiting',
      waitingOn: 'Waiting on',
      owner: 'Your turn',
      available: 'Available',
      // F-164-T37: a ready card's tooltip adds when it can start. F-170-T23 (owner 2026-12-10, deliberate): from the
      // forecast, so a ready owner's step reads its session (19:00), or "can start now" with nothing ahead of it.
      tooltip: /^Available · (Can start now|Starts \w+day.*19:00)$/,
      next: 'Next action',
      day: '5 Dec',
    },
  ],
  [
    'it',
    {
      waiting: 'In attesa',
      waitingOn: 'In attesa di',
      owner: 'Tocca a te',
      available: 'Disponibile',
      tooltip: /^Disponibile · (Può partire ora|Parte (\S+dì|sabato|domenica).*19:00)$/,
      next: 'Prossima azione',
      day: '5 dic',
    },
  ],
])) {
  test(`every step's panel opens with a status recap (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-recap-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-recap-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: `${id.split(':')[0]}:${id.split(':')[1].slice(0, 5)}`,
      kind: 'step',
      title: `Invented ${id.split(':')[1]}`,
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
        ...measuredSteps(), // F-258-T13: a day needs five measured steps
        step('alpha:F-001-T01', { ownerKind: 'decision' }),
        step('alpha:F-001-T02', { state: 'locked' }),
        step('beta:F-010-T01', {
          state: 'locked',
          dependsOn: ['alpha:F-001-T01', 'alpha:F-001-T02'],
        }),
      ],
      edges: [
        { from: 'alpha:F-001-T01', to: 'beta:F-010-T01', crossRepo: true },
        { from: 'alpha:F-001-T02', to: 'beta:F-010-T01', crossRepo: true },
      ],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRecord: (ref) => ({
        state: 'ready',
        html: `<p>Record ${ref}</p>`,
        truncated: false,
        ownerLink: null,
        nextAction: ref === 'beta:F-010' ? { day: '2026-12-05', text: 'F-010-T01 waits on the paint.' } : null,
      }),
    });
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const text = (sel) => `(document.querySelector('${sel}')?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
    const all = (sel) =>
      `[...document.querySelectorAll('${sel}')].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`;
    const card = (id) => `.wg-node[data-node-id="${id}"]`;
    const line = `${words.waiting} · ${words.waitingOn} 🚦 Alpha:F-001-T01 (${words.owner}), 🚦 Alpha:F-001-T02 (${words.waiting})`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('${card('beta:F-010-T01')}')`, 30000);
        assert.equal(await evaluate(`document.querySelector('${card('beta:F-010-T01')}').title`), line, 'hover title');
        assert.match(await evaluate(`document.querySelector('${card('alpha:F-001-T01')}').title`), words.tooltip);

        await evaluate(`document.querySelector('${card('beta:F-010-T01')}').click()`);
        await until(`!!document.querySelector('[data-testid="wg-recap-next"]')`, 10000);
        assert.equal(await evaluate(text('[data-testid="wg-recap-state"]')), words.waiting);
        assert.deepEqual(await evaluate(all('[data-testid="wg-recap-wait"]')), [
          `🚦 Alpha:F-001-T01 ${words.owner}`,
          `🚦 Alpha:F-001-T02 ${words.waiting}`,
        ]);
        const next = await evaluate(
          `(() => { const p = document.querySelector('[data-testid="wg-recap-next"]').cloneNode(true); p.querySelectorAll('.bx-sr-only').forEach((s) => s.remove()); return p.textContent.replace(/\\s+/g, ' ').trim(); })()`,
        );
        assert.equal(next, `${words.next} · ${words.day} F-010-T01 waits on the paint.`);
        // The recap comes first: before the panel's details and the record.
        assert.equal(
          await evaluate(
            `!!(document.querySelector('[data-testid="wg-recap"]').compareDocumentPosition(document.querySelector('[data-testid="wg-doc"]')) & Node.DOCUMENT_POSITION_FOLLOWING)`,
          ),
          true,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the recap open');

        // A ref opens its step, whose recap has nothing to wait on and its record no next action.
        await evaluate(`document.querySelector('[data-testid="wg-recap-wait"]').click()`);
        await until(`${text('[data-testid="wg-recap-state"]')} === '${words.available}'`, 10000);
        await until(
          `document.querySelector('[data-testid="wg-doc-body"]')?.textContent.includes('alpha:F-001')`,
          10000,
        );
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-recap-wait"]').length`), 0);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-recap-next"]')`), false);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1600,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

        // The List layout: the one line after a waiting row's title, where it fits; none on a step that waits on nothing.
        await evaluate(`document.querySelector('[data-testid="wg-layout-list"] button').click()`);
        await until(`!!document.querySelector('[data-testid="wg-row-recap"]')`, 10000);
        assert.deepEqual(await evaluate(all('[data-testid="wg-row-recap"]')), [`· ${line}`]);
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
