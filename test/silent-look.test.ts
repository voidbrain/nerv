// F-256-T30: a look from outside NERV says when NERV did no round for an hour, reads one time and starts nothing; its own
// last run is in the roles table, so it and the stall watch watch each other. An invented silent NERV.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ROLES } from '../src/keeper-duties.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { roleStalls } from '../src/role-stalls.ts';
import { Schedules } from '../src/schedules.ts';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderSilentTimer } from '../src/silent-timer.ts';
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

test('F-256-T30: its own last run is in the roles table, and the silence it saw is late, in both languages', () => {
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
  assert.match(last.why ?? '', /NERV did no round for an hour/);
  assert.match(last.why ?? '', /NERV non ha fatto nessun giro/);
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

test('F-256-T30: with no base the command says NERV is silent, exits 1, tells the Mac, and makes no database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-silent-'));
  try {
    const said: string[] = [];
    const told: string[] = [];
    const file = join(dir, 'nerv.sqlite');
    assert.equal(
      silentLookCommand(
        file,
        (line) => said.push(line),
        (text) => told.push(text),
      ),
      1,
    );
    assert.deepEqual(said, ['NERV is silent: no base, no round since ever']);
    assert.equal(told.length, 1);
    assert.match(told[0]!, /non ha fatto nessun giro/);
    assert.equal(existsSync(file), false, 'the look made no empty database');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('F-256-T30: a silent base is told to the Mac; a base with a round is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-silent-'));
  try {
    const file = join(dir, 'nerv.sqlite');
    const db = new DatabaseSync(file);
    new Schedules(db);
    db.close();
    const told: string[] = [];
    assert.equal(
      silentLookCommand(
        file,
        () => {},
        (t) => told.push(t),
      ),
      1,
    );
    assert.equal(told.length, 1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('F-256-T30: a timer of the Mac starts the look every hour, beside the service', () => {
  const plist = renderSilentTimer('darwin', '/h', '/r', '/n/node');
  assert.match(plist, /io\.nerv\.silent-look/);
  assert.match(plist, /<key>StartInterval<\/key><integer>3600<\/integer>/);
  assert.match(plist, /<string>silent-look<\/string>/);
  assert.match(plist, /<string>\/r\/src\/cli\.ts<\/string>/);
  assert.doesNotMatch(plist, /KeepAlive/);
  assert.throws(() => renderSilentTimer('linux', '/h', '/r', '/n/node'));
});
