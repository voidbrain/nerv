// @ts-check
// F-256-T69: invented states put through the page (run `npm run build` first). The fake coordinator index serves each
// state of test/fixtures/shown-states.ts in turn; the Workshop's Your turn tab must say what the data say: its number
// is the owner's steps that can be done today, and its list shows those steps and no available step that waits for a
// later day. CI runs it for each pull request that touches these pages or their data. Neutral invented data.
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
import { STATES } from './fixtures/shown-states.ts';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
const TOOLS = [
  { name: 'waiting_on_me', description: "The owner's turn.", inputSchema: { type: 'object' }, annotations: READ_ONLY },
  { name: 'work_graph', description: 'The dependency graph.', inputSchema: { type: 'object' }, annotations: READ_ONLY },
];
const head = () => ({ version: 1, snapshot: new Date(Date.now() - 60_000).toISOString(), unknown: [] });
const withSource = (n) => ({
  ...n,
  source: {
    repo: n.repo,
    file: 'docs/BACKLOG.md',
    commit: 'abc',
    url: `https://github.com/example/${n.repo}/blob/abc/x`,
  },
});
let current = Object.values(STATES)[0];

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
      const a =
        m.params.name === 'work_graph'
          ? { ...head(), nodes: current.nodes.map(withSource), edges: [] }
          : { ...head(), steps: [] };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

test('every invented state is shown as the data say on the Your turn tab', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-shown-states-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-shown-states-home-'));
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
    setLanguage: async (language) => ({ language }),
    liveIndex: () => readLiveIndex({ home, toolsProcess: () => tools }),
    liveIndexGraph: (q) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q),
  });
  const token = 's'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      const tab = `document.querySelector('nerv-live-index-card [data-testid="li-tab-todo"]')`;
      await until(`!!${tab}`, 30000);
      for (const [name, state] of Object.entries(STATES)) {
        current = state;
        await evaluate(`document.querySelector('[data-testid="ws-refresh"] button').click()`);
        // The tab's number is the owner's steps that can be done today.
        await until(`${tab}.textContent.includes('(${state.yourTurn.length})')`, 30000);
        await evaluate(`${tab}.click()`);
        const view = await evaluate(`document.querySelector('nerv-live-index-card').innerText`);
        for (const n of state.nodes) {
          const shown = view.includes(String(n.title));
          if (state.yourTurn.includes(String(n.id)))
            assert.ok(shown, `${name}: ${n.title} is the owner's turn and must be on the tab`);
          else if (n.state === 'available' && n.notBefore)
            assert.ok(!shown, `${name}: ${n.title} waits for its day and must not be on the tab`);
        }
      }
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
});
