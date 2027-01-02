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
import { browser, closeSearch } from './fixtures/browser.mjs';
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
    `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${card('beta:F-010-T01')} && /Hall wiring/.test(${areasText})`, 30000);
      assert.equal(
        await evaluate(
          `document.querySelector('[data-testid="li-search"] input[role="combobox"]').getAttribute('aria-label')`,
        ),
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
      assert.equal(
        await evaluate(`${outside}[0].querySelector('bx-step-card .bx-sc-title mark')?.textContent`),
        'Paint',
      );
      await evaluate(AXE_SOURCE);
      await closeSearch(evaluate, until);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe while searching');

      // A card found keeps opening its task panel.
      await evaluate(`${card('alpha:F-001-T02')}.click()`);
      await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Paint the shed'`, 10000);
      await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

      // Clearing the box restores the view.
      await evaluate(type(''));
      await until(`!!${card('beta:F-010-T01')} && /Hall wiring/.test(${areasText}) && ${outside}.length === 0`, 5000);

      // Scope chips narrow the search: records only; the last chip of a group stays on. F-169-T11 (deliberate):
      // Ideas is a kind chip too. F-169-T14 (deliberate): the field chips moved into the popover, as toggles.
      for (const k of ['kind-steps', 'kind-areas', 'kind-ideas'])
        await evaluate(`document.querySelector('[data-testid="li-search-${k}"] button').click()`);
      assert.equal(
        await evaluate(
          `document.querySelector('[data-testid="li-search-kind-records"] button').getAttribute('aria-pressed')`,
        ),
        'true',
      );
      assert.equal(
        await evaluate(`document.querySelector('[data-testid="li-search-kind-records"] button').disabled`),
        true,
      );
      const field = (label) =>
        `[...document.querySelectorAll('[data-testid="li-search"] [role="group"][aria-label="Search in"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
      await evaluate(type('paint'));
      await until(`!!${field('ID')}`, 10000);
      for (const f of ['ID', 'Description']) await evaluate(`${field(f)}.click()`);
      assert.equal(await evaluate(`${field('Title')}.getAttribute('aria-pressed')`), 'true');
      for (let i = 0; i < 50 && JSON.stringify(asked.at(-1)).indexOf('"fields":["title"]') < 0; i++)
        await new Promise((done) => setTimeout(done, 100));
      assert.deepEqual(asked.at(-1), ['paint', { kinds: ['records'], fields: ['title'] }]);
      // The last field stays on.
      await evaluate(`${field('Title')}.click()`);
      assert.equal(await evaluate(`${field('Title')}.getAttribute('aria-pressed')`), 'true');
      for (const f of ['ID', 'Description']) await evaluate(`${field(f)}.click()`);
      for (const k of ['kind-steps', 'kind-areas', 'kind-ideas'])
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
      await closeSearch(evaluate, until);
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

test(
  'Workshop search status, outside-graph layout, card move buttons, and zoom steps',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-wgbugs-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-wgbugs-home-'));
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
        step('alpha:F-001-T01', {
          title: 'First invented step with long time line',
          earliestStart: 16.5,
          earliestStartAtLeast: true,
          slack: 120.25,
        }),
        step('alpha:F-001-T02', { title: 'Second invented step' }),
        step('alpha:F-001-T03', { title: 'Third invented step' }),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🪴', label: 'Alpha' },
        { id: 'gamma', emoji: '🧪', label: 'Gamma' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:core',
            repo: 'alpha',
            id: 'core',
            title: 'Core',
            known: true,
            done: 0,
            open: 3,
            hoursLeft: 6,
          },
        ],
      }),
      liveIndexOrder: () => ({ state: 'ready', order: ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'] }),
      liveIndexSearch: () => ({
        state: 'ready',
        hits: [
          {
            ref: 'alpha:F-001',
            kind: 'record',
            title: 'Alpha record',
            snippet: 'record match',
            area: 'core',
            remainingHours: 6,
            state: 'ready',
          },
          {
            ref: 'gamma:B-009-T01',
            kind: 'step',
            title: 'Outside hit',
            snippet: 'outside match',
            area: 'misc',
            remainingHours: 1,
            state: 'ready',
          },
        ],
        truncated: false,
        skipped: [],
      }),
    });
    const token = 'z'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`document.querySelectorAll('nerv-work-graph .wg-node-box').length === 3`, 30000);

        // B-247: move buttons stay above hovered card (z-index) and never overlap the card's time line.
        const moveCheck = await evaluate(`(() => {
        const card = document.querySelector('nerv-work-graph .wg-node-box[data-node-id="alpha:F-001-T01"]');
        const move = document.querySelector('nerv-work-graph [data-testid="wg-move"]');
        const times = card.querySelector('.wg-slack').getBoundingClientRect();
        const mr = move.getBoundingClientRect();
        const overlap = !(mr.right <= times.left || mr.left >= times.right || mr.bottom <= times.top || mr.top >= times.bottom);
        const moveZ = Number(getComputedStyle(move).zIndex) || 0;
        card.focus();
        const focusZ = Number(getComputedStyle(card).zIndex) || 0;
        return { overlap, moveZ, focusZ };
      })()`);
        assert.equal(
          moveCheck.overlap,
          false,
          `move buttons must not overlap card time line (${JSON.stringify(moveCheck)})`,
        );
        assert.ok(
          moveCheck.moveZ > moveCheck.focusZ,
          `move buttons z-index (${moveCheck.moveZ}) must stay above focused/hovered card (${moveCheck.focusZ})`,
        );

        // B-251: zoom steps stay clean and return to normal size exactly (F-205-T03: the − and + keys, no percent
        // buttons any more; requirement changed by the owner 2026-12-11).
        const zoomKey = (k) =>
          `(() => { const c = document.querySelector('.wg-node[data-node-id]'); c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); })()`;
        const zoomScale = `document.querySelector('[data-testid="wg-stage"]').style.transform`;
        const seenOut = [];
        for (let i = 0; i < 3; i++) {
          await evaluate(zoomKey('-'));
          seenOut.push(await evaluate(zoomScale));
        }
        assert.deepEqual(seenOut, ['scale(0.8)', 'scale(0.64)', 'scale(0.512)'], `clean zoom out steps (${seenOut})`);
        const seenIn = [];
        for (let i = 0; i < 3; i++) {
          await evaluate(zoomKey('+'));
          seenIn.push(await evaluate(zoomScale));
        }
        assert.equal(seenIn.at(-1), 'scale(1)', `zoom in returns cleanly to normal size (${seenIn.join(', ')})`);

        // B-249 & B-250: search status explains expanded steps and outside hits never overlap left sidebar.
        await evaluate(`(() => {
        const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]');
        i.value = 'alpha';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
        await until(`document.querySelectorAll('[data-testid="li-search-hit"]').length === 1`, 10000);
        const statusText = await evaluate(
          `document.querySelector('[data-testid="li-search-status"]').textContent.replace(/\\s+/g, ' ').trim()`,
        );
        assert.match(statusText, /2 found.*3 steps/i, `search status explains expanded steps (${statusText})`);
        const layout = await evaluate(`(() => {
        const side = document.querySelector('.wg-side').getBoundingClientRect();
        const out = document.querySelector('[data-testid="li-search-outside"]').getBoundingClientRect();
        return { sideRight: Math.round(side.right), outLeft: Math.round(out.left) };
      })()`);
        assert.ok(
          layout.outLeft >= layout.sideRight - 1,
          `outside hits (${layout.outLeft}) must not overlap left sidebar (${layout.sideRight})`,
        );

        await evaluate(AXE_SOURCE);
        await closeSearch(evaluate, until);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe clean');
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
