// F-164-T12 the join: GET /api/queues freezes each queue's batch from work_graph, read through the tools process.
// Invented steps only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readQueuePreview } from '../src/runtime-tools.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  repo: id.split(':')[0],
  parent: id.split(':')[1]!.slice(0, 5),
  title: `Invented ${id}`,
  state: 'available',
  areas: ['core'],
  remainingHours: 1,
  ...extra,
});
const tool = (name: string) => ({
  name,
  description: `Invented ${name}.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
});
// Twelve ready agent steps in alpha, one owner step and one waiting on the last of them.
const GRAPH = {
  version: 1,
  snapshot: '2026-12-08T09:00:00.000Z',
  nodes: [
    ...Array.from({ length: 12 }, (_, i) =>
      step(`alpha:F-001-T${String(i + 1).padStart(2, '0')}`, { placement: i + 1 }),
    ),
    step('alpha:F-002-T01', { placement: 0, ownerKind: 'decision', ownerHours: 0.5 }),
    step('alpha:F-002-T02', { placement: 0, state: 'locked', dependsOn: ['alpha:F-001-T12'] }),
  ],
  edges: [],
  repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
};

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
      if (m.method === 'tools/list') return json({ tools: [tool('work_graph')] });
      json({ content: [{ type: 'text', text: JSON.stringify(GRAPH) }], structuredContent: GRAPH });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-164-T12 the join: queue batches from work_graph through the tools process', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  it('freezes ten ready agent steps per queue in order, names what each starts next, and refuses a bad count', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queues-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as AddressInfo).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: [
            {
              server: 'coordinator',
              tool: 'work_graph',
              effect: 'read',
              eva: '00',
              fingerprint: fingerprint(tool('work_graph')),
            },
          ],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      queuePreview: (count: number) => readQueuePreview({ home, toolsProcess: () => tools }, count),
    });
    const token = 'a'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/queues${query}`, { headers: { authorization: 'Bearer ' + token } });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      const r = await get('?count=2');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      const queues = r.data.queues as { queue: number; batch: { id: string; title: string }[]; next: string | null }[];
      assert.deepEqual(
        queues.map((q) => [q.queue, q.batch.length, q.next]),
        [
          [1, 10, 'alpha:F-001-T01'],
          [2, 2, 'alpha:F-001-T11'],
        ],
      );
      assert.equal(queues[0]!.batch[0]!.title, 'Invented alpha:F-001-T01');
      // One queue when no count is given; a count that is not 1 to 8, or another query, is refused.
      assert.equal(((await get('')).data.queues as unknown[]).length, 1);
      for (const bad of ['?count=0', '?count=9', '?count=x', '?other=1']) assert.equal((await get(bad)).status, 400);
    } finally {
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
    }
  });
});
