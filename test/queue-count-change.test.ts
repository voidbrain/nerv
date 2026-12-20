// B-479: a queue count change keeps each queue's own run, so the supervisor's standing grants (which compare a queue's
// runner and model) are not ended and asked again. Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ForecastSettingsStore } from '../src/forecast-settings-store.ts';
import { runRows, type QueueRun } from '../src/queue-runs.ts';

const NOW = Date.UTC(2030, 0, 8, 0, 0);
const runs: QueueRun[] = [
  { runner: 'claude', model: 'default', start: 'now' },
  { runner: 'claude-sdk', model: 'default', start: 'now' },
  { runner: 'codex', model: 'default', start: 'now' },
  { runner: 'claude', model: 'claude-sonnet-5-5', start: 'now', until: { steps: 30 } },
];

// What the supervisor reads for a queue (holdStanding, stepRunner): the run runRows binds to it.
const bound = (settings: { queues?: number; runs?: readonly QueueRun[] }) =>
  runRows(settings, NOW)[0]!.agents.map((a) => (a.run ? `${a.run.runner}/${a.run.model}` : null));

describe('B-479 a queue count change keeps each queue its own run', () => {
  it('saving 4, 5, then 4 queues with the same runs leaves queues 1 to 4 on the same runs', () => {
    const store = new ForecastSettingsStore(new DatabaseSync(':memory:'));
    const at4 = bound(store.save({ queues: 4, runs }));
    const at5 = bound(store.save({ queues: 5, runs: store.get().runs }));
    assert.deepEqual(at5.slice(0, 4), at4, 'adding a queue moves no run');
    assert.equal(at5[4], null, 'the added queue has none of its own');
    const back = bound(store.save({ queues: 4, runs: store.get().runs }));
    assert.deepEqual(back, at4, 'removing it moves no run');
  });

  it('a page that posts the runs back unstamped after a count change still moves none', () => {
    const store = new ForecastSettingsStore(new DatabaseSync(':memory:'));
    const at4 = bound(store.save({ queues: 4, runs }));
    // The first save at 5 sends the original runs again, without any stamp.
    assert.deepEqual(bound(store.save({ queues: 5, runs })).slice(0, 4), at4);
  });
});
