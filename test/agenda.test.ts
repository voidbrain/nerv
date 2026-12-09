// F-171-T01: the agenda of the day, built from the live index's work_graph and work_stats and NERV's coding jobs:
// the owner's to-dos, what landed today, what is in progress and what is next in each project. Neutral invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { buildAgenda, mergedOn, pasteTexts, type Agenda } from '../src/agenda.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readAgenda } from '../src/runtime-tools.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const DAY = '2026-12-06';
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
const { nodes } = readWorkGraphAnswer({
  version: 1,
  nodes: [
    step('alpha:F-001-T02', { placement: 2 }),
    step('alpha:F-001-T01', { placement: 1, ownerKind: 'decision', ownerHours: 0.25 }),
    step('alpha:F-001-T03', { placement: 3, prs: [{ number: 7, state: 'open', ci: 'pending' }] }),
    step('alpha:F-001-T04', { placement: 4, status: 'implemented', implementedOn: DAY }),
    step('alpha:F-001-T05', {
      placement: 5,
      state: 'done',
      status: 'closed',
      closedOn: DAY,
      implementedOn: '2026-12-01',
    }),
    step('alpha:F-001-T06', { placement: 6, state: 'done', status: 'closed', closedOn: '2026-12-05' }),
    step('alpha:F-001-T07', { placement: 7, state: 'locked', ownerKind: 'procedure' }),
    step('beta:F-010-T01', { placement: 8 }),
    step('beta:F-010-T02', { placement: 9 }),
  ],
  edges: [],
});
const JOBS = [
  {
    jobId: 'j1',
    worktreeJob: 'j1',
    repoId: 'beta',
    agent: 'claude',
    model: null,
    stepId: 'F-010-T01',
    started: `${DAY}T08:00:00.000Z`,
    state: 'running' as const,
  },
  {
    jobId: 'j0',
    worktreeJob: 'j0',
    repoId: 'alpha',
    agent: 'claude',
    model: null,
    stepId: 'F-001-T09',
    started: '2026-12-05T08:00:00.000Z',
    state: 'completed' as const,
  },
];

describe('F-171-T01 buildAgenda', () => {
  it('lists to-dos, done today, in progress and next, in queue order', () => {
    const a = buildAgenda({ day: DAY, nodes, merged: [{ repo: 'alpha', count: 3 }], jobs: JOBS });
    assert.equal(a.day, DAY);
    // The owner's turn: an owner step that can start; a locked one waits.
    assert.deepEqual(
      a.todo.map((s) => [s.id, s.ownerKind, s.hours]),
      [['alpha:F-001-T01', 'decision', 0.25]],
    );
    // Landed today: closed today, or implemented today (to verify); closed yesterday is not today's.
    assert.deepEqual(
      a.done.map((s) => [s.id, s.became]),
      [
        ['alpha:F-001-T04', 'implemented'],
        ['alpha:F-001-T05', 'closed'],
      ],
    );
    assert.deepEqual(a.merged, [{ repo: 'alpha', count: 3 }]);
    // In progress: NERV's running jobs, and steps with an open PR.
    assert.deepEqual(
      a.running.map((j) => [j.jobId, j.step]),
      [['j1', 'beta:F-010-T01']],
    );
    assert.deepEqual(
      a.inReview.map((s) => [s.id, s.prs]),
      [['alpha:F-001-T03', [7]]],
    );
    // Next per project: its first agent step that can start, not already running, in review or to verify.
    assert.deepEqual(
      a.next.map((s) => s.id),
      ['alpha:F-001-T02', 'beta:F-010-T02'],
    );
  });

  it('says merged PRs are unknown when work_stats could not be read', () => {
    assert.equal(buildAgenda({ day: DAY, nodes: [], merged: null, jobs: [] }).merged, null);
  });
});

describe('F-171-T02 pasteTexts', () => {
  it("lists an owner step's text to paste: each code span of its acceptance, once, in order", () => {
    const json = JSON.stringify({
      id: 'F-001-T01',
      acceptance: [
        'In Terminal: `nerv open full`. Expected: the page opens.',
        'Then `nerv open --print` and `nerv open full`',
      ],
    });
    assert.deepEqual(pasteTexts(json), ['nerv open full', 'nerv open --print']);
    assert.deepEqual(pasteTexts('{"acceptance": "not a list"}'), []);
    assert.deepEqual(pasteTexts('not json'), []);
    assert.deepEqual(pasteTexts(JSON.stringify({ acceptance: ['`' + 'x'.repeat(401) + '`', '` `'] })), []);
  });
});

