import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutingGraph, MAX_ROUTING_DECISIONS, ROUTING_COLUMNS, type RoutingGraph } from '../src/routing-graph.ts';
import { decideRouteHops } from '../src/route-decision.ts';
import type { UsageObservation, UsageRecord } from '../src/model-usage.ts';
import { makeServer } from '../src/server.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { STARTUP_MS } from '../src/process-client.ts';

const localObs = (model: string): UsageObservation => ({
  route: 'local',
  requestedModel: model,
  returnedModel: model,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 12,
  outcome: 'success',
});

test('F-158-T02: empty settings produce all five columns empty with no links or decisions', () => {
  const graph = buildRoutingGraph({ models: {} });
  assert.deepEqual(Object.keys(graph.columns), [...ROUTING_COLUMNS]);
  for (const col of ROUTING_COLUMNS) assert.deepEqual(graph.columns[col], []);
  assert.deepEqual(graph.links, []);
  assert.deepEqual(graph.decisions, []);
});

test('F-158-T02: nodes and links follow settings; Casper links only to local, never cloud or subscription', () => {
  const graph = buildRoutingGraph({
    models: {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
      cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
      subscription: { enabled: true, model: 'claude-opus-5-6' },
      roles: {
        misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
        casper: { model: 'gemma4:12b' },
        consultant: { route: 'local', model: 'qwen3-coder:30b' },
      },
    },
    pilots: [
      {
        id: 'printer',
        name: 'Print Master',
        domain: '3D printing',
        keywords: ['print'],
        model: 'gemma4:12b',
        stage: 'prototype',
      },
      {
        id: 'retired-one',
        name: 'Old Pilot',
        domain: 'archive',
        keywords: ['old'],
        model: 'retired-model:1b',
        stage: 'prototype',
        retired: true,
      },
    ],
  });

  const ids = (col: keyof RoutingGraph['columns']) => graph.columns[col].map((n) => n.id);
  assert.deepEqual(ids('request'), [
    'request:misato.step',
    'request:consultant.advise',
    'request:orchestration.turn',
    'request:casper.verdict',
  ]);
  assert.deepEqual(ids('pilot'), ['pilot:Misato', 'pilot:Generic pilot', 'pilot:Print Master', 'pilot:Casper']);
  assert.deepEqual(ids('role'), ['role:misato', 'role:consultant', 'role:casper']);
  assert.deepEqual(ids('route'), ['route:local', 'route:cloud', 'route:subscription']);
  assert.deepEqual(ids('model'), [
    'model:gemma4:26b',
    'model:gemma4:12b',
    'model:qwen3-coder:30b',
    'model:claude-haiku-5-5',
    'model:claude-sonnet-5-5',
    'model:claude-opus-5-6',
  ]);

  const targets = (from: string) => graph.links.filter((l) => l.from === from).map((l) => l.to);
  assert.deepEqual(targets('role:casper'), ['route:local']);
  assert.deepEqual(targets('role:consultant'), ['route:local', 'route:cloud']);
  assert.deepEqual(targets('role:misato'), ['route:local', 'route:cloud', 'route:subscription']);
  assert.deepEqual(targets('route:local'), ['model:gemma4:26b', 'model:gemma4:12b', 'model:qwen3-coder:30b']);
  assert.deepEqual(targets('route:cloud'), ['model:claude-haiku-5-5', 'model:claude-sonnet-5-5']);
  assert.deepEqual(targets('route:subscription'), ['model:claude-opus-5-6']);
  assert.deepEqual(targets('request:consultant.advise'), ['pilot:Generic pilot', 'pilot:Print Master']);
  assert.deepEqual(targets('request:orchestration.turn'), ['pilot:Generic pilot', 'pilot:Print Master']);
  assert.deepEqual(targets('pilot:Casper'), ['role:casper']);
});

test('F-158-T02: disabled cloud and subscription routes are omitted from nodes and links', () => {
  const graph = buildRoutingGraph({
    models: {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
      cloud: { provider: 'anthropic', enabled: false, model: 'claude-opus-5-6', monthlyLimitEur: 10 },
      subscription: { enabled: false, model: 'claude-opus-5-6' },
    },
  });
  const ids = (col: keyof RoutingGraph['columns']) => graph.columns[col].map((n) => n.id);
  assert.deepEqual(ids('route'), ['route:local']);
  assert.deepEqual(ids('model'), ['model:gemma4:26b']);
  assert.deepEqual(ids('role'), ['role:misato', 'role:casper']);
  assert.ok(!graph.links.some((l) => l.to === 'route:cloud' || l.to === 'route:subscription'));
});

test('F-158-T02: decisions are capped at 20, drop invalid entries and keep no prompt words', () => {
  const records: UsageRecord[] = [];
  for (let i = 0; i < 25; i++) {
    records.push({
      id: `rec-${i}`,
      operation: 'misato.step',
      started: `2026-12-30T00:00:${String(i).padStart(2, '0')}.000Z`,
      state: 'finished',
      observation: localObs('gemma4:26b'),
      cost: { status: 'unavailable' },
      decision: decideRouteHops({
        sortieId: `sortie-${i}`,
        request: 'misato.step',
        pilot: 'Misato',
        role: 'misato',
        route: 'local',
        model: 'gemma4:26b',
      }),
    });
  }
  records.unshift({
    id: 'bad-rec',
    operation: 'misato.step',
    started: '2026-12-30T00:01:00.000Z',
    state: 'finished',
    observation: localObs('gemma4:26b'),
    cost: { status: 'unavailable' },
    decision: { route: 'local', prompt: 'PRIVATE-REQUEST-WORDS' } as unknown as UsageRecord['decision'],
  });
  const graph = buildRoutingGraph({ models: {}, records });
  assert.equal(graph.decisions.length, MAX_ROUTING_DECISIONS);
  assert.equal(graph.decisions[0]?.id, 'rec-0');
  assert.equal(graph.decisions.at(-1)?.id, 'rec-19');
  assert.equal(JSON.stringify(graph).includes('PRIVATE-REQUEST-WORDS'), false);
});

