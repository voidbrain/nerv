// B-440-T01: the disk filled on 2026-12-17 because no worktree sweep ran after the night's batches and nothing stopped
// the queues before the disk was full. The supervisor now runs the sweep for every coding repo when a batch ends and
// once a night, and starts no new job while free space is under the minimum (one inbox notice), resuming when it is
// back. Across the join: queue store → supervisor → sweep call and notice. Invented repos and steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const T1 = 'alpha:F-001-T01';

function world(language: 'en' | 'it' = 'en', quiet?: (now: Date) => boolean) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  let clock = new Date('2030-01-08T10:00:00Z');
  let freeGB = 50;
  const notes: string[] = [];
  const acts: unknown[] = [];
  const swept: string[] = [];
  let onSweep: (() => void) | undefined;
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [],
    repos: () => ['alpha', 'beta'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => language,
    note: () => undefined,
    approval: () => null,
    act: async (action) => {
      acts.push(action);
      return { approvalId: 'ap-1', outcome: 'approval', reason: 'invented' };
    },
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    notify: (message) => notes.push(message),
    timeZone: () => 'UTC',
    freeGB: () => freeGB,
    sweep: async (repo) => {
      swept.push(repo);
      onSweep?.();
    },
    now: () => clock,
    ...(quiet ? { quiet } : {}),
  });
  return {
    q,
    notes,
    acts,
    swept,
    supervisor,
    setFree: (gb: number) => (freeGB = gb),
    onSweep: (fn: () => void) => (onSweep = fn),
    at: (iso: string) => (clock = new Date(iso)),
  };
}

describe('B-440-T01 the sweep after a batch and the free-disk guard', () => {
  it('sweeps every coding repo once when a batch ends', async () => {
    const w = world();
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    await w.supervisor.tick();
    assert.deepEqual(w.swept, [], 'the batch is still running');
    w.q.progress(1, T1, { state: 'done', pr: 7 }, new Date('2030-01-08T10:00:00Z'));
    await w.supervisor.tick();
    assert.deepEqual(w.swept, ['alpha', 'beta']);
    await w.supervisor.tick();
    assert.deepEqual(w.swept, ['alpha', 'beta'], 'once per batch, not every pass');
  });

  it('sweeps every coding repo once a night, at 03:00 in the owner time zone', async () => {
    const w = world();
    await w.supervisor.tick();
    assert.deepEqual(w.swept, [], 'before 03:00');
    w.at('2030-01-09T03:05:00Z');
    await w.supervisor.tick();
    assert.deepEqual(w.swept, ['alpha', 'beta']);
    w.at('2030-01-09T04:00:00Z');
    await w.supervisor.tick();
    assert.deepEqual(w.swept, ['alpha', 'beta'], 'once that night');
    w.at('2030-01-10T03:00:00Z');
    await w.supervisor.tick();
    assert.equal(w.swept.length, 4, 'and again the next night');
  });

  it('under 20 GB free starts no new job, says so once, and resumes when space is back', async () => {
    const w = world();
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    w.setFree(12);
    await w.supervisor.tick();
    await w.supervisor.tick();
    assert.deepEqual(w.acts, [], 'no start card while the disk is low');
    assert.equal(w.notes.length, 1, 'one inbox notice, not one per pass');
    assert.match(w.notes[0]!, /12\.0 GB free/);
    assert.deepEqual(w.supervisor.status()[0]!.causes, ['disk']);
    assert.deepEqual(w.swept, ['alpha', 'beta'], 'a low disk sweeps once at the start of the spell');
    w.setFree(25);
    await w.supervisor.tick();
    assert.equal(w.acts.length, 1, 'the queue goes on');
    w.setFree(5);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 2, 'a new spell says it again');
  });

  it('holds the low-disk notice during quiet hours and says it after them if the disk is still low', async () => {
    // Review of #1932: the notice was sent at night, unlike the stuck card; the pause itself still happens at once.
    const quietHours = (now: Date) => now.getUTCHours() >= 23 || now.getUTCHours() < 8;
    const w = world('en', quietHours);
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    w.at('2030-01-09T02:00:00Z');
    w.setFree(12);
    await w.supervisor.tick();
    assert.deepEqual(w.supervisor.status()[0]!.causes, ['disk'], 'the queue pauses at once');
    assert.deepEqual(w.acts, []);
    assert.deepEqual(w.swept, ['alpha', 'beta'], 'and sweeps at once');
    assert.deepEqual(w.notes, [], 'no notice in quiet hours');
    w.at('2030-01-09T08:05:00Z');
    w.setFree(11);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1, 'said at the first pass after quiet hours');
    assert.match(w.notes[0]!, /11\.0 GB free/);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1, 'once per spell');

    const v = world('en', quietHours);
    v.at('2030-01-09T02:00:00Z');
    v.setFree(12);
    await v.supervisor.tick();
    v.setFree(30);
    await v.supervisor.tick();
    v.at('2030-01-09T08:05:00Z');
    await v.supervisor.tick();
    assert.deepEqual(v.notes, [], 'a spell that ended during quiet hours is not said');
  });

  it('B-441-T14: the low-disk sweep says what it freed once, and says so when the disk is still low', async () => {
    const w = world();
    w.setFree(12);
    w.onSweep(() => w.setFree(15));
    await w.supervisor.tick();
    await w.supervisor.tick();
    const after = w.notes.filter((n) => /freed/.test(n));
    assert.equal(after.length, 1, 'one line per spell, not one per repository or pass');
    assert.match(after[0]!, /freed 3\.0 GB/);
    assert.match(after[0]!, /15\.0 GB free, still under 20 GB/);

    const v = world();
    v.setFree(12);
    v.onSweep(() => v.setFree(26));
    await v.supervisor.tick();
    await v.supervisor.tick();
    const ok = v.notes.filter((n) => /freed/.test(n));
    assert.equal(ok.length, 1);
    assert.match(ok[0]!, /freed 14\.0 GB/);
    assert.doesNotMatch(ok[0]!, /still under/);

    const it = world('it');
    it.setFree(12);
    it.onSweep(() => it.setFree(15));
    await it.supervisor.tick();
    await it.supervisor.tick();
    assert.match(it.notes.find((n) => /ha liberato/.test(n)) ?? '', /liberato 3\.0 GB.*ancora sotto i 20 GB/);
  });

  it('says the pause in Italian when NERV speaks Italian', async () => {
    const w = world('it');
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    w.setFree(12);
    await w.supervisor.tick();
    assert.match(w.notes[0]!, /12\.0 GB liberi/);
  });
});
