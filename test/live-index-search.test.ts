// F-169-T01: the Work across projects search reads the coordinator's `search` read tool (coordinator:F-036):
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/search -> hits.
// Neutral invented data.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndexSearch } from '../src/runtime-tools.ts';
import { orderHits, readSearchAnswer } from '../src/live-index.ts';

const TOOL = {
  name: 'search',
  description: 'Text search over open records and steps.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'integer' } },
    required: ['query'],
  },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const HITS = [
  { ref: 'beta:F-002', kind: 'record', title: 'Invented <b>paint</b> record', snippet: 'paint the shed' },
  { ref: 'gamma:B-001-T01', kind: 'step', title: 'Invented step', snippet: 'Vernice per il capanno' },
];

function fakeIndex(): Promise<Server> {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result: unknown) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: [TOOL] });
      const query = String(m.params.arguments?.query);
      const hits = HITS.filter((h) => (h.title + h.snippet).toLowerCase().includes(query.toLowerCase()));
      const a = { version: 1, snapshot: new Date().toISOString(), query, hits, truncated: false, skipped: ['delta'] };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-169-T01 search answers are read only in the contract shape', () => {
  it('reads hits and refuses malformed answers', () => {
    assert.deepEqual(readSearchAnswer({ version: 1, query: 'x', hits: HITS, truncated: true, skipped: ['delta'] }), {
      hits: HITS,
      truncated: true,
      skipped: ['delta'],
    });
    for (const bad of [
      null,
      {},
      { version: 1, hits: 'no', truncated: false, skipped: [] },
      { version: 1, hits: [{ ref: '../x', kind: 'record', title: '', snippet: '' }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ref: 'a:F-001', kind: 'other', title: '', snippet: '' }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ref: 'a:F-001', kind: 'step', title: 3, snippet: '' }], truncated: false, skipped: [] },
    ])
      assert.throws(() => readSearchAnswer(bad), Error);
  });
});

describe('F-169-T01 the join: the search box reads every repository through search', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-search-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as import('node:net').AddressInfo).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: granted
            ? [{ server: 'coordinator', tool: 'search', effect: 'read', eva: '00', fingerprint: fingerprint(TOOL) }]
            : [],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexSearch: (q: unknown) => readLiveIndexSearch({ home, toolsProcess: () => tools }, q),
    });
    const token = 's'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/live-index/search?${query}`, {
        headers: { authorization: 'Bearer ' + token },
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    const close = async () => {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      await new Promise<void>((done) => {
        index.close(() => done());
        index.closeAllConnections();
      });
      await tools.close();
      store.close();
    };
    return { get, close };
  }

  it('answers hits from every repository, in Italian too, and refuses a bad query', async () => {
    const { get, close } = await setup(true);
    try {
      const en = await get('q=paint');
      assert.equal(en.status, 200);
      assert.equal(en.data.state, 'ready');
      assert.deepEqual(
        (en.data.hits as { ref: string }[]).map((h) => h.ref),
        ['beta:F-002'],
      );
      assert.deepEqual(en.data.skipped, ['delta']);
      const it = await get('q=' + encodeURIComponent('vernice'));
      assert.deepEqual(
        (it.data.hits as { ref: string }[]).map((h) => h.ref),
        ['gamma:B-001-T01'],
      );
      assert.equal((await get('q=x')).status, 400);
      assert.equal((await get('q=paint&x=1')).status, 400);
    } finally {
      await close();
    }
  });

  it('says how to grant the tool when NERV may not search yet', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get('q=paint');
      assert.equal(r.data.state, 'missing');
      assert.match(String(r.data.reason), /nerv tools grant coordinator\/search/);
    } finally {
      await close();
    }
  });
});

describe('F-169-T01 results come in queue order', () => {
  it('places a step by its rank and a record by its first ranked step; unranked last, by ref', () => {
    const hit = (ref: string) =>
      ({ ref, kind: ref.includes('-T') ? 'step' : 'record', title: '', snippet: '' }) as const;
    const order = ['beta:F-002-T01', 'alpha:F-001-T02', 'alpha:F-001-T01'];
    assert.deepEqual(
      orderHits([hit('gamma:B-001'), hit('alpha:F-001'), hit('beta:F-002-T01'), hit('alpha:B-009')], order).map(
        (h) => h.ref,
      ),
      ['beta:F-002-T01', 'alpha:F-001', 'alpha:B-009', 'gamma:B-001'],
    );
  });
});
