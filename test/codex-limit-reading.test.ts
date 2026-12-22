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
  it('shows the limit used up with no reading, or only one of a window that is over', () => {
    for (const snapshots of [[], [old]]) {
      const [p, ...more] = read(snapshots, HIT);
      assert.equal(more.length, 0);
      assert.deepEqual([p!.observedAt, p!.stale, p!.windows.length], [HIT.at, false, 1]);
      const w = p!.windows[0]!;
      assert.deepEqual([w.bucket, w.letter, w.usedPercent, w.tone], ['limit', 'L', 100, 'danger']);
    }
    // The source that stopped writing is still named.
    assert.match(read([old], HIT, HIT.at)[0]!.silent ?? '', /collect-codex/);
  });

  it('a reading that still holds, or one newer than the failure, stays', () => {
    const live = codex('2026-12-21T09:00:00.000Z', '2026-12-24T10:00:00.000Z');
    assert.equal(read([live], HIT)[0]!.windows[0]!.usedPercent, 40);
    const newer = codex('2026-12-21T11:00:00.000Z', '2026-12-21T11:30:00.000Z');
    assert.equal(read([newer], HIT)[0]!.windows[0]!.usedPercent, 40);
    assert.deepEqual(read([], null), []);
  });

  it('a failure past its reset, or older than the longest Codex window with none, is no current reading', () => {
    assert.deepEqual(read([], { at: HIT.at, resetAt: '2026-12-21T11:00:00.000Z' }), []);
    assert.deepEqual(read([], { at: '2026-12-13T10:00:00.000Z', resetAt: null }), []);
    assert.equal(
      read([], { at: HIT.at, resetAt: '2026-12-24T10:00:00.000Z' })[0]!.windows[0]!.resetsAt?.slice(0, 10),
      '2026-12-24',
    );
  });
});

const addJob = (db: DatabaseSync, id: string, runner: string, state: string, cause: string | null, ended: string) =>
  db
    .prepare(
      "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started, ended, cause) VALUES(1, 1, 's', ?, ?, 'default', ?, 1, ?, ?, ?)",
    )
    .run(id, runner, state, ended, ended, cause);

describe('B-512-T01 the failure read from the queue jobs', () => {
  it('is the newest ended Codex job, only when it failed on the limit', () => {
    const db = new DatabaseSync(':memory:');
    assert.equal(codexLimitHit(db), null, 'no queue tables yet');
    new QueueGrants(db);
    addJob(db, 'a', 'claude', 'failed', 'quota', '2026-12-21T11:00:00.000Z');
    assert.equal(codexLimitHit(db), null);
    addJob(db, 'b', 'codex', 'failed', 'quota', HIT.at);
    assert.deepEqual(codexLimitHit(db), HIT);
    addJob(db, 'c', 'codex', 'ended', null, '2026-12-21T11:30:00.000Z');
    assert.equal(codexLimitHit(db), null, 'a later job ran: the limit is over');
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
      addJob(db, 'b', 'codex', 'failed', 'quota', new Date(Date.now() - 60_000).toISOString());
      db.close();
      server = makeServer(runtime, token, { usageStore: join(dir, 'none') });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const r = await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: `Bearer ${token}` } });
      const view = (await r.json()) as {
        state: string;
        providers: { provider: string; windows: { letter: string }[] }[];
      };
      assert.equal(view.state, 'ready');
      assert.deepEqual(
        view.providers.map((p) => [p.provider, p.windows[0]!.letter]),
        [['codex', 'L']],
      );
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
