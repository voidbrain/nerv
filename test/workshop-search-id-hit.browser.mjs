// @ts-check
// B-307: a step ID the index finds reaches the Workshop search's popover, across /api/live-index/search and the page
// (run `npm run build` first): the answer goes through readSearchAnswer as the index sends it, extra fields included.
// An answer with no hit because the index could not read some projects names them, never "No open work has these
// words." (which would claim the projects were searched), and offers no new record. English and Italian; axe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readSearchAnswer, readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// One result row is shorter than the line below the box, which the popup covers in part: axe cannot tell the row's
// background then, though the popup is opaque (--bx-listbox-bg).
const AXE = axeRun('[data-testid="li-search"]', { '.bx-sp-popup': 'opaque popup over the status line' });
const NO_FINDINGS = { violations: [], undecided: [] };
const REPOS = ['bricks', 'nerv'];

for (const [language, words] of /** @type {const} */ ([
  ['en', { none: 'No open work has these words.', rows: ['Steps (1)'], unread: 'Not searched: bricks, nerv' }],
  [
    'it',
    { none: 'Nessun lavoro aperto contiene queste parole.', rows: ['Passi (1)'], unread: 'Non cercati: bricks, nerv' },
  ],
])) {
  test(`a step ID the index finds is listed in the search popover (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-idhit-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-idhit-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, title) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title,
      state: 'available',
      areas: ['library'],
      area: 'library',
      remainingHours: 3,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('bricks:F-029-T11', 'A calendar that shows each item at its start time'),
        step('nerv:F-010-T01', 'Paint the shed'),
      ],
      edges: [],
      repos: [
        { id: 'bricks', emoji: '🧱', label: 'Bricks' },
        { id: 'nerv', emoji: null, label: 'NERV' },
      ],
    });
    // The index's answer as it comes: version, snapshot, freshness per project, the query and the hit.
    const at = '2026-12-10T11:34:55.176Z';
    const answer = (query) => ({
      version: 1,
      snapshot: at,
      updated: REPOS.map((repo) => ({ repo, at, error: null })),
      unknown: [],
      query,
      hits: /F-029/.test(query)
        ? [
            {
              ref: 'bricks:F-029-T11',
              kind: 'step',
              title: 'A calendar that shows each item at its start time',
              snippet: 'A calendar that shows each item at its start time',
              area: 'library',
              remainingHours: 3,
              state: 'ready',
            },
          ]
        : [],
      truncated: false,
      // An index that could not read the projects' clones answers a text search with every project skipped.
      skipped: /lantern/.test(query) ? REPOS : [],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexSearch: async (q) => {
        return { state: 'ready', ...readSearchAnswer(answer(String(q))) };
      },
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const input = `document.querySelector('[data-testid="li-search"] input[role="combobox"]')`;
    // Typed one key at a time, as the owner types.
    const typeKeys = async (evaluate, text) => {
      for (let i = 1; i <= text.length; i++)
        await evaluate(
          `(() => { const i = ${input}; i.focus(); i.value = ${JSON.stringify(text.slice(0, i))}; i.dispatchEvent(new Event('input')); })()`,
        );
    };
    const options = `[...document.querySelectorAll('[data-testid="li-search"] [role="option"]')].map((o) => o.textContent.trim())`;
    const rows = `[...document.querySelectorAll('[data-testid="li-search"] .bx-listbox-group-heading')].map((h) => h.textContent.trim())`;
    const empty = `(document.querySelector('[data-testid="li-search"] .bx-sp-empty')?.textContent.trim() ?? '')`;
    const status = `document.querySelector('[data-testid="li-search-status"]').textContent.trim()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(
          `!!document.querySelector('nerv-work-graph [data-node-id="bricks:F-029-T11"]') && !!${input}`,
          30000,
        );

        await typeKeys(evaluate, 'F-029-T11');
        // Wait for an answer of either kind: rows, or the words that say none.
        await until(
          `${rows}.length > 0 || ${empty} === ${JSON.stringify(words.none)} || ${status}.includes(${JSON.stringify(words.none)})`,
          10000,
        );
        assert.notEqual(await evaluate(empty), words.none, 'the popover does not say no open work');
        assert.deepEqual(await evaluate(rows), words.rows);
        assert.ok(
          (await evaluate(options)).some((o) => o.includes('bricks:F-029-T11')),
          'the hit is a row of the popover',
        );
        assert.ok(!(await evaluate(status)).includes(words.none), 'the status does not say no open work');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the hit listed');

        // Every project unread: the box names them instead of saying no open work, and offers no new record.
        await typeKeys(evaluate, 'lantern');
        await until(`${status} !== '' && !${rows}.length && ${empty} !== ''`, 10000);
        await until(`!/…/.test(${status})`, 10000);
        assert.equal(await evaluate(status), words.unread);
        assert.equal(await evaluate(empty), words.unread);
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="li-new-record"]')`),
          false,
          'no new record',
        );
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
