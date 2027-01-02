// F-256-T19: the keeper of the machine, on invented bases, folders and a fake clock: what it reads each hour, what it
// leaves so that code can look again, and that late, stuck, not read and not proven are never green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HeardUsage } from '../src/kaji-link.ts';
import { KeeperStore } from '../src/keeper.ts';
import {
  backupReading,
  diskReading,
  loadReading,
  MACHINE_SCHEDULE,
  MachineKeeper,
  restoreReading,
  type MachineSample,
  type MachineSources,
} from '../src/machine-keeper.ts';
import type { DataFolder, Drill } from '../src/restore-drill.ts';
import { Schedules } from '../src/schedules.ts';
import { Store } from '../src/store.ts';

const GB = 1024 ** 3;
const at = (time: string) => new Date(`2030-03-10T${time}:00Z`);
const note = (time: string, load: number, programs: string[] = []): MachineSample => ({
  at: at(time).toISOString(),
  load,
  cores: 8,
  free: 100 * GB,
  programs,
});
const what = (r: ReturnType<typeof loadReading>) => ('found' in r ? r.found.map((f) => f.what) : r.unread);
const subjects = (r: ReturnType<typeof loadReading>) => ('found' in r ? r.found.map((f) => f.subject) : r.unread);

test('F-256-T19: ten minutes over the cores is a finding with its programs; five minutes, or two apart, are not', () => {
  assert.deepEqual(what(loadReading([note('12:00', 9), note('12:05', 2), note('12:10', 9)])), []);
  assert.deepEqual(what(loadReading([note('12:00', 9), note('12:30', 9)])), []);
  assert.deepEqual(
    what(loadReading([note('12:00', 9, ['lamp 300 %']), note('12:05', 12, ['oven 700 %']), note('12:10', 1)])),
    ['The load was over the 8 cores for 10 minutes, up to 12.0. Most of it: oven 700 %.'],
  );
  assert.match(String(what(loadReading([note('12:00', 1)]))), /not written down for ten minutes/);
});

test('F-256-T19: the disk is held against the limit of the queues, and one not read is not fine', () => {
  assert.deepEqual(what(diskReading(note('12:00', 1), 20)), []);
  assert.deepEqual(what(diskReading({ ...note('12:00', 1), free: 12.34 * GB }, 20)), [
    '12.3 GB of the disk are free, under the 20 GB the queues need.',
  ]);
  assert.ok('unread' in diskReading({ ...note('12:00', 1), free: null }, 20));
  assert.ok('unread' in diskReading(undefined, 20));
});

const folder = (id: string, hours: number | null, changed = true): DataFolder => ({
  id,
  name: id,
  changed,
  newest:
    hours === null
      ? null
      : { path: `/none/${id}`, at: new Date(+at('12:00') - hours * 3_600_000).toISOString(), bytes: 1 },
});
const tried = (id: string, more: Partial<Drill> = {}): Drill => ({
  folder: id,
  backup: id,
  at: at('11:00').toISOString(),
  bytes: 1,
  sum: 'a',
  tables: 1,
  rows: 1,
  ...more,
});
const COPY = { newest: '2030-03-10' };

test('F-256-T19: a backup is a finding when missing, old with newer data, or never put back', () => {
  const read = (f: DataFolder[], drills: Drill[], copies: { newest: string | null } | null = COPY) =>
    subjects(backupReading(f, copies, drills, at('12:00')));
  assert.deepEqual(read([folder('oven', 9)], [tried('oven')]), []);
  assert.deepEqual(read([folder('oven', null)], []), ['oven']);
  assert.deepEqual(read([folder('oven', 26)], [tried('oven')]), ['oven']);
  assert.deepEqual(read([folder('oven', 26, false)], [tried('oven')]), []);
  assert.deepEqual(read([folder('oven', 9)], []), ['oven: not tried']);
  assert.deepEqual(read([folder('oven', 9)], [tried('oven', { failed: 'invented' })]), ['oven: not tried']);
  assert.deepEqual(read([], [], null), ['copy']);
  assert.deepEqual(read([], [], { newest: '2030-03-07' }), ['copy']);
});

test('F-136-T02: the owner is reminded of the copy only they can open, at the interval of the setting', () => {
  const read = (drills: Drill[], days: number) => subjects(restoreReading([], COPY, drills, days, at('12:00')));
  assert.deepEqual(read([], 30), ['copy']);
  assert.deepEqual(read([tried('copy')], 30), []);
  assert.deepEqual(read([tried('copy', { at: '2030-03-01T00:00:00.000Z' })], 7), ['copy']);
});

