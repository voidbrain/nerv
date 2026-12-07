// F-166-T05: the Summary tab lists the coordinator's Gap review proposals (`gap_review`, coordinator:F-033-T10):
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/gaps -> proposals, each
// with the repository that would own the fix. Neutral invented data.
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
import { gapKey, readGapAnswer } from '../src/workshop-gaps.ts';
import { gapProject, gapRecordParts, gapRecordRef } from '../src/workshop-gap-view.ts';

const TOOL = {
  name: 'gap_review',
  description: "The dashboard's gap review: proposals only, each with kind, where, evidence and the owning repository.",
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const GAPS = [
  {
    kind: 'No estimate',
    where: 'beta:F-001',
    evidence: 'F-001-T02 has no estimate',
    proposal: 'beta: estimate F-001-T02',
  },
  {
    kind: 'Behind the harness',
    where: 'gamma .harness.json',
    evidence: 'gamma follows 11.1.0; 11.2.0 is out',
    proposal: 'gamma: a record "Reconcile to harness v11.2.0", done in a session of that repository',
  },
];
const NOT_SERVED = ['delta: no local clone, so the kinds that read record text skip it'];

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
      const a = {
        version: 1,
        snapshot: new Date().toISOString(),
        updated: [],
        unknown: [],
        gaps: GAPS,
        notServed: NOT_SERVED,
      };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-166-T05 gap_review answers are read only in the contract shape', () => {
  it('reads each proposal with the repository its proposal names, and refuses malformed answers', () => {
    assert.deepEqual(readGapAnswer({ version: 1, gaps: GAPS, notServed: NOT_SERVED }), {
      gaps: [
        // F-166-T17 (deliberate, owner 2026-12-05): each proposal carries its key for the owner's Accept or Decline
        { ...GAPS[0], owner: 'beta', key: gapKey(GAPS[0]) },
        { ...GAPS[1], owner: 'gamma', key: gapKey(GAPS[1]) },
      ],
      notServed: NOT_SERVED,
    });
    assert.equal(
      readGapAnswer({ version: 1, gaps: [{ ...GAPS[0], proposal: 'estimate it' }], notServed: [] }).gaps[0].owner,
      null,
      'a proposal that names no repository has no owner',
    );
    for (const bad of [
      null,
      {},
      { version: 1, gaps: 'no', notServed: [] },
      { version: 1, gaps: [{ ...GAPS[0], kind: 3 }], notServed: [] },
      { version: 1, gaps: [{ ...GAPS[0], evidence: 'x'.repeat(2001) }], notServed: [] },
      { version: 1, gaps: GAPS, notServed: [7] },
    ])
      assert.throws(() => readGapAnswer(bad), Error);
  });

  it('resolves project icon/label from where or owner and extracts clickable record IDs', () => {
    const repos = [
      { id: 'nerv', emoji: '𖣂', label: 'NERV' },
      { id: 'bricks', emoji: '🧱', label: 'Bricks' },
    ];
    assert.deepEqual(gapProject({ where: 'F-021', owner: 'bricks' }, repos), {
      id: 'bricks',
      emoji: '🧱',
      label: 'Bricks',
    });
    assert.deepEqual(gapProject({ where: 'Bricks:F-022', owner: 'bricks' }, repos), {
      id: 'bricks',
      emoji: '🧱',
      label: 'Bricks',
    });
    assert.deepEqual(gapRecordParts('add the next step to F-021, or close it', 'bricks'), [
      { text: 'add the next step to ', ref: null },
      { text: 'F-021', ref: 'bricks:F-021' },
      { text: ', or close it', ref: null },
    ]);
    assert.equal(
      gapRecordRef({ where: 'F-021', proposal: 'bricks: add step to F-021', evidence: 'F-021 open' }, 'bricks'),
      'bricks:F-021',
    );
  });
});

describe('F-166-T05 the join: the Summary tab reads the Gap review through gap_review', () => {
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

  it('answers the proposals and the repositories it could not read', async () => {
    const { get, close } = await setup(true);
    try {
      const r = await get('');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      assert.deepEqual(
        (r.data.gaps as { owner: string }[]).map((g) => g.owner),
        ['beta', 'gamma'],
      );
      assert.deepEqual(r.data.notServed, NOT_SERVED);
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
