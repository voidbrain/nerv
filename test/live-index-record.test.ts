// F-164-T14: the task panel reads a record (any repository) through the coordinator's `record_document` read tool:
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/record -> rendered,
// sanitised HTML. Neutral invented data.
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
import { readLiveIndexProposals, readLiveIndexRecord } from '../src/runtime-tools.ts';
import { readRecordDocumentAnswer } from '../src/live-index.ts';

const STR = { type: 'string' };
const TOOL = {
  name: 'record_document',
  description: "One record's Markdown or one step's JSON by repo:ID.",
  inputSchema: { type: 'object', properties: { ref: STR }, required: ['ref'] },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
// F-164-T11: the step's proposals come from record_lookup (coordinator:F-042-T01).
const LOOKUP = {
  name: 'record_lookup',
  description: 'A record or step by repo:ID, with its proposals.',
  inputSchema: { type: 'object', properties: { ref: STR }, required: ['ref'] },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const PROPOSALS: Record<string, unknown[]> = {
  'beta:F-002-T01': [
    {
      id: 'C1',
      title: 'Invented open proposal',
      detail: 'A **short** detail <script>alert(1)</script>',
      doc: 'reviews/invented.md#proposals',
      status: 'open',
      decided: null,
      until: null,
      evidence: null,
      file: 'docs/work/records/F-002.md',
    },
    {
      id: 'C2',
      title: 'Invented accepted proposal',
      detail: null,
      doc: null,
      status: 'accepted',
      decided: '2026-12-01',
      until: null,
      evidence: 'ok',
      file: 'docs/work/records/F-002.md',
    },
  ],
};
const source = (repo: string, file: string) => ({
  repo,
  file,
  commit: 'abc1234',
  url: `https://github.com/example/${repo}/blob/abc1234/${file}`,
});
const DOCS: Record<string, unknown> = {
  // F-169-T13: a record with a Next action line, for the status recap.
  'beta:F-003': {
    kind: 'record',
    format: 'markdown',
    text: '# Beta next\n\n**Next action / closure evidence:** 2026-12-06: F-003-T02 waits on the paint. 2026-12-05: older.\n',
    truncated: false,
    source: source('beta', 'docs/work/records/F-003.md'),
  },
  // B-425-T01: since harness 14.6.0 a record's notes are files (docs/work/notes/<ID>/); coordinator:B-032-T01's
  // record_document merges them into ## Notes newest first, one "<date>: <text>" paragraph each (its withNotes).
  'beta:F-005': {
    kind: 'record',
    format: 'markdown',
    text: '# F-005\n\n## Issue\n\nThe fence leans.\n\n## Notes\n\n2026-12-16: F-005-T02 waits on the varnish. Then paint.\n\n2026-12-12: Older note from the record itself.\n',
    truncated: false,
    source: source('beta', 'docs/work/records/F-005.md'),
  },
  // A record with no ## Notes of its own: record_document adds the heading before the fragments.
  'beta:F-006': {
    kind: 'record',
    format: 'markdown',
    text: '# F-006\n\n## Issue\n\nThe bench creaks.\n\n## Notes\n\n2026-12-15: F-006-T01 waits on new bolts.\n',
    truncated: false,
    source: source('beta', 'docs/work/records/F-006.md'),
  },
  'beta:F-002': {
    kind: 'record',
    format: 'markdown',
    text: '# Beta record\n\n<script>alert(1)</script> - point\n',
    truncated: true,
    source: source('beta', 'docs/work/records/F-002.md'),
  },
  'beta:F-002-T01': {
    kind: 'step',
    format: 'json',
    text: '{"id": "F-002-T01", "title": "<b>step</b>"}\n',
    truncated: false,
    source: source('beta', 'docs/work/tasks/F-002-T01.json'),
  },
  // F-208-T01: an owner step's details open with the problem (the record's Issue) and what to do or decide.
  'beta:F-004': {
    kind: 'record',
    format: 'markdown',
    text: '# F-004\n\n## Issue\n\nThe gate squeaks at night. Neighbours noticed.\n\n## Check\n\nQuiet.\n',
    truncated: false,
    source: source('beta', 'docs/work/records/F-004.md'),
  },
  'beta:F-004-T01': {
    kind: 'step',
    format: 'json',
    text: JSON.stringify({
      id: 'F-004-T01',
      acceptance: ['Run `gate oil --night` then decide: (A) oil the hinge; (B) replace the hinge.'],
    }),
    truncated: false,
    source: source('beta', 'docs/work/tasks/F-004-T01.json'),
  },
  // F-164-T23: an owner step names its procedure; only a docs/ Markdown path of the same repository is passed on.
  'beta:F-002-T02': {
    kind: 'step',
    format: 'json',
    text: '{"id": "F-002-T02", "ownerLink": "docs/acceptance/paint.md"}\n',
    truncated: false,
    source: source('beta', 'docs/work/tasks/F-002-T02.json'),
  },
  'beta:F-002-T03': {
    kind: 'step',
    format: 'json',
    text: '{"id": "F-002-T03", "ownerLink": "docs/../../etc/passwd.md"}\n',
    truncated: false,
    source: source('beta', 'docs/work/tasks/F-002-T03.json'),
  },
  'beta:F-002-T04': {
    kind: 'step',
    format: 'json',
    text: '{"id": "F-002-T04", "ownerLink": "https://example.com/x.md"}\n',
    truncated: false,
    source: source('beta', 'docs/work/tasks/F-002-T04.json'),
  },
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
      if (m.method === 'tools/list') return json({ tools: [TOOL, LOOKUP] });
      const ref = String(m.params.arguments?.ref);
      if (m.params.name === 'record_lookup') {
        if (ref === 'beta:F-002-T02')
          return res
            .setHeader('content-type', 'application/json')
            .end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'index failed' } }));
        const l = { version: 1, ref, item: { kind: 'step', proposals: PROPOSALS[ref] ?? [] }, steps: [] };
        return json({ content: [{ type: 'text', text: JSON.stringify(l) }], structuredContent: l });
      }
      const a = { version: 1, snapshot: new Date().toISOString(), unknown: [], ref, document: DOCS[ref] ?? null };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-164-T14 record_document answers are read only in the contract shape', () => {
  it('reads a document or null and refuses malformed answers', () => {
    assert.deepEqual(readRecordDocumentAnswer({ version: 1, ref: 'beta:F-002', document: DOCS['beta:F-002'] }), {
      kind: 'record',
      format: 'markdown',
      text: '# Beta record\n\n<script>alert(1)</script> - point\n',
      truncated: true,
      url: 'https://github.com/example/beta/blob/abc1234/docs/work/records/F-002.md',
    });
    assert.equal(readRecordDocumentAnswer({ version: 1, ref: 'beta:F-009', document: null }), null);
    for (const bad of [
      null,
      {},
      { version: 1, document: { kind: 'other', format: 'markdown', text: '', truncated: false } },
      { version: 1, document: { kind: 'record', format: 'html', text: '', truncated: false } },
      { version: 1, document: { kind: 'record', format: 'markdown', text: 3, truncated: false } },
      { version: 1, document: { kind: 'record', format: 'markdown', text: '', truncated: 'no' } },
    ])
      assert.throws(() => readRecordDocumentAnswer(bad), Error);
  });
});

