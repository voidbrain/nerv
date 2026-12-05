// F-166-T05: the Summary tab's gap review reads the coordinator's `gap_review` read tool (coordinator:F-033-T10):
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/gaps -> gaps.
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
import { readLiveIndexGaps } from '../src/runtime-tools.ts';
import { readGapAnswer } from '../src/workshop-gaps.ts';

const TOOL = {
  name: 'gap_review',
  description: 'Gaps the index finds across the solution, each with evidence and a proposal.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const GAPS = [
  {
    kind: 'Waits on work that is done',
    where: 'beta:F-001-T02',
    evidence: 'every prerequisite of F-001-T02 is done, but it still waits',
    proposal: 'beta: record the met prerequisite so F-001-T02 can start',
  },
  { kind: 'Record without steps', where: 'gamma:F-002', evidence: 'F-002 has no steps', proposal: 'gamma: plan F-002' },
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
      const a = { version: 1, snapshot: new Date().toISOString(), updated: [], unknown: [], gaps: GAPS, notServed: [] };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-166-T05 gap_review answers are read only in the contract shape', () => {
  it('reads gaps with their owning repository and refuses malformed answers', () => {
    assert.deepEqual(readGapAnswer({ version: 1, gaps: GAPS, notServed: [] }), {
      gaps: GAPS.map((g) => ({ ...g, repo: g.where.split(':')[0] })),
      notServed: [],
    });
    for (const bad of [
      null,
      { version: 1, gaps: 'no' },
      { version: 1, gaps: [{ ...GAPS[0], where: '../x' }], notServed: [] },
      { version: 1, gaps: [{ ...GAPS[0], proposal: 3 }], notServed: [] },
      { version: 1, gaps: [], notServed: ['../x'] },
    ])
      assert.throws(() => readGapAnswer(bad), Error);
  });
});

describe('F-166-T05 the join: the Summary tab reads the gap review through gap_review', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-gaps-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as import('node:net').AddressInfo).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: granted
            ? [
                {
                  server: 'coordinator',
                  tool: 'gap_review',
                  effect: 'read',
                  eva: '00',
                  fingerprint: fingerprint(TOOL),
                },
              ]
            : [],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexGaps: () => readLiveIndexGaps({ home, toolsProcess: () => tools }),
    });
    const token = 'h'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/live-index/gaps${query}`, {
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

  it('answers every gap with its owning repository', async () => {
    const { get, close } = await setup(true);
    try {
      const r = await get('');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      assert.deepEqual(
        r.data.gaps,
        GAPS.map((g) => ({ ...g, repo: g.where.split(':')[0] })),
      );
      assert.equal((await get('?x=1')).status, 400);
    } finally {
      await close();
    }
  });

  it('says how to grant the tool when NERV may not read it yet', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get('');
      assert.equal(r.data.state, 'not-set-up');
      assert.deepEqual(r.data.commands, ['nerv tools grant coordinator/gap_review']);
    } finally {
      await close();
    }
  });
});
