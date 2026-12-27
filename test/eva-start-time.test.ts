// B-436-T11: the start time kept for a job's runner is the same text for every process of NERV, whatever its time zone
// and language, and is asked before the database is held.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, it } from 'node:test';
import type * as EvaJobsModule from '../src/eva-jobs.ts';
import { Store } from '../src/store.ts';

const skip = process.platform === 'win32' ? 'no ps' : false;
const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
let copies = 0;
/** The module as a new process has it: it has not asked for its own start time yet. */
const fresh = async () => (await import(`../src/eva-jobs.ts?copy=${++copies}`)) as typeof EvaJobsModule;
const job = (id: string) => ({ id, sortieId: 'S-invented', key: `coding:${id}`, hash: 'h' });

it('a job still counts as running for a process in another time zone', { skip }, async () => {
  const store = new Store(':memory:');
  try {
    process.env.TZ = 'America/New_York';
    const { EvaJobs, liveRunningJobs, requestDrain, activeDrain } = await fresh();
    new EvaJobs(store.db).begin(job('first'));
    process.env.TZ = 'Asia/Tokyo';
    new EvaJobs(store.db).begin(job('second'));
    assert.deepEqual(
      liveRunningJobs(store.db).map((r) => r.id),
      ['first', 'second'],
    );
    requestDrain(store.db, 'update');
    process.env.TZ = 'America/New_York';
    assert.ok(activeDrain(store.db), 'nor does a drain end');
  } finally {
    store.close();
  }
});

it('a job begun by an earlier version, with its text in local time, still counts; another process does not', async (t) => {
  if (skip) return t.skip(skip);
  const store = new Store(':memory:');
  try {
    process.env.TZ = 'Asia/Tokyo';
    const { EvaJobs, liveRunningJobs } = await fresh();
    new EvaJobs(store.db).begin(job('old'));
    const local = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();
    const set = store.db.prepare('UPDATE eva_jobs SET runner_started=?');
    set.run(local);
    assert.equal(liveRunningJobs(store.db).length, 1);
    set.run('Thu Jan  1 00:00:00 2026');
    assert.equal(liveRunningJobs(store.db).length, 0);
  } finally {
    store.close();
  }
});

it('the first job asks for its start time before it holds the database', { skip }, async () => {
  const store = new Store(':memory:');
  const run = childProcess.execFileSync;
  const held: boolean[] = [];
  try {
    const { EvaJobs, requestDrain } = await fresh();
    const jobs = new EvaJobs(store.db);
    Object.assign(childProcess, {
      execFileSync: (...args: Parameters<typeof run>) => {
        held.push(store.db.isTransaction);
        return run(...args);
      },
    });
    syncBuiltinESMExports();
    jobs.begin(job('first'));
    jobs.begin(job('second'));
    assert.deepEqual(held, [false], 'asked once');
    requestDrain(store.db, 'update');
    assert.ok(!held.includes(true));
  } finally {
    Object.assign(childProcess, { execFileSync: run });
    syncBuiltinESMExports();
    store.close();
  }
});
