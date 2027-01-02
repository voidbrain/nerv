// B-651-T12: a repair NERV itself could not carry out (a package it could not install) uses up no try of the finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, keeperWorld as setup, NIGHT, one } from './fixtures/keeper-round.ts';

const STEP = 'alpha:K-001-T01';

/** A job of the step that NERV itself could not carry out: the package it asked for could not be installed. */
function packageJob(s: ReturnType<typeof setup>, n: number, step: string, iso: string) {
  s.queues.freeze(n, [step], at(iso));
  s.db
    .prepare(
      "INSERT INTO queue_jobs(queue,batch,step,job_id,runner,model,state,round,started,ended,cause,reason) VALUES(?,1,?,?,'claude','big','failed',1,?,?,'package','left@1.0.0: it could not be installed')",
    )
    .run(n, step, `package-${n}`, iso, iso);
  s.queues.progress(n, step, { state: 'skipped', note: 'needs a package' }, at(iso));
}

test('B-651-T12: a job that NERV could not carry out is no try: the finding is offered again', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  packageJob(s, 1, STEP, '2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T03:00:00Z');
  const later = (iso: string) => s.round.repairs.nodes(['alpha'], 2, at(iso)).map((n) => n.id);
  assert.deepEqual(later('2030-03-10T04:30:00Z'), ['alpha:K-001-T02']);
  packageJob(s, 2, 'alpha:K-001-T02', '2030-03-10T05:00:00Z');
  await s.tick('2030-03-10T06:00:00Z');
  assert.notEqual(s.outcome()[0]!.outcome, 'stopped');
  assert.deepEqual(later('2030-03-10T07:30:00Z'), ['alpha:K-001-T03']);
  assert.deepEqual(s.told, []);
});

test('B-651-T12: tries kept before for a job NERV could not carry out count no more', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  packageJob(s, 1, STEP, '2030-03-10T02:00:00Z');
  packageJob(s, 2, STEP, '2030-03-10T03:00:00Z');
  const keep = s.db.prepare("INSERT INTO keeper_tries VALUES('alpha','main-ci','x',?,?,0)");
  keep.run('package-1', '2030-03-10T02:00:00Z');
  keep.run('package-2', '2030-03-10T03:00:00Z');
  await s.tick('2030-03-10T04:00:00Z');
  assert.notEqual(s.outcome()[0]!.outcome, 'stopped');
});
