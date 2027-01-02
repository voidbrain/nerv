// F-256-T46 the join: a recorded plan change → readLiveIndexGraph through the real tools process. Only the Workshop's
// answer shows it; the queues read Git's graph; only an unfiltered, complete graph forgets a change. Invented steps only.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fingerprint } from '../src/mcp.ts';
import { planCommand } from '../src/plan-change.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndexGraph, readQueuePreview } from '../src/runtime-tools.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { WORK_GRAPH_TOOL, partedGraph, partsIndex, type PartsIndex } from './fixtures/work-graph-parts.ts';
import type { LiveIndexGraphView } from '../src/live-index.ts';

describe('F-256-T46 pending plan changes and the live index graph', () => {
  let home: string;
  let index: PartsIndex;
  let tools: ProcessClient;
  const file = () => join(home, 'plan-changes.json');
  const pending = () => JSON.parse(readFileSync(file(), 'utf8')) as unknown[];
  const options = () => ({ home, toolsProcess: () => tools });
  const graph = async (shown: boolean, query = {}) => {
    const view = await readLiveIndexGraph({ ...options(), shown }, query);
    assert.equal(view.state, 'ready');
    return view.state === 'ready' ? view.graph.nodes : [];
  };
  const placed = async () =>
    (await graph(false)).filter((n) => n.placement !== null).sort((a, b) => a.placement! - b.placement!);

  before(async () => {
    home = mkdtempSync(join(tmpdir(), 'nerv-plan-graph-'));
    // Every open step can start.
    const whole = partedGraph('2026-12-14');
    for (const n of whole.nodes) if (n.state !== 'done') Object.assign(n, { state: 'available', dependsOn: [] });
    index = await partsIndex({ today: '2026-12-14', graph: { ...whole, edges: [] } });
    const grant = { server: 'coordinator', tool: 'work_graph', effect: 'read', eva: '00' };
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url: index.url }],
          grants: [{ ...grant, fingerprint: fingerprint(WORK_GRAPH_TOOL) }],
        },
      }),
    );
    tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
  });
  after(async () => {
    await tools.close();
    index.server.close();
    index.server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  });

  it('a pending move does not change what a queue would freeze', async () => {
    rmSync(file(), { force: true });
    const clean = await readQueuePreview(options(), 1);
    assert.equal(clean.state, 'ready');
    if (clean.state !== 'ready') return;
    const moved = clean.queues[0]!.batch[2]!.id;
    planCommand(['move', moved], home);
    assert.deepEqual(await readQueuePreview(options(), 1), clean);
    const shown = await graph(true);
    assert.equal((shown.find((n) => n.id === moved) as { notInGit?: boolean }).notInGit, true);
  });

  it('a filtered graph forgets no change; the unfiltered one forgets what Git holds', async () => {
    rmSync(file(), { force: true });
    planCommand(['move', (await placed())[0]!.id], home);
    await graph(true, { repo: 'alpha' });
    await graph(false, { lane: 'agent' });
    assert.equal(pending().length, 1);
    await graph(false);
    assert.equal(pending().length, 0);
  });

  it("the Workshop's route answers the shown graph", async () => {
    rmSync(file(), { force: true });
    const moved = (await placed())[3]!.id;
    planCommand(['move', moved], home);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexGraph: (q: object, part?: 'open' | 'done', shown?: boolean) =>
        readLiveIndexGraph({ ...options(), shown }, q, part),
    });
    const token = 'p'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    try {
      const res = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/api/live-index/graph`, {
        headers: { authorization: 'Bearer ' + token },
      });
      const view = (await res.json()) as LiveIndexGraphView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;
      assert.equal((view.graph.nodes.find((n) => n.id === moved) as { notInGit?: boolean }).notInGit, true);
    } finally {
      api.close();
      api.closeAllConnections();
      store.close();
    }
  });
});
