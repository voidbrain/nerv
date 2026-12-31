// F-256-T15: the last run of each role and duty with its result, from NERV's own database, and the answer of the page's
// route. A run counts by what it left, never by its own start or end. What nothing recorded is null. Neutral invented data.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { KeeperRepairs } from '../src/keeper-repair.ts';
import { KeeperStore } from '../src/keeper.ts';
import { ROLES } from '../src/keeper-duties.ts';
import { KeeperProofs } from '../src/keeper-proofs.ts';
import { PrReviews, REVIEW_TRIES } from '../src/pr-reviews.ts';
import { PlanStore } from '../src/planner.ts';
import { readRoleTimes, roleState, type LastDone } from '../src/role-times.ts';
import { roleStalls } from '../src/role-stalls.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { Schedules } from '../src/schedules.ts';
import { stallLine } from '../src/stall-notices.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const NONE: LastDone = { at: null, unread: 0, read: 0, found: 0, result: null, next: null, since: null };
const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 29, hour, minute));
const NOW = at(12);
const MAIN = 'a'.repeat(40);
const HOUR = 3_600_000;
const FINE = { found: [] };
const role = (id: string) => ROLES.find((r) => r.id === id)!;
const read = (
  db: DatabaseSync,
  projects: string[] = ['alpha', 'beta'],
  commit = (_: string, sha: string) => sha === MAIN,
) => readRoleTimes(db, { now: NOW, projects, commit });
/** NERV's tables as they are made, with the columns a run is judged by. */
function base(sql = '') {
  const db = new DatabaseSync(':memory:');
  new Schedules(db);
  db.exec(`CREATE TABLE coding_runs(run_id TEXT, started TEXT, ended TEXT, state TEXT, result TEXT, head TEXT, files_changed INTEGER, tokens INTEGER);
    CREATE TABLE eva_jobs(id TEXT, started TEXT, ended TEXT, state TEXT, lock_key TEXT);
    CREATE TABLE deliveries(created TEXT, read_at TEXT);
    CREATE TABLE approvals(decision TEXT, decided TEXT, source TEXT);
    ${sql}`);
  return { db, keeper: new KeeperStore(db) };
}
const hourly = (next: Date, run = '') => `
  INSERT INTO schedules VALUES('nerv:project-keepers','k','{}','{}','UTC','on','${next.toISOString()}','x');${run}`;
const started = (state: string, when: Date) =>
  `INSERT INTO schedule_runs VALUES('nerv:project-keepers','${when.toISOString()}','${state}',NULL,0,'${when.toISOString()}');`;

test('F-256-T15: a database without the tables knows of nothing done', () => {
  const times = read(new DatabaseSync(':memory:'));
  assert.deepEqual(Object.keys(times.roles).sort(), ROLES.flatMap((r) => (r.seen ? [r.id] : [])).sort());
  // F-256-T16: a researcher that never ran is switched off, and says so.
  const { researcher, ...roles } = times.roles;
  assert.deepEqual(researcher, { ...NONE, result: 'off' });
  for (const last of [...Object.values(roles), ...Object.values(times.duties)]) assert.deepEqual(last, NONE);
});

test('F-256-T15: a look is as old as the project read longest ago, and one not read makes it a part', () => {
  const { db, keeper } = base();
  keeper.keep('alpha', { 'main-ci': FINE, coverage: FINE }, at(10), MAIN);
  const wrong = { found: [{ subject: 'ci', what: 'Red.', clears: 'Green.' }] };
  keeper.keep('beta', { 'main-ci': wrong, coverage: { unread: 'The index is silent.' } }, at(11), MAIN);
  const { duties, roles } = read(db);
  const ci = { ...NONE, at: at(10).toISOString(), since: at(10).toISOString(), read: 2, found: 1, result: 'found' };
  assert.deepEqual(duties['main-ci'], ci);
  assert.deepEqual(duties['coverage'], { ...ci, read: 1, unread: 1, found: 0, result: 'partly' });
  assert.deepEqual(duties['late-reviews'], NONE);
  assert.deepEqual(roles['bricks'], NONE, 'that project was not looked at');
  // A project of the list that no look reached is one not read.
  const short = read(db, ['alpha', 'beta', 'gamma']).duties['main-ci']!;
  assert.deepEqual([short.result, short.read, short.unread], ['partly', 2, 1]);
});

