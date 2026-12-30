// F-258-T10: when the estimator works and how it is seen that it did: once a week, a dated proposal made from commits
// that exist, told when it is late, stuck, failed or not proven. A stand-in run; neutral invented projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Estimator, weekText } from '../src/estimator.ts';
import { ROLES } from '../src/keeper-duties.ts';
import { inLanguage } from '../src/notice-italian.ts';
import { roleLine, roleStalls } from '../src/role-stalls.ts';
import { readCommits, readRoleTimes, roleState } from '../src/role-times.ts';
import { OWN_CHECKS, Schedules } from '../src/schedules.ts';
import type { WeekRun } from '../src/week-run.ts';
import { beginElsewhere } from './fixtures/round-elsewhere.ts';
import { databaseFile } from './fixtures/database-file.ts';

const ROLE = ROLES.find((r) => r.id === 'estimator')!;
const DAY = 86_400_000;
const START = new Date('2026-12-30T12:00:00Z'); // a Wednesday
const after = (days: number) => new Date(START.getTime() + days * DAY);
const CONTEXT = {
  mainBase: true,
  billing: 'subscription',
  subscriptionShare: null,
  apiDaySpentUsd: 0,
  apiDayUsd: 0,
} as const;
const SHA = 'a'.repeat(40);
const week = (at: Date, more: Partial<WeekRun['projects'][number]> = {}): WeekRun => ({
  at: at.toISOString(),
  digest: 'd'.repeat(64),
  samples: 238,
  index: true,
  commits: { relay: SHA },
  projects: [
    { project: 'relay', before: 20, after: 18, changed: 9, few: 2, doubt: null, why: null, pr: 41, taken: 0, ...more },
  ],
  todo: [],
  fetched: { relay: at.toISOString() },
});

function estimator(
  run: (now: Date) => Promise<WeekRun>,
  left: (since: Date) => WeekRun | null = () => null,
  db = new DatabaseSync(':memory:'),
) {
  const schedules = new Schedules(db);
  let now = START;
  const told: WeekRun[] = [];
  let runs = 0;
  const e = new Estimator(
    db,
    () => (runs++, run(now)),
    () => 'UTC',
    async (w) => void told.push(w),
    left,
  );
  const times = (commit = true) =>
    readRoleTimes(db, { now, projects: ['relay'], commit: () => commit }).roles['estimator']!;
  return {
    db,
    told,
    runs: () => runs,
    times,
    /** NERV's clock says what is due, then the estimator does it. */
    async tick(at: Date) {
      now = at;
      schedules.tick(at, CONTEXT);
      await e.tick(at);
    },
    at: (when: Date) => (now = when),
  };
}

test('F-258-T10: once a week, by NERV itself, and nobody can add a second one', async () => {
  const e = estimator(async (now) => week(now));
  await e.tick(START);
  assert.equal(e.runs(), 0, 'not at the moment NERV starts');
  await e.tick(after(5));
  await e.tick(after(6));
  assert.equal(e.runs(), 1);
  await e.tick(after(12));
  assert.equal(e.runs(), 2);
  assert.ok(OWN_CHECKS.includes('estimator'));
});

test('F-258-T10: its last run is the proposal it left, made from commits that exist', async () => {
  const e = estimator(async (now) => week(now));
  await e.tick(START);
  assert.equal(e.times().at, null, 'never yet');
  await e.tick(after(5));
  const last = e.times();
  assert.deepEqual([last.at, last.result, last.read], [after(5).toISOString(), 'done', 1]);
  assert.match(String(last.next), /^2027-01-11/);
  assert.deepEqual(readCommits(e.db), [{ project: 'relay', main: SHA }]);
  assert.equal(e.times(false).result, 'unproven', 'a commit nobody has was made up');
  e.at(after(14));
  assert.equal(e.times().result, 'late');
  assert.equal(roleState(ROLE, e.times(), after(14)), roleState(ROLE, { ...e.times(), result: 'late' }, after(14)));
});

test('F-258-T10: a doubt is found and told; a week in order is not', async () => {
  const e = estimator(async (now) => week(now, now < after(8) ? { pr: null, doubt: 'much' } : {}));
  await e.tick(START);
  await e.tick(after(5));
  assert.deepEqual([e.times().result, e.times().found, e.told.length], ['found', 1, 1]);
  await e.tick(after(12));
  assert.deepEqual([e.times().result, e.told.length], ['done', 2], 'a pull request is told too');
  const quiet = estimator(async (now) => week(now, { pr: null, changed: 0 }));
  await quiet.tick(START);
  await quiet.tick(after(5));
  assert.equal(quiet.told.length, 0);
});

test('F-258-T10: a run that failed is no last run in order, says why, and the owner hears it', async () => {
  const e = estimator(async () => {
    throw new Error('The live index has no clone.');
  });
  await e.tick(START);
  await e.tick(after(5));
  const last = e.times();
  assert.deepEqual([last.result, last.why], ['failed', 'The live index has no clone.']);
  const stall = roleStalls({ roles: { estimator: last }, duties: {} });
  assert.equal(stall.length, 1);
  assert.match(roleLine(stall[0]!.what, 'x', 'en'), /^Estimator: its last run failed/);
});