describe('F-164-T14 the join: the task panel reads any repository through record_document', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean, lookup = false) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-recdoc-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as import('node:net').AddressInfo).port}/mcp`;
    // No codingRepos: beta has no checkout on this Mac, and the record still shows.
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: granted
            ? [
                {
                  server: 'coordinator',
                  tool: 'record_document',
                  effect: 'read',
                  eva: '00',
                  fingerprint: fingerprint(TOOL),
                },
                ...(lookup
                  ? [
                      {
                        server: 'coordinator',
                        tool: 'record_lookup',
                        effect: 'read',
                        eva: '00',
                        fingerprint: fingerprint(LOOKUP),
                      },
                    ]
                  : []),
              ]
            : [],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexRecord: (ref: unknown) => readLiveIndexRecord({ home, toolsProcess: () => tools }, ref),
      liveIndexProposals: (ref: unknown) => readLiveIndexProposals({ home, toolsProcess: () => tools }, ref),
    });
    const token = 'r'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string, route = 'record') => {
      const res = await fetch(`${origin}/api/live-index/${route}?${query}`, {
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

  it('F-208-T01: serves the problem of a record and the paste text and options of a step', async () => {
    const { get, close } = await setup(true);
    try {
      const record = await get('ref=beta:F-004');
      assert.equal(record.data.problem, 'The gate squeaks at night.');
      const step = await get('ref=beta:F-004-T01');
      assert.deepEqual(step.data.paste, ['gate oil --night']);
      assert.deepEqual(step.data.options, ['A: oil the hinge', 'B: replace the hinge.']);
      assert.equal(step.data.problem, null);
      assert.deepEqual(record.data.options, []);
    } finally {
      await close();
    }
  });

  it('renders a record sanitised with its truncation, a step as JSON text, and says when no record exists', async () => {
    const { get, close } = await setup(true);
    try {
      const record = await get('ref=beta:F-002');
      assert.equal(record.status, 200);
      assert.equal(record.data.state, 'ready');
      assert.equal(record.data.truncated, true);
      assert.match(String(record.data.html), /<h1>Beta record<\/h1>/);
      assert.doesNotMatch(String(record.data.html), /<script/);
      const step = await get('ref=beta:F-002-T01');
      assert.equal(step.data.state, 'ready');
      assert.match(String(step.data.html), /<pre>/);
      assert.doesNotMatch(String(step.data.html), /<b>/);
      const none = await get('ref=beta:F-009');
      assert.equal(none.data.state, 'missing');
      assert.match(String(none.data.reason), /beta:F-009/);
      assert.equal((await get('ref=../etc')).status, 400);
      assert.equal((await get('ref=beta:F-002&x=1')).status, 400);
    } finally {
      await close();
    }
  });

  it("F-164-T23: passes on an owner step's procedure link, only as a docs/ Markdown path; none for a record", async () => {
    const { get, close } = await setup(true);
    try {
      assert.equal((await get('ref=beta:F-002-T02')).data.ownerLink, 'docs/acceptance/paint.md');
      assert.equal((await get('ref=beta:F-002-T03')).data.ownerLink, null);
      assert.equal((await get('ref=beta:F-002-T04')).data.ownerLink, null);
      assert.equal((await get('ref=beta:F-002-T01')).data.ownerLink, null);
      assert.equal((await get('ref=beta:F-002')).data.ownerLink, null);
    } finally {
      await close();
    }
  });

  it("F-169-T13: passes on a record's latest next action for the status recap; none for a step", async () => {
    const { get, close } = await setup(true);
    try {
      assert.deepEqual((await get('ref=beta:F-003')).data.nextAction, {
        day: '2026-12-06',
        text: 'F-003-T02 waits on the paint.',
      });
      assert.equal((await get('ref=beta:F-002')).data.nextAction, null);
      assert.equal((await get('ref=beta:F-002-T01')).data.nextAction, null);
    } finally {
      await close();
    }
  });

  it("B-425-T01: a record's newest note fragment (record_document's merged ## Notes) leads the panel and the recap", async () => {
    const { get, close } = await setup(true);
    try {
      const merged = await get('ref=beta:F-005');
      assert.deepEqual(merged.data.nextAction, { day: '2026-12-16', text: 'F-005-T02 waits on the varnish.' });
      const html = String(merged.data.html);
      assert.ok(html.indexOf('F-005-T02 waits on the varnish') >= 0, 'the fragment shows in the panel');
      assert.ok(
        html.indexOf('F-005-T02 waits on the varnish') < html.indexOf('Older note from the record itself'),
        'newest first',
      );
      assert.deepEqual((await get('ref=beta:F-006')).data.nextAction, {
        day: '2026-12-15',
        text: 'F-006-T01 waits on new bolts.',
      });
    } finally {
      await close();
    }
  });

  it("F-164-T11: serves a step's open proposals from record_lookup, the detail rendered and sanitised", async () => {
    const { get, close } = await setup(true, true);
    try {
      const step = await get('ref=beta:F-002-T01', 'proposals');
      assert.equal(step.data.state, 'ready');
      const list = step.data.proposals as { id: string; title: string; detailHtml: string | null; doc: string }[];
      assert.deepEqual(
        list.map((p) => p.id),
        ['C1'],
        'only the open one',
      );
      assert.equal(list[0]!.title, 'Invented open proposal');
      assert.match(String(list[0]!.detailHtml), /<strong>short<\/strong>/);
      assert.doesNotMatch(String(list[0]!.detailHtml), /<script/);
      assert.equal(list[0]!.doc, 'reviews/invented.md#proposals');
      assert.deepEqual(
        (await get('ref=beta:F-002', 'proposals')).data.proposals,
        [],
        'none for an item without proposals',
      );
      assert.equal((await get('ref=../etc', 'proposals')).status, 400);
      assert.equal((await get('ref=beta:F-002&x=1', 'proposals')).status, 400);
      assert.equal((await get('ref=beta:F-002-T01')).data.proposals, undefined, 'the record view never waits on them');
    } finally {
      await close();
    }
  });

  it('F-164-T11: without the record_lookup grant the proposals name the grant command; the record still shows', async () => {
    const { get, close } = await setup(true);
    try {
      const p = await get('ref=beta:F-002-T01', 'proposals');
      assert.equal(p.data.state, 'missing');
      assert.match(String(p.data.reason), /nerv tools grant coordinator\/record_lookup/);
      assert.equal((await get('ref=beta:F-002-T01')).data.state, 'ready');
    } finally {
      await close();
    }
  });

  it('F-164-T11: a failed record_lookup is marked failed, never served as no proposals; the record still shows', async () => {
    const { get, close } = await setup(true, true);
    try {
      const p = await get('ref=beta:F-002-T02', 'proposals');
      assert.notEqual(p.data.state, 'ready');
      assert.equal(p.data.failed, true);
      assert.equal(p.data.proposals, undefined);
      assert.equal((await get('ref=beta:F-002-T02')).data.state, 'ready');
    } finally {
      await close();
    }
  });

  it('without the read grant names the exact grant command', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get('ref=beta:F-002');
      assert.equal(r.data.state, 'missing');
      assert.match(String(r.data.reason), /nerv tools grant coordinator\/record_document/);
    } finally {
      await close();
    }
  });
});