test('F-256-T15: a duty that looks at some projects only does not count the others as not read', () => {
  const { db, keeper } = base();
  const all = ['alpha', 'beta', 'coordinator', 'nerv'];
  keeper.keep('nerv', { 'queues-stopped': FINE, 'service-behind': FINE, 'job-friction': FINE }, at(11), MAIN);
  const short = (id: string) => {
    const last = read(db, all).duties[id]!;
    return [last.result, last.read, last.unread];
  };
  assert.deepEqual(short('queues-stopped'), ['done', 1, 0]);
  assert.deepEqual(short('job-friction'), ['done', 1, 0]);
  // One of its own projects that no look reached is still one not read.
  assert.deepEqual(short('service-behind'), ['partly', 1, 1]);
  keeper.keep('coordinator', { 'service-behind': FINE }, at(11), MAIN);
  assert.deepEqual(short('service-behind'), ['done', 2, 0]);
});

test('F-256-T15: a role that writes a start and an end and does nothing is not proven', () => {
  // The scheduler says its run is done, and no project was read since it started.
  const { db, keeper } = base(hourly(at(12, 30), started('done', at(11, 30))));
  keeper.keep('alpha', { 'main-ci': FINE }, at(9), MAIN);
  assert.equal(read(db).roles['scheduler']!.result, 'unproven');
  // A keeper that writes readings of no commit, or of one the project does not have.
  keeper.keep('alpha', { 'main-ci': FINE }, at(11, 31));
  keeper.keep('beta', { 'main-ci': FINE }, at(11, 31), 'b'.repeat(40));
  let times = read(db);
  assert.equal(times.roles['scheduler']!.result, 'unproven');
  assert.equal(times.roles['project-keeper']!.result, 'unproven');
  assert.equal(roleState(role('project'), times.roles['project'], NOW), 'unproven', 'never filled');
  keeper.keep('alpha', { 'main-ci': FINE }, at(11, 32), MAIN);
  times = read(db);
  assert.deepEqual([times.roles['scheduler']!.result, times.roles['scheduler']!.unread], ['partly', 1]);
  keeper.keep('beta', { 'main-ci': FINE }, at(11, 32), MAIN);
  times = read(db);
  assert.deepEqual([times.roles['scheduler']!.result, times.roles['scheduler']!.read], ['done', 2]);
  assert.equal(times.roles['scheduler']!.next, at(12, 30).toISOString());
  assert.equal(times.roles['project-keeper']!.next, at(12, 30).toISOString());
  // A coding job that ended well and left no change; a message nobody read.
  const idle =
    base(`INSERT INTO coding_runs(run_id,started,ended,state,result,head,files_changed) VALUES('one','${at(10).toISOString()}','${at(11).toISOString()}','completed','finished',NULL,NULL);
    INSERT INTO deliveries VALUES('${at(10).toISOString()}',NULL);`);
  for (const id of ['coding-pilots', 'misato']) assert.equal(read(idle.db).roles[id]!.result, 'unproven', id);
});

