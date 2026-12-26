// B-512-T01: a Codex job that failed on its usage limit is the header's Codex reading when no other one holds now.
// Neutral invented data; no real store is read.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueGrants, codexLimitHit } from '../src/queue-grants.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { usageView, type AllowanceSnapshot } from '../src/usage-allowance.ts';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const HIT = { at: '2026-12-21T10:45:00.000Z', resetAt: null };
const codex = (observedAt: string, resetsAt: string): AllowanceSnapshot => ({
  provider: 'codex',
  observedAt,
  buckets: [{ bucket: 'default:secondary', usedPercent: 40, windowMinutes: 10080, resetsAt }],
});
const old = codex('2026-11-11T10:00:00.000Z', '2026-11-15T10:00:00.000Z');
const read = (snapshots: AllowanceSnapshot[], hit: { at: string; resetAt: string | null } | null, ran?: string) => {
  const view = usageView(snapshots, NOW, new Map(ran ? [['codex', ran]] : []), [], undefined, hit);
  assert.equal(view.state, 'ready');
  return view.state === 'ready' ? view.providers.filter((p) => p.provider === 'codex') : [];
};

describe('B-512-T01 the Codex reading taken from a usage-limit failure', () => {
  it('says when the limit was hit, states no share used, and no reset when none is known', () => {
    for (const snapshots of [[], [old]]) {
      const [p, ...more] = read(snapshots, HIT);
      assert.equal(more.length, 0);
      assert.deepEqual([p!.observedAt, p!.stale, p!.windows, p!.limitHit], [HIT.at, false, [], HIT]);
    }
    // The source that stopped writing is still named.
    assert.match(read([old], HIT, HIT.at)[0]!.silent ?? '', /collect-codex/);
  });

  it('the newer of the two facts wins: a limit hit after the last reading, or a reading after it', () => {
    const before = codex('2026-12-21T09:00:00.000Z', '2026-12-24T10:00:00.000Z');
    assert.deepEqual(read([before], HIT)[0]!.limitHit, HIT, 'a reading that still holds does not hide a newer limit');
    const after = codex('2026-12-21T11:00:00.000Z', '2026-12-24T10:00:00.000Z');
    assert.equal(read([after], HIT)[0]!.windows[0]!.usedPercent, 40);
    assert.equal(read([after], HIT)[0]!.limitHit, undefined);
    assert.deepEqual(read([], null), []);
  });

  it('is over at its reset, or with none known after the shortest window it could be (5 hours)', () => {
    const before = codex('2026-12-21T06:00:00.000Z', '2026-12-24T10:00:00.000Z');
    assert.deepEqual(read([], { at: HIT.at, resetAt: '2026-12-21T11:00:00.000Z' }), []);
    assert.deepEqual(read([], { at: '2026-12-21T06:59:00.000Z', resetAt: null }), []);
    assert.equal(read([before], { at: '2026-12-21T06:59:00.000Z', resetAt: null })[0]!.windows[0]!.usedPercent, 40);
    assert.equal(read([], { at: '2026-12-21T07:01:00.000Z', resetAt: null }).length, 1);
    const known = { at: '2026-12-19T10:00:00.000Z', resetAt: '2026-12-24T10:00:00.000Z' };
    assert.deepEqual(read([], known)[0]!.limitHit, known);
  });
});

const addJob = (db: DatabaseSync, id: string, runner: string, state: string, cause: string | null, ended: string) =>
  db
    .prepare(
      "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started, ended, cause) VALUES(1, 1, 's', ?, ?, 'default', ?, 1, ?, ?, ?)",
    )
    .run(id, runner, state, ended, ended, cause);

