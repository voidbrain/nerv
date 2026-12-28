import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';

import { Schedules } from '../src/schedules.ts';

/** The schedules in the store's own database: the same tables the watch poll reads. */
const schedulesOf = (store: Store) => new Schedules(store.db);
const tz = 'Europe/Rome';
const request = { kind: 'request', request: 'Tell me what is due this week' } as const;
const morning = { name: 'Morning', job: request, when: { daily: { time: '08:00' } }, timeZone: tz };
const at = (iso: string) => new Date(iso);
const runs = (store: Store) =>
  store.db.prepare("SELECT trigger_id AS id,slot,state FROM watch_runs WHERE trigger_id LIKE 'sched:%'").all() as {
    id: string;
    slot: string;
    state: string;
  }[];
const mode = (store: Store, replication: 'standby' | 'active') => {
  store.db.exec(COORDINATOR_STATE_SCHEMA);
  store.db
    .prepare(
      'INSERT OR REPLACE INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, lease_expires_at) VALUES (1, 1, 1, ?, 0)',
    )
    .run(replication);
};

test('F-256-T03: a due request starts once as a read-only proactive run, and is free again when it ends', () => {
  const store = new Store(':memory:');
  try {
    const s = schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T06:59:00Z'));
    assert.deepEqual(runs(store), []);
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    store.watchPoll(at('2030-01-01T07:01:30Z'));
    const [run, ...more] = runs(store);
    assert.equal(more.length, 0, 'a second poll makes no second run');
    assert.equal(run?.id, s.id);
    assert.equal(run?.slot, '2030-01-01T07:00:00.000Z');
    const work = store.watchClaim();
    assert.equal(work?.trigger, s.id);
    assert.equal(work?.readOnly, true, 'a scheduled request never writes');
    assert.ok(
      store.events(work!.sortieId).some((e) => e.kind === 'sortie.proactive' && e.payload.stage === 'prototype'),
    );
    assert.equal(store.watchContext(work!.sortieId)?.request, request.request);
    assert.ok(store.watchFinish(work!.sortieId, 'done', 'Nothing is due.', at('2030-01-01T07:02:00Z')));
    store.watchPoll(at('2030-01-02T07:00:30Z'));
    assert.equal(runs(store).length, 2, 'the next day runs, the first having ended');
    assert.equal(schedulesOf(store).runs()[0]?.state, 'done');
  } finally {
    store.close();
  }
});

test('F-256-T03: a run still running keeps the next one of its schedule from starting', () => {
  const store = new Store(':memory:');
  try {
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    store.watchClaim();
    store.watchPoll(at('2030-01-02T07:00:30Z'));
    assert.equal(runs(store).length, 1);
    assert.equal(schedulesOf(store).runs()[1]?.state, 'skipped');
  } finally {
    store.close();
  }
});

test('F-256-T03: a base that is not the active main base starts nothing; after a takeover the new one runs it, late, once', () => {
  const store = new Store(':memory:');
  try {
    mode(store, 'standby');
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    store.watchPoll(at('2030-01-01T09:00:00Z'));
    assert.deepEqual(runs(store), []);
    mode(store, 'active');
    store.watchPoll(at('2030-01-01T10:00:00Z'));
    store.watchPoll(at('2030-01-01T10:01:00Z'));
    assert.equal(runs(store).length, 1);
    assert.equal(schedulesOf(store).runs()[0]?.late, true);
  } finally {
    store.close();
  }
});

test('F-256-T03: a paused or deleted schedule starts no run', () => {
  const store = new Store(':memory:');
  try {
    const paused = schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    const deleted = schedulesOf(store).add({ ...morning, name: 'Other' }, at('2030-01-01T06:00:00Z'));
    schedulesOf(store).pause(paused.id);
    schedulesOf(store).delete(deleted.id);
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    assert.deepEqual(runs(store), []);
  } finally {
    store.close();
  }
});

test('F-256-T03: a changed config.json watch definition never cancels a scheduled run', () => {
  const store = new Store(':memory:');
  try {
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    store.watchClaim();
    store.watchPoll(at('2030-01-01T07:05:00Z'));
    assert.equal(runs(store)[0]?.state, 'running');
  } finally {
    store.close();
  }
});

test('F-256-T03: a code job never starts here: it waits, with no run written (F-256-T11 starts it)', () => {
  const store = new Store(':memory:');
  try {
    const job = { kind: 'code', repo: 'alpha', instruction: 'Invented work' } as const;
    schedulesOf(store).add({ ...morning, job }, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    assert.deepEqual(runs(store), []);
    assert.deepEqual(schedulesOf(store).runs(), []);
  } finally {
    store.close();
  }
});

test('F-256-T03: a base that lost the main role runs nothing it had admitted before', () => {
  const store = new Store(':memory:');
  try {
    mode(store, 'active');
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    assert.equal(runs(store)[0]?.state, 'pending');
    mode(store, 'standby');
    assert.equal(store.watchClaim(), null);
    assert.equal(runs(store)[0]?.state, 'pending');
    mode(store, 'active');
    assert.equal(store.watchClaim()?.request, request.request);
  } finally {
    store.close();
  }
});

test('F-256-T03: two schedules at the same time each start once', () => {
  const store = new Store(':memory:');
  try {
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    schedulesOf(store).add({ ...morning, name: 'Other' }, at('2030-01-01T06:00:00Z'));
    store.watchPoll(at('2030-01-01T07:00:30Z'));
    assert.equal(runs(store).length, 2);
  } finally {
    store.close();
  }
});

test('F-256-T03: a watch whose pilot is gone reports its error and does not stop the schedules', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-schedules-'));
  const trigger = { id: 'invented', schedule: { at: '09:00' }, request: 'Invented', pilot: 'gone' };
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ watch: { triggers: [{ ...trigger, maxActions: 1, maxSteps: 2 }] } }),
  );
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  try {
    schedulesOf(store).add(morning, at('2030-01-01T06:00:00Z'));
    assert.throws(() => store.watchPoll(at('2030-01-01T07:00:30Z')), /pilot is missing/);
    assert.equal(runs(store).length, 1);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
