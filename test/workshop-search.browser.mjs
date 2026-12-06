// @ts-check
// F-169-T01: the search box of Work across projects, in Chrome (run `npm run build` first): typing asks the live
// index's search, after a pause, from two characters. F-169-T05 (owner, #1064): the answer filters the Workshop in
// place: only the matching cards and areas stay, the query's words marked on their titles; what the loaded graph has
// no card for is listed under the views with its project icon, area, hours and state; clearing restores the view; the
// page does not jump; scope chips narrow the search; a list of IDs shows those items. Axe clean; phone width.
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

test('the Workshop search filters the views and areas in place', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-search-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-search-home-'));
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
    source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    ...extra,
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01', { state: 'done', title: 'Sand the shed' }),
      step('alpha:F-001-T02', { title: 'Paint the shed' }),
      step('beta:F-010-T01', { title: 'Check the hall lights' }),
    ],
    edges: [],
    repos: [
      { id: 'alpha', emoji: '🪴', label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
      { id: 'gamma', emoji: null, label: 'Gamma' },
    ],
  });
  const area = (repo, title) => ({
    rank: 1,
    ref: `${repo}:core`,
    repo,
    id: 'core',
    title,
    known: true,
    done: 0,
    open: 1,
    hoursLeft: 2,
  });
  const asked = [];
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({
      state: 'ready',
      problems: [],
      areas: [area('alpha', 'Garden core'), area('beta', 'Hall wiring')],
    }),
    liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
    liveIndexSearch: (q, scope) => {
      asked.push(scope && Object.values(scope).some(Boolean) ? [q, scope] : q);
      if (q === 'beta:F-010-T01, alpha:F-001')
        return {
          state: 'ready',
          hits: [
            { ref: 'beta:F-010-T01', kind: 'step', title: 'Check the hall lights', snippet: 'Check the hall lights' },
            { ref: 'alpha:F-001', kind: 'record', title: 'Invented shed record', snippet: 'Invented shed record' },
          ],
          truncated: false,
          skipped: [],
        };
      return {
        state: 'ready',
        hits: [
          {
            ref: 'alpha:F-001',
            kind: 'record',
            title: 'Invented shed record',
            snippet: 'paint the shed',
            area: 'core',
            remainingHours: 2,
            state: 'ready',
          },
          {
            ref: 'gamma:B-004-T01',
            kind: 'step',
            title: 'Paint the gate',
            snippet: 'paint the gate green',
            area: 'gate',
            remainingHours: 1.5,
            state: 'blocked',
          },
        ],
        truncated: true,
        skipped: ['delta'],
      };
    },
  });
  const token = 'p'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = (id) => `document.querySelector('nerv-work-graph [data-node-id="${id}"]')`;
  const outside = `[...document.querySelectorAll('[data-testid="li-search-hit"]')]`;
  const areasText = `document.querySelector('nerv-areas-panel').textContent`;
  const status = `document.querySelector('[data-testid="li-search-status"]').textContent`;
  const graphTop = `document.querySelector('nerv-work-graph').getBoundingClientRect().top`;
  const type = (text) =>
    `(() => { const i = document.querySelector('#li-search-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${card('beta:F-010-T01')} && /Hall wiring/.test(${areasText})`, 30000);
      assert.equal(
        await evaluate(`document.querySelector('#li-search-input').getAttribute('aria-label')`),
        'Search across projects',
      );
      const top = await evaluate(graphTop);

      // One character asks nothing; two ask once, after the pause.
      await evaluate(type('p'));
      await evaluate(type('paint'));
      await until(`/2 found/.test(${status})`, 10000);
      assert.deepEqual(asked, ['paint']);
      assert.match(await evaluate(status), /more results[\s\S]*Not searched: delta/);

      // Only the matching cards and areas stay; the query's word is marked on the card's title.
      await until(`!${card('beta:F-010-T01')} && !!${card('alpha:F-001-T02')}`, 5000);
      assert.equal(await evaluate(`${card('alpha:F-001-T02')}.querySelector('mark')?.textContent`), 'Paint');
      assert.doesNotMatch(await evaluate(areasText), /Hall wiring/);
      assert.match(await evaluate(areasText), /Garden core/);
      assert.equal(await evaluate(graphTop), top, 'the views do not jump while results arrive');

      // What the loaded graph has no card for is listed under the views, with what it is.
      assert.equal(await evaluate(`${outside}.length`), 1);
      const gate = await evaluate(`${outside}[0].textContent.replace(/\\s+/g, ' ').trim()`);
      for (const part of ['Gamma', 'gamma:B-004-T01', 'Step', 'Paint the gate', 'gate', '1.5 h', 'Blocked'])
        assert.ok(gate.includes(part), `${part} in "${gate}"`);
      assert.equal(await evaluate(`${outside}[0].querySelector('.title mark')?.textContent`), 'Paint');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe while searching');

      // A card found keeps opening its task panel.
      await evaluate(`${card('alpha:F-001-T02')}.click()`);
      await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Paint the shed'`, 10000);
      await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

      // Clearing the box restores the view.
      await evaluate(type(''));
      await until(`!!${card('beta:F-010-T01')} && /Hall wiring/.test(${areasText}) && ${outside}.length === 0`, 5000);

      // Scope chips narrow the search: records only, titles only; the last chip of a group stays on. F-169-T11
      // (deliberate): Ideas is a kind chip too.
      for (const k of ['kind-steps', 'kind-areas', 'kind-ideas', 'field-id', 'field-description'])
        await evaluate(`document.querySelector('[data-testid="li-search-${k}"]').click()`);
      assert.equal(
        await evaluate(`document.querySelector('[data-testid="li-search-kind-records"]').getAttribute('aria-pressed')`),
        'true',
      );
      assert.equal(await evaluate(`document.querySelector('[data-testid="li-search-kind-records"]').disabled`), true);
      await evaluate(type('paint'));
      await until(`/2 found/.test(${status})`, 10000);
      assert.deepEqual(asked.at(-1), ['paint', { kinds: ['records'], fields: ['title'] }]);
      for (const k of ['kind-steps', 'kind-areas', 'kind-ideas', 'field-id', 'field-description'])
        await evaluate(`document.querySelector('[data-testid="li-search-${k}"]').click()`);

      // A list of IDs shows each of those items, with no words marked.
      await evaluate(type('beta:F-010-T01, alpha:F-001'));
      await until(`!!${card('beta:F-010-T01')} && !!${card('alpha:F-001-T02')} && ${outside}.length === 0`, 10000);
      assert.equal(await evaluate(`document.querySelectorAll('nerv-work-graph mark').length`), 0);

      // Phone width: the box, the views and the list fit.
      await evaluate(type('paint'));
      await until(`${outside}.length === 1`, 10000);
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
