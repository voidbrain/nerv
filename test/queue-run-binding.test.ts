// B-479-T01: a run names its queue, so a count change moves none; settings saved before that keep every run where it was.
// The cases beside test/queue-count-change.test.ts. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { ForecastSettingsStore } from '../src/forecast-settings-store.ts';
import { changeQueueAgent } from '../src/queue-run-change.ts';
import { addRun, laterRuns, runRows, type QueueRun, type RunSettings } from '../src/queue-runs.ts';

const NOW = Date.UTC(2030, 0, 8);
const run = (runner: QueueRun['runner'], more: Partial<QueueRun> = {}): QueueRun => ({
  runner,
  model: 'default',
  start: 'now',
  ...more,
});
const bound = (settings: RunSettings) => runRows(settings, NOW)[0]!.agents.map((a) => a.run?.runner ?? null);
const THREE = [run('claude'), run('codex'), run('antigravity')];

/** A store whose row an older NERV wrote: no run names its queue. */
function olderStore(settings: object) {
  const db = new DatabaseSync(':memory:');
  const store = new ForecastSettingsStore(db);
  const text = JSON.stringify(settings);
  db.prepare('INSERT INTO forecast_settings(id, settings) VALUES(1, ?)').run(text);
  const row = () => (db.prepare('SELECT settings FROM forecast_settings').get() as { settings: string }).settings;
  return { store, text, row };
}

describe('B-479 a run names its queue', () => {
  it('claude, codex, antigravity: lowered to 2 the last one goes, raised to 4 no queue changes its agent', () => {
    const store = new ForecastSettingsStore(new DatabaseSync(':memory:'));
    store.save({ queues: 3, runs: THREE });
    store.save({ ...store.get(), queues: 2 });
    assert.deepEqual(bound(store.get()), ['claude', 'codex']);
    store.save({ ...store.get(), queues: 4 });
    assert.deepEqual(bound(store.get()), ['claude', 'codex', null, null]);
  });

  it('settings from before: reading writes nothing and every queue keeps the run it had, then through count changes', () => {
    // Queue 1 had no run of its own; a run no queue was left for (the first) held none.
    for (const [queues, runs, held] of [
      [3, THREE, ['claude', 'codex', 'antigravity']],
      [4, THREE, [null, 'claude', 'codex', 'antigravity']],
      [2, THREE, ['codex', 'antigravity']],
    ] as const) {
      const { store, text, row } = olderStore({ queues, runs });
      assert.deepEqual(bound(store.get()), held);
      assert.equal(row(), text);
      store.save({ ...store.get(), queues: queues + 1 });
      assert.deepEqual(bound(store.get()), [...held, null]);
      store.save({ ...store.get(), queues: queues - 1 });
      assert.deepEqual(bound(store.get()), held.slice(0, -1));
    }
  });

  it('settings from before keep their later runs and everything else; with no queue count nothing is dropped', () => {
    const later = run('codex', { start: NOW + 3_600_000 });
    const { store } = olderStore({ queues: 1, hoursPerDay: 4, runs: [later, run('claude')] });
    assert.deepEqual(store.get(), { queues: 1, hoursPerDay: 4, runs: [later, run('claude', { queue: 1 })] });
    assert.deepEqual(olderStore({ runs: THREE }).store.get().runs, THREE);
  });

  it('a page from before that adds a queue moves no run: its new run takes the new queue', () => {
    const { store } = olderStore({ queues: 2, runs: [run('claude')] });
    assert.deepEqual(bound(store.get()), [null, 'claude']);
    store.save({ queues: 3, runs: [run('claude'), run('codex')] });
    assert.deepEqual(bound(store.get()), [null, 'claude', 'codex']);
  });

  it('an agent changed from the menu stays on its queue', () => {
    const store = new ForecastSettingsStore(new DatabaseSync(':memory:'));
    store.save({ queues: 3, runs: THREE });
    store.save(changeQueueAgent(store.get(), 2, 'opencode-local', 'default', NOW));
    store.save({ ...store.get(), queues: 4 });
    assert.deepEqual(bound(store.get()), ['claude', 'opencode-local', 'antigravity', null]);
  });

  it('a list full of later runs drops the earliest of them, never the run of a queue', () => {
    const later = Array.from({ length: 7 }, (_, i) => run('codex', { start: NOW + (7 - i) * 3_600_000 }));
    const out = addRun({ queues: 1, runs: [run('claude'), ...later] }, run('antigravity'));
    assert.deepEqual(bound(out), ['claude', 'antigravity']);
    assert.equal(out.runs.length, 8);
    assert.ok(!laterRuns(out, NOW).some((r) => r.start === NOW + 3_600_000));
    const full = { queues: 8, runs: Array.from({ length: 8 }, () => run('claude')) };
    assert.throws(() => addRun(full, run('codex', { start: NOW + 1 })), /at most 8 queue runs/);
  });
});
