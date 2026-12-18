// B-439-T06: a usage source that stops is flagged within a day: a provider whose newest reading is older than a day
// while it ran jobs is named with the command that should write it (the statusLine that broke on 2026-11-28).
// Neutral invented snapshots; no real store is read.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueGrants, runnerLastStarts } from '../src/queue-grants.ts';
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
