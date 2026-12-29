// @ts-check
// The live index card end to end in Chrome (run `npm run build` first): a fake coordinator index (streamable HTTP MCP)
// read by the real tools process through read grants in config.json, served by makeServer at /api/live-index, shown
// by the built card on /full. F-164-T23: the card opens on the Workshop; the owner's steps are its List view (from
// work_graph); the snapshot's age, a project the index cannot read, both voices, Italian, axe, phone width, and the
// index stopped. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndex, readLiveIndexGraph } from '../src/runtime-tools.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
// At phone width the Your turn list scrolls inside its view and axe cannot place the session day's background there
// ("partially obscured"); the same text is measured at every desktop width and theme above.
const AXE_PHONE = axeRun('nerv-live-index-card', {
  '[data-testid="wg-turn-session"] time': 'measured at desktop widths',
});
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
const TOOLS = [
  { name: 'waiting_on_me', description: "The owner's turn.", inputSchema: { type: 'object' }, annotations: READ_ONLY },
  { name: 'work_graph', description: 'The dependency graph.', inputSchema: { type: 'object' }, annotations: READ_ONLY },
];
const src = (repo) => ({
  repo,
  file: 'docs/BACKLOG.md',
  commit: 'abc',
  url: `https://github.com/example/${repo}/blob/abc/docs/BACKLOG.md`,
});
const SNAPSHOT = new Date(Date.now() - 12 * 60_000).toISOString();
const head = { version: 1, snapshot: SNAPSHOT, unknown: [{ repo: 'gamma', message: 'no BACKLOG.md' }] };
const owner = (repo, id, title, ownerKind, ownerHours) => ({
  id: `${repo}:${id}`,
  repo,
  stepId: id,
  parent: id.slice(0, 5),
  kind: 'step',
  title,
  state: 'available',
  areas: ['core'],
  area: 'core',
  remainingHours: ownerHours,
  ownerKind,
  ownerHours,
  dependsOn: [],
  source: src(repo),
});
const answers = {
  waiting_on_me: { ...head, steps: [] },
  work_graph: {
    ...head,
    nodes: [
      owner('alpha', 'F-001-T02', 'Choose the paint colour', 'decision', 1),
      owner('beta', 'F-002-T03', 'Water the garden', 'procedure', 0.5),
    ],
    edges: [],
  },
};

function fakeIndex() {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: TOOLS });
      const a = answers[m.params.name];
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}
/** What a row reads as laid out (separate grid cells keep a space between them). */
const shown = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.innerText.replace(/\\s+/g, ' ').trim()`;
const text = (sel) => `document.querySelector('nerv-live-index-card ${sel}')?.textContent.replace(/\\s+/g, ' ').trim()`;

test(
  "the live index card opens on the Workshop, lists the owner's steps, in both voices, and says when the index is gone",
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-live-index-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-live-index-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const index = /** @type {import('node:http').Server} */ (await fakeIndex());
    const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (index.address()).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: TOOLS.map((t) => ({
            server: 'coordinator',
            tool: t.name,
            effect: 'read',
            eva: '00',
            fingerprint: fingerprint(t),
          })),
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:'), {
      // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
      setLanguage: async (language) => ({ language }),
      // B-610: the header's answer comes a second after the steps', as it can on a busy machine.
      liveIndex: async () => {
        await new Promise((done) => setTimeout(done, 1000));
        return readLiveIndex({ home, toolsProcess: () => tools });
      },
      liveIndexGraph: (q) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q),
    });
    const token = 'l'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const rows = `document.querySelectorAll('nerv-live-index-card [data-testid="wg-list-row"]').length`;
        // F-164-T52: the owner's steps are the Your turn tab (they were the Workshop's List view).
        await until(`!!document.querySelector('nerv-live-index-card [data-testid="li-tab-todo"]')`, 30000);
        await evaluate(`document.querySelector('nerv-live-index-card [data-testid="li-tab-todo"]').click()`);
        await until(`${rows} === 2`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');

        // Plain voice: the snapshot's age, the index screen, the unreadable project, the owner's steps in the List.
        assert.equal(await evaluate(text('h2')), 'Work across projects');
        // F-169-T10 (deliberate): on the Workshop page the snapshot line and Refresh sit in the page header.
        // B-610: its data is an answer of its own; the steps can be drawn before it.
        await until(
          `['ws-age', 'ws-screen'].every((id) => document.querySelector('[data-testid="' + id + '"]'))`,
          30000,
        );
        assert.match(
          await evaluate(
            `[...document.querySelector('.ws-status').childNodes].filter((n) => !n.matches?.('bx-icon-button')).map((n) => n.textContent).join(' ').replace(/\\s+/g, ' ').trim()`,
          ),
          /^Snapshot: 1[23] min · Index screen$/,
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="ws-refresh"] button').getAttribute('aria-label')`),
          'Refresh',
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="ws-screen"]').href`),
          url.replace(/mcp$/, ''),
        );
        assert.match(
          await evaluate(text('[data-testid="wg-unknown"]')),
          /^Projects not readable: their work is unknown, not none: gamma \(no BACKLOG\.md\)$/,
        );
        assert.match(await evaluate(shown('[data-testid="wg-list-row"]')), /Decide.*Choose the paint colour/);

        // Eva voice, then Italian.
        await choose(evaluate, SELECT.theme, 'eva');
        assert.equal(await evaluate(text('h2')), 'Central Dogma · work index');
        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} · ${mode}`);
          }
        await choose(evaluate, SELECT.lang, 'it');
        await choose(evaluate, SELECT.theme, 'simple');
        assert.equal(await evaluate(text('h2')), 'Lavoro tra i progetti');
        assert.match(await evaluate(shown('[data-testid="wg-list-row"]')), /Da decidere.*Choose the paint colour/);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 320'),
          true,
          'no horizontal scroll at 320 px',
        );
        assert.deepEqual(await evaluate(AXE_PHONE), NO_FINDINGS, 'axe at phone width');

        // The index stops: never "nothing waits". F-196-T02 (deliberate): Refresh keeps the owner's steps from the last
        // good index and one line says how old it is and why, where the list used to go.
        const before = await evaluate(rows);
        await new Promise((done) => {
          index.close(done);
          index.closeAllConnections();
        });
        await evaluate(`document.querySelector('[data-testid="ws-refresh"] button').click()`);
        await until(`!!document.querySelector('[data-testid="li-stale"]')`, 30000);
        assert.match(
          await evaluate(shown('[data-testid="li-stale"]')),
          /^Mostro l’indice delle \d{2}:\d{2} \(\d+ min fa\): il Coordinator non si raggiunge \(.*unreachable.*\)\. Riprovo\.$/,
        );
        assert.equal(await evaluate(rows), before, 'the list stays');
        assert.equal(await evaluate(`!!document.querySelector('nerv-live-index-card .wg-empty')`), false);
        // Still at phone width, with the list kept: the phone's accepted session days, as above.
        assert.deepEqual(await evaluate(AXE_PHONE), NO_FINDINGS, 'axe with the index gone');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      index.close();
      index.closeAllConnections();
      await tools.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
