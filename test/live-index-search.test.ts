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
import {
  inProjects,
  isIdQuery,
  matchesFound,
  outsideHits,
  readSearchAnswer,
  recordStep,
  searchMarks,
} from '../src/live-index.ts';

const TOOL = {
  name: 'search',
  description: 'Text search over open records and steps.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      limit: { type: 'integer' },
      kinds: { type: 'array', items: { enum: ['records', 'steps', 'areas'] } },
      fields: { type: 'array', items: { enum: ['id', 'title', 'description'] } },
    },
    required: ['query'],
  },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const HITS = [
  {
    ref: 'beta:F-002',
    kind: 'record',
    title: 'Invented <b>paint</b> record',
    snippet: 'paint the shed',
    area: 'garden',
    remainingHours: 3.5,
    state: 'ready',
  },
  {
    ref: 'gamma:B-001-T01',
    kind: 'step',
    title: 'Invented step',
    snippet: 'Vernice per il capanno',
    area: null,
    remainingHours: null,
    state: 'blocked',
  },
];
/** F-169-T05: the arguments the fake index was called with. */
const CALLS: Record<string, unknown>[] = [];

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
      CALLS.push(m.params.arguments);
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
      // F-169-T05: an unknown state, a negative or non-number hour count, an area that is not a label
      { version: 1, hits: [{ ...HITS[0], state: 'stuck' }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ...HITS[0], remainingHours: -1 }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ...HITS[0], remainingHours: '2' }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ...HITS[0], area: '<b>x</b>' }], truncated: false, skipped: [] },
      { version: 1, hits: [{ ...HITS[0], ref: 'a:../x', kind: 'area' }], truncated: false, skipped: [] },
    ])
      assert.throws(() => readSearchAnswer(bad), Error);
  });

  it('F-169-T11: reads idea hits (coordinator:F-036-T03) with the records they name; refuses a malformed one', () => {
    const idea = {
      ref: 'gamma:ideas/solar-glider.md',
      kind: 'idea',
      title: 'Invented solar glider',
      snippet: 'A sailplane that rides on sunlight.',
      records: ['F-027-T02', 'beta:F-020'],
      area: null,
      remainingHours: null,
      state: null,
    };
    assert.deepEqual(readSearchAnswer({ version: 1, hits: [idea], truncated: false, skipped: [] }).hits, [idea]);
    for (const bad of [
      { ...idea, ref: 'gamma:ideas/../secrets.md' },
      { ...idea, ref: 'gamma:F-001' },
      { ...idea, records: ['not an id'] },
      { ...idea, records: 'F-027-T02' },
    ])
      assert.throws(() => readSearchAnswer({ version: 1, hits: [bad], truncated: false, skipped: [] }), Error);
  });

  it('F-169-T05: reads area hits, and an older index without area, hours or state as unknown', () => {
    const area = {
      ref: 'beta:garden-work',
      kind: 'area',
      title: 'Garden work',
      snippet: 'Garden work',
      area: 'garden-work',
      remainingHours: 6,
      state: null,
    };
    const old = { ref: 'alpha:F-001-T02', kind: 'step', title: 'Paint', snippet: 'paint' };
    assert.deepEqual(readSearchAnswer({ version: 1, hits: [area, old], truncated: false, skipped: [] }).hits, [
      area,
      { ...old, area: null, remainingHours: null, state: null },
    ]);
    assert.equal(
      readSearchAnswer({ version: 1, hits: [{ ...HITS[0], state: 'to verify' }], truncated: false, skipped: [] })
        .hits[0].state,
      'to verify',
    );
  });
});

describe('F-169-T12 the marks follow the index: word starts and quoted phrases', () => {
  it('marks a word only where a word of the text starts', () => {
    assert.deepEqual(searchMarks('Showing the wings', 'wing'), [
      { text: 'Showing the ', mark: false },
      { text: 'wing', mark: true },
      { text: 's', mark: false },
    ]);
    assert.deepEqual(searchMarks('showing', 'wing'), [{ text: 'showing', mark: false }]);
  });

  it('marks a quoted phrase only where its words stand together in order', () => {
    assert.deepEqual(searchMarks('Paint the shed, then the gate', '"the gate"'), [
      { text: 'Paint the shed, then ', mark: false },
      { text: 'the gate', mark: true },
    ]);
    assert.deepEqual(searchMarks('gate the', '"the gate"'), [{ text: 'gate the', mark: false }]);
    // a phrase and a loose word together
    assert.deepEqual(searchMarks('Paint the shed, then the gate', 'paint "the gate"'), [
      { text: 'Paint', mark: true },
      { text: ' the shed, then ', mark: false },
      { text: 'the gate', mark: true },
    ]);
  });
});

