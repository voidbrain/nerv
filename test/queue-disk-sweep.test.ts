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

function world(
  language: 'en' | 'it' = 'en',
  quiet?: (now: Date) => boolean,
  /** What a sweep does to the free space (B-441-T14); default: frees nothing. */
  onSweep?: (setFree: (gb: number) => void, breakFree: () => void) => void,
  /** A sweep waits for this before it frees anything (B-441-T14 review of #2024); default: no wait. */
  gate?: Promise<void>,
) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  let clock = new Date('2030-01-08T10:00:00Z');
  let freeGB = 50;
  let freeBroken = false;
  let over: { load: number; cores: number; at: string } | null = null;
  const notes: string[] = [];
  const acts: unknown[] = [];
  const swept: string[] = [];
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
    freeGB: () => {
      if (freeBroken) throw new Error('statfs failed (invented)');
      return freeGB;
    },
    sweep: async (repo) => {
      swept.push(repo);
      await gate;
      onSweep?.(
        (gb) => (freeGB = gb),
        () => (freeBroken = true),
      );
    },
    now: () => clock,
    overload: () => over,
    ...(quiet ? { quiet } : {}),
  });
  return {
    q,
    notes,
    acts,
    swept,
    supervisor,
    setOver: (now: typeof over) => (over = now),
    setFree: (gb: number) => (freeGB = gb),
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

  it('F-256-T19: starts nothing while the load of the machine is too high, and goes on by itself after', async () => {
    const w = world('it');
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    w.setOver({ load: 12.34, cores: 8, at: '2030-01-08T09:00:00Z' });
    await w.supervisor.tick();
    const [held] = w.supervisor.status();
    assert.deepEqual(
      [held?.wait, held?.causes],
      ['aspetta questa macchina: il carico era 12.3 su 8 core alle 09:00 (più vecchio di 2 minuti)', ['load']],
    );
    assert.deepEqual(w.acts, []);
    w.setOver(null);
    await w.supervisor.tick();
    assert.notDeepEqual(w.supervisor.status()[0]?.causes, ['load']);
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
    await new Promise((r) => setImmediate(r));
    await w.supervisor.tick();
    assert.deepEqual(w.acts, [], 'no start card while the disk is low');
    // B-441-T14: the notice, then one more once the sweep leaves the disk still low.
    assert.equal(w.notes.length, 2, 'two inbox notices, not one per pass');
    assert.match(w.notes[0]!, /12\.0 GB free/);
    assert.deepEqual(w.supervisor.status()[0]!.causes, ['disk']);
    assert.deepEqual(w.swept, ['alpha', 'beta'], 'a low disk sweeps once at the start of the spell');
    w.setFree(25);
    await w.supervisor.tick();
    assert.equal(w.acts.length, 1, 'the queue goes on');
    w.setFree(5);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 3, 'a new spell says it again');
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
    await new Promise((r) => setImmediate(r));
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

  it('B-441-T14: logs what the low-disk sweep freed in one line, and says so if the disk is still low', async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      const w = world();
      w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
      w.setFree(12);
      await w.supervisor.tick();
      await new Promise((r) => setImmediate(r));
      await w.supervisor.tick();
      const sweepLines = lines.filter((l) => /worktree sweep/i.test(l));
      assert.equal(sweepLines.length, 1, 'one queue-log line per low spell');
      assert.match(sweepLines[0]!, /freed 0\.0 GB/);
      assert.match(sweepLines[0]!, /12\.0 GB free/);
      assert.equal(w.notes.length, 2, 'the low-disk notice, then the still-low result');
      assert.match(w.notes[1]!, /still under 20 GB/);
      await w.supervisor.tick();
      assert.equal(w.notes.length, 2, 'said once');
    } finally {
      console.log = log;
    }
  });

  it('B-441-T14: a sweep that brings the disk back says nothing more than the log line', async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      const w = world('en', undefined, (set) => set(30));
      w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
      w.setFree(12);
      await w.supervisor.tick();
      await new Promise((r) => setImmediate(r));
      await w.supervisor.tick();
      assert.ok(
        lines.some((l) => /freed 18\.0 GB/.test(l)),
        lines.join('\n'),
      );
      assert.equal(w.notes.length, 1, 'only the first notice');
    } finally {
      console.log = log;
    }
  });

  it('B-441-T14 review of #2024: a free-space read that fails after the sweep is logged, not left unhandled', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const errors: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(' '));
    try {
      const w = world('en', undefined, (_set, breakFree) => breakFree());
      w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
      w.setFree(12);
      await w.supervisor.tick();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(unhandled, [], 'no unhandled rejection');
      assert.ok(
        errors.some((l) => /worktree sweep/i.test(l) && /statfs failed/.test(l)),
        errors.join('\n'),
      );
    } finally {
      console.error = error;
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('B-441-T14 review of #2024: a new low spell during a running sweep waits for it and logs once', async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const w = world('en', undefined, (set) => set(15), gate);
      w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
      w.setFree(12);
      await w.supervisor.tick();
      w.setFree(30);
      await w.supervisor.tick();
      w.setFree(12);
      await w.supervisor.tick();
      await new Promise((r) => setImmediate(r));
      await w.supervisor.tick();
      assert.deepEqual(w.swept, ['alpha', 'beta'], 'the running sweep is not started again');
      assert.deepEqual(
        lines.filter((l) => /worktree sweep/i.test(l)),
        [],
        'no line for a sweep that has not ended',
      );
      assert.equal(w.notes.length, 2, 'one notice per spell, no still-low result yet');
      release();
      await new Promise((r) => setImmediate(r));
      await w.supervisor.tick();
      const sweepLines = lines.filter((l) => /worktree sweep/i.test(l));
      assert.equal(sweepLines.length, 1, 'one line, for the spell that is on');
      assert.match(sweepLines[0]!, /freed 3\.0 GB, 15\.0 GB free/);
      assert.equal(w.notes.length, 3);
      assert.match(w.notes[2]!, /15\.0 GB/);
    } finally {
      console.log = log;
    }
  });

  it('says the pause in Italian when NERV speaks Italian', async () => {
    const w = world('it');
    w.q.freeze(1, [T1], new Date('2030-01-08T09:00:00Z'));
    w.setFree(12);
    await w.supervisor.tick();
    assert.match(w.notes[0]!, /12\.0 GB liberi/);
  });
});