test('F-256-T15: a run with no end after its limit is stuck; one that did not start in its time is late', () => {
  const hung = base(
    hourly(at(12, 30), started('pending', at(9, 30))) +
      `INSERT INTO coding_runs(run_id,started,ended,state,result,head,files_changed) VALUES('hangs','${at(8).toISOString()}',NULL,'running','running',NULL,NULL),
        ('ended','${at(9).toISOString()}','${at(10).toISOString()}','completed','finished','${MAIN}',3);
      INSERT INTO eva_jobs(id,started,ended,state) VALUES('hangs','${at(9).toISOString()}',NULL,'running');`,
  );
  const times = read(hung.db);
  for (const [id, since] of [
    ['scheduler', at(9, 30)],
    ['coding-pilots', at(8)],
    ['eva-machines', at(9)],
  ] as const) {
    assert.deepEqual([times.roles[id]!.result, times.roles[id]!.since], ['stuck', since.toISOString()], id);
  }
  assert.equal(roleState(role('eva-machines'), times.roles['eva-machines'], NOW), 'stuck');
  // Still inside its limit: the run before it is the last one.
  const runs =
    base(`INSERT INTO eva_jobs(id,started,ended,state) VALUES('now','${at(11, 50).toISOString()}',NULL,'running'),
    ('before','${at(9).toISOString()}','${at(10).toISOString()}','completed');`);
  assert.equal(read(runs.db).roles['eva-machines']!.result, 'done');
  // The scheduler died: its next start passed long ago, and the keepers looked no more.
  const dead = base(hourly(at(7, 30), started('done', at(6, 30))));
  for (const project of ['alpha', 'beta']) dead.keeper.keep(project, { 'main-ci': FINE }, at(6, 31), MAIN);
  const late = read(dead.db).roles;
  assert.deepEqual([late['scheduler']!.result, late['scheduler']!.since], ['late', at(7, 30).toISOString()]);
  assert.equal(late['project-keeper']!.result, 'late');
  assert.equal(late['project-keeper']!.since, new Date(at(6, 31).getTime() + 3 * HOUR).toISOString());
});

test('F-256-T15: late, stuck and not proven are told by the stall watch, which is neither of the two it watches', () => {
  const { db } = base(
    hourly(at(7, 30)) +
      `INSERT INTO eva_jobs(id,started,ended,state) VALUES('hangs','${at(9).toISOString()}',NULL,'running');`,
  );
  const said = roleStalls(read(db));
  assert.deepEqual(
    said.map(({ key, what, since }) => [key, what[1], since]),
    [
      ['role:scheduler', 'late', at(7, 30).toISOString()],
      ['role:eva-machines', 'stuck', at(9).toISOString()],
    ],
  );
  const { db: idle } = base(`INSERT INTO deliveries VALUES('${at(10).toISOString()}',NULL);`);
  assert.deepEqual(roleStalls(read(idle)), [{ key: 'role:misato', kind: 'role', what: ['misato', 'unproven'] }]);
  const line = (language: 'en' | 'it') =>
    stallLine({ ...said[1]!, since: said[1]!.since! }, language, { now: NOW, timeZone: 'UTC' });
  assert.match(line('en'), /^Eva machines: started and does not end, since /);
  assert.match(line('it'), /^Macchine Eva: è partito e non finisce, da /);
});

test('F-256-T15: jobs, machines, messages and answers of the owner are read from their own records', () => {
  const { db } = base(`
    INSERT INTO coding_runs(run_id,started,ended,state,result,head,files_changed) VALUES('a','${at(4).toISOString()}','${at(5).toISOString()}','completed','finished','${MAIN}',2);
    INSERT INTO eva_jobs(id,started,ended,state) VALUES('a','${at(5).toISOString()}','${at(6).toISOString()}','failed');
    INSERT INTO deliveries VALUES('${at(7).toISOString()}','${at(8).toISOString()}'),('${at(9).toISOString()}',NULL);
    INSERT INTO approvals VALUES('approve','${at(3).toISOString()}','telegram'),
      ('approve','${at(4).toISOString()}','grant:one'),('expired','${at(5).toISOString()}','ttl');`);
  const { roles } = read(db);
  const said = ['coding-pilots', 'eva-machines', 'misato', 'owner'].map((id) => [
    new Date(roles[id]!.at!).getUTCHours(),
    roles[id]!.result,
  ]);
  assert.deepEqual(said, [
    [5, 'done'],
    [6, 'failed'],
    [7, 'done'],
    [3, 'done'],
  ]);
});

