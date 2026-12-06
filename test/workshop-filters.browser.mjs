// @ts-check
// F-164-T62: the Workshop's Project, Lane, Area and Goal filters are type-to-search comboboxes, in Chrome (run
// `npm run build` first): typing a description (a project's label, an area's scope, a goal's title) finds the option,
// and picking it filters the graph. Italian and English; axe clean; phone width. Neutral invented data.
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
/** Waits for a condition on the server side, up to 5 s. */
async function waitFor(/** @type {() => boolean} */ ok, /** @type {string} */ what) {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(ok(), what);
}

for (const [language, words] of /** @type {const} */ ([
  ['en', { project: 'Project' }],
  ['it', { project: 'Progetto' }],
])) {
  test(`the Workshop filters find an option by its description (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-filters-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-filters-home-'));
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
        step('alpha:F-001-T01', { title: 'Paint the invented fence' }),
        step('alpha:F-002-T01', { areas: ['docs'], area: 'docs' }),
        step('beta:F-010-T01'),
      ],
      edges: [],
      facets: { repos: ['alpha', 'beta'], lanes: ['agent'], areas: ['core', 'docs'] },
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Bravo' },
      ],
    });
    /** @type {Record<string, string>[]} */
    const asked = [];
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: (/** @type {Record<string, string>} */ q) => {
        asked.push({ ...q });
        return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
      },
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:core',
            repo: 'alpha',
            id: 'core',
            title: 'Engine room',
            known: true,
            done: 0,
            open: 1,
            hoursLeft: 2,
          },
          {
            rank: 2,
            ref: 'alpha:docs',
            repo: 'alpha',
            id: 'docs',
            title: 'Guides',
            known: true,
            done: 0,
            open: 1,
            hoursLeft: 2,
          },
        ],
      }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const box = (name) => `document.querySelector('[data-testid="wg-filter-${name}"] input[role="combobox"]')`;
    const type = (name, text) =>
      `(() => { const i = ${box(name)}; i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`;
    const options = `[...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.replace(/\\s+/g, ' ').trim())`;
    const pick = (text) =>
      `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes(${JSON.stringify(text)})).click()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${box('repo')} && !!${box('lane')} && !!${box('area')} && !!${box('goal')}`, 30000);
        // F-169-T10 (deliberate): the filter is named by its placeholder and accessible label, no label line.
        assert.equal(await evaluate(`${box('repo')}.getAttribute('aria-label')`), words.project);

        // A project by its label, an area by its scope, a goal by its title.
        await evaluate(type('repo', 'Bravo'));
        await until(`${options}.length === 1`, 5000);
        assert.match((await evaluate(options))[0], /^beta/);
        await evaluate(pick('beta'));
        await until(`${box('repo')}.value === 'beta'`, 5000);
        await waitFor(() => asked.at(-1)?.repo === 'beta', 'the graph is read for beta');
        await evaluate(type('repo', ''));
        await evaluate(`${box('repo')}.blur()`);

        await evaluate(type('area', 'Guides'));
        await until(`${options}.length === 1`, 5000);
        assert.match((await evaluate(options))[0], /^Guides/);
        await evaluate(`${box('area')}.blur()`);

        await evaluate(type('goal', 'fence'));
        await until(`${options}.length === 1`, 5000);
        await evaluate(pick('alpha:F-001-T01'));
        await until(`${box('goal')}.value === 'alpha:F-001-T01'`, 5000);
        await waitFor(() => asked.at(-1)?.target === 'alpha:F-001-T01', 'the graph is read for the goal');

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the filters');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= window.innerWidth + 1`, 10000);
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

// B-234 (owner 2026-12-05, a screenshot of the open Area filter: "issues on rich ui selects"): in every filter menu the
// names read in the body colour (they had Bricks' default text colour, too dark on the panel: axe failed) and an area
// option shows the area's name (its ID only when the areas list has none). The rows that shrink and overlap when the
// menu scrolls, and the description on its own line, are Bricks' listbox (bricks:B-006-T01 in Bricks 0.11.0, adopted in
// B-234-T02: option rows never overlap and each description starts under its name, at 1280 and 390 px).
test('the Workshop filter menus: names in the body colour, area names', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-filters-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-filters-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = ['adoption', 'alerts', 'app', 'backlog', 'charts', 'core', 'docs', 'fleet', 'gates', 'hooks', 'nameless'];
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((area, i) => ({
      id: `alpha:F-0${10 + i}-T01`,
      repo: 'alpha',
      stepId: `F-0${10 + i}-T01`,
      parent: `F-0${10 + i}`,
      kind: 'step',
      title: `Invented step about ${area} with a title long enough to wrap in a narrow menu`,
      state: 'available',
      areas: [area],
      area,
      remainingHours: 1,
      dependsOn: [],
    })),
    edges: [],
    facets: { repos: ['alpha', 'beta'], lanes: ['agent'], areas: ids },
    repos: [
      { id: 'alpha', emoji: '🚦', label: 'Alpha with a rather long invented project label' },
      { id: 'beta', emoji: null, label: 'Bravo' },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({
      state: 'ready',
      problems: [],
      areas: ids
        .filter((id) => id !== 'nameless')
        .map((id, i) => ({
          rank: i + 1,
          ref: `alpha:${id}`,
          repo: 'alpha',
          id,
          title: `Invented ${id} area, named in words that need a second line here`,
          known: true,
          done: 0,
          open: 1,
          hoursLeft: 1,
        })),
    }),
  });
  const token = 't'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const box = (name) => `document.querySelector('[data-testid="wg-filter-${name}"] input[role="combobox"]')`;
  const open = (name) =>
    `(() => { const i = ${box(name)}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`;
  // Each option: its name and whether it reads in the body colour.
  const menu = (name) => `(() => {
    const opts = [...document.querySelectorAll('[data-testid="wg-filter-${name}"] [role="option"]')];
    const text = getComputedStyle(document.querySelector('nerv-live-index-card')).getPropertyValue('--text').trim();
    const probe = document.createElement('span');
    probe.style.color = text;
    document.body.append(probe);
    const textColour = getComputedStyle(probe).color;
    probe.remove();
    return opts.map((o) => {
      const label = o.querySelector('.label');
      const r = o.getBoundingClientRect();
      const description = o.querySelector('.description')?.getBoundingClientRect();
      return {
        name: label.textContent.trim(),
        body: getComputedStyle(label).color === textColour,
        top: r.top,
        bottom: r.bottom,
        below: !description || description.top >= label.getBoundingClientRect().bottom - 1,
        described: !!description,
      };
    });
  })()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!${box('area')}`, 30000);
      for (const width of [1280, 390]) {
        if (width === 390)
          await page('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true });
        for (const name of ['repo', 'area', 'goal']) {
          await evaluate(open(name));
          await until(
            `document.querySelectorAll('[data-testid="wg-filter-${name}"] [role="option"]').length > 2`,
            5000,
          );
          const rows = await evaluate(menu(name));
          for (const [i, r] of rows.entries()) {
            assert.equal(r.body, true, `${name} option ${r.name} at ${width} px reads in the body colour`);
            // B-234-T02: rows never overlap, and a description starts on the line under its name.
            assert.equal(r.below, true, `${name} option ${r.name} at ${width} px has its description under its name`);
            if (i)
              assert.ok(
                r.top >= rows[i - 1].bottom - 1,
                `${name} option ${r.name} at ${width} px overlaps the one above`,
              );
          }
          // Area options carry no description (their name is the area's title).
          if (name !== 'area')
            assert.ok(
              rows.some((r) => r.described),
              `${name} menu at ${width} px shows descriptions`,
            );
          if (name === 'area') {
            assert.equal(rows[1].name, 'Invented adoption area, named in words that need a second line here');
            assert.equal(rows.at(-1).name, 'nameless');
          }
          await evaluate(AXE_SOURCE);
          // The open menu covers the page under it, so axe reads the menu itself; nothing is accepted.
          assert.deepEqual(
            await evaluate(axeRun(`[data-testid="wg-filter-${name}"] [role="listbox"]`)),
            NO_FINDINGS,
            `axe on the ${name} menu at ${width} px`,
          );
          await evaluate(`${box(name)}.blur()`);
        }
      }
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