function setup() {
  const store = new Store(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'nerv-machine-'));
  const backup = join(dir, 'oven.json');
  writeFileSync(backup, '[]');
  utimesSync(backup, at('03:30'), at('03:30'));
  const now = { load: 1, drills: [] as Drill[], heard: undefined as HeardUsage | undefined, tries: 0 };
  const sources: MachineSources = {
    here: 'NERV-11',
    minFreeGB: 20,
    sample: async () => ({ load: now.load, cores: 8, free: 100 * GB }),
    programs: async () => ['oven 700 %'],
    others: async () => [{ id: 'NERV-12', heard: now.heard }],
    folders: () => [
      { id: 'oven', name: 'Oven', changed: false, newest: { path: backup, at: at('03:30').toISOString(), bytes: 2 } },
    ],
    copies: () => COPY,
    drills: () => now.drills,
    drill: async () => {
      now.tries++;
      now.drills = [tried('oven', { backup: 'oven.json' }), tried('copy')];
    },
    drillDays: () => 30,
  };
  const keeper = new MachineKeeper(store.db, sources, () => 'UTC');
  const round = async (time: string) => {
    store.watchPoll(at(time));
    await keeper.tick(at(time));
  };
  const states = (time: string, base = 'NERV-11') =>
    keeper
      .view(at(time))
      .find((b) => b.base === base)
      ?.looks.map((l) => l.state);
  return { store, keeper, now, backup, round, states, close: () => (store.close(), rmSync(dir, { recursive: true })) };
}

test('F-256-T19: once an hour, by plain code: no model runs, and the due restore is tried', async () => {
  const s = setup();
  try {
    for (const t of ['12:05', '12:10', '12:15', '12:20']) await s.round(t);
    assert.equal(s.now.tries, 1);
    assert.equal(s.store.db.prepare('SELECT count(*) AS n FROM watch_runs').get()!.n, 0);
    assert.deepEqual(
      new Schedules(s.store.db).runs().map((r) => [r.scheduleId, r.state]),
      [[MACHINE_SCHEDULE, 'done']],
    );
    // The fake drill's backup has not the check sum of the file: it cannot be checked again, so it is not green.
    assert.deepEqual(s.states('12:20'), ['ok', 'ok', 'ok', 'found']);
  } finally {
    s.close();
  }
});

test('F-256-T19: another base that says nothing says so, and one that answers is read', async () => {
  const s = setup();
  try {
    for (const t of ['12:10', '12:15']) await s.round(t);
    assert.deepEqual(s.states('12:15', 'NERV-12'), ['unread', 'unread', 'unread', 'unread']);
    const hear = (time: string) => {
      s.now.heard = {
        receivedAt: at(time).toISOString(),
        usage: {
          cpu: { load: [1, 9, 9], cores: [1, 1] },
          disks: [{ mount: '/', sizeBytes: 90 * GB, freeBytes: 9 * GB, availableBytes: 9 * GB }],
        } as HeardUsage['usage'],
      };
    };
    for (const t of ['13:05', '13:10', '13:15']) {
      hear(t);
      await s.round(t);
    }
    assert.deepEqual(s.states('13:15', 'NERV-12'), ['found', 'found', 'unread', 'unread']);
  } finally {
    s.close();
  }
});

test('F-256-T19: late, stuck, paused and not proven are never green', async () => {
  const s = setup();
  try {
    for (const t of ['12:05', '12:10', '12:15']) await s.round(t);
    assert.deepEqual(s.states('15:16')!.slice(0, 3), ['late', 'late', 'late']);
    // The rows it read are gone, or the backup is another one: what it said cannot be checked.
    s.store.db.exec("DELETE FROM machine_samples WHERE at='2030-03-10T12:10:00.000Z'");
    writeFileSync(s.backup, '[1]');
    assert.deepEqual(s.states('12:20')!.slice(0, 3), ['unproven', 'unproven', 'unproven']);
    // A time written by hand has no proof of that time.
    s.store.db.exec("UPDATE keeper_readings SET at='2030-03-10T14:00:00.000Z'");
    assert.equal(s.states('14:01')![0], 'unproven');
    const schedules = new Schedules(s.store.db);
    s.store.watchPoll(at('13:15'));
    assert.equal(s.states('13:31')![0], 'stuck');
    schedules.pause(MACHINE_SCHEDULE);
    assert.equal(s.states('13:31')![0], 'off');
  } finally {
    s.close();
  }
});

test('F-256-T19: the load holds the queues only while it is too high, and only on a note of now', async () => {
  const s = setup();
  try {
    s.now.load = 12;
    await s.round('12:00');
    assert.equal(s.keeper.overload(at('12:00')), null);
    await s.round('12:05');
    assert.deepEqual(s.keeper.overload(at('12:06')), {
      since: at('12:00').toISOString(),
      load: 12,
      cores: 8,
      at: at('12:05').toISOString(),
    });
    assert.equal(s.keeper.overload(at('12:30')), null);
    s.now.load = 2;
    await s.round('12:10');
    assert.equal(s.keeper.overload(at('12:10')), null);
  } finally {
    s.close();
  }
});

test('F-256-T19: the project keepers and the machine share the tables, and neither clears the other', async () => {
  const s = setup();
  try {
    for (const t of ['12:10', '12:15']) await s.round(t);
    const projects = new KeeperStore(s.store.db);
    projects.keep('alpha', { 'main-ci': { found: [] } }, at('12:15'));
    assert.deepEqual(projects.projects(), ['alpha']);
    projects.only(['beta']);
    assert.deepEqual(projects.projects(), []);
    assert.equal(s.keeper.view(at('12:15')).length, 2);
  } finally {
    s.close();
  }
});