describe('F-171-T01 mergedOn', () => {
  it("reads the day's merged PRs per repository from a work_stats answer", () => {
    const stats = {
      days: 28,
      since: '2026-11-08',
      records: {},
      steps: {},
      merged: {
        beta: { from: '2026-10-01', daily: { [DAY]: 2, '2026-12-05': 4 }, weekly: {} },
        alpha: { from: '2026-10-01', daily: { [DAY]: 5 }, weekly: {} },
        gamma: { from: '2026-10-01', daily: { '2026-12-05': 1 }, weekly: {} },
      },
    };
    assert.deepEqual(mergedOn(stats, DAY), [
      { repo: 'alpha', count: 5 },
      { repo: 'beta', count: 2 },
    ]);
  });

  it('refuses an answer not in the contract shape', () => {
    for (const bad of [
      null,
      {},
      { merged: [] },
      { merged: { a: { daily: { [DAY]: -1 } } } },
      { merged: { '../x': {} } },
    ])
      assert.throws(() => mergedOn(bad, DAY), Error);
  });
});

const tool = (name: string) => ({
  name,
  description: `Invented ${name}.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
});
const GRAPH = {
  version: 1,
  snapshot: '2026-12-06T09:00:00.000Z',
  nodes: [step('alpha:F-001-T01', { placement: 1, ownerKind: 'decision', ownerHours: 0.5 })],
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
      if (m.method === 'tools/list')
        return json({ tools: [tool('work_graph'), tool('work_stats'), tool('record_document')] });
      const today = new Date().toISOString().slice(0, 10);
      const a =
        m.params.name === 'work_graph'
          ? GRAPH
          : m.params.name === 'record_document'
            ? {
                version: 1,
                ref: m.params.arguments.ref,
                document: {
                  kind: 'step',
                  format: 'json',
                  text: JSON.stringify({ id: 'F-001-T01', acceptance: ['Paste `nerv doctor`. Expected: ok'] }),
                  truncated: false,
                  source: { repo: 'alpha', file: 'docs/work/tasks/F-001-T01.json', commit: null, url: null },
                },
              }
            : {
                days: 2,
                since: today,
                records: {},
                steps: {},
                merged: { alpha: { from: today, daily: { [today]: 2 } } },
              };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-171-T01 the join: the agenda reads work_graph and work_stats through the tools process', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(stats: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-agenda-'));
    roots.push(home);
    const index = await fakeIndex();
    const url = `http://127.0.0.1:${(index.address() as AddressInfo).port}/mcp`;
    const grant = (name: string) => ({
      server: 'coordinator',
      tool: name,
      effect: 'read',
      eva: '00',
      fingerprint: fingerprint(tool(name)),
    });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: [grant('work_graph'), ...(stats ? [grant('work_stats'), grant('record_document')] : [])],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    // The UTC day, as work_stats keys its days, so the test passes at any hour.
    const day = new Date().toISOString().slice(0, 10);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      agenda: () => readAgenda({ home, toolsProcess: () => tools }, { day, jobs: [] }),
    });
    const token = 'a'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/agenda${query}`, { headers: { authorization: 'Bearer ' + token } });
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

  it("answers the owner's to-dos and today's merged PRs", async () => {
    const { get, close } = await setup(true);
    try {
      const r = await get('');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      const agenda = r.data.agenda as Agenda;
      assert.deepEqual(
        agenda.todo.map((s) => [s.id, s.hours]),
        [['alpha:F-001-T01', 0.5]],
      );
      assert.deepEqual(agenda.merged, [{ repo: 'alpha', count: 2 }]);
      // F-171-T02: the view names projects as the index does and shows an owner step's text to paste.
      assert.deepEqual(r.data.repos, [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }]);
      assert.deepEqual(agenda.todo[0]!.paste, ['nerv doctor']);
      assert.deepEqual(r.data.commands, []);
      assert.equal((await get('?x=1')).status, 400);
    } finally {
      await close();
    }
  });

  it('says merged PRs are unknown and how to grant work_stats when it is not granted', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get('');
      assert.equal(r.data.state, 'ready');
      assert.equal((r.data.agenda as Agenda).merged, null);
      // without the record_document grant the to-do has nothing to paste, never an error
      assert.deepEqual((r.data.agenda as Agenda).todo[0]!.paste, []);
      assert.deepEqual(r.data.commands, ['nerv tools grant coordinator/work_stats']);
    } finally {
      await close();
    }
  });
});
