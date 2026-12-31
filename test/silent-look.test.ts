// F-256-T30: a look from outside NERV says when NERV did no round for an hour, reads one time and starts nothing; its own
// last run is in the roles table, so it and the stall watch watch each other. An invented silent NERV.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ROLES } from '../src/keeper-duties.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { roleStalls } from '../src/role-stalls.ts';
import { Schedules } from '../src/schedules.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordSilentLook, silentLook, silentLookCommand } from '../src/silent-look.ts';

const NOW = new Date(Date.UTC(2026, 11, 30, 12));
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const base = () => {
  const db = new DatabaseSync(':memory:');
  new Schedules(db);
  db.exec(
    `CREATE TABLE keeper_readings(project TEXT NOT NULL,kind TEXT NOT NULL,unread TEXT,since TEXT NOT NULL,at TEXT NOT NULL,main TEXT,PRIMARY KEY(project,kind));`,
  );
  return db;
};
const round = (db: DatabaseSync, at: string) =>
  db.exec(
    `INSERT INTO schedules VALUES('nerv:project-keepers','k','{}','{}','UTC','on','${at}','x');
     INSERT INTO schedule_runs VALUES('nerv:project-keepers','${at}','done',NULL,0,'${at}');`,
  );
const times = (db: DatabaseSync) => readRoleTimes(db, { now: NOW, projects: [], commit: () => true });

test('F-256-T30: a NERV with no round for an hour is silent, and the look says since when', () => {
  const db = base();
  round(db, minutesAgo(130));
  assert.deepEqual(silentLook(db, NOW), { silent: true, last: minutesAgo(130) });
});

test('F-256-T30: a round within the hour, of the scheduler or of a keeper, is not silence', () => {
  const db = base();
  round(db, minutesAgo(130));
  assert.equal(silentLook(db, NOW).silent, true);
  db.prepare("INSERT INTO keeper_readings VALUES('alpha','main-ci',NULL,?,?,NULL)").run(minutesAgo(20), minutesAgo(20));
  assert.deepEqual(silentLook(db, NOW), { silent: false, last: minutesAgo(20) });
});

test('F-256-T30: a base that never did a round is silent with no last round', () => {
  assert.deepEqual(silentLook(new DatabaseSync(':memory:'), NOW), { silent: true, last: null });
});

test('F-256-T30: the look only reads: it writes nothing and starts nothing', () => {
  const db = base();
  round(db, minutesAgo(130));
  silentLook(db, NOW);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'silent_looks'").get()?.['n'], 0);
});

test('F-256-T30: its own last run is in the roles table, and the silence it saw is late', () => {
  const role = ROLES.find((r) => r.id === 'silent-look')!;
  assert.deepEqual(role.by, ['code']);
  assert.equal(role.step, undefined);
  const db = base();
  round(db, minutesAgo(130));
  assert.equal(times(db).roles['silent-look']!.result, null, 'not run yet: not known');
  recordSilentLook(db, NOW);
  const last = times(db).roles['silent-look']!;
  assert.equal(last.at, NOW.toISOString());
  assert.equal(last.result, 'late');
  assert.equal(last.since, minutesAgo(70));
  db.prepare("INSERT INTO keeper_readings VALUES('alpha','main-ci',NULL,?,?,NULL)").run(minutesAgo(5), minutesAgo(5));
  recordSilentLook(db, NOW);
  assert.equal(times(db).roles['silent-look']!.result, 'done');
});

test('F-256-T30: when the look itself stops, the stall watch inside NERV tells it', () => {
  const db = base();
  round(db, minutesAgo(10));
  recordSilentLook(db, new Date(NOW.getTime() - 5 * 3_600_000));
  const last = times(db).roles['silent-look']!;
  assert.equal(last.result, 'late');
  assert.ok(roleStalls(times(db)).some((s) => s.key === 'role:silent-look'));
});

test('F-256-T30: the command says that NERV is silent and exits 1; an empty base is silent too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-silent-'));
  try {
    const said: string[] = [];
    assert.equal(
      silentLookCommand(join(dir, 'nerv.sqlite'), (line) => said.push(line)),
      1,
    );
    assert.deepEqual(said, ['NERV is silent: no round since ever']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('F-256-T30: the schedulers and keepers are no longer waiting for a look from outside', () => {
  for (const id of ['scheduler', 'project-keeper']) assert.equal(ROLES.find((r) => r.id === id)!.step, undefined);
});