describe('B-512-T01 the failure read from the queue jobs', () => {
  it('is the newest limit failure, until a later Codex job gets through', () => {
    const db = new DatabaseSync(':memory:');
    assert.equal(codexLimitHit(db), null, 'no queue tables yet');
    new QueueGrants(db);
    addJob(db, 'a', 'claude', 'failed', 'quota', '2026-12-21T11:00:00.000Z');
    assert.equal(codexLimitHit(db), null);
    addJob(db, 'b', 'codex', 'failed', 'quota', HIT.at);
    assert.deepEqual(codexLimitHit(db), HIT);
    addJob(db, 'x', 'codex', 'failed', 'signed-out', '2026-12-21T11:20:00.000Z');
    assert.deepEqual(codexLimitHit(db), HIT, 'a later job that failed otherwise did not get through');
    addJob(db, 'c', 'codex', 'ended', null, '2026-12-21T11:30:00.000Z');
    assert.equal(codexLimitHit(db), null, 'a later job ran: the limit is over');
  });

  it('B-512-T02: reads a Codex job by hand (no queue row), kept across a restart, until a later one gets through', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-codex-hand-'));
    try {
      const open = () => {
        const db = new DatabaseSync(join(dir, 'db'));
        return { db, grants: new QueueGrants(db) };
      };
      let { db, grants } = open();
      const at = (iso: string) => new Date(iso);
      grants.endJob('hand-1', 'failed', 'usage limit', at(HIT.at), { cause: 'quota' }, 'codex');
      assert.deepEqual(codexLimitHit(db), HIT, 'no reset known: reset unknown');
      // A restart: the same file, a new connection.
      db.close();
      ({ db, grants } = open());
      assert.deepEqual(codexLimitHit(db), HIT);
      const resetAt = '2026-12-21T15:00:00.000Z';
      grants.endJob(
        'hand-2',
        'failed',
        'usage limit',
        at('2026-12-21T11:00:00.000Z'),
        { cause: 'quota', resetAt },
        'codex',
      );
      assert.deepEqual(codexLimitHit(db), { at: '2026-12-21T11:00:00.000Z', resetAt }, 'the newer limit wins');
      grants.endJob('hand-3', 'failed', 'crash', at('2026-12-21T11:10:00.000Z'), { cause: 'crash' }, 'codex');
      assert.equal(codexLimitHit(db)?.resetAt, resetAt, 'a later failure of another kind did not get through');
      grants.endJob('hand-4', 'ended', 'done', at('2026-12-21T11:20:00.000Z'), {}, 'claude');
      assert.equal(codexLimitHit(db)?.resetAt, resetAt, 'another runner says nothing');
      grants.endJob('hand-5', 'ended', 'done', at('2026-12-21T11:30:00.000Z'), {}, 'codex');
      assert.equal(codexLimitHit(db), null, 'a later Codex job got through');
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('B-512-T02: /api/usage shows the limit a Codex job by hand hit, with its reset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-codex-hand-api-'));
    const runtime = new Runtime(join(dir, 'db'));
    const token = 'd'.repeat(32);
    let server: ReturnType<typeof makeServer> | undefined;
    try {
      await runtime.ready();
      const db = new DatabaseSync(join(dir, 'db'));
      db.exec('PRAGMA busy_timeout = 5000');
      const resetAt = new Date(Date.now() + 3_600_000).toISOString();
      new QueueGrants(db).endJob('hand-1', 'failed', 'usage limit', new Date(), { cause: 'quota', resetAt }, 'codex');
      db.close();
      server = makeServer(runtime, token, { usageStore: join(dir, 'none') });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const body = (await (
        await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: `Bearer ${token}` } })
      ).json()) as { providers?: { provider: string; limitHit?: { resetAt: string | null } }[] };
      assert.deepEqual(
        body.providers?.map((p) => [p.provider, p.limitHit?.resetAt]),
        [['codex', resetAt]],
      );
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is served by /api/usage, given a Runtime as serve does, with no snapshot store at all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-codex-limit-'));
    const runtime = new Runtime(join(dir, 'db'));
    const token = 'c'.repeat(32);
    let server: ReturnType<typeof makeServer> | undefined;
    try {
      await runtime.ready();
      const db = new DatabaseSync(join(dir, 'db'));
      db.exec('PRAGMA busy_timeout = 5000');
      new QueueGrants(db);
      const hitAt = new Date(Date.now() - 60_000).toISOString();
      addJob(db, 'b', 'codex', 'failed', 'quota', hitAt);
      db.close();
      server = makeServer(runtime, token, { usageStore: join(dir, 'none') });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const ask = async () =>
        (
          (await (
            await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: `Bearer ${token}` } })
          ).json()) as { providers?: { provider: string; limitHit?: { at: string } }[] }
        ).providers?.map((p) => [p.provider, p.limitHit?.at]);
      assert.deepEqual(await ask(), [['codex', hitAt]]);
      // Jobs by hand are in no queue table: the service's own job list tells them.
      const byHand = (agent: string, state: string, started: string) =>
        (runtime.codingJobList = async () => [{ agent, state, started }] as never);
      byHand('codex', 'failed', new Date().toISOString());
      assert.deepEqual(await ask(), [['codex', hitAt]]);
      byHand('codex', 'completed', new Date(Date.now() - 3_600_000).toISOString());
      assert.deepEqual(await ask(), [['codex', hitAt]], 'one that started before the limit says nothing');
      byHand('codex', 'completed', new Date().toISOString());
      assert.equal(await ask(), undefined, 'a later job by hand got through: no reading, as before');
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
