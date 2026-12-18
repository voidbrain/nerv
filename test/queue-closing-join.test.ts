// F-185-T14 the join: a queue's batch closed through the CLI (steps, sweep, report), then the CLI asks the running
// service for the next batch, planned from work_graph against the other queues' open steps; F-185-T16: a skipped step
// goes first into the next batch, with where it came from, once something changed for it since its skip (B-445-T01).
// Invented steps only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { BATCH_SIZE } from '../src/queues.ts';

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
const T = (n: number) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
const tool = (name: string) => ({
  name,
  description: `Invented ${name}.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
});
// Queue 1's first batch (T01, T02) is done; queue 2 holds T03 and T04 open; T05 to T08 are ready.
const GRAPH = {
  version: 1,
  snapshot: '2026-12-11T09:00:00.000Z',
  nodes: Array.from({ length: 8 }, (_, i) => step(T(i + 1), { placement: i + 1, ...(i < 2 ? { state: 'done' } : {}) })),
  edges: [],
  repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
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

describe('F-185-T14 the join: the next batch is frozen by the service once the batch is closed', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  it('report through the CLI, next through the running server: none of queue 2 open steps; queue-batches serves the report', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-closing-'));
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
    const store = new Store(databasePath(home), undefined, { home });
    Object.assign(store, {
      queueNext: (queue: number) => readQueueNext({ home, toolsProcess: () => tools }, store.queues(), queue),
    });
    const token = 'q'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const port = String((api.address() as AddressInfo).port);
    const cli = (...a: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', ...a],
          {
            env: {
              ...process.env,
              NERV_HOME: home,
              NERV_PORT: port,
              NERV_TOKEN: token,
              GH_HOST: 'nerv-test.invalid',
              GH_TOKEN: '',
            },
          },
          (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    const ok = async (...a: string[]) => {
      const r = await cli(...a);
      assert.equal(r.status, 0, `${a.join(' ')}: ${r.stderr}`);
      return r.stdout;
    };
    try {
      await ok('queue', '1', 'freeze', T(1), T(2), T(8));
      await ok('queue', '2', 'freeze', T(3), T(4));
      await ok('queue', '1', 'done', T(1), '--pr', '11');
      await ok('queue', '1', 'done', T(2), '--pr', '11');
      await ok('queue', '1', 'skip', T(8), '--note', 'invented reason');
      // Before the closing, next is refused and nothing is frozen.
      const early = await fetch(`http://127.0.0.1:${port}/api/queues/1/next`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(early.status, 400);
      assert.match(((await early.json()) as { error: string }).error, /batch 1 is not closed/);
      await ok('queue', '1', 'sweep', 'done', '--note', 'records PR 12');
      const report = join(home, 'report.md');
      writeFileSync(
        report,
        '## Landed\nInvented PR 11.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nFrozen.\n',
      );
      const out = await ok('queue', '1', 'report', '--file', report);
      // B-445-T01 (changed from F-185-T16's carry once): nothing changed for the skipped T08 since its skip, so it stays
      // out; the queue's skip of it holds.
      assert.match(out, /Queue 1, batch 2: 3 steps/);
      const shown = JSON.parse(await ok('queue', '1', '--json')) as { batch: number; steps: { step: string }[] };
      assert.equal(shown.batch, 2);
      assert.deepEqual(
        shown.steps.map((s) => s.step),
        [T(5), T(6), T(7)],
      );
      // Idempotent: the batch is open, so next freezes nothing more.
      assert.match(await ok('queue', '1', 'next'), /batch 2 is open: nothing to freeze/);
      const served = (await (
        await fetch(`http://127.0.0.1:${port}/api/live-index/queue-batches`, {
          headers: { authorization: 'Bearer ' + token },
        })
      ).json()) as {
        batches: {
          queue: number;
          batch: number;
          closing: { sweep: string } | null;
          previous: { report: string } | null;
          carried: { step: string; from: number; reason: string | null }[];
        }[];
      };
      const one = served.batches.find((b) => b.queue === 1)!;
      assert.equal(one.batch, 2);
      assert.equal(one.closing?.sweep, 'open');
      assert.match(one.previous?.report ?? '', /Invented PR 11/);
      assert.equal(served.batches.find((b) => b.queue === 2)!.previous, null);
      assert.deepEqual(one.carried, []);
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

  it('freezes nothing when no step can start, and says so', () => {
    const store = new Store(':memory:');
    try {
      const q = store.queues();
      q.freeze(1, [T(1)]);
      q.progress(1, T(1), { state: 'done', pr: 11 });
      q.sweep(1, 'done', 'records PR 12');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
      const r = q.next(1, GRAPH.nodes.slice(0, 2).map((n) => ({ ...n, kind: 'step' })) as never);
      assert.deepEqual([r.frozen, r.batch?.batch, r.note], [false, 1, 'no step can start now: nothing frozen.']);
    } finally {
      store.close();
    }
  });

  // B-323: the next batch leaves out steps awaiting verification (merged, only closing left), as the queue's next step
  // does (B-294); the river's planned batches still show them, as to verify (freezeBatch, test/batch-river.test.ts).
  it('B-323: the next batch leaves out steps already implemented or with no hours left', () => {
    const store = new Store(':memory:');
    const step = (id: string, placement: number, over: object = {}) => ({
      id: `alpha:${id}`,
      kind: 'step',
      state: 'available',
      status: 'planned',
      agentReady: true,
      remainingHours: 2,
      placement,
      ownerKind: null,
      category: 'code',
      ...over,
    });
    try {
      const q = store.queues();
      q.freeze(1, [T(1)]);
      q.progress(1, T(1), { state: 'done', pr: 11 });
      q.sweep(1, 'done', 'records PR 12');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
      const nodes = [
        step('IMPL', 0, { status: 'implemented', remainingHours: 0 }),
        step('ZERO', 1, { remainingHours: 0 }),
        step('OPEN', 2),
      ];
      assert.deepEqual(
        q.next(1, nodes as never).batch!.steps.map((s) => s.step),
        ['alpha:OPEN'],
      );
    } finally {
      store.close();
    }
  });

  // B-331: a skipped step awaiting verification is not carried either (B-323 checked only the new picks; queue 2
  // batch 13 on 2026-12-11 carried nine merged steps back from batch 12).
  it('B-331: a skipped step already implemented is not carried into the next batch', () => {
    const store = new Store(':memory:');
    const step = (id: string, placement: number, over: object = {}) => ({
      id: `alpha:${id}`,
      kind: 'step',
      state: 'available',
      status: 'planned',
      agentReady: true,
      remainingHours: 2,
      placement,
      ownerKind: null,
      category: 'code',
      ...over,
    });
    try {
      const q = store.queues();
      q.freeze(1, ['alpha:IMPL', 'alpha:OPEN']);
      q.progress(1, 'alpha:IMPL', { state: 'skipped', note: 'invented' });
      q.progress(1, 'alpha:OPEN', { state: 'skipped', note: 'invented' });
      q.sweep(1, 'skipped', 'invented');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
      // B-445-T01: OPEN's skip is marked as the queue first saw it; its record changed before the next freeze.
      q.markSkips(1, [step('IMPL', 0), step('OPEN', 1)] as never);
      const nodes = [
        step('IMPL', 0, { status: 'implemented', remainingHours: 0 }),
        step('OPEN', 1, { title: 'changed' }),
      ];
      const r = q.next(1, nodes as never);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        ['alpha:OPEN'],
      );
      assert.match(r.note ?? '', /alpha:IMPL not carried: awaiting verification/);
    } finally {
      store.close();
    }
  });

  // B-445-T01: carried only once something changed for it since the skip (here its title, before the batch closed).
  it('carries a skipped step once: skipped twice, it stays out and the note says why', () => {
    const store = new Store(':memory:');
    const before = GRAPH.nodes.map((n) => ({ ...n, kind: 'step' })) as never;
    const nodes = GRAPH.nodes.map((n) => ({ ...n, kind: 'step', title: `${n.title}, changed` })) as never;
    const close = (q: ReturnType<Store['queues']>) => {
      q.sweep(1, 'skipped', 'invented');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
    };
    try {
      const q = store.queues();
      q.freeze(1, [T(6)]);
      q.progress(1, T(6), { state: 'skipped', note: 'first reason' });
      q.markSkips(1, before);
      close(q);
      assert.equal(q.next(1, nodes).batch!.steps[0]!.step, T(6));
      for (const s of q.current(1)!.steps)
        q.progress(1, s.step, s.step === T(6) ? { state: 'skipped', note: 'second reason' } : { state: 'done' });
      close(q);
      const r = q.next(1, nodes);
      assert.ok(!r.batch!.steps.some((s) => s.step === T(6)), 'not carried a second time');
      assert.match(r.note, /alpha:F-001-T06 skipped twice: second reason/);
    } finally {
      store.close();
    }
  });

  // F-185-T26: the steps the owner named for the queue go first, in their order; one that is not ready is skipped
  // with its reason, never run out of order; then the Workshop order fills the batch.
  it('F-185-T26: the named steps go first; a named step not ready is skipped with its reason', () => {
    const store = new Store(':memory:');
    const step = (id: string, placement: number, over: object = {}) => ({
      id,
      kind: 'step',
      state: 'available',
      status: 'planned',
      agentReady: true,
      remainingHours: 1,
      placement,
      ownerKind: null,
      category: 'code',
      area: 'core',
      parent: 'alpha:F-001',
      ...over,
    });
    try {
      const q = store.queues();
      q.freeze(2, ['alpha:F-001-T09']);
      const nodes = [
        step('alpha:F-001-T01', 1),
        step('alpha:F-001-T02', 2),
        step('alpha:F-001-T05', 5),
        step('alpha:F-001-T06', 6, { state: 'blocked', agentReady: false }),
        step('alpha:F-001-T07', 7, { state: 'done', status: 'closed', agentReady: false }),
        step('alpha:F-001-T09', 9),
        step('beta:F-001-T05', 10),
      ];
      const r = q.next(1, nodes as never, new Date('2030-01-08T09:00:00.000Z'), new Map(), [
        'F-001-T02',
        'alpha:F-001-T06',
        'F-001-T07',
        'F-001-T09',
        'F-001-T05',
        'F-001-T08',
        'alpha:F-001-T05',
      ]);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        ['alpha:F-001-T02', 'alpha:F-001-T05', 'alpha:F-001-T01', 'beta:F-001-T05'],
      );
      assert.match(
        r.note,
        /alpha:F-001-T06 skipped: not ready \(a dependency is open, it is parked or it needs the owner\)/,
      );
      assert.match(r.note, /alpha:F-001-T07 skipped: done/);
      assert.match(r.note, /alpha:F-001-T09 skipped: taken by another queue or a night draft/);
      assert.match(r.note, /F-001-T05 skipped: more than one repository has it, name it repo:ID/);
      assert.match(r.note, /F-001-T08 skipped: not a step in the work graph/);
      // Already frozen in an earlier batch of this queue: named again, it is left out without a word.
      for (const s of q.current(1)!.steps) q.progress(1, s.step, { state: 'done' });
      q.sweep(1, 'done', 'invented');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
      const again = q.next(1, nodes as never, new Date('2030-01-08T10:00:00.000Z'), new Map(), ['F-001-T02']);
      assert.doesNotMatch(again.note, /F-001-T02/);
    } finally {
      store.close();
    }
  });

  // Review of #1800: named steps fill at most the batch size and its hours; the rest stay named for the next batch.
  it('F-185-T26: named steps are capped at the batch size and hours; the leftovers go into the next batch', () => {
    const store = new Store(':memory:');
    const ids = Array.from({ length: 14 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
    const nodes = ids.map((id, i) => ({
      id,
      kind: 'step',
      state: 'available',
      status: 'planned',
      agentReady: true,
      remainingHours: 0.25,
      placement: i + 1,
      ownerKind: null,
      category: 'code',
      area: 'core',
      parent: 'alpha:F-001',
    }));
    try {
      const q = store.queues();
      const at = new Date('2030-01-08T09:00:00.000Z');
      const first = q.next(1, nodes as never, at, new Map(), ids);
      assert.deepEqual(
        first.batch!.steps.map((s) => s.step),
        ids.slice(0, BATCH_SIZE),
      );
      for (const s of q.current(1)!.steps) q.progress(1, s.step, { state: 'done' });
      q.sweep(1, 'done', 'invented');
      q.report(1, 'Landed, Failed, Waiting on the owner, Next batch: invented.');
      // The first batch's steps are done in the graph too.
      const after = nodes.map((n, i) => (i < BATCH_SIZE ? { ...n, state: 'done', agentReady: false } : n));
      const next = q.next(1, after as never, at, new Map(), ids);
      assert.deepEqual(
        next.batch!.steps.map((s) => s.step),
        ids.slice(BATCH_SIZE),
      );
      // Over the hours: a named step of 5 h, then one of 2 h: the second waits for the next batch.
      const big = [
        { ...nodes[0]!, id: 'beta:F-002-T01', remainingHours: 5 },
        { ...nodes[0]!, id: 'beta:F-002-T02', remainingHours: 2 },
      ];
      const q2 = store.queues();
      const r = q2.next(3, big as never, at, new Map(), ['beta:F-002-T01', 'beta:F-002-T02']);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        ['beta:F-002-T01'],
      );
    } finally {
      store.close();
    }
  });

  it('says next batch not frozen after a crash, and next retries', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-closing-down-'));
    roots.push(home);
    const cli = (...a: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', ...a],
          // Port 9: no service answers, as after a crash between the report and the next batch.
          {
            env: {
              ...process.env,
              NERV_HOME: home,
              NERV_PORT: '9',
              NERV_TOKEN: 'q'.repeat(32),
              GH_HOST: 'nerv-test.invalid',
              GH_TOKEN: '',
            },
          },
          (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    await cli('queue', '1', 'freeze', T(5));
    await cli('queue', '1', 'skip', T(5), '--note', 'invented reason');
    await cli('queue', '1', 'sweep', 'skip', '--note', 'nothing to sweep');
    const report = join(home, 'report.md');
    writeFileSync(report, 'Landed none. Failed none. Waiting on the owner none. Next batch next.');
    const r = await cli('queue', '1', 'report', '--file', report);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Next batch not frozen/);
    assert.match((await cli('queue', '1')).stdout, /Next batch not frozen: nerv queue 1 next/);
    const retry = await cli('queue', '1', 'next');
    assert.notEqual(retry.status, 0);
    assert.match(retry.stderr, /not running/);
  });
});