test('F-192-T06: the lander is done only by a commit main holds; its rounds alone prove nothing', () => {
  const { db } = base(`CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT, merged_as TEXT,
    proof TEXT, updated TEXT);`);
  const said = () => {
    const last = read(db).roles['lander']!;
    return [last.result, last.at];
  };
  assert.deepEqual(said(), [null, null]);
  const rounds = new LandingRounds(db);
  const round = (repo: string, minute: number) => {
    rounds.begin(repo, at(11, minute));
    rounds.end(repo, { prs: [] }, at(11, minute));
  };
  round('alpha', 50);
  round('beta', 55);
  assert.deepEqual(said(), [null, at(11, 50).toISOString()], 'nothing landed yet: not known, and never done');
  const landed = (proof: string | null) => {
    db.exec('DELETE FROM landings');
    db.prepare("INSERT INTO landings VALUES(1,'alpha',7,'merged',?,?,?)").run(MAIN, proof, at(11).toISOString());
  };
  landed(null);
  assert.equal(said()[0], null, 'main was not asked yet');
  landed('missing');
  assert.equal(said()[0], 'unproven');
  landed('held');
  assert.deepEqual(said(), ['done', at(11, 50).toISOString()]);
  rounds.end('beta', { error: 'GitHub did not answer' }, at(11, 56));
  assert.equal(said()[0], 'partly');
  round('beta', 57);
  // A lander past its limit is stuck, whatever the rounds say.
  rounds.runBegan('beta', { pid: 1, born: null, prs: [8], limitMs: HOUR }, at(10));
  assert.deepEqual([said()[0], roleStalls(read(db)).map((s) => s.key)], ['stuck', ['role:lander']]);
  rounds.runEnded('beta', at(11, 58));
  // A project whose rounds stopped is late, though the other one goes on.
  round('alpha', 0);
  db.prepare("UPDATE landing_rounds SET started=?, ended=? WHERE repo='alpha'").run(
    at(9).toISOString(),
    at(9).toISOString(),
  );
  assert.deepEqual(said(), ['late', at(9).toISOString()]);
});

test('F-256-T13: the keepers are done only when each finding has its outcome, and Misato when a question was brought in a day', () => {
  const { db, keeper } = base();
  const repairs = new KeeperRepairs(db, keeper);
  const wrong = { found: [{ subject: 'ci', what: 'CI on main is red.', clears: 'Green.' }] };
  keeper.keep('alpha', { 'main-ci': wrong }, at(8), MAIN);
  keeper.keep('alpha', { 'main-ci': wrong }, at(11), MAIN);
  const last = (id: string) => [read(db, ['alpha']).roles[id]!.result, read(db, ['alpha']).roles[id]!.since];
  assert.deepEqual(last('project-keeper'), ['partly', at(8).toISOString()]);
  repairs.settle(at(11));
  assert.equal(last('project-keeper')[0], 'found');
  assert.equal(last('misato')[0], null);
  const asked = new Date(at(11).getTime() - 24 * HOUR);
  const [r] = repairs.repairs();
  repairs.answer(r!, { outcome: 'owner', matter: 'money', question: 'May it cost 5 dollars?' }, {}, asked);
  assert.deepEqual(last('misato'), ['late', asked.toISOString()]);
  repairs.told(repairs.untold(), at(11));
  assert.equal(last('misato')[0], null);
});

test('F-256-T13, F-256-T18: a finding of the updater or of the machine is not one the project keepers left open', () => {
  const { db, keeper } = base();
  keeper.keep('alpha', { 'main-ci': { found: [] } }, at(11), MAIN);
  const unit = new KeeperStore<'unit-version'>(db, {
    prefix: 'unit:',
    looksAt: () => [{ id: 'unit-version', look: 'hourly' }],
  });
  unit.keep(
    'unit:oven',
    { 'unit-version': { found: [{ subject: 'behind', what: 'It is old.', clears: 'New.' }] } },
    at(8),
  );
  new KeeperRepairs(db, keeper).settle(at(11));
  assert.notEqual(read(db, ['alpha']).roles['project-keeper']!.result, 'partly');
});

