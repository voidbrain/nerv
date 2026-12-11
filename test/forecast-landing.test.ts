// F-170-T24: the forecast adds the measured landing time after each batch of a queue, from the coordinator's
// trend_stats (coordinator:F-043-T01, leadHours: median open-to-merge hours per week and repository). Invented data.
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
import { readLiveIndexLanding } from '../src/runtime-tools.ts';
import { readLandingAnswer } from '../src/workshop-landing.ts';
import { BATCH_STEPS, forecast, landingText, measuredSpeed } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { messages } from '../web/src/i18n.ts';

const HOUR = 3_600_000;
const now = new Date(2030, 0, 7, 9, 0).getTime();

const ANSWER = {
  weeks: 12,
  since: '2026-09-21',
  repos: {
    alpha: {
      from: { lead: '2026-11-23' },
      weekly: { '2026-11-23': { leadHours: 2, prs: 3 }, '2026-11-30': { leadHours: 6 }, '2026-12-07': { prs: 1 } },
    },
    beta: { from: {}, weekly: { '2026-11-30': { leadHours: 1 } }, audits: null, due: null },
  },
};

describe('F-170-T24 trend_stats lead time is read only in the contract shape', () => {
  it('gives the median of the weekly lead hours of every repository; none gives null', () => {
    assert.equal(readLandingAnswer(ANSWER), 2);
    assert.equal(readLandingAnswer({ ...ANSWER, repos: { alpha: ANSWER.repos.alpha } }), 4);
    assert.equal(readLandingAnswer({ ...ANSWER, repos: {} }), null);
  });
  it('refuses a malformed answer', () => {
    for (const bad of [
      null,
      {},
      { repos: [] },
      { repos: { Alpha: { weekly: {} } } },
      { repos: { alpha: {} } },
      { repos: { alpha: { weekly: { 'not a day': { leadHours: 1 } } } } },
      { repos: { alpha: { weekly: { '2026-11-23': { leadHours: -1 } } } } },
      { repos: { alpha: { weekly: { '2026-11-23': { leadHours: '2' } } } } },
    ])
      assert.throws(() => readLandingAnswer(bad), /trend_stats/, JSON.stringify(bad));
  });
});

const step = (n: number): WorkGraphNode =>
  ({
    id: 'alpha:F-001-T' + String(n).padStart(2, '0'),
    repo: 'alpha',
    stepId: 'F-001-T' + String(n).padStart(2, '0'),
    kind: 'step',
    title: 'Invented step ' + n,
    lane: 'agent',
    area: 'misc',
    placement: n,
    ownerKind: null,
    remainingHours: null,
    agentHours: 1,
    ownerHours: null,
    estimate: 1,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    closedOn: null,
    implementedOn: null,
    prs: [],
    dependsOn: [],
  }) as unknown as WorkGraphNode;

describe('F-170-T24 the forecast adds the landing time after each batch', () => {
  const nodes = Array.from({ length: 12 }, (_, i) => step(i + 1));
  const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1, samples: 0 };
  const startOf = (f: ReturnType<typeof forecast>, n: number) => f.items.find((i) => i.id === nodes[n - 1]!.id)!.start;

  it(`a queue's step after its ${BATCH_STEPS}th waits for the batch to land`, () => {
    assert.equal(BATCH_STEPS, 10);
    const settings = { queues: 1, hoursPerDay: 24 };
    const without = forecast(nodes, settings, flat, now);
    assert.equal(startOf(without, 11), now + 10 * HOUR);
    const landed = forecast(nodes, settings, { ...flat, landingHours: 0.5 }, now);
    assert.equal(startOf(landed, 10), now + 9 * HOUR, 'a batch runs its steps one after the other');
    assert.equal(startOf(landed, 11), now + 10.5 * HOUR, 'the next batch starts once the last one lands');
    assert.equal(startOf(landed, 12), now + 11.5 * HOUR);
    assert.deepEqual(forecast(nodes, settings, { ...flat, landingHours: null }, now).items, without.items);
  });

  it('the measured speed carries the landing time only when it was asked for', () => {
    assert.equal('landingHours' in measuredSpeed(nodes, now, 1), false);
    assert.equal(measuredSpeed(nodes, now, 1, 0.5).landingHours, 0.5);
    assert.equal(measuredSpeed(nodes, now, 1, null).landingHours, null);
  });

  it('the basis line says the landing time, or that it is not served, in English and Italian', () => {
    const speed = { ...flat, landingHours: 0.5 };
    assert.equal(
      landingText(speed, messages.en),
      'landing 0.5 h after each batch of 10 steps (median PR open to merge)',
    );
    assert.equal(
      landingText(speed, messages.it),
      'rilascio 0.5 h dopo ogni lotto di 10 passi (mediana delle PR da aperte a unite)',
    );
    assert.equal(landingText({ ...flat, landingHours: null }, messages.en), 'landing time not served, not counted');
    assert.equal(
      landingText({ ...flat, landingHours: null }, messages.it),
      'tempo di rilascio non servito, non contato',
    );
    assert.equal(landingText(flat, messages.en), '');
  });
});

const TOOL = {
  name: 'trend_stats',
  description: 'Weekly trends per repository.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false },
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
      if (m.method === 'tools/list') return json({ tools: [TOOL] });
      const a = { version: 1, snapshot: new Date().toISOString(), updated: [], unknown: [], ...ANSWER };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-170-T24 the join: the forecast reads the landing time through trend_stats', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-landing-'));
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
                  tool: 'trend_stats',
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
      liveIndexLanding: () => readLiveIndexLanding({ home, toolsProcess: () => tools }),
    });
    const token = 'l'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async () => {
      const res = await fetch(`${origin}/api/live-index/landing`, { headers: { authorization: 'Bearer ' + token } });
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

  it('answers the median lead hours', async () => {
    const { get, close } = await setup(true);
    try {
      assert.deepEqual(await get(), { status: 200, data: { state: 'ready', hours: 2 } });
    } finally {
      await close();
    }
  });

  it('without the read grant, says how to grant it', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get();
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'not-set-up');
      assert.deepEqual(r.data.commands, ['nerv tools grant coordinator/trend_stats']);
    } finally {
      await close();
    }
  });
});
