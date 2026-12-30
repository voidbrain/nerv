import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { Schedules, validateSchedule, type RunContext } from '../src/schedules.ts';
import { beginElsewhere, tickElsewhere } from './fixtures/round-elsewhere.ts';
import { databaseFile } from './fixtures/database-file.ts';

const tz = 'Europe/Rome';
const ctx: RunContext = {
  mainBase: true,
  billing: 'subscription',
  subscriptionShare: 0.2,
  apiDaySpentUsd: 0,
  apiDayUsd: 5,
};
const request = { kind: 'request', request: 'Tell me what is due this week' } as const;
const daily = (time: string) => ({ daily: { time } });
const make = () => new Schedules(new DatabaseSync(':memory:'));
const at = (iso: string) => new Date(iso);
/** Ticks once a minute over [from, to) on the fake clock; each run that started ends at once, so none blocks the next. */
const walk = (s: Schedules, from: string, to: string) => {
  const starts: string[] = [];
  for (let t = at(from); t < at(to); t = new Date(+t + 60_000))
    for (const d of s.tick(t, ctx))
      if (d.outcome === 'started') {
        starts.push(d.slot);
        s.finishRun(d.schedule, d.slot, 'done');
      }
  return starts;
};

test('F-256-T03: a daily 08:00 schedule starts at 08:00 Rome on both sides of both clock changes', () => {
  const s = make();
  // 2027-03-27 is CET (+1), 2027-03-29 is CEST (+2): the jump is the night of the 28th.
  const created = s.add(
    { name: 'Morning', job: request, when: daily('08:00'), timeZone: tz },
    at('2027-03-26T12:00:00Z'),
  );
  assert.equal(created.nextAt, '2027-03-27T07:00:00.000Z');
  const starts = walk(s, '2027-03-27T06:59:00Z', '2027-03-30T00:00:00Z');
  assert.deepEqual(starts, ['2027-03-27T07:00:00.000Z', '2027-03-28T06:00:00.000Z', '2027-03-29T06:00:00.000Z']);
  const autumn = make();
  autumn.add({ name: 'Morning', job: request, when: daily('08:00'), timeZone: tz }, at('2027-10-29T12:00:00Z'));
  const fall = walk(autumn, '2027-10-30T05:00:00Z', '2027-11-02T00:00:00Z');
  assert.deepEqual(fall, ['2027-10-30T06:00:00.000Z', '2027-10-31T07:00:00.000Z', '2027-11-01T07:00:00.000Z']);
});

test('F-256-T03: a time that does not exist that night runs just after the jump, once', () => {
  const s = make();
  s.add({ name: 'Night', job: request, when: daily('02:30'), timeZone: tz }, at('2027-03-27T12:00:00Z'));
  const starts = walk(s, '2027-03-28T00:00:00Z', '2027-03-28T05:00:00Z');
  assert.deepEqual(starts, ['2027-03-28T01:00:00.000Z']);
});

test('F-256-T03: a weekly schedule starts on its weekdays at the set Rome time across a clock change', () => {
  const s = make();
  // Mondays and Sundays at 09:00; 2027-03-28 is a Sunday.
  const w = { weekly: { days: [0, 1], time: '09:00' } };
  s.add({ name: 'Week', job: request, when: w, timeZone: tz }, at('2027-03-26T12:00:00Z'));
  const starts = walk(s, '2027-03-28T00:00:00Z', '2027-03-30T00:00:00Z');
  // Sunday 09:00 is already CEST (+2); Monday too.
  assert.deepEqual(starts, ['2027-03-28T07:00:00.000Z', '2027-03-29T07:00:00.000Z']);
});

