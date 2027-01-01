// F-256-T44: the last runs of a role, read from what each run left: what it concluded, what came of it, and the proof.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readRoleRuns } from '../src/role-runs.ts';

function base() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE coding_runs(run_id TEXT, step_id TEXT, ended TEXT, result TEXT, files_changed INTEGER, pr INTEGER, pr_url TEXT, detail TEXT);
    CREATE TABLE pr_reviews(id INTEGER, repo TEXT, pr INTEGER, class TEXT, state TEXT, ended TEXT, note TEXT, findings TEXT);
    CREATE TABLE eva_jobs(id TEXT, state TEXT, ended TEXT, detail TEXT)`);
  return db;
}

test('F-256-T44: a database without the tables has no runs', () => {
  assert.deepEqual(readRoleRuns(new DatabaseSync(':memory:'), 'coding-runs'), []);
});

test('F-256-T44: the newest run is first, with what it concluded, what came of it and its proof', () => {
  const db = base();
  db.exec(`INSERT INTO coding_runs VALUES('r1','F-1-T01','2026-12-29T10:00:00.000Z','finished',3,7,'https://example.test/pull/7',NULL);
    INSERT INTO coding_runs VALUES('r2','F-1-T02','2026-12-30T10:00:00.000Z','finished',2,NULL,NULL,NULL)`);
  const [newest, older] = readRoleRuns(db, 'coding-runs');
  assert.equal(newest!.at, '2026-12-30T10:00:00.000Z');
  assert.equal(newest!.result, 'concluded');
  assert.equal(newest!.came, 'nothing');
  assert.equal(older!.came, 'step');
  assert.equal(older!.proof, 'https://example.test/pull/7');
  assert.match(older!.text, /3 files/);
});

test('F-256-T44: a run without a conclusion says so, and is not shown as nothing found', () => {
  const db = base();
  db.exec(`INSERT INTO coding_runs VALUES('r1','F-1-T01','2026-12-30T10:00:00.000Z','no-changes',0,NULL,NULL,NULL)`);
  const [run] = readRoleRuns(db, 'coding-runs');
  assert.equal(run!.result, 'none');
  assert.match(run!.text, /without a conclusion/i);
});

test('F-256-T44: a run that failed says so and does not repeat its detail', () => {
  const db = base();
  db.exec(
    `INSERT INTO coding_runs VALUES('r1','F-1-T01','2026-12-30T10:00:00.000Z','failed',0,NULL,NULL,'token=abc123')`,
  );
  db.exec(`INSERT INTO eva_jobs VALUES('e1','failed','2026-12-30T11:00:00.000Z','password=hunter2')`);
  for (const [table, run] of [
    ['coding-runs', readRoleRuns(db, 'coding-runs')[0]!],
    ['eva-jobs', readRoleRuns(db, 'eva-jobs')[0]!],
  ] as const) {
    assert.equal(run.result, 'failed', table);
    assert.doesNotMatch(JSON.stringify(run), /abc123|hunter2/, table);
  }
});

test('F-256-T44: a run that was stopped is shown as stopped, never as nothing found', () => {
  const db = base();
  db.exec(`INSERT INTO coding_runs VALUES('r1','F-1-T01','2026-12-30T10:00:00.000Z','stopped',0,NULL,NULL,NULL);
    INSERT INTO pr_reviews VALUES(1,'nerv',9,'quick','gone','2026-12-30T10:00:00.000Z',NULL,NULL)`);
  assert.equal(readRoleRuns(db, 'coding-runs')[0]!.result, 'stopped');
  assert.equal(readRoleRuns(db, 'pr-reviews')[0]!.result, 'stopped');
});

test('F-256-T44: a review verdict links its pull request; a security detail is not shown', () => {
  const db = base();
  db.exec(`INSERT INTO pr_reviews VALUES(1,'nerv',9,'quick','changes','2026-12-30T10:00:00.000Z',NULL,'[{"what":"x"}]');
    INSERT INTO pr_reviews VALUES(2,'nerv',10,'security','changes','2026-12-30T11:00:00.000Z','SQL injection in /api/x','[{"what":"SQL injection in /api/x"}]')`);
  const [secure, plain] = readRoleRuns(db, 'pr-reviews');
  assert.equal(plain!.proof, 'nerv#9');
  assert.equal(plain!.came, 'repair');
  assert.doesNotMatch(JSON.stringify(secure), /injection/i);
  assert.match(secure!.text, /nerv review show nerv#10/);
  assert.equal(secure!.proof, 'nerv#10');
});

test('F-256-T44: only the last runs are listed, and a run that still runs is not one', () => {
  const db = base();
  for (let i = 1; i <= 8; i++)
    db.exec(
      `INSERT INTO coding_runs VALUES('r${i}','F-1-T0${i}','2026-12-2${i}T10:00:00.000Z','finished',1,NULL,NULL,NULL)`,
    );
  db.exec(`INSERT INTO coding_runs VALUES('rx','F-1-T09',NULL,'running',0,NULL,NULL,NULL)`);
  const runs = readRoleRuns(db, 'coding-runs');
  assert.equal(runs.length, 5);
  assert.equal(runs[0]!.at, '2026-12-28T10:00:00.000Z');
});

test('F-256-T44: an Eva job that was cut off, also once the owner released it, never ran to its end', () => {
  for (const state of ['uncertain', 'reconciled']) {
    const db = base();
    db.exec(`INSERT INTO eva_jobs VALUES('e1','${state}','2026-12-30T11:00:00.000Z',NULL)`);
    const [run] = readRoleRuns(db, 'eva-jobs');
    assert.equal(run!.result, 'stopped', state);
    assert.doesNotMatch(run!.text, /ran to its end/, state);
  }
});
