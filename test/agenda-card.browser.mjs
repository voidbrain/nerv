// @ts-check
// F-171-T02: the agenda of the day on /full, in Chrome (run `npm run build` first): the four sections (the owner's
// to-dos with their text to paste, done today with the PRs merged, in progress, next per project), projects named as
// the index names them, and each step opens in the Workshop's task panel. Italian and English; axe; phone width.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { buildAgenda } from '../src/agenda.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-agenda-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const DAY = '2026-12-06';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      title: 'Today',
      todo: 'Your to-dos',
      done: 'Done today',
      progress: 'In progress',
      next: 'Next, per project',
      merged: 'PRs merged: 3',
      closed: 'closed',
      pr: 'PR #7 open',
    },
  ],
  [
    'it',
    {
      title: 'Oggi',
      todo: 'Da fare per te',
      done: 'Fatto oggi',
      progress: 'In corso',
      next: 'Prossimi, per progetto',
      merged: 'PR unite: 3',
      closed: 'chiuso',
      pr: 'PR #7 aperta',
    },
  ],
])) {
  test(
    `the agenda of the day shows four sections and opens a step in the task panel (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-agenda-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-agenda-home-'));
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
        remainingHours: 1,
        dependsOn: [],
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', { placement: 1, ownerKind: 'procedure', ownerHours: 0.25 }),
          step('alpha:F-001-T02', { placement: 2, prs: [{ number: 7, state: 'open', ci: 'pending' }] }),
          step('alpha:F-001-T03', { placement: 3, state: 'done', status: 'closed', closedOn: DAY }),
          step('beta:F-010-T01', { placement: 4 }),
        ],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const agenda = buildAgenda({ day: DAY, nodes: graph.nodes, merged: [{ repo: 'alpha', count: 3 }], jobs: [] });
      agenda.todo[0].paste = ['nerv open full'];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        agenda: () => ({ state: 'ready', agenda, repos: graph.repos, snapshot, commands: [] }),
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const text = (sel) => `(document.querySelector('${sel}')?.innerText ?? '').replace(/\\s+/g, ' ').trim()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="ag-todo"]')`, 30000);
          assert.deepEqual(
            await evaluate(`[...document.querySelectorAll('nerv-agenda-card h3')].map((h) => h.textContent.trim())`),
            [words.todo, words.done, words.progress, words.next],
          );
          assert.match(await evaluate(text('nerv-agenda-card h2')), new RegExp(`^${words.title}$`, 'i'));
          const todo = await evaluate(text('[data-testid="ag-todo"] li'));
          assert.match(todo, /^🚦 Alpha:F-001-T01 · Invented F-001-T01 0.25 h/);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="ag-paste"] bx-copy-block code')].map((c) => c.textContent)`,
            ),
            ['nerv open full'],
          );
          // F-207-T01: the copy button puts exactly the block's text on the clipboard.
          await evaluate(
            `window.__copied = []; navigator.clipboard.writeText = (t) => { window.__copied.push(t); return Promise.resolve(); }`,
          );
          await evaluate(`document.querySelector('[data-testid="ag-paste"] bx-copy-block button').click()`);
          assert.deepEqual(await evaluate('window.__copied'), ['nerv open full']);
          const done = await evaluate(text('[data-testid="ag-done"]'));
          assert.ok(done.includes(`🚦 Alpha:F-001-T03 · Invented F-001-T03 1 h ${words.closed}`), done);
          assert.ok(done.includes(`🚦 Alpha ${words.merged}`), done);
          assert.ok((await evaluate(text('[data-testid="ag-progress"]'))).includes(words.pr));
          assert.ok((await evaluate(text('[data-testid="ag-next"]'))).includes('Beta:F-010-T01 · Invented F-010-T01'));
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the agenda');

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');

          // A step opens in the Workshop's task panel.
          await evaluate(`document.querySelector('[data-testid="ag-next"] [data-testid="ag-step"]').click()`);
          await until(
            `location.pathname === '/workshop' && !!document.querySelector('[data-testid="wg-detail"]')`,
            30000,
          );
          assert.equal(await evaluate(text('#wg-panel-title')), 'Invented F-010-T01');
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
