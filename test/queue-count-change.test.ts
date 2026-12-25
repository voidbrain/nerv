// B-479: a queue count change keeps each queue's own run: what the River's what-if shows is what Apply saves, and the
// supervisor asks only for the queues that were added (test/queue-standing-grant.test.ts). Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { ForecastSettingsStore } from '../src/forecast-settings-store.ts';
import { addRun, runRows, type QueueRun } from '../src/queue-runs.ts';

const NOW = Date.UTC(2030, 0, 8);
const runs: QueueRun[] = [
  { runner: 'claude', model: 'default', start: 'now' },
  { runner: 'antigravity', model: 'default', start: 'now' },
  { runner: 'claude', model: 'default', start: NOW + 14 * 3_600_000 },
];
// The run each queue holds, as the River's heads, the forecast and the supervisor read it.
const bound = (settings: { queues?: number; runs?: readonly QueueRun[] }) =>
  runRows(settings, NOW)[0]!.agents.map((a) => a.run?.runner ?? null);
const open = () => new ForecastSettingsStore(new DatabaseSync(':memory:'));

describe('B-479 a queue count change keeps each queue its own run', () => {
  it('What if +1, then Apply: the first queues keep the runner the preview shows, the added one has none', () => {
    const store = open();
    store.save({ queues: 2, runs });
    const preview = bound({ ...store.get(), queues: 2 });
    assert.deepEqual(preview, ['claude', 'antigravity']);
    // Apply posts the saved settings back with one queue more (web/src/river-view.ts, applyWhatIf).
    store.save({ ...store.get(), queues: 3 });
    assert.deepEqual(bound(store.get()), [...preview, null]);
    assert.equal(runRows(store.get(), NOW)[1]!.agents[0]!.queue, 4, 'the later queue is numbered after them');
  });

  it('a page that still holds the runs as it first sent them moves none either', () => {
    const store = open();
    store.save({ queues: 2, runs });
    store.save({ queues: 3, runs });
    assert.deepEqual(bound(store.get()), ['claude', 'antigravity', null]);
  });

  it('one queue fewer ends that queue’s run only, and one more later starts without it', () => {
    const store = open();
    store.save({ queues: 2, runs });
    store.save({ ...store.get(), queues: 1 });
    assert.deepEqual(bound(store.get()), ['claude']);
    store.save({ ...store.get(), queues: 2 });
    assert.deepEqual(bound(store.get()), ['claude', null]);
  });

  it('+ Queue after a lower count runs what was just chosen, not the run the old queue had', () => {
    const store = open();
    store.save({ queues: 2, runs });
    store.save({ ...store.get(), queues: 1 });
    store.save(addRun(store.get(), { runner: 'codex', model: 'default', start: 'now' }));
    assert.deepEqual(bound(store.get()), ['claude', 'codex']);
  });
});
