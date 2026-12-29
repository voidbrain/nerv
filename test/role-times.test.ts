// F-256-T15: when each role and duty was last seen done, from NERV's own database, and the answer of the page's route.
// What nothing recorded is null, never 0 and never "done". Neutral invented data.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { KeeperStore } from '../src/keeper.ts';
import { ROLES } from '../src/keeper-duties.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { Schedules } from '../src/schedules.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const NONE = { at: null, unread: 0 };
const at = (hour: number) => new Date(Date.UTC(2026, 11, 29, hour));

test('F-256-T15: a database without the tables knows of nothing done', () => {
  const times = readRoleTimes(new DatabaseSync(':memory:'));
  assert.deepEqual(Object.keys(times.roles).sort(), ROLES.flatMap((r) => (r.seen ? [r.id] : [])).sort());
  // F-256-T16: a researcher that never ran is switched off, and says so.
  const { researcher, ...roles } = times.roles;
  assert.deepEqual(researcher, { ...NONE, trouble: { kind: 'off', since: null } });
  for (const last of [...Object.values(roles), ...Object.values(times.duties)]) assert.deepEqual(last, NONE);
});

test('F-256-T15: a duty is as old as the project read longest ago, and says how many could not be read', () => {
  const db = new DatabaseSync(':memory:');
  const keeper = new KeeperStore(db);
  keeper.keep('alpha', { 'main-ci': { found: [] }, coverage: { found: [] } }, at(9));
  keeper.keep('beta', { 'main-ci': { found: [] }, coverage: { unread: 'The index is silent.' } }, at(11));
  const { duties, roles } = readRoleTimes(db);
  assert.deepEqual(duties['main-ci'], { at: at(9).toISOString(), unread: 0 });
  assert.deepEqual(duties['coverage'], { at: at(9).toISOString(), unread: 1 });
  assert.deepEqual(duties['late-reviews'], NONE);
  assert.deepEqual(roles['project'], { at: at(9).toISOString(), unread: 0 });
  assert.deepEqual(roles['project-keeper'], { at: at(11).toISOString(), unread: 0 }, 'its last look');
  assert.deepEqual(roles['bricks'], NONE, 'that project was not looked at');
});

test('F-256-T15: jobs, machines, messages and answers of the owner are read from their own records', () => {
  const db = new DatabaseSync(':memory:');
  new Schedules(db);
  db.exec(`CREATE TABLE coding_runs(ended TEXT); CREATE TABLE eva_jobs(ended TEXT); CREATE TABLE deliveries(created TEXT);
    CREATE TABLE approvals(decision TEXT, decided TEXT, source TEXT);
    INSERT INTO schedules VALUES('nerv:project-keepers','k','{}','{}','UTC','on',NULL,'x');
    INSERT INTO schedule_runs VALUES('nerv:project-keepers','s1','done',NULL,0,'${at(8).toISOString()}');
    INSERT INTO schedule_runs VALUES('nerv:project-keepers','s2','skipped','late',0,'${at(9).toISOString()}');
    INSERT INTO coding_runs VALUES('${at(5).toISOString()}'),(NULL);
    INSERT INTO eva_jobs VALUES('${at(6).toISOString()}');
    INSERT INTO deliveries VALUES('${at(7).toISOString()}');
    INSERT INTO approvals VALUES('approve','${at(3).toISOString()}','telegram'),
      ('approve','${at(4).toISOString()}','grant:one'),('expired','${at(5).toISOString()}','ttl');`);
  const { roles } = readRoleTimes(db);
  const hours = Object.fromEntries(
    ['scheduler', 'coding-pilots', 'eva-machines', 'misato', 'owner'].map((id) => [
      id,
      new Date(roles[id]!.at!).getUTCHours(),
    ]),
  );
  assert.deepEqual(hours, { scheduler: 8, 'coding-pilots': 5, 'eva-machines': 6, misato: 7, owner: 3 });
});

test('F-256-T15: the route answers the times, and says so when it has none', async () => {
  const store = new Store(':memory:');
  const token = 'r'.repeat(32);
  const server = makeServer(store, token);
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/live-index/roles`;
  const get = (more = '') => fetch(url + more, { headers: { authorization: `Bearer ${token}` } });
  try {
    assert.equal((await get()).status, 404);
    const times = readRoleTimes(new DatabaseSync(':memory:'));
    Object.assign(store, { roleTimes: () => times });
    const answer = await get();
    assert.equal(answer.status, 200);
    assert.deepEqual(await answer.json(), times);
    assert.equal((await get('?role=owner')).status, 400);
    assert.equal((await fetch(url)).status, 401);
  } finally {
    await new Promise((done) => server.close(done));
    store.close();
  }
});