test('F-256-T03: a code job past 90 % of the subscription, or past the 5-dollar day, waits and says why', () => {
  const s = make();
  const code = { kind: 'code', repo: 'fixture-repo', instruction: 'Look for dead links' } as const;
  s.add({ name: 'Links', job: code, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const due = at('2027-05-02T06:00:00Z');
  const high = s.tick(due, { ...ctx, subscriptionShare: 0.95 });
  assert.equal(high[0]?.outcome, 'waiting');
  assert.match(high[0]?.reason ?? '', /90 %/);
  const unknown = s.tick(due, { ...ctx, subscriptionShare: null });
  assert.equal(unknown[0]?.outcome, 'waiting');
  const paid = s.tick(due, { ...ctx, billing: 'api', apiDaySpentUsd: 5 });
  assert.equal(paid[0]?.outcome, 'waiting');
  assert.match(paid[0]?.reason ?? '', /5/);
  assert.equal(s.runs().length, 0);
  assert.equal(s.tick(due, ctx)[0]?.outcome, 'started');
  // Requests and checks cost nothing, so the limits never stop them.
  const r = make();
  r.add({ name: 'Ask', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  assert.equal(r.tick(due, { ...ctx, subscriptionShare: 0.99 })[0]?.outcome, 'started');
});

test('F-256-T03: a missed run follows the rule: once late, once a week, a daily one until midnight', () => {
  const daySix = make();
  daySix.add({ name: 'D', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const late = daySix.tick(at('2027-05-02T09:00:00Z'), ctx);
  assert.equal(late[0]?.outcome, 'started');
  assert.equal(late[0]?.late, true);
  assert.equal(daySix.list()[0]?.nextAt, '2027-05-03T06:00:00.000Z');

  const skipped = make();
  skipped.add({ name: 'N', job: request, when: daily('23:55'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const gone = skipped.tick(at('2027-05-03T08:00:00Z'), ctx);
  assert.equal(gone[0]?.outcome, 'skipped');
  assert.match(gone[0]?.reason ?? '', /missed/);
  assert.equal(skipped.list()[0]?.nextAt, '2027-05-03T21:55:00.000Z');

  const weekly = make();
  // Sundays at 23:55; the Mac wakes on Monday 05-03, before the next Sunday: it still runs, once.
  weekly.add(
    { name: 'W', job: request, when: { weekly: { days: [0], time: '23:55' } }, timeZone: tz },
    at('2027-05-01T12:00:00Z'),
  );
  assert.equal(weekly.tick(at('2027-05-03T08:00:00Z'), ctx)[0]?.outcome, 'started');
  assert.equal(weekly.tick(at('2027-05-03T08:01:00Z'), ctx).length, 0);

  const once = make();
  once.add(
    { name: 'O', job: request, when: { once: { day: '2027-05-07', time: '23:55' } }, timeZone: tz },
    at('2027-05-01T12:00:00Z'),
  );
  const morning = once.tick(at('2027-05-08T06:00:00Z'), ctx);
  assert.equal(morning[0]?.outcome, 'started');
  assert.equal(morning[0]?.late, true);
  assert.equal(once.tick(at('2027-05-09T06:00:00Z'), ctx).length, 0);
  assert.equal(once.list()[0]?.state, 'finished');

  // Three weeks off, back at 11:00: a daily one runs once, for today's 08:00 (docs/design/F-256.md, "A missed run").
  const off = make();
  off.add({ name: 'Off', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const back = off.tick(at('2027-05-22T09:00:00Z'), ctx);
  assert.equal(back.filter((d) => d.outcome === 'started').length, 1);
  assert.equal(off.runs().length, 2);
});

test('F-256-T03: a pause, a delete or another base stops the next run; a restart or second tick never repeats one', () => {
  const db = new DatabaseSync(':memory:');
  const s = new Schedules(db);
  const a = s.add({ name: 'A', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const b = s.add({ name: 'B', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  s.pause(a.id);
  s.delete(b.id);
  assert.deepEqual(s.tick(at('2027-05-02T06:00:00Z'), ctx), []);
  assert.deepEqual(
    s.list().map((x) => x.name),
    ['A'],
  );
  s.resume(a.id, at('2027-05-02T07:00:00Z'));
  assert.equal(s.list()[0]?.nextAt, '2027-05-03T06:00:00.000Z');
  // Another base (not the main one) starts nothing and writes nothing.
  assert.deepEqual(s.tick(at('2027-05-03T06:00:00Z'), { ...ctx, mainBase: false }), []);
  assert.equal(s.runs().length, 0);
  // A restart (a new object on the same database) and a second tick never start it twice.
  assert.equal(s.tick(at('2027-05-03T06:00:00Z'), ctx).length, 1);
  assert.equal(new Schedules(db).tick(at('2027-05-03T06:00:30Z'), ctx).length, 0);
  assert.equal(s.runs().length, 1);
});

test('F-256-T03: a run that is still running makes the next one skipped, and a request run is read-only', () => {
  const s = make();
  const created = s.add({ name: 'A', job: request, when: daily('08:00'), timeZone: tz }, at('2027-05-01T12:00:00Z'));
  const first = s.tick(at('2027-05-02T06:00:00Z'), ctx);
  assert.equal(first[0]?.readOnly, true);
  const second = s.tick(at('2027-05-03T06:00:00Z'), ctx);
  assert.equal(second[0]?.outcome, 'skipped');
  assert.match(second[0]?.reason ?? '', /still running/);
  s.finishRun(created.id, first[0]!.slot, 'done');
  assert.equal(s.tick(at('2027-05-04T06:00:00Z'), ctx)[0]?.outcome, 'started');
});

test('F-256-T03: invalid input is refused before anything is written', () => {
  const ok = { name: 'Fine', job: request, when: daily('08:00'), timeZone: tz };
  assert.deepEqual(validateSchedule(ok).name, 'Fine');
  const bad: unknown[] = [
    { ...ok, name: '' },
    { ...ok, name: '   ' },
    { ...ok, name: 'x'.repeat(61) },
    { ...ok, when: daily('25:00') },
    { ...ok, when: daily('8:00') },
    { ...ok, when: { weekly: { days: [], time: '08:00' } } },
    { ...ok, when: { weekly: { days: [7], time: '08:00' } } },
    { ...ok, when: { once: { day: '2027-02-30', time: '08:00' } } },
    { ...ok, when: { hourly: {} } },
    { ...ok, job: { kind: 'shell', command: 'ls' } },
    { ...ok, job: { kind: 'request', request: '' } },
    { ...ok, job: { kind: 'code', repo: 'r', instruction: 'x'.repeat(2001) } },
    { ...ok, job: { kind: 'check', check: 'unknown-check' } },
    { ...ok, timeZone: 'Mars/Base' },
    { ...ok, extra: true },
  ];
  const s = make();
  for (const input of bad) {
    assert.throws(() => validateSchedule(input), Error, JSON.stringify(input));
    assert.throws(() => s.add(input, at('2027-05-01T12:00:00Z')));
  }
  assert.equal(s.list().length, 0);
  // A one-time schedule whose time has passed is refused, and at most 20 schedules exist.
  assert.throws(() =>
    s.add({ ...ok, when: { once: { day: '2027-04-30', time: '08:00' } } }, at('2027-05-01T12:00:00Z')),
  );
  for (let i = 0; i < 20; i++) s.add({ ...ok, name: `S${i}` }, at('2027-05-01T12:00:00Z'));
  assert.throws(() => s.add(ok, at('2027-05-01T12:00:00Z')), /at most 20/);
});

test('F-256-T03: after days or weeks off, the latest missed run still runs late, once', () => {
  const s = make();
  s.add({ name: 'Morning', job: request, when: daily('08:00'), timeZone: tz }, at('2027-06-01T12:00:00Z'));
  // Off from the 1st; back on the 5th at 11:00 Rome: today's 08:00 is still in its day.
  const back = s.tick(at('2027-06-05T09:00:00Z'), ctx);
  assert.deepEqual(
    back.map((d) => [d.slot, d.outcome, d.late]),
    [
      ['2027-06-02T06:00:00.000Z', 'skipped', true],
      ['2027-06-05T06:00:00.000Z', 'started', true],
    ],
  );
  assert.equal(s.list()[0]!.nextAt, '2027-06-06T06:00:00.000Z');
  const weekly = make();
  const when = { weekly: { days: [0], time: '23:55' } };
  weekly.add({ name: 'Week', job: request, when, timeZone: tz }, at('2027-06-01T12:00:00Z'));
  // Three Sundays missed (6, 13, 20 June); back on Monday 21.
  assert.deepEqual(
    weekly
      .tick(at('2027-06-21T06:00:00Z'), ctx)
      .filter((d) => d.outcome === 'started')
      .map((d) => d.slot),
    ['2027-06-20T21:55:00.000Z'],
  );
});

/** A schedule of NERV's own whose first run is due, in a file that two processes open. */
function round(t: TestContext) {
  const db = databaseFile(t);
  const s = new Schedules(db);
  const own = {
    name: 'Round',
    job: { kind: 'check', check: 'researcher' },
    when: daily('08:00'),
    timeZone: tz,
  } as const;
  s.keepOwn('nerv:round', own, at('2027-06-01T12:00:00Z'));
  s.tick(at('2027-06-02T06:00:00Z'), ctx);
  return { db, s };
}

test('F-256-T03: the scheduler of another process leaves a round at work alone, and it ends well', (t) => {
  const { db, s } = round(t);
  const { due } = s.begin('nerv:round');
  assert.equal(due.length, 1);
  assert.equal(s.begin('nerv:round').due.length, 1, 'the one at work may try again');
  // As NERV is built: the scheduler looks from a process of its own, again and again. It holds the next turn.
  const did = tickElsewhere(db, '2027-06-02T06:01:00Z', '2027-06-02T06:02:00Z', '2027-06-03T06:00:00Z');
  assert.deepEqual(did, ['skipped']);
  assert.equal(s.runs()[0]!.state, 'pending');
  assert.equal(s.finishRun('nerv:round', due[0]!.slot, 'done'), true);
  assert.deepEqual([s.runs()[0]!.state, s.runs()[0]!.reason], ['done', null]);
});

test('F-256-T03: a run whose process has ended has failed, is not begun again, and holds no later turn', async (t) => {
  const { db, s } = round(t);
  const other = await beginElsewhere(db, 'nerv:round');
  t.after(() => other.ends());
  assert.equal(other.begun, 1);
  // Two NERVs, as during an update: neither takes the other's round, nor fails it.
  assert.deepEqual(s.begin('nerv:round'), { due: [], cut: [] });
  assert.equal(s.tick(at('2027-06-03T06:00:00Z'), ctx)[0]!.outcome, 'skipped');
  assert.equal(s.runs()[0]!.state, 'pending');
  await other.ends();
  // The scheduler comes first, and the next turn is not lost.
  assert.equal(s.tick(at('2027-06-04T06:00:00Z'), ctx)[0]!.outcome, 'started');
  const { due, cut } = s.begin('nerv:round');
  assert.deepEqual([due.map((r) => r.slot), cut.length], [['2027-06-04T06:00:00.000Z'], 1]);
  assert.deepEqual([s.runs()[0]!.state, s.begin('nerv:round').cut.length], ['failed', 0]);
});

test('F-256-T03: a turn that is due while the system is still asked waits for the answer, and is not lost', async (t) => {
  const { db, s } = round(t);
  // Its number belongs to another program now: the first look only asks when that one started.
  db.exec(`UPDATE schedule_runs SET reason='begun by ${process.ppid} 1'`);
  const due = at('2027-06-03T06:00:00Z');
  assert.deepEqual(
    s.tick(due, ctx).map((d) => d.outcome),
    ['waiting'],
  );
  assert.equal(s.runs().length, 1, 'nothing is written of a turn that waits');
  let next: string[] = [];
  for (let n = 0; n < 200 && next[0] !== 'started'; n++) {
    await pause(100);
    next = s.tick(new Date(+due + 60_000), ctx).map((d) => d.outcome);
  }
  assert.deepEqual(next, ['started']);
  assert.deepEqual(
    s.runs().map((r) => [r.slot, r.state]),
    [
      ['2027-06-02T06:00:00.000Z', 'failed'],
      ['2027-06-03T06:00:00.000Z', 'pending'],
    ],
  );
});

test('F-256-T03: a round of which nobody can tell whether it goes on is left, and after an hour that is said once', (t) => {
  const { db } = round(t);
  const said = t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: at('2027-06-03T06:00:00Z') });
  db.exec("UPDATE schedule_runs SET reason='begun by 1 2'");
  let gone: boolean | null = null;
  const s = new Schedules(db, () => gone);
  const look = (minutes: number) => {
    t.mock.timers.tick(minutes * 60_000);
    s.tick(new Date(), ctx);
    return said.mock.callCount();
  };
  assert.equal(look(1), 0);
  // A long round is asked for again now and then: that is no hour without an answer.
  gone = false;
  assert.equal(look(50), 0);
  gone = null;
  assert.deepEqual([look(30), look(59), look(2), look(60)], [0, 0, 1, 1]);
  // Until then a turn that is due waits; after it, it is skipped, and the role shows that it is stuck.
  assert.deepEqual(
    s.tick(at('2027-06-04T06:00:00Z'), ctx).map((d) => d.outcome),
    ['skipped'],
  );
  assert.equal(s.runs()[0]!.state, 'pending');
  assert.match(String(said.mock.calls[0]!.arguments[0]), /Round.*cannot be read/);
});

test('F-256-T03: resuming a schedule that is not paused loses no missed run', () => {
  const s = make();
  const { id } = s.add(
    { name: 'Morning', job: request, when: daily('08:00'), timeZone: tz },
    at('2027-06-01T12:00:00Z'),
  );
  assert.equal(s.resume(id, at('2027-06-02T07:00:00Z')).nextAt, '2027-06-02T06:00:00.000Z');
});

test('F-256-T12: an hourly schedule starts once an hour, and after a night off only the latest hour runs', () => {
  const s = make();
  s.keepOwn(
    'nerv:look',
    { name: 'Look', job: { kind: 'check', check: 'project-keepers' }, when: { hourly: { minute: 20 } }, timeZone: tz },
    at('2027-06-01T12:00:00Z'),
  );
  assert.deepEqual(walk(s, '2027-06-01T12:00:00Z', '2027-06-01T15:00:00Z'), [
    '2027-06-01T12:20:00.000Z',
    '2027-06-01T13:20:00.000Z',
    '2027-06-01T14:20:00.000Z',
  ]);
  assert.deepEqual(walk(s, '2027-06-02T06:00:00Z', '2027-06-02T06:30:00Z'), [
    '2027-06-02T05:20:00.000Z',
    '2027-06-02T06:20:00.000Z',
  ]);
  for (const minute of [-1, 60, 1.5, '5', undefined])
    assert.throws(() => validateSchedule({ name: 'Look', job: request, when: { hourly: { minute } }, timeZone: tz }));
});

test('F-256-T12: a schedule of NERV itself is made once, stays deleted, and takes none of the owner’s twenty', () => {
  const s = make();
  const own = {
    name: 'Look',
    job: { kind: 'check', check: 'project-keepers' } as const,
    when: { hourly: { minute: 20 } },
    timeZone: tz,
  };
  const now = at('2027-06-01T12:00:00Z');
  assert.equal(s.keepOwn('nerv:look', own, now)?.state, 'on');
  assert.equal(s.keepOwn('nerv:look', own, now)?.nextAt, '2027-06-01T12:20:00.000Z');
  for (let i = 0; i < 20; i++) s.add({ ...own, name: `S${i}`, job: request, when: daily('08:00') }, now);
  assert.equal(s.list().length, 21);
  assert.throws(() => s.add({ ...own, job: request }, now), /shortest interval/);
  assert.throws(() => s.add({ ...own, when: daily('08:00') }, now), /already/);
  s.delete('nerv:look');
  assert.equal(s.keepOwn('nerv:look', own, now), undefined);
});