test('F-158-T02: GET /api/models/routing checks auth, caps decisions and omits request words', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-routing-api-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
        cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
        roles: { casper: { model: 'gemma4:12b' } },
      },
    }),
  );
  const store = new Store(':memory:', undefined, { home });
  const token = 'r'.repeat(32);
  const server = makeServer(store, token);
  try {
    const sortieId = store.ledger.openSortie(OWNER_SOURCE, 'PRIVATE-REQUEST-SENTINEL', 'trusted');
    for (let i = 0; i < 23; i++) {
      const id = store.usage.begin('misato.step');
      store.usage.finish(
        id,
        localObs('gemma4:26b'),
        [],
        decideRouteHops({
          sortieId: i === 22 ? sortieId : `sortie-${i}`,
          request: 'misato.step',
          pilot: 'Misato',
          role: 'misato',
          route: 'local',
          model: 'gemma4:26b',
        }),
      );
    }
    // Unrouted calls at the top of the usage table must not crowd out the 20 routed decisions.
    for (let i = 0; i < 3; i++) {
      const id = store.usage.begin('model.complete');
      store.usage.finish(id, localObs('gemma4:26b'));
    }

    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    assert.equal((await fetch(base + '/api/models/routing')).status, 401);
    assert.equal(
      (await fetch(base + '/api/models/routing', { headers: { authorization: 'Bearer wrong-token' } })).status,
      401,
    );

    // Dashboard session sign-in works just like the other dashboard routes.
    const codeRes = await fetch(base + '/api/session/codes', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
    });
    assert.equal(codeRes.status, 201);
    const { code } = (await codeRes.json()) as { code: string };
    const exRes = await fetch(base + '/api/session/exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    assert.equal(exRes.status, 200);
    const { token: sessionToken } = (await exRes.json()) as { token: string };
    const headers = { authorization: 'Bearer ' + sessionToken };

    assert.equal((await fetch(base + '/api/models/routing?limit=5', { headers })).status, 400);

    const res = await fetch(base + '/api/models/routing', { headers });
    assert.equal(res.status, 200);
    const body = (await res.json()) as RoutingGraph;

    const targets = (from: string) => body.links.filter((l) => l.from === from).map((l) => l.to);
    assert.deepEqual(Object.keys(body.columns), [...ROUTING_COLUMNS]);
    assert.deepEqual(targets('role:casper'), ['route:local']);
    assert.deepEqual(targets('role:misato'), ['route:local', 'route:cloud']);
    assert.equal(body.decisions.length, MAX_ROUTING_DECISIONS);
    assert.equal(body.decisions[0]?.sortieId, sortieId);
    assert.ok(Number.isFinite(Date.parse(body.decisions[0]!.at)));
    const keys = Object.keys(body.decisions[0]!).sort();
    assert.deepEqual(keys, ['at', 'hops', 'id', 'model', 'pilot', 'request', 'role', 'route', 'sortieId']);
    assert.equal(JSON.stringify(body).includes('PRIVATE-REQUEST-SENTINEL'), false);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  'F-158-T02: join across brain, nervous and GET /api/models/routing returns recorded decisions without request words',
  { timeout: STARTUP_MS + 15_000 },
  async () => {
    const provider = createServer(async (req, res) => {
      for await (const _ of req) {
        /* drain */
      }
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          model: 'gemma4:26b',
          usage: { prompt_tokens: 40, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } },
          choices: [{ message: { content: '{"reply":"Hello"}' }, finish_reason: 'stop' }],
        }),
      );
    });
    await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
    const addr = provider.address();
    assert.ok(addr && typeof addr === 'object');
    const home = mkdtempSync(join(tmpdir(), 'nerv-routing-join-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: `http://127.0.0.1:${addr.port}/v1`, model: 'gemma4:26b' },
          roles: { consultant: { model: 'gemma4:26b' } },
        },
      }),
    );
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const token = 'j'.repeat(32);
    const api = makeServer(runtime, token);
    try {
      await runtime.ready();
      await runtime.chat('PRIVATE-JOIN-SENTINEL');
      await runtime.peerVerdict({
        request: 'PRIVATE-VERDICT-SENTINEL',
        tool: 'reminders.list',
        args: {},
        effect: 'read',
      });

      await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
      const a = api.address();
      assert.ok(a && typeof a === 'object');
      const res = await fetch(`http://127.0.0.1:${a.port}/api/models/routing`, {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as RoutingGraph;

      assert.ok(
        body.decisions.some((d) => d.request === 'misato.step' && d.role === 'misato' && d.model === 'gemma4:26b'),
      );
      assert.ok(
        body.decisions.some(
          (d) => d.request === 'casper.verdict' && d.role === 'casper' && d.hops[0]?.reason === 'casper-always-local',
        ),
      );
      assert.ok(body.decisions.some((d) => d.request === 'consultant.advise' && d.role === 'consultant'));
      const raw = JSON.stringify(body);
      assert.equal(raw.includes('PRIVATE-JOIN-SENTINEL'), false);
      assert.equal(raw.includes('PRIVATE-VERDICT-SENTINEL'), false);
    } finally {
      await new Promise<void>((done) => api.close(() => done()));
      await runtime.close();
      await new Promise<void>((done) => provider.close(() => done()));
      rmSync(home, { recursive: true, force: true });
    }
  },
);
