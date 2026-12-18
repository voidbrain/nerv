// B-439-T06: a usage source that stops is flagged within a day: a provider whose newest reading is older than a day
// while it ran jobs is named with the command that should write it (the statusLine that broke on 2026-11-28).
// Neutral invented snapshots; no real store is read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueGrants, runnerLastStarts } from '../src/queue-grants.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { silentSources, usageView, type AllowanceSnapshot } from '../src/usage-allowance.ts';

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const bucket = { bucket: 'seven_day', usedPercent: 18, windowMinutes: 10080, resetsAt: '2026-12-22T00:00:00.000Z' };
const snap = (provider: string, observedAt: string): AllowanceSnapshot => ({
  provider,
  observedAt,
  buckets: [bucket],
});

describe('B-439-T06 a silent usage source', () => {
  it('flags a provider older than a day that ran a job since, naming the command', () => {
    const snaps = [snap('claude', '2026-12-16T12:00:00.000Z'), snap('codex', '2026-12-18T11:00:00.000Z')];
    const ran = new Map([
      ['claude', '2026-12-18T09:00:00.000Z'],
      ['codex', '2026-12-18T09:00:00.000Z'],
    ]);
    const silent = silentSources(snaps, ran, NOW);
    assert.deepEqual(
      silent.map((s) => s.provider),
      ['claude'],
    );
    assert.match(silent[0]!.command, /statusLine/);
    assert.match(silent[0]!.command, /claude-status/);
    assert.equal(silent[0]!.ageMinutes, 2880);
  });

  it('does not flag a provider that ran no job in the last day, or a reading under a day old', () => {
    const snaps = [snap('claude', '2026-12-10T12:00:00.000Z'), snap('codex', '2026-12-18T00:00:00.000Z')];
    const ran = new Map([
      ['claude', '2026-12-15T09:00:00.000Z'],
      ['codex', '2026-12-18T09:00:00.000Z'],
    ]);
    assert.deepEqual(silentSources(snaps, ran, NOW), []);
  });

  it('puts the same flag on the bar: the provider carries the command that should write it', () => {
    const snaps = [snap('claude', '2026-12-16T12:00:00.000Z')];
    const view = usageView(snaps, NOW, new Map([['claude', '2026-12-18T09:00:00.000Z']]));
    assert.equal(view.state, 'ready');
    if (view.state === 'ready') assert.match(view.providers[0]!.silent ?? '', /claude-status/);
    const quiet = usageView(snaps, NOW);
    if (quiet.state === 'ready') assert.equal(quiet.providers[0]!.silent, undefined);
  });

  it('reads each runner’s newest job start from the queue jobs', () => {
    const db = new DatabaseSync(':memory:');
    new QueueGrants(db);
    const add = db.prepare(
      "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(1, 1, 's', ?, ?, 'default', 'ended', 1, ?)",
    );
    add.run('a', 'claude', '2026-12-17T10:00:00.000Z');
    add.run('b', 'claude', '2026-12-18T10:00:00.000Z');
    add.run('c', 'codex', '2026-12-16T10:00:00.000Z');
    assert.deepEqual(
      [...runnerLastStarts(db)],
      [
        ['claude', '2026-12-18T10:00:00.000Z'],
        ['codex', '2026-12-16T10:00:00.000Z'],
      ],
    );
    assert.deepEqual([...runnerLastStarts(new DatabaseSync(':memory:'))], []);
  });
});

// The joins: what `serve` really wires (a Runtime, which has no `db`) and what `nerv doctor` reports.
const DAY = 86_400_000;
const addJob = (db: DatabaseSync, runner: string, started: string) => {
  new QueueGrants(db);
  db.prepare(
    "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(1, 1, 's', ?, ?, 'default', 'ended', 1, ?)",
  ).run('job-' + runner, runner, started);
};
const usageDir = (observedAt: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-silent-usage-'));
  mkdirSync(join(dir, 'allowances'));
  const resetsAt = new Date(Date.now() + 3 * DAY).toISOString();
  writeFileSync(
    join(dir, 'allowances', 'c'.repeat(64) + '.json'),
    JSON.stringify({
      version: 1,
      source: 'test',
      eventId: 'e-silent',
      provider: 'claude',
      observedAt,
      buckets: [{ bucket: 'seven_day', usedPercent: 18, windowMinutes: 10080, resetsAt }],
    }),
  );
  return dir;
};

describe('B-439-T06 a silent usage source, across the joins', () => {
  it('the served /api/usage, given a Runtime as serve does, says the source stopped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-silent-rt-'));
    const usage = usageDir(new Date(Date.now() - 2 * DAY).toISOString());
    const runtime = new Runtime(join(dir, 'db'));
    const token = 'u'.repeat(32);
    let server: ReturnType<typeof makeServer> | undefined;
    try {
      await runtime.ready();
      const db = new DatabaseSync(join(dir, 'db'));
      db.exec('PRAGMA busy_timeout = 5000');
      addJob(db, 'claude', new Date(Date.now() - 3_600_000).toISOString());
      db.close();
      server = makeServer(runtime, token, { usageStore: usage });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const r = await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: `Bearer ${token}` } });
      const view = (await r.json()) as { state: string; providers: { provider: string; silent?: string }[] };
      assert.equal(view.state, 'ready');
      assert.match(view.providers.find((p) => p.provider === 'claude')?.silent ?? '', /claude-status/);
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await runtime.close();
      for (const d of [dir, usage]) rmSync(d, { recursive: true, force: true });
    }
  });

  it('nerv doctor lists the silent source with the command that should write it', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-silent-home-'));
    const usage = usageDir(new Date(Date.now() - 2 * DAY).toISOString());
    const before = process.env.NERV_WORK_USAGE_STORE;
    process.env.NERV_WORK_USAGE_STORE = usage;
    const store = new Store(':memory:', undefined, { home });
    try {
      addJob(store.db, 'claude', new Date(Date.now() - 3_600_000).toISOString());
      const sources = (store.doctor() as { usageSources: { provider: string; command: string }[] }).usageSources;
      assert.deepEqual(
        sources.map((s) => s.provider),
        ['claude'],
      );
      assert.match(sources[0]!.command, /claude-status/);
    } finally {
      if (before === undefined) delete process.env.NERV_WORK_USAGE_STORE;
      else process.env.NERV_WORK_USAGE_STORE = before;
      store.close();
      for (const d of [home, usage]) rmSync(d, { recursive: true, force: true });
    }
  });
});