describe('F-169-T05 the query words are marked, and a list of IDs is a list', () => {
  it('marks every word of the query, ignoring case, in order of the text', () => {
    assert.deepEqual(searchMarks('Paint the shed, then the gate', 'shed PAINT'), [
      { text: 'Paint', mark: true },
      { text: ' the ', mark: false },
      { text: 'shed', mark: true },
      { text: ', then the gate', mark: false },
    ]);
    assert.deepEqual(searchMarks('Vernice', 'zz'), [{ text: 'Vernice', mark: false }]);
    // punctuation in the query is not a word, and a pattern character is plain text
    assert.deepEqual(searchMarks('a.b (c)', '. ( c'), [
      { text: 'a.b (', mark: false },
      { text: 'c', mark: true },
      { text: ')', mark: false },
    ]);
    assert.deepEqual(searchMarks('floating from F-033-T30', 'f-033-t30'), [
      { text: 'floating from ', mark: false },
      { text: 'F-033-T30', mark: true },
    ]);
    assert.deepEqual(searchMarks('', 'x'), []);
  });

  it('a query of IDs only, separated by spaces, commas or semicolons, keeps the order it names', () => {
    assert.equal(isIdQuery('F-001, beta:F-002-T01;B-003'), true);
    assert.equal(isIdQuery('F-001'), true);
    assert.equal(isIdQuery('paint F-001'), false);
    assert.equal(isIdQuery(' , '), false);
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
      liveIndexSearch: (q: unknown, scope?: unknown) =>
        readLiveIndexSearch({ home, toolsProcess: () => tools }, q, scope),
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
      // F-169-T05: scope chips narrow the search; all of a list is the same as none (an older index has no lists)
      CALLS.length = 0;
      assert.equal((await get('q=paint&kinds=records,areas&fields=title')).status, 200);
      // F-169-T11 (deliberate): ideas are a kind too, so all four are the whole list
      assert.equal((await get('q=paint&kinds=records,steps,areas,ideas&fields=id,title,description')).status, 200);
      assert.deepEqual(CALLS, [{ query: 'paint', kinds: ['records', 'areas'], fields: ['title'] }, { query: 'paint' }]);
      assert.equal((await get('q=paint&kinds=files')).status, 400);
      assert.equal((await get('q=paint&fields=title,title')).status, 400);
      assert.equal((await get('q=paint&kinds=')).status, 400);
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

describe('F-169-T05 the search filters the Workshop in place', () => {
  const node = (id: string, area = 'core') => ({
    id,
    repo: id.split(':')[0],
    parent: id.split(':')[1].slice(0, 5),
    area,
  });
  const hit = (ref: string, kind: 'record' | 'step' | 'area' = 'step') => ({
    ref,
    kind,
    title: '',
    snippet: '',
    area: null,
    remainingHours: null,
    state: null,
  });

  it('a step matches by its own ID, its record or its area', () => {
    const found = new Set(['alpha:F-001', 'beta:F-010-T02', 'gamma:garden']);
    assert.equal(matchesFound(node('alpha:F-001-T03'), found), true);
    assert.equal(matchesFound(node('beta:F-010-T02'), found), true);
    assert.equal(matchesFound(node('beta:F-010-T01'), found), false);
    assert.equal(matchesFound(node('gamma:B-002-T01', 'garden'), found), true);
    assert.equal(matchesFound(node('delta:B-002-T01', 'garden'), found), false);
  });

  it('lists only what the loaded graph has no card or area for, in the order it came', () => {
    const nodes = [node('alpha:F-001-T01'), node('beta:F-010-T01', 'lights')];
    assert.deepEqual(
      outsideHits(
        [
          hit('gamma:B-004-T01'),
          hit('alpha:F-001', 'record'),
          hit('beta:F-010-T01'),
          hit('beta:lights', 'area'),
          hit('alpha:paths', 'area'),
          hit('gamma:B-001', 'record'),
        ],
        nodes,
        ['alpha:paths'],
      ).map((h) => h.ref),
      ['gamma:B-004-T01', 'gamma:B-001'],
    );
  });
});

describe('F-169-T14 the search popover opens a record on its step and leaves projects out', () => {
  const nodes = [
    { id: 'alpha:F-001-T01', repo: 'alpha', parent: 'F-001', state: 'done' },
    { id: 'alpha:F-001-T02', repo: 'alpha', parent: 'F-001', state: 'ready' },
    { id: 'beta:F-001-T01', repo: 'beta', parent: 'F-001', state: 'done' },
  ];
  it('a record opens its first open step, else its first step, else none', () => {
    assert.equal(recordStep(nodes, 'alpha:F-001'), 'alpha:F-001-T02');
    assert.equal(recordStep(nodes, 'beta:F-001'), 'beta:F-001-T01');
    assert.equal(recordStep(nodes, 'gamma:F-001'), null);
  });
  it('the toggles leave the turned-off projects out, and nothing when none is off', () => {
    assert.deepEqual(
      inProjects(nodes, ['alpha']).map((n) => n.id),
      ['beta:F-001-T01'],
    );
    assert.equal(inProjects(nodes, []).length, 3);
  });
});
