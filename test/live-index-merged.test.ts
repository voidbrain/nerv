// F-149-T06: merged PRs over time on the Summary, from the coordinator's `work_stats` read tool (coordinator:F-029-T01):
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/merged -> weeks per project.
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
import { readLiveIndexMerged } from '../src/runtime-tools.ts';
import { readMergedAnswer } from '../src/workshop-merged.ts';

const TOOL = {
  name: 'work_stats',
  description: 'Open record statuses, open steps per status, merged PRs per day and week.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const ANSWER = {
  days: 28,
  since: '2026-11-08',
  records: { beta: { open: ['F-001'] } },
  steps: { beta: { planned: 2 } },
  merged: {
    beta: {
      from: '2026-11-10',
      daily: { '2026-11-24': 2, '2026-12-01': 1 },
      weekly: { '2026-11-24': 2, '2026-12-01': 1 },
    },
    alpha: { from: '2026-11-20', daily: { '2026-11-17': 3 }, weekly: { '2026-11-17': 3 } },
    gamma: { from: '2026-11-01', daily: {}, weekly: {} },
  },
};

describe('F-149-T06 work_stats merged PRs are read only in the contract shape', () => {
  it('gives the weeks in order and each project with merged PRs, one value per week', () => {
    assert.deepEqual(readMergedAnswer(ANSWER), {
      weeks: ['2026-11-17', '2026-11-24', '2026-12-01'],
      repos: [
        { repo: 'alpha', values: [3, 0, 0] },
        { repo: 'beta', values: [0, 2, 1] },
      ],
    });
    assert.deepEqual(readMergedAnswer({ ...ANSWER, merged: {} }), { weeks: [], repos: [] });
  });
  it('refuses a malformed answer', () => {
    for (const bad of [
      null,
      {},
      { merged: [] },
      { merged: { Alpha: { weekly: {} } } },
      { merged: { alpha: { weekly: { 'not a day': 1 } } } },
      { merged: { alpha: { weekly: { '2026-11-17': -1 } } } },
      { merged: { alpha: { weekly: { '2026-11-17': 1.5 } } } },
      { merged: { alpha: {} } },
    ])
      assert.throws(() => readMergedAnswer(bad), /malformed|merged/, JSON.stringify(bad));
  });
});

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
      const a = { version: 1, snapshot: new Date().toISOString(), updated: [], unknown: [], ...ANSWER };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-149-T06 the join: the Summary reads merged PRs through work_stats', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-merged-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as import('node:net').AddressInfo).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: granted
            ? [{ server: 'coordinator', tool: 'work_stats', effect: 'read', eva: '00', fingerprint: fingerprint(TOOL) }]
            : [],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexMerged: () => readLiveIndexMerged({ home, toolsProcess: () => tools }),
    });
    const token = 'm'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/live-index/merged${query}`, {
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

  it('answers the weeks and each project’s merged PRs', async () => {
    const { get, close } = await setup(true);
    try {
      const r = await get('');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      assert.deepEqual(r.data.weeks, ['2026-11-17', '2026-11-24', '2026-12-01']);
      assert.deepEqual(r.data.repos, [
        { repo: 'alpha', values: [3, 0, 0] },
        { repo: 'beta', values: [0, 2, 1] },
      ]);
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
      assert.deepEqual(r.data.commands, ['nerv tools grant coordinator/work_stats']);
    } finally {
      await close();
    }
  });
});