test('F-258-T10: a run that could not read everything never says done, and says what it did not read', async () => {
  const cases: [Partial<WeekRun>, RegExp, RegExp][] = [
    [{ index: false }, /^It waits for the restart of the live index/, /^Aspetta il riavvio dell’indice/],
    [
      { projects: [{ ...week(START).projects[0]!, pr: null, doubt: 'failed', why: 'no network' }] },
      /^Not finished in relay: no network/,
      /^Non finito in relay: nessuna rete/,
    ],
  ];
  for (const [more, en, it] of cases) {
    // Also with nothing to change: what was not read is not in order.
    for (const changed of [9, 0]) {
      const e = estimator(async (now) => {
        const w = { ...week(now, { pr: null, changed }), ...more };
        return { ...w, projects: w.projects.map((p) => ({ ...p, changed })) };
      });
      await e.tick(START);
      await e.tick(after(5));
      const last = e.times();
      assert.equal(last.result, 'partly');
      assert.match(last.why!, en);
      assert.match(inLanguage(last.why!, 'it'), it);
      assert.notEqual(roleState({ ...ROLE, step: undefined }, last, after(5)), 'filled');
      const [run] = e.db.prepare("SELECT state FROM schedule_runs WHERE schedule_id='nerv:estimator'").all();
      assert.notEqual(run!['state'], 'done');
      assert.equal(e.told.length, 1, 'the owner hears it');
      assert.match(weekText(e.told[0]!, 'en'), more.index === false ? /waits for the restart/ : /Not finished/);
    }
  }
});

test('F-258-T10: a run that hangs is stuck', async () => {
  const e = estimator(() => new Promise(() => {}));
  await e.tick(START);
  void e.tick(after(5));
  e.at(after(5.1));
  assert.equal(e.times().result, 'stuck');
});

test('F-258-T10: what the owner reads: the project, the hours and why nothing was changed, in plain words', () => {
  const w = week(START, { pr: null, doubt: 'first' });
  assert.match(weekText(w, 'en'), /relay: 20 h left, 18 h with the new hours\. .*first time/);
  assert.match(weekText(w, 'it'), /relay: restano 20 h, 18 h con le ore nuove\. .*prima volta/);
  assert.match(weekText(week(START), 'en'), /pull request #41/);
  assert.doesNotMatch(weekText(w, 'en'), /F-258|B-0/);
});

test('F-258-T10: a run that NERV’s stop cut off is not done again: what it left is kept and told', async (t) => {
  const left = { ...week(after(5)), todo: ['lamp'] };
  /** An estimator whose first week was begun by a NERV that ended in the middle of it. */
  const restarted = async (cut: WeekRun | null) => {
    const e = estimator(
      async (now) => week(now),
      () => cut,
      databaseFile(t),
    );
    await e.tick(START);
    new Schedules(e.db).tick(after(5), CONTEXT);
    const other = await beginElsewhere(e.db, 'nerv:estimator');
    assert.equal(other.begun, 1);
    await other.ends();
    return e;
  };
  const again = await restarted(left);
  await again.tick(after(5.01));
  assert.equal(again.runs(), 0, 'its pull requests are not opened twice');
  assert.equal(again.times().result, 'partly');
  assert.match(again.times().why!, /^It was cut off; not done: lamp/);
  assert.match(inLanguage(again.times().why!, 'it'), /^È stato interrotto; non fatti: lamp/);
  assert.match(weekText(again.told[0]!, 'en'), /#41/, 'the number of its pull request is not lost');
  await again.tick(after(12));
  assert.equal(again.runs(), 1, 'the next week is a new one');
  // It was off until the next week: what the cut run left is told, and the new one is done.
  const back = await restarted(left);
  await back.tick(after(12));
  assert.deepEqual([back.runs(), back.told.length], [1, 2]);
  // It left nothing.
  const none = await restarted(null);
  await none.tick(after(5.01));
  assert.deepEqual([none.times().result, none.times().why], ['failed', 'NERV stopped while it worked']);
});

test('F-258-T10: clones that are old, or of an age nobody knows, are not a run in order', async () => {
  for (const [at, en, it] of [
    [
      after(3).toISOString(),
      /^The copy of relay in the live index is 48 h old/,
      /^La copia di relay nell’indice ha 48 h/,
    ],
    [null, /^Nobody knows how old the copy of relay/, /^Non si sa quanto sia vecchia la copia di relay/],
  ] as const) {
    const e = estimator(async (now) => ({ ...week(now, { pr: null, changed: 0 }), fetched: { relay: at } }));
    await e.tick(START);
    await e.tick(after(5));
    assert.equal(e.times().result, 'partly');
    assert.match(e.times().why!, en);
    assert.match(inLanguage(e.times().why!, 'it'), it);
    assert.equal(e.told.length, 1);
  }
});

test('F-258-T10: the owner reads how many steps were in work, that next week takes them, and the age of the copies', () => {
  const w = week(START, { taken: 3 });
  assert.match(weekText(w, 'en'), /3 steps in work were left as they are; next week takes them\./);
  assert.match(weekText(w, 'it'), /3 passi in corso sono rimasti com’erano; li prende la prossima settimana\./);
  assert.match(weekText(week(START, { taken: 1 }), 'en'), /1 step in work was left as it is/);
  assert.match(weekText(week(START, { pr: null, taken: 1 }), 'en'), /relay/);
  assert.match(weekText({ ...w, fetched: { relay: after(-0.1).toISOString() } }, 'en'), /at most 3 h old/);
  assert.match(weekText(week(START, { pr: null, doubt: 'off' }), 'en'), /switched off/);
});

test('F-258-T11: the owner reads each rise that waits for them, with its hours before and after, in both languages', () => {
  const waiting = [{ id: 'B-002-T01', from: 0.3, to: 0.5 }];
  const only = week(START, { pr: null, waiting });
  assert.match(weekText(only, 'en'), /B-002-T01: 0\.3 h to 0\.5 h/);
  assert.match(weekText(only, 'en'), /waits? for you/);
  assert.match(weekText(week(START, { waiting }), 'it'), /B-002-T01: da 0\.3 h a 0\.5 h/);
  assert.match(weekText(week(START, { waiting }), 'it'), /attend/);
});