test('F-256-T17: the planner is done when its newest proposals name something, late after three hours without any', () => {
  const { db } = base();
  const last = () => read(db).roles['planner']!;
  const store = new PlanStore(db);
  const plan = { at: at(11).toISOString(), room: [], look: [], more: {} };
  store.keep({ ...plan, next: [] });
  assert.equal(last().result, 'unproven');
  const next = [{ step: 'alpha:F-001-T01', project: 'alpha', title: 'Hang the lamp', hours: 1, why: 'bug' as const }];
  store.keep({ ...plan, next });
  assert.deepEqual([last().result, last().at], ['done', at(11).toISOString()]);
  store.keep({ ...plan, next, at: at(8).toISOString() });
  assert.deepEqual([last().result, last().since], ['late', at(11).toISOString()]);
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
    const times = read(new DatabaseSync(':memory:'));
    Object.assign(store, { roleTimes: async () => times });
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

test('F-192-T04: the reviewer is seen by a verdict NERV recorded; one that hangs, waits too long or fails is not done', () => {
  const { db } = base();
  const reviews = new PrReviews(db);
  const last = () => read(db).roles['reviewer']!;
  const ask = (pr: number, when: Date) =>
    reviews.ask({ repo: 'alpha', pr, head: MAIN, base: 'main', class: 'design', builders: ['x'] }, when).id;
  const begin = (id: number, when: Date) => reviews.begins(id, { reader: `r${id}`, model: 'm', why: 'w' }, when);
  assert.deepEqual(last(), NONE);
  reviews.looks(at(11, 55));
  reviews.looked(null, at(11, 55));
  const first = ask(1, at(9));
  begin(first, at(9, 1));
  reviews.says(first, `r${first}`, { verdict: 'APPROVE', findings: [], tokens: 1 }, at(9, 5));
  assert.equal(last().result, 'unproven', 'its verdict is not on the pull request');
  reviews.mark(first, 'posted', at(9, 6));
  assert.deepEqual([last().result, last().at], ['done', at(11, 55).toISOString()], 'as old as its last look');
  const waits = ask(2, at(10, 30));
  assert.deepEqual([last().result, last().since], ['late', at(11, 30).toISOString()]);
  begin(waits, at(10, 45));
  assert.deepEqual([last().result, last().since], ['stuck', at(10, 45).toISOString()]);
  for (let i = 0; i < REVIEW_TRIES; i++) {
    reviews.broke(waits, `r${waits}`, 'it gave no verdict', 0, at(11, i));
    begin(waits, at(11, i));
  }
  assert.equal(last().result, 'failed');
});

test('F-192-T04: a reviewer that did not look for ten days is late with its reason, and it is told once', () => {
  const { db } = base();
  const reviews = new PrReviews(db);
  const stall = () => roleStalls(read(db)).filter((s) => s.key === 'role:reviewer');
  const early = new Date(NOW.getTime() - 240 * HOUR);
  reviews.looks(early);
  reviews.looked(null, early);
  const { id } = reviews.ask(
    { repo: 'alpha', pr: 1, head: MAIN, base: 'main', class: 'design', builders: ['x'] },
    early,
  );
  reviews.begins(id, { reader: 'r', model: 'm', why: 'w' }, early);
  reviews.says(id, 'r', { verdict: 'APPROVE', findings: [], tokens: 1 }, early);
  reviews.mark(id, 'posted', early);
  for (const hour of [9, 11]) {
    reviews.looks(at(hour));
    reviews.looked('reviews are switched off (config autoReview)', at(hour));
  }
  const last = read(db).roles['reviewer']!;
  assert.deepEqual([last.result, last.at], ['late', early.toISOString()]);
  assert.equal(roleState(role('reviewer'), last, NOW), 'late');
  assert.deepEqual(stall()[0]!.what, ['reviewer', 'late', 'reviews are switched off (config autoReview)']);
  const line = (language: 'en' | 'it') =>
    stallLine({ ...stall()[0]!, since: stall()[0]!.since! }, language, { now: NOW, timeZone: 'UTC' });
  assert.match(line('en'), /^Reviewer: did not start in its time, since .*: reviews are switched off/);
  assert.match(line('it'), /^Revisore: non è partito in tempo, da .*: le revisioni sono spente/);
  // One that never made a whole look is late too, once its time has passed.
  const never = base();
  new PrReviews(never.db).looks(at(10));
  assert.equal(read(never.db).roles['reviewer']!.result, 'late');
});

test('F-256-T15: a look that keeps failing is late with its reason, however often it tries', () => {
  const { db, keeper } = base(`CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT,
    merged_as TEXT, proof TEXT, updated TEXT);`);
  const rounds = new LandingRounds(db);
  const roles = () => read(db).roles;
  for (const minute of [0, 50]) {
    rounds.begin('alpha', at(10, minute));
    rounds.end('alpha', { error: 'Automatic landing is off (config autoLand).' }, at(10, minute));
  }
  const off = roles()['lander']!;
  assert.deepEqual(
    [off.result, off.since, off.why],
    ['late', at(11).toISOString(), 'Automatic landing is off (config autoLand).'],
  );
  for (const project of ['alpha', 'beta']) keeper.keep(project, { 'main-ci': FINE }, at(11), MAIN);
  for (const hour of [6, 8, 11]) keeper.keep('beta', { 'main-ci': { unread: 'GitHub did not answer.' } }, at(hour));
  const looks = roles()['project-keeper']!;
  assert.deepEqual([looks.result, looks.since, looks.why], ['late', at(9).toISOString(), 'GitHub did not answer.']);
  const machines = new KeeperStore(db, { prefix: 'base:', looksAt: () => [] });
  new KeeperProofs(db);
  for (const hour of [7, 11]) machines.keep('base:NERV-1', { 'main-ci': { unread: 'It did not answer.' } }, at(hour));
  const machine = roles()['machine-keeper']!;
  assert.deepEqual([machine.result, machine.since, machine.why], ['late', at(10).toISOString(), 'It did not answer.']);
});

test('F-256-T15: every role with a time turns late when that passes, whatever its record says', () => {
  const { db } = base();
  const reviews = new PrReviews(db);
  reviews.looks(at(10));
  reviews.looked(null, at(10));
  assert.deepEqual([role('reviewer').seen!.within, read(db).roles['reviewer']!.result], [1, 'late']);
  for (const r of ROLES.filter((x) => x.seen?.within && !x.step && x.by?.length))
    for (const result of ['done', 'found'] as const)
      assert.equal(roleState(r, { ...NONE, at: at(0).toISOString(), result }, NOW), 'late', r.id);
});

test('F-256-T19: the keeper of the machine counts by what each reading kept; the projects do not see its rows', () => {
  const { db } = base();
  const store = new KeeperStore<'machine-load'>(db, {
    prefix: 'base:',
    looksAt: () => [{ id: 'machine-load', look: 'hourly' }],
  });
  const proofs = new KeeperProofs(db);
  const last = () => read(db).roles['machine-keeper']!;
  store.keep('base:NERV-11', { 'machine-load': FINE }, at(11));
  assert.equal(last().result, 'unproven', 'a reading that kept nothing');
  proofs.keep('base:NERV-11', 'machine-load', at(11), {});
  assert.deepEqual(last(), { ...NONE, at: at(11).toISOString(), since: at(11).toISOString(), read: 1, result: 'done' });
  store.keep('base:NERV-12', { 'machine-load': { unread: 'Silent.' } }, at(11));
  assert.deepEqual([last().result, last().unread], ['partly', 1]);
  store.keep('base:NERV-12', { 'machine-load': { unread: 'Silent.' } }, at(2));
  assert.equal(last().result, 'late');
  assert.deepEqual(read(db, []).roles['project-keeper'], NONE);
});

test('F-256-T13: what the keepers’ round could not read is said with its reason; after a day it is late', () => {
  const { db, keeper } = base(
    'CREATE TABLE keeper_unread(what TEXT PRIMARY KEY,why TEXT NOT NULL,since TEXT NOT NULL);',
  );
  keeper.keep('alpha', { 'main-ci': FINE }, at(11), MAIN);
  const last = () => read(db, ['alpha']).roles['project-keeper']!;
  assert.equal(last().result, 'done');
  const say = (since: Date) =>
    db
      .prepare("INSERT OR REPLACE INTO keeper_unread VALUES('second-reader','nobody answers',?)")
      .run(since.toISOString());
  say(at(10));
  assert.deepEqual([last().result, last().why, last().since], ['partly', 'nobody answers', at(10).toISOString()]);
  const old = new Date(NOW.getTime() - 25 * HOUR);
  say(old);
  assert.deepEqual([last().result, last().since], ['late', old.toISOString()]);
});
