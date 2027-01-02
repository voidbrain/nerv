// @ts-check
// F-169-T11 (owner 2026-12-05: searching "fixed wing" did not find the fixed-wing idea in 🚦 Coordinator): the scope
// chips gain Ideas after Areas; an idea hit (coordinator:F-036-T03) is listed under the views with its project icon,
// title, matching line and the records it names, and opens the idea file; ideas do not filter the steps views.
// Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

for (const [language, words] of /** @type {const} */ ([
  ['en', { chips: ['Records', 'Steps', 'Areas', 'Ideas'], idea: 'Idea', names: 'Names', open: 'Open the idea' }],
  ['it', { chips: ['Record', 'Passi', 'Aree', 'Idee'], idea: 'Idea', names: 'Cita', open: 'Apri l’idea' }],
])) {
  test(`search: an Ideas chip, and an idea hit that opens the idea (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-ideas-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-ideas-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Paint the shed',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 2,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🪴', label: 'Alpha' },
        { id: 'gamma', emoji: '🚦', label: 'Gamma' },
      ],
    });
    /** @type {unknown[]} */
    const asked = [];
    /** @type {string[]} */
    const docs = [];
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexSearch: (q, scope) => {
        asked.push(scope?.kinds ?? null);
        return {
          state: 'ready',
          hits: [
            {
              ref: 'gamma:ideas/solar-glider.md',
              kind: 'idea',
              title: 'Invented solar glider',
              snippet: 'A sailplane that rides on sunlight.',
              records: ['F-027-T02', 'beta:F-020'],
              area: null,
              remainingHours: null,
              state: null,
            },
          ],
          truncated: false,
          skipped: [],
        };
      },
      workshopDoc: (repo, file) => {
        docs.push(`${repo} ${file}`);
        return { state: 'ready', html: '<h1>Invented solar glider</h1><p>A sailplane that rides on sunlight.</p>' };
      },
    });
    const token = 'i'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const hit = `document.querySelector('[data-testid="li-search-hit"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('nerv-work-graph [data-node-id="alpha:F-001-T01"]')`, 30000);

        // The kind chips, Ideas after Areas.
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid^="li-search-kind-"]')].map((c) => c.textContent.trim())`,
          ),
          words.chips,
        );
        await evaluate(
          `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = 'sailplane'; i.dispatchEvent(new Event('input')); })()`,
        );
        await until(`!!${hit}`, 10000);
        const text = await evaluate(`${hit}.textContent.replace(/\\s+/g, ' ').trim()`);
        for (const part of [
          '🚦',
          'Gamma',
          words.idea,
          'Invented solar glider',
          'A sailplane',
          words.names,
          'F-027-T02',
        ])
          assert.ok(text.includes(part), `${part} in "${text}"`);
        // Ideas have no card: the steps view keeps its cards.
        assert.equal(
          await evaluate(`!!document.querySelector('nerv-work-graph [data-node-id="alpha:F-001-T01"]')`),
          true,
        );

        // Open the idea: the file read from its project, in a dialog.
        await evaluate(`${hit}.querySelector('[data-testid="li-search-open-idea"] button').click()`);
        await until(
          `/rides on sunlight/.test(document.querySelector('[data-testid="li-search-idea"]')?.textContent ?? '')`,
          10000,
        );
        assert.deepEqual(docs, ['gamma docs/ideas/solar-glider.md']);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="li-search-open-idea"]').textContent.trim()`),
          words.open,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('bx-dialog')), NO_FINDINGS, 'axe on the idea');
        await evaluate(`document.querySelector('[data-testid="li-search-idea-close"] button').click()`);

        // The chip takes ideas out of the search.
        await evaluate(`document.querySelector('[data-testid="li-search-kind-ideas"] button').click()`);
        await until(
          `document.querySelector('[data-testid="li-search-kind-ideas"] button').getAttribute('aria-pressed') === 'false'`,
          5000,
        );
        for (let i = 0; i < 50 && !(asked.at(-1) && !(/** @type {string[]} */ (asked.at(-1)).includes('ideas'))); i++)
          await new Promise((r) => setTimeout(r, 100));
        assert.deepEqual(asked.at(-1), ['records', 'steps', 'areas']);
        await closeSearch(evaluate, until);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe');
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
